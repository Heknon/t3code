import { msg } from "gt-i18n";
import * as HangarApi from "@t3tools/hangar/client";
import type { HangarGatewayTokens } from "@t3tools/hangar/gateway";
import {
  HANGAR_T3_RUNTIME,
  isHangarTransitionalState,
  type HangarCreateEnvironmentRequest,
  type HangarEnvironment,
  type HangarDiagnostics,
  type HangarEnvironmentState,
  type HangarProblem,
  type HangarRecovery,
  type HangarTemplate,
  type HangarZone,
  type HangarZoneApp,
  type HangarZoneApprovals,
} from "@t3tools/hangar/protocol";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as FiberMap from "effect/FiberMap";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as PubSub from "effect/PubSub";
import * as Ref from "effect/Ref";
import * as Schedule from "effect/Schedule";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import * as SubscriptionRef from "effect/SubscriptionRef";
import * as HttpClient from "effect/http/HttpClient";
import * as FetchHttpClient from "effect/http/FetchHttpClient";

import { type MarkedText, translatableDetail } from "../errors/translatable.ts";
import type { AddHangarServerInput } from "./signIn.ts";
import {
  BearerConnectionCredential,
  connectionCatalogGateway,
  type ConnectionCatalogEntry,
  type ConnectionGateway,
} from "../connection/catalog.ts";
import * as ConnectionCredentialStore from "../connection/credentialStore.ts";
import { mapRemoteEnvironmentError } from "../connection/errors.ts";
import { ConnectionGatewayAuthorization } from "../connection/gateway.ts";
import {
  ConnectionBlockedError,
  ConnectionTransientError,
  type ConnectionAttemptError,
} from "../connection/model.ts";
import * as ConnectionOnboarding from "../connection/onboarding.ts";
import * as EnvironmentRegistry from "../connection/registry.ts";
import { environmentEndpointUrl } from "../environment/endpoint.ts";
import { executeEnvironmentHttpRequest, makeEnvironmentHttpApiGroupClient } from "../rpc/http.ts";

/** A Hangar broker this client signed in to. The API token is kept in the credential store. */
export const HangarServerRecord = Schema.Struct({
  id: Schema.String,
  /** What the person typed, shown back to them. */
  url: Schema.String,
  apiBase: Schema.String,
  instanceName: Schema.String,
  userId: Schema.String,
  /** Whether a new cloud thread gets its own environment or shares its project's. */
  environmentScope: Schema.optionalKey(Schema.Literals(["thread", "project"])),
  /** The template the person last started a cloud thread from, offered first next time. */
  lastTemplate: Schema.optionalKey(Schema.String),
});
export type HangarServerRecord = typeof HangarServerRecord.Type;

/** Where the platform keeps the list of Hangar servers (not their tokens). */
export class HangarServerStore extends Context.Service<
  HangarServerStore,
  {
    readonly load: Effect.Effect<ReadonlyArray<HangarServerRecord>>;
    readonly save: (servers: ReadonlyArray<HangarServerRecord>) => Effect.Effect<void>;
  }
>()("@t3tools/client-runtime/hangar/service/HangarServerStore") {}

/**
 * The tokens the platform's HTTP and WebSocket transports add to gateway requests. The platform
 * creates it and wraps its `fetch` and WebSocket constructor with it.
 */
export class HangarGatewayTokenRegistry extends Context.Service<
  HangarGatewayTokenRegistry,
  HangarGatewayTokens
>()("@t3tools/client-runtime/hangar/service/HangarGatewayTokenRegistry") {}

export class HangarServerNotFoundError extends Schema.TaggedError<HangarServerNotFoundError>()(
  "HangarServerNotFoundError",
  { serverId: Schema.String },
) {
  override get message(): string {
    return "That Hangar server is no longer saved on this device.";
  }
}

export class HangarNoT3EndpointError extends Schema.TaggedError<HangarNoT3EndpointError>()(
  "HangarNoT3EndpointError",
  {
    envId: Schema.String,
    /** The gateway serves it under a path; T3 Code serves from the root of its origin. */
    routedByPath: Schema.optionalKey(Schema.Boolean),
  },
) {
  override get message(): string {
    return this.routedByPath
      ? "This Hangar gateway routes environments by path. T3 Code needs host routing: ask your Hangar operator to set gatewayHostSuffix."
      : "This Hangar environment does not run T3 Code. Create it with the t3-server runtime.";
  }
}

export class HangarEnvironmentFailedError extends Schema.TaggedError<HangarEnvironmentFailedError>()(
  "HangarEnvironmentFailedError",
  {
    envId: Schema.String,
    state: Schema.String,
    /** The provider's own message, such as the bootstrap error. */
    providerMessage: Schema.optionalKey(Schema.String),
  },
) {
  override get message(): string {
    return this.providerMessage ?? `The Hangar environment ended up ${this.state}.`;
  }
}

export type HangarError =
  | HangarApi.HangarRequestError
  | HangarServerNotFoundError
  | HangarNoT3EndpointError
  | HangarEnvironmentFailedError;

/**
 * Why a Hangar environment's connection is not up. Only `stopped` (idle or on purpose) wakes on
 * intent; `recovering` is Hangar's own restart loop, which T3 Code only watches, and `failed`
 * (Hangar gave up, or a start failed) starts again only when the person asks.
 */
export type HangarEnvironmentStatus =
  | { readonly _tag: "stopped" }
  | {
      readonly _tag: "waking";
      readonly state: HangarEnvironmentState;
      readonly phase?: string;
    }
  | {
      readonly _tag: "recovering";
      readonly recovery: HangarRecovery;
      readonly problem?: HangarProblem;
      readonly diagnostics?: HangarDiagnostics;
    }
  | {
      readonly _tag: "failed";
      readonly detail: string;
      readonly i18nMessage?: MarkedText;
      readonly problem?: HangarProblem;
      readonly diagnostics?: HangarDiagnostics;
    }
  | { readonly _tag: "deleted"; readonly ttl?: string };

/** What an environment's Hangar state means for a connection to it; undefined while it can serve one. */
export function hangarEnvironmentStatus(
  environment: HangarEnvironment | undefined,
): HangarEnvironmentStatus | undefined {
  if (environment === undefined || environment.state === "deleted") {
    const ttl = environment?.spec?.lifecycle?.ttl;
    return { _tag: "deleted", ...(ttl ? { ttl } : {}) };
  }
  const diagnostics = environment.diagnostics ? { diagnostics: environment.diagnostics } : {};
  if (environment.recovery !== undefined) {
    const problem = environment.problem ?? environment.recovery.lastProblem;
    return {
      _tag: "recovering",
      recovery: environment.recovery,
      ...(problem ? { problem } : {}),
      ...diagnostics,
    };
  }
  const failed = (fallback: string): HangarEnvironmentStatus => {
    const problem = environment.problem;
    // Hangar writes its messages for people; they stay in Hangar's language.
    const text = problem?.message ?? environment.message;
    return {
      _tag: "failed",
      ...(text ? { detail: text } : translatableDetail(fallback)),
      ...(problem ? { problem } : {}),
      ...diagnostics,
    };
  };
  switch (environment.state) {
    case "stopped":
    case "stopping":
      // Stopped with a problem and no recovery: it crashed and Hangar gave up.
      return environment.problem === undefined
        ? { _tag: "stopped" }
        : failed(msg("This Hangar environment went down."));
    case "failed":
      return failed(msg("This Hangar environment failed."));
    case "ready":
      // A runtime is crash-looping; retrying would hide that.
      return environment.phase === "degraded" || environment.problem !== undefined
        ? failed(msg("A runtime in this Hangar environment keeps crashing."))
        : undefined;
    case "pending":
    case "provisioning":
    case "bootstrapping":
      return {
        _tag: "waking",
        state: environment.state,
        ...(environment.phase ? { phase: environment.phase } : {}),
      };
  }
}

/** The sentence a connection shows for a status, in English plus marked text. */
export function hangarStatusText(status: HangarEnvironmentStatus): {
  readonly detail: string;
  readonly i18nMessage?: MarkedText;
} {
  switch (status._tag) {
    case "stopped":
      return translatableDetail(msg("This environment is stopped."));
    case "waking":
      return translatableDetail(
        msg("Waking the environment… ({phase})", { phase: status.phase ?? status.state }),
      );
    case "recovering":
      return status.problem
        ? translatableDetail(
            msg(
              "Cloud environment went down: {problem} Restarting… (attempt {attempt} of {maxAttempts})",
              {
                problem: status.problem.message,
                attempt: status.recovery.attempt,
                maxAttempts: status.recovery.maxAttempts,
              },
            ),
          )
        : translatableDetail(
            msg("Cloud environment went down. Restarting… (attempt {attempt} of {maxAttempts})", {
              attempt: status.recovery.attempt,
              maxAttempts: status.recovery.maxAttempts,
            }),
          );
    case "failed":
      return {
        detail: status.detail,
        ...(status.i18nMessage ? { i18nMessage: status.i18nMessage } : {}),
      };
    case "deleted":
      return translatableDetail(hangarDeletedText(status.ttl));
  }
}

export {
  type AddHangarServerInput,
  hangarAddServerErrorText,
  hangarAddServerInput,
  hangarDeviceTokenName,
  hangarSignInMethod,
  type HangarSignInMethod,
} from "./signIn.ts";

export const hangarEnvironmentKey = (serverId: string, envId: string) =>
  `${serverId}\u0000${envId}`;

export interface CreateHangarEnvironmentInput {
  readonly template?: string;
  readonly repo?: { readonly url: string; readonly ref?: string };
  readonly useRepoConfig?: boolean;
}

export type HangarEnvironmentScope = NonNullable<HangarServerRecord["environmentScope"]>;

export interface HangarProvisionedEnvironment {
  readonly environment: HangarEnvironment;
  /** True when an existing environment for the project was reused. */
  readonly reused: boolean;
}

/** `https://GitHub.com/acme/app.git`, `git@github.com:acme/app` → `github.com/acme/app`. */
export const normalizeRepoUrl = (url: string): string => {
  const trimmed = url.trim();
  const scp = /^[\w.-]+@([^:/]+):(.+)$/.exec(trimmed);
  const [host, path] = scp
    ? [scp[1]!, scp[2]!]
    : (() => {
        const rest = trimmed.replace(/^[a-z][a-z0-9+.-]*:\/\//i, "").replace(/^[^@/]*@/, "");
        const slash = rest.indexOf("/");
        return slash === -1 ? [rest, ""] : [rest.slice(0, slash), rest.slice(slash + 1)];
      })();
  const cleanPath = path
    .replace(/[?#].*$/, "")
    .replace(/\/+$/, "")
    .replace(/\.git$/, "");
  return cleanPath ? `${host.toLowerCase()}/${cleanPath}` : host.toLowerCase();
};

/** Labels that identify the project an environment was made for; empty without a repository. */
const hangarProjectLabels = (
  input: CreateHangarEnvironmentInput,
): Readonly<Record<string, string>> =>
  input.repo
    ? {
        "t3code.project": normalizeRepoUrl(input.repo.url),
        "t3code.template": input.template ?? "",
      }
    : {};

// A failed environment is left alone: reusing it would hide the failure behind a new thread.
const REUSE_ORDER: ReadonlyArray<HangarEnvironment["state"]> = [
  "ready",
  "bootstrapping",
  "provisioning",
  "pending",
  "stopping",
  "stopped",
];

/** The environment a project's new thread should share, if any. */
export const pickProjectEnvironment = (
  environments: ReadonlyArray<HangarEnvironment>,
): HangarEnvironment | undefined =>
  [...environments]
    .filter((environment) => REUSE_ORDER.includes(environment.state))
    .sort(
      (a, b) =>
        REUSE_ORDER.indexOf(a.state) - REUSE_ORDER.indexOf(b.state) ||
        b.lastActiveAt.localeCompare(a.lastActiveAt),
    )[0];

/** A saved environment T3 Code forgot because Hangar deleted its environment. */
export interface HangarForgottenEnvironment {
  readonly template?: string;
  readonly deletedAtMs: number;
}

/** What `/.well-known/hangar` says about signing in, read before the person picks a method. */
export interface HangarServerSignIn {
  readonly instanceName: string;
  readonly password: boolean;
}

export class Hangar extends Context.Service<
  Hangar,
  {
    readonly servers: SubscriptionRef.SubscriptionRef<ReadonlyArray<HangarServerRecord>>;
    readonly discoverServer: (url: string) => Effect.Effect<HangarServerSignIn, HangarError>;
    readonly addServer: (
      input: AddHangarServerInput,
    ) => Effect.Effect<HangarServerRecord, HangarError>;
    readonly removeServer: (serverId: string) => Effect.Effect<void>;
    readonly setEnvironmentScope: (
      serverId: string,
      scope: HangarEnvironmentScope,
    ) => Effect.Effect<void>;
    readonly rememberTemplate: (serverId: string, template: string) => Effect.Effect<void>;
    readonly listTemplates: (
      serverId: string,
    ) => Effect.Effect<ReadonlyArray<HangarTemplate>, HangarError>;
    readonly listEnvironments: (
      serverId: string,
      filter?: { readonly labels?: Readonly<Record<string, string>> },
    ) => Effect.Effect<ReadonlyArray<HangarEnvironment>, HangarError>;
    readonly createEnvironment: (
      serverId: string,
      input: CreateHangarEnvironmentInput,
    ) => Effect.Effect<HangarEnvironment, HangarError>;
    /**
     * Creates an environment, or with the server's `project` scope and a repository, reuses the
     * environment already made for that repository and template (starting it when stopped).
     */
    readonly provisionEnvironment: (
      serverId: string,
      input: CreateHangarEnvironmentInput,
    ) => Effect.Effect<HangarProvisionedEnvironment, HangarError>;
    readonly startEnvironment: (
      serverId: string,
      envId: string,
    ) => Effect.Effect<HangarEnvironment, HangarError>;
    readonly stopEnvironment: (
      serverId: string,
      envId: string,
    ) => Effect.Effect<HangarEnvironment, HangarError>;
    readonly deleteEnvironment: (
      serverId: string,
      envId: string,
    ) => Effect.Effect<void, HangarError>;
    readonly environmentEvents: (
      serverId: string,
      envId: string,
    ) => Stream.Stream<HangarEnvironment, HangarError>;
    /**
     * Gets a gateway token for the environment's T3 Code endpoint and keeps it renewed. Returns
     * the gateway's HTTP base URL.
     */
    readonly authorizeGateway: (gateway: ConnectionGateway) => Effect.Effect<string, HangarError>;
    /**
     * The connection attempt's gateway step: a fresh token when the environment runs, otherwise
     * a failure that says what state it is in. It never starts anything.
     */
    readonly authorizeConnection: (
      gateway: ConnectionGateway,
    ) => Effect.Effect<void, ConnectionAttemptError>;
    /** Keyed by `hangarEnvironmentKey`; absent while nothing stands in the connection's way. */
    readonly statuses: SubscriptionRef.SubscriptionRef<
      ReadonlyMap<string, HangarEnvironmentStatus>
    >;
    /**
     * Brings the environment up for the person: starts it when it is stopped (or, when
     * `explicit`, after Hangar gave up on it), only follows it while it is starting or Hangar is
     * recovering it, and gets a token for its new upstream (Docker assigns a new port on
     * restart). Fails with the reason when it does not come up.
     */
    readonly wake: (
      gateway: ConnectionGateway,
      options?: { readonly explicit?: boolean },
    ) => Effect.Effect<void, HangarError>;
    /**
     * Each environment that settled after T3 Code followed it, ready or not. The connection's one
     * reconnect follows from it (`layerReconnectWhenSettled`), so its error matches Hangar again.
     */
    readonly settled: Stream.Stream<ConnectionGateway>;
    /**
     * Why the environment went down, for a turn it cut short: Hangar's last problem for it, kept
     * across the recovery. The first run that asks claims it, so it never explains a later
     * interruption; a problem older than an hour explains none.
     */
    readonly interruptionReason: (
      gateway: ConnectionGateway,
      run: HangarInterruptedRun,
    ) => Effect.Effect<HangarProblem | undefined>;
    /**
     * Saved environments forgotten this session because Hangar deleted them, by T3 environment
     * id, so a thread still open on one can say what happened instead of looking broken.
     */
    readonly forgotten: SubscriptionRef.SubscriptionRef<
      ReadonlyMap<string, HangarForgottenEnvironment>
    >;
    /**
     * Each environment's zones and their pending approvals, keyed by `hangarEnvironmentKey`. An
     * entry is current while something follows it with `followZones`.
     */
    readonly zones: SubscriptionRef.SubscriptionRef<ReadonlyMap<string, ReadonlyArray<HangarZone>>>;
    /**
     * Follows an environment's zones into `zones` for as long as the stream runs, reconnecting
     * after a pause when the broker's stream breaks. Emits the environment's zones on each change.
     */
    readonly followZones: (
      serverId: string,
      envId: string,
    ) => Stream.Stream<ReadonlyArray<HangarZone>, HangarError>;
    readonly zoneApps: (
      serverId: string,
      envId: string,
      zoneId: string,
    ) => Effect.Effect<ReadonlyArray<HangarZoneApp>, HangarError>;
    readonly releaseZone: (
      serverId: string,
      envId: string,
      zoneId: string,
    ) => Effect.Effect<HangarZone, HangarError>;
    readonly keepZone: (
      serverId: string,
      envId: string,
      zoneId: string,
      duration: string,
    ) => Effect.Effect<HangarZone, HangarError>;
    readonly extendZone: (
      serverId: string,
      envId: string,
      zoneId: string,
      input: { readonly by: string; readonly reason: string },
    ) => Effect.Effect<HangarZone, HangarError>;
    /** The zone requests this user may decide on the server, each time they change. */
    readonly zoneApprovals: (serverId: string) => Stream.Stream<HangarZoneApprovals, HangarError>;
    readonly decideZoneRequest: (
      serverId: string,
      requestId: string,
      input: { readonly approve: boolean; readonly note?: string },
    ) => Effect.Effect<void, HangarError>;
  }
>()("@t3tools/client-runtime/hangar/service/Hangar") {}

/** A turn T3 Code marked interrupted without anyone stopping it, in epoch milliseconds. */
export interface HangarInterruptedRun {
  readonly runId: string;
  readonly startedAtMs: number;
  readonly completedAtMs: number;
}

interface RememberedProblem {
  readonly problem: HangarProblem;
  readonly observedAtMs: number;
}

const PROBLEM_MAX_AGE_MS = Duration.toMillis(Duration.hours(1));
// Hangar's clock and this device's can disagree by a little.
const CLOCK_SLACK_MS = Duration.toMillis(Duration.minutes(2));

const statusProblem = (status: HangarEnvironmentStatus | undefined): HangarProblem | undefined =>
  status?._tag === "recovering" || status?._tag === "failed" ? status.problem : undefined;

/** Whether the problem can be what cut the run short: it began while the run was working. */
const problemExplainsRun = (
  remembered: RememberedProblem,
  run: HangarInterruptedRun,
  nowMs: number,
): boolean => {
  const since = remembered.problem.since ? Date.parse(remembered.problem.since) : Number.NaN;
  const beganAtMs = Number.isFinite(since) ? since : remembered.observedAtMs;
  return (
    nowMs - remembered.observedAtMs <= PROBLEM_MAX_AGE_MS &&
    beganAtMs >= run.startedAtMs - CLOCK_SLACK_MS &&
    beganAtMs <= run.completedAtMs + CLOCK_SLACK_MS
  );
};

const tokenKey = (serverId: string) => `hangar:${serverId}`;

// Renew this long before the gateway token expires, so a request never carries a stale one.
const RENEW_BEFORE = Duration.minutes(3);

const gatewayHttpBaseUrl = (url: string) => {
  const parsed = new URL(url);
  if (parsed.protocol === "ws:") parsed.protocol = "http:";
  else if (parsed.protocol === "wss:") parsed.protocol = "https:";
  parsed.pathname = "/";
  parsed.search = "";
  return parsed.toString();
};

const make = Effect.gen(function* () {
  const store = yield* HangarServerStore;
  const credentials = yield* ConnectionCredentialStore.ConnectionCredentialStore;
  const tokens = yield* HangarGatewayTokenRegistry;
  const http = yield* HttpClient.HttpClient;
  const servers = yield* SubscriptionRef.make(yield* store.load);
  const renewals = yield* FiberMap.make<string>();
  const statuses = yield* SubscriptionRef.make<ReadonlyMap<string, HangarEnvironmentStatus>>(
    new Map(),
  );
  const waking = yield* Ref.make<ReadonlySet<string>>(new Set());
  // The status clears once the environment is back; why it went down outlives that.
  const problems = yield* Ref.make<ReadonlyMap<string, RememberedProblem>>(new Map());
  const claimedReasons = yield* Ref.make<ReadonlyMap<string, HangarProblem>>(new Map());

  const rememberProblem = Effect.fn("Hangar.rememberProblem")(function* (
    key: string,
    problem: HangarProblem,
  ) {
    const observedAtMs = yield* Clock.currentTimeMillis;
    yield* Ref.update(problems, (current) => {
      const previous = current.get(key);
      // The same problem seen again keeps when it was first seen.
      if (previous !== undefined && previous.problem.code === problem.code) {
        return previous.problem.since === problem.since
          ? current
          : new Map(current).set(key, { ...previous, problem });
      }
      return new Map(current).set(key, { problem, observedAtMs });
    });
  });

  const setStatus = (key: string, status: HangarEnvironmentStatus | undefined) => {
    const problem = statusProblem(status);
    return (problem === undefined ? Effect.void : rememberProblem(key, problem)).pipe(
      Effect.andThen(
        SubscriptionRef.update(statuses, (current) => {
          if (status === undefined && !current.has(key)) return current;
          const next = new Map(current);
          if (status === undefined) next.delete(key);
          else next.set(key, status);
          return next;
        }),
      ),
    );
  };

  const interruptionReason = Effect.fn("Hangar.interruptionReason")(function* (
    gateway: ConnectionGateway,
    run: HangarInterruptedRun,
  ) {
    const key = hangarEnvironmentKey(gateway.serverId, gateway.envId);
    const runKey = `${key}\u0000${run.runId}`;
    const claimed = (yield* Ref.get(claimedReasons)).get(runKey);
    if (claimed !== undefined) return claimed;
    const remembered = (yield* Ref.get(problems)).get(key);
    const nowMs = yield* Clock.currentTimeMillis;
    if (remembered === undefined || !problemExplainsRun(remembered, run, nowMs)) return undefined;
    yield* Ref.update(problems, (current) => {
      const next = new Map(current);
      next.delete(key);
      return next;
    });
    yield* Ref.update(claimedReasons, (current) =>
      new Map(current).set(runKey, remembered.problem),
    );
    return remembered.problem;
  });

  const withHttp = <A, E>(effect: Effect.Effect<A, E, HttpClient.HttpClient>) =>
    Effect.provideService(effect, HttpClient.HttpClient, http);

  const access = Effect.fn("Hangar.access")(function* (serverId: string) {
    const server = (yield* SubscriptionRef.get(servers)).find((entry) => entry.id === serverId);
    const credential = yield* credentials
      .get(tokenKey(serverId))
      .pipe(Effect.orElseSucceed(Option.none));
    if (
      server === undefined ||
      Option.isNone(credential) ||
      credential.value._tag !== "BearerConnectionCredential"
    ) {
      return yield* new HangarServerNotFoundError({ serverId });
    }
    return {
      apiBase: server.apiBase,
      token: credential.value.token,
    } satisfies HangarApi.HangarServerAccess;
  });

  const discoverServer = Effect.fn("Hangar.discoverServer")(function* (url: string) {
    const wellKnown = yield* withHttp(HangarApi.discover(url.trim()));
    return {
      instanceName: wellKnown.instanceName,
      password: wellKnown.auth.password === true,
    } satisfies HangarServerSignIn;
  });

  /** Signs in, mints this device's API token and ends the session, which is never stored. */
  const mintDeviceToken = Effect.fn("Hangar.mintDeviceToken")(function* (
    apiBase: string,
    input: { readonly username: string; readonly password: string; readonly tokenName: string },
  ) {
    const session = yield* withHttp(
      HangarApi.login(apiBase, { username: input.username.trim(), password: input.password }),
    );
    const sessionAccess = { apiBase, token: session.token };
    return yield* withHttp(HangarApi.createApiToken(sessionAccess, input.tokenName)).pipe(
      Effect.ensuring(
        withHttp(HangarApi.logout(sessionAccess)).pipe(
          Effect.catch((error) =>
            Effect.logWarning("Hangar sign-out after minting a device token failed.", {
              error: error.message,
            }),
          ),
        ),
      ),
    );
  });

  const addServer = Effect.fn("Hangar.addServer")(function* (input: AddHangarServerInput) {
    const wellKnown = yield* withHttp(HangarApi.discover(input.url.trim()));
    const token =
      "token" in input
        ? input.token.trim()
        : (yield* mintDeviceToken(wellKnown.apiBase, input)).token;
    const serverAccess = { apiBase: wellKnown.apiBase, token };
    const hello = yield* withHttp(HangarApi.hello(serverAccess));
    const record: HangarServerRecord = {
      id: `${new URL(wellKnown.apiBase).origin}#${hello.user.id}`,
      url: input.url.trim(),
      apiBase: wellKnown.apiBase,
      instanceName: wellKnown.instanceName,
      userId: hello.user.id,
    };
    yield* credentials
      .put(tokenKey(record.id), new BearerConnectionCredential({ token: serverAccess.token }))
      .pipe(Effect.orDie);
    const next = yield* SubscriptionRef.updateAndGet(servers, (current) => [
      ...current.filter((entry) => entry.id !== record.id),
      record,
    ]);
    yield* store.save(next);
    return record;
  });

  const removeServer = Effect.fn("Hangar.removeServer")(function* (serverId: string) {
    const next = yield* SubscriptionRef.updateAndGet(servers, (current) =>
      current.filter((entry) => entry.id !== serverId),
    );
    yield* store.save(next);
    yield* credentials.remove(tokenKey(serverId)).pipe(Effect.ignore);
  });

  const setEnvironmentScope = Effect.fn("Hangar.setEnvironmentScope")(function* (
    serverId: string,
    scope: HangarEnvironmentScope,
  ) {
    const next = yield* SubscriptionRef.updateAndGet(servers, (current) =>
      current.map((entry) =>
        entry.id === serverId ? { ...entry, environmentScope: scope } : entry,
      ),
    );
    yield* store.save(next);
  });

  const rememberTemplate = Effect.fn("Hangar.rememberTemplate")(function* (
    serverId: string,
    template: string,
  ) {
    const current = yield* SubscriptionRef.get(servers);
    if (current.find((entry) => entry.id === serverId)?.lastTemplate === template) return;
    const next = yield* SubscriptionRef.updateAndGet(servers, (entries) =>
      entries.map((entry) =>
        entry.id === serverId ? { ...entry, lastTemplate: template } : entry,
      ),
    );
    yield* store.save(next);
  });

  const withAccess =
    <A, Args extends ReadonlyArray<unknown>>(
      run: (
        serverAccess: HangarApi.HangarServerAccess,
        ...args: Args
      ) => Effect.Effect<A, HangarApi.HangarRequestError, HttpClient.HttpClient>,
    ) =>
    (serverId: string, ...args: Args) =>
      access(serverId).pipe(Effect.flatMap((serverAccess) => withHttp(run(serverAccess, ...args))));

  const connectEndpoint = Effect.fn("Hangar.connectEndpoint")(function* (
    gateway: ConnectionGateway,
  ) {
    const serverAccess = yield* access(gateway.serverId);
    const response = yield* withHttp(HangarApi.connectEnvironment(serverAccess, gateway.envId));
    const endpoint = HangarApi.t3Endpoint(response);
    if (endpoint === undefined || endpoint.token === undefined) {
      return yield* new HangarNoT3EndpointError({ envId: gateway.envId });
    }
    if (new URL(endpoint.url).pathname !== "/") {
      return yield* new HangarNoT3EndpointError({ envId: gateway.envId, routedByPath: true });
    }
    const now = yield* Clock.currentTimeMillis;
    const expiresAt = endpoint.expiresAt ? Date.parse(endpoint.expiresAt) : Number.NaN;
    // Hangar's tokens last 15 minutes; assume the shortest sensible lifetime if it says nothing.
    const expiresAtEpochMs = Number.isFinite(expiresAt)
      ? expiresAt
      : now + Duration.toMillis(Duration.minutes(5));
    tokens.set(endpoint.url, endpoint.token, expiresAtEpochMs);
    return { url: endpoint.url, expiresAtEpochMs };
  });

  // Renewal replaces the token the transports read; open sockets were admitted at upgrade and stay.
  const renewLoop = Effect.fn("Hangar.renewGatewayToken")(
    function* (gateway: ConnectionGateway, firstExpiry: number) {
      let expiresAtEpochMs = firstExpiry;
      while (true) {
        const now = yield* Clock.currentTimeMillis;
        const wait = Math.max(0, expiresAtEpochMs - now - Duration.toMillis(RENEW_BEFORE));
        yield* Effect.sleep(Duration.millis(wait));
        expiresAtEpochMs = (yield* connectEndpoint(gateway)).expiresAtEpochMs;
      }
    },
    (effect, gateway) =>
      effect.pipe(
        Effect.catch((error) =>
          Effect.logWarning("Hangar gateway token renewal stopped; the next connect renews it.", {
            envId: gateway.envId,
            error: error._tag,
          }),
        ),
      ),
  );

  const authorizeGateway = Effect.fn("Hangar.authorizeGateway")(function* (
    gateway: ConnectionGateway,
  ) {
    const key = `${gateway.serverId}\u0000${gateway.envId}`;
    const now = yield* Clock.currentTimeMillis;
    const running = yield* FiberMap.has(renewals, key);
    const endpoint = yield* connectEndpoint(gateway);
    if (!running || endpoint.expiresAtEpochMs < now) {
      yield* FiberMap.run(renewals, key, renewLoop(gateway, endpoint.expiresAtEpochMs));
    }
    // The registry renews from inside `fetch` when the gateway rejects a token, such as after the
    // device slept past its expiry; the Promise is that adapter's boundary.
    const run = Effect.runPromiseWith(yield* Effect.context<never>());
    tokens.setRenewer(endpoint.url, () =>
      run(
        connectEndpoint(gateway).pipe(
          Effect.as(true),
          Effect.orElseSucceed(() => false),
        ),
      ),
    );
    return gatewayHttpBaseUrl(endpoint.url);
  });

  const settledHub = yield* PubSub.unbounded<ConnectionGateway>();
  const watchers = yield* FiberMap.make<string>();

  const lookUp = (gateway: ConnectionGateway) =>
    access(gateway.serverId).pipe(
      Effect.flatMap((serverAccess) =>
        withHttp(HangarApi.getEnvironment(serverAccess, gateway.envId)),
      ),
      Effect.map((environment): HangarEnvironment | undefined => environment),
      Effect.catchIf(
        (error) => HangarApi.isHangarRequestError(error) && error.status === 404,
        () => Effect.undefined,
      ),
    );

  const report = (key: string, environment: HangarEnvironment | undefined) =>
    setStatus(key, hangarEnvironmentStatus(environment));

  /** Follows the environment while it is starting or recovering and reports each change. */
  const follow = Effect.fn("Hangar.follow")(function* (gateway: ConnectionGateway) {
    const key = hangarEnvironmentKey(gateway.serverId, gateway.envId);
    const serverAccess = yield* access(gateway.serverId);
    const settled = yield* HangarApi.environmentEvents(serverAccess, gateway.envId).pipe(
      Stream.provideService(HttpClient.HttpClient, http),
      Stream.tap((environment) => report(key, environment)),
      Stream.filter(
        (environment) =>
          environment.recovery === undefined && !isHangarTransitionalState(environment.state),
      ),
      Stream.runHead,
    );
    const environment = Option.getOrUndefined(settled);
    if (environment === undefined) yield* report(key, undefined);
    return environment;
  });

  // Watches an environment someone else is starting, or Hangar is recovering, until it settles.
  // A broken event stream settles too after a pause, so the next attempt asks Hangar afresh.
  const watch = (gateway: ConnectionGateway) =>
    FiberMap.run(
      watchers,
      hangarEnvironmentKey(gateway.serverId, gateway.envId),
      follow(gateway).pipe(
        Effect.catch(() => Effect.sleep(Duration.seconds(5))),
        Effect.andThen(PubSub.publish(settledHub, gateway)),
      ),
      { onlyIfMissing: true },
    );

  const authorizeConnection = Effect.fn("Hangar.authorizeConnection")(function* (
    gateway: ConnectionGateway,
  ) {
    const key = hangarEnvironmentKey(gateway.serverId, gateway.envId);
    const blockedBy = (status: HangarEnvironmentStatus) =>
      new ConnectionBlockedError({
        reason: "configuration",
        stateSentence: true,
        ...hangarStatusText(status),
      });
    const current = (yield* SubscriptionRef.get(statuses)).get(key);
    if ((yield* Ref.get(waking)).has(key) && current !== undefined) {
      return yield* blockedBy(current);
    }
    // Asks Hangar why the environment cannot serve; succeeds when it can after all.
    const explain = Effect.fn("Hangar.explainUnavailable")(function* () {
      const environment = yield* lookUp(gateway).pipe(Effect.mapError(toConnectionError));
      const status = hangarEnvironmentStatus(environment);
      yield* setStatus(key, status);
      if (status === undefined) return;
      // Hangar moves these on its own; the watch reconnects when it settles.
      if (status._tag === "waking" || status._tag === "recovering") yield* watch(gateway);
      return yield* blockedBy(status);
    });
    const httpBaseUrl = yield* authorizeGateway(gateway).pipe(
      Effect.catch((error) =>
        // `:connect` answers a conflict while the environment is not ready, and not found once
        // it is deleted.
        error._tag === "HangarRequestError" && (error.status === 409 || error.status === 404)
          ? explain().pipe(Effect.andThen(Effect.fail(toConnectionError(error))))
          : Effect.fail(toConnectionError(error)),
      ),
    );
    if (tokens.takeUpstreamUnavailable(httpBaseUrl)) yield* explain();
    yield* setStatus(key, undefined);
  });

  const wake = Effect.fn("Hangar.wake")(function* (
    gateway: ConnectionGateway,
    options?: { readonly explicit?: boolean },
  ) {
    const key = hangarEnvironmentKey(gateway.serverId, gateway.envId);
    yield* Ref.update(waking, (current) => new Set(current).add(key));
    yield* Effect.gen(function* () {
      const serverAccess = yield* access(gateway.serverId);
      let environment = yield* lookUp(gateway);
      const status = hangarEnvironmentStatus(environment);
      if (status?._tag === "deleted") {
        yield* setStatus(key, status);
        return yield* new HangarEnvironmentFailedError({ envId: gateway.envId, state: "deleted" });
      }
      // Never start what Hangar is recovering or someone is already starting.
      const starts =
        status?._tag === "stopped" || (status?._tag === "failed" && options?.explicit === true);
      if (starts) {
        yield* setStatus(key, { _tag: "waking", state: "pending" });
        environment = yield* withHttp(HangarApi.startEnvironment(serverAccess, gateway.envId));
        yield* report(key, environment);
      }
      if (
        environment !== undefined &&
        (environment.recovery !== undefined || isHangarTransitionalState(environment.state))
      ) {
        yield* FiberMap.remove(watchers, key);
        environment = yield* follow(gateway);
      }
      const settled = hangarEnvironmentStatus(environment);
      if (settled !== undefined) {
        return yield* new HangarEnvironmentFailedError({
          envId: gateway.envId,
          state: environment?.state ?? "deleted",
          ...(settled._tag === "failed" ? { providerMessage: settled.detail } : {}),
        });
      }
      // A restarted environment has a new upstream, so tokens from before point nowhere.
      yield* authorizeGateway(gateway);
      yield* setStatus(key, undefined);
    }).pipe(
      Effect.tapError((error) => {
        if (error._tag === "HangarEnvironmentFailedError") return Effect.void;
        const failure = toConnectionError(error);
        return setStatus(key, {
          _tag: "failed",
          detail: failure.detail,
          ...(failure.i18nMessage ? { i18nMessage: failure.i18nMessage } : {}),
        });
      }),
      Effect.ensuring(
        Ref.update(waking, (current) => {
          const next = new Set(current);
          next.delete(key);
          return next;
        }).pipe(Effect.andThen(PubSub.publish(settledHub, gateway))),
      ),
    );
  });

  const createEnvironment = withAccess((serverAccess, input: CreateHangarEnvironmentInput) =>
    HangarApi.createEnvironment(serverAccess, {
      ...(input.template ? { template: input.template } : {}),
      ...(input.repo ? { repo: input.repo } : {}),
      ...(input.useRepoConfig === undefined ? {} : { useRepoConfig: input.useRepoConfig }),
      runtimes: [HANGAR_T3_RUNTIME],
      labels: { harness: "t3code", ...hangarProjectLabels(input) },
    } satisfies HangarCreateEnvironmentRequest),
  );

  const provisionEnvironment = Effect.fn("Hangar.provisionEnvironment")(function* (
    serverId: string,
    input: CreateHangarEnvironmentInput,
  ) {
    const server = (yield* SubscriptionRef.get(servers)).find((entry) => entry.id === serverId);
    const labels = hangarProjectLabels(input);
    if (server?.environmentScope === "project" && Object.keys(labels).length > 0) {
      const existing = pickProjectEnvironment(
        yield* withAccess(HangarApi.listEnvironments)(serverId, { labels }),
      );
      if (existing) {
        const environment =
          existing.state === "stopped"
            ? yield* withAccess(HangarApi.startEnvironment)(serverId, existing.envId)
            : existing;
        return { environment, reused: true } satisfies HangarProvisionedEnvironment;
      }
    }
    const environment = yield* createEnvironment(serverId, input);
    return { environment, reused: false } satisfies HangarProvisionedEnvironment;
  });

  const zones = yield* SubscriptionRef.make<ReadonlyMap<string, ReadonlyArray<HangarZone>>>(
    new Map(),
  );
  const setZones = (key: string, list: ReadonlyArray<HangarZone>) =>
    SubscriptionRef.update(zones, (current) => new Map(current).set(key, list));

  // A broken stream reconnects after a pause; the broker sends the current zones first on each.
  const RECONNECT = Schedule.spaced(Duration.seconds(5));

  const followZones = (serverId: string, envId: string) =>
    Stream.unwrap(
      access(serverId).pipe(
        Effect.map((serverAccess) =>
          HangarApi.environmentUpdates(serverAccess, envId).pipe(
            Stream.provideService(HttpClient.HttpClient, http),
            Stream.filter((update) => update._tag === "zones"),
            Stream.map((update) => update.zones),
          ),
        ),
      ),
    ).pipe(
      Stream.tap((list) => setZones(hangarEnvironmentKey(serverId, envId), list)),
      Stream.retry(RECONNECT),
    );

  const zoneApprovals = (serverId: string) =>
    Stream.unwrap(
      access(serverId).pipe(
        Effect.map((serverAccess) =>
          HangarApi.zoneRequestEvents(serverAccess).pipe(
            Stream.provideService(HttpClient.HttpClient, http),
          ),
        ),
      ),
    ).pipe(Stream.retry(RECONNECT));

  /** A zone action's answer replaces that zone in the map at once, before the stream says so. */
  const updatedZone = (serverId: string, envId: string) => (zone: HangarZone) =>
    SubscriptionRef.update(zones, (current) => {
      const key = hangarEnvironmentKey(serverId, envId);
      const list = current.get(key);
      if (list === undefined) return current;
      return new Map(current).set(
        key,
        list.map((entry) => (entry.zoneId === zone.zoneId ? zone : entry)),
      );
    }).pipe(Effect.as(zone));

  const zoneAction =
    <Args extends ReadonlyArray<unknown>>(
      run: (
        serverAccess: HangarApi.HangarServerAccess,
        envId: string,
        zoneId: string,
        ...args: Args
      ) => Effect.Effect<HangarZone, HangarApi.HangarRequestError, HttpClient.HttpClient>,
    ) =>
    (serverId: string, envId: string, zoneId: string, ...args: Args) =>
      withAccess((serverAccess: HangarApi.HangarServerAccess) =>
        run(serverAccess, envId, zoneId, ...args),
      )(serverId).pipe(Effect.flatMap(updatedZone(serverId, envId)));

  return Hangar.of({
    servers,
    discoverServer,
    addServer,
    removeServer,
    setEnvironmentScope,
    rememberTemplate,
    listTemplates: withAccess(HangarApi.listTemplates),
    listEnvironments: withAccess(HangarApi.listEnvironments),
    createEnvironment,
    provisionEnvironment,
    startEnvironment: withAccess(HangarApi.startEnvironment),
    stopEnvironment: withAccess(HangarApi.stopEnvironment),
    deleteEnvironment: Effect.fn("Hangar.deleteEnvironment")(function* (serverId, envId) {
      yield* withAccess(HangarApi.deleteEnvironment)(serverId, envId);
    }),
    environmentEvents: (serverId, envId) =>
      Stream.unwrap(
        access(serverId).pipe(
          Effect.map((serverAccess) =>
            HangarApi.environmentEvents(serverAccess, envId).pipe(
              Stream.provideService(HttpClient.HttpClient, http),
            ),
          ),
        ),
      ),
    authorizeGateway,
    authorizeConnection,
    statuses,
    wake,
    settled: Stream.fromPubSub(settledHub),
    interruptionReason,
    forgotten: yield* SubscriptionRef.make<ReadonlyMap<string, HangarForgottenEnvironment>>(
      new Map(),
    ),
    zones,
    followZones,
    zoneApps: withAccess(HangarApi.zoneApps),
    releaseZone: zoneAction(HangarApi.releaseZone),
    keepZone: zoneAction(HangarApi.keepZone),
    extendZone: zoneAction(HangarApi.extendZone),
    zoneApprovals,
    decideZoneRequest: Effect.fn("Hangar.decideZoneRequest")(
      function* (serverId, requestId, input) {
        yield* withAccess(HangarApi.decideZoneRequest)(serverId, requestId, input);
      },
    ),
  });
});

export const layer = Layer.effect(Hangar, make);

/** What a connection shows when the gateway could not be authorized. */
const toConnectionError = (error: HangarError): ConnectionAttemptError => {
  if (error._tag === "HangarServerNotFoundError") {
    return new ConnectionBlockedError({
      reason: "configuration",
      ...translatableDetail(
        msg("Add the Hangar server again in Settings to reconnect this environment."),
      ),
    });
  }
  if (error._tag === "HangarEnvironmentFailedError") {
    return new ConnectionTransientError({
      reason: "remote-unavailable",
      stateSentence: true,
      detail: error.message,
    });
  }
  if (error._tag === "HangarNoT3EndpointError") {
    return new ConnectionBlockedError({
      reason: "configuration",
      ...translatableDetail(
        error.routedByPath
          ? msg(
              "This Hangar gateway routes environments by path. T3 Code needs host routing: ask your Hangar operator to set gatewayHostSuffix.",
            )
          : msg("This Hangar environment does not run T3 Code."),
      ),
    });
  }
  if (error.status === 401 || error.status === 403) {
    return new ConnectionBlockedError({
      reason: "authentication",
      ...translatableDetail(
        msg("Hangar refused this device's token. Sign in to the Hangar server again in Settings."),
      ),
    });
  }
  return new ConnectionTransientError({
    reason: "remote-unavailable",
    // Hangar's own text, for example that the environment is stopped.
    detail: error.message,
  });
};

const TTL = /^(\d+)([smhd])$/;

/** Whole days in a Hangar duration (`7d`, `48h`), or undefined for anything shorter or uneven. */
const hangarDurationDays = (duration: string | undefined): number | undefined => {
  const match = duration === undefined ? null : TTL.exec(duration);
  if (match === null) return undefined;
  const amount = Number(match[1]);
  if (match[2] === "d") return amount;
  return match[2] === "h" && amount > 0 && amount % 24 === 0 ? amount / 24 : undefined;
};

const hangarDeletedText = (ttl: string | undefined): string => {
  const days = hangarDurationDays(ttl);
  return days === undefined
    ? msg("This cloud environment was deleted.")
    : msg(
        "{count, plural, one {This cloud environment was deleted after {count} day without use.} other {This cloud environment was deleted after {count} days without use.}}",
        { count: days },
      );
};

/** Connections through Hangar's gateway get their token from the saved Hangar server. */
export const layerGatewayAuthorization = Layer.effect(
  ConnectionGatewayAuthorization,
  Effect.map(Hangar, (hangar) =>
    ConnectionGatewayAuthorization.of({ authorize: hangar.authorizeConnection }),
  ),
);

/**
 * When Hangar settles an environment T3 Code followed, its connection tries once more: the
 * supervisor stays the only retry owner, and the attempt reads Hangar's state afresh.
 */
export const layerReconnectWhenSettled = Layer.effectDiscard(
  Effect.gen(function* () {
    const hangar = yield* Hangar;
    const registry = yield* EnvironmentRegistry.EnvironmentRegistry;
    yield* hangar.settled.pipe(
      Stream.runForEach((gateway) =>
        SubscriptionRef.get(registry.entries).pipe(
          Effect.flatMap((entries) =>
            Effect.forEach(
              [...entries.values()].filter((entry) => {
                const profile = Option.getOrUndefined(entry.profile);
                return (
                  profile?._tag === "BearerConnectionProfile" &&
                  profile.gateway?.serverId === gateway.serverId &&
                  profile.gateway.envId === gateway.envId
                );
              }),
              (entry) => registry.retryNow(entry.target.environmentId),
              { discard: true },
            ),
          ),
        ),
      ),
      Effect.forkScoped,
    );
  }),
);

/**
 * A Hangar environment that was deleted (by its owner, its TTL or the provider losing it) is gone with
 * its disk; recreating it makes a new one. Its saved environment goes too, rather than lingering as
 * a card that can never connect. Only Hangar saying so counts: a 404 or a `deleted` state.
 */
export const layerForgetDeleted = Layer.effectDiscard(
  Effect.gen(function* () {
    const hangar = yield* Hangar;
    const registry = yield* EnvironmentRegistry.EnvironmentRegistry;
    yield* SubscriptionRef.changes(hangar.statuses).pipe(
      Stream.runForEach((statuses) =>
        SubscriptionRef.get(registry.entries).pipe(
          Effect.flatMap((entries) =>
            Effect.forEach(
              [...entries.values()].filter((entry) => {
                const gateway = gatewayOf(entry);
                return (
                  gateway !== undefined &&
                  statuses.get(hangarEnvironmentKey(gateway.serverId, gateway.envId))?._tag ===
                    "deleted"
                );
              }),
              (entry) =>
                rememberForgotten(hangar.forgotten, entry).pipe(
                  Effect.andThen(registry.remove(entry.target.environmentId)),
                  Effect.tapError((error) =>
                    Effect.logWarning("Could not forget a deleted Hangar environment.", {
                      environmentId: entry.target.environmentId,
                      error: error._tag,
                    }),
                  ),
                  Effect.ignore,
                ),
              { discard: true },
            ),
          ),
        ),
      ),
      Effect.forkScoped,
    );
  }),
);

const gatewayOf = connectionCatalogGateway;

const rememberForgotten = (
  forgotten: SubscriptionRef.SubscriptionRef<ReadonlyMap<string, HangarForgottenEnvironment>>,
  entry: ConnectionCatalogEntry,
) =>
  Clock.currentTimeMillis.pipe(
    Effect.flatMap((deletedAtMs) =>
      SubscriptionRef.update(forgotten, (current) => {
        const template = gatewayOf(entry)?.template;
        return new Map(current).set(entry.target.environmentId, {
          deletedAtMs,
          ...(template === undefined ? {} : { template }),
        });
      }),
    ),
  );

/** Follows the environment's events until it is ready; fails when it fails, stops or is deleted. */
export const waitUntilReady = Effect.fn("Hangar.waitUntilReady")(function* (
  serverId: string,
  envId: string,
) {
  const hangar = yield* Hangar;
  const settled = yield* hangar.environmentEvents(serverId, envId).pipe(
    Stream.filter((environment) => !isHangarTransitionalState(environment.state)),
    Stream.runHead,
  );
  const environment = Option.getOrUndefined(settled);
  if (environment?.state !== "ready") {
    return yield* new HangarEnvironmentFailedError({
      envId,
      state: environment?.state ?? "deleted",
      ...(environment?.message ? { providerMessage: environment.message } : {}),
    });
  }
  return environment;
});

/**
 * Adds a Hangar environment to T3 Code: authorizes its gateway route, signs in through the
 * environment's Hangar route (which trusts the gateway's assertion) and pairs as a new client.
 */
export const connectEnvironment = Effect.fn("Hangar.connectEnvironment")(function* (
  gateway: ConnectionGateway,
) {
  const hangar = yield* Hangar;
  const onboarding = yield* ConnectionOnboarding.ConnectionOnboarding;
  const httpBaseUrl = yield* hangar
    .authorizeGateway(gateway)
    .pipe(Effect.mapError(toConnectionError));
  const client = yield* makeEnvironmentHttpApiGroupClient(httpBaseUrl, "auth");
  const pairing = yield* executeEnvironmentHttpRequest(
    environmentEndpointUrl(httpBaseUrl, "/api/auth/hangar"),
    10_000,
    client.hangarSignIn(),
  ).pipe(Effect.mapError(mapRemoteEnvironmentError));
  return yield* onboarding.registerPairing({
    host: httpBaseUrl,
    pairingCode: pairing.credential,
    gateway,
  });
});

/**
 * Adds the current gateway token to requests for a gateway origin. It wraps the `fetch` that
 * `FetchHttpClient` reads from each request's fiber, the one place that sees the final URL
 * (HttpApi clients prepend their base URL after any `mapRequest`).
 */
export const withGatewayTokens =
  (tokens: HangarGatewayTokens, fetchFn: typeof globalThis.fetch) =>
  (client: HttpClient.HttpClient): HttpClient.HttpClient => {
    const gatewayFetch = tokens.fetch(fetchFn);
    return client.pipe(
      HttpClient.transformResponse(Effect.provideService(FetchHttpClient.Fetch, gatewayFetch)),
    );
  };
