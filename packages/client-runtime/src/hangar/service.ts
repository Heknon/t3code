import { msg } from "gt-i18n";
import * as HangarApi from "@t3tools/hangar/client";
import type { HangarGatewayTokens } from "@t3tools/hangar/gateway";
import {
  HANGAR_T3_RUNTIME,
  isHangarTransitionalState,
  type HangarCreateEnvironmentRequest,
  type HangarEnvironment,
  type HangarTemplate,
} from "@t3tools/hangar/protocol";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as FiberMap from "effect/FiberMap";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import * as SubscriptionRef from "effect/SubscriptionRef";
import * as HttpClient from "effect/http/HttpClient";
import * as FetchHttpClient from "effect/http/FetchHttpClient";

import { translatableDetail } from "../errors/translatable.ts";
import { BearerConnectionCredential, type ConnectionGateway } from "../connection/catalog.ts";
import * as ConnectionCredentialStore from "../connection/credentialStore.ts";
import { mapRemoteEnvironmentError } from "../connection/errors.ts";
import { ConnectionGatewayAuthorization } from "../connection/gateway.ts";
import {
  ConnectionBlockedError,
  ConnectionTransientError,
  type ConnectionAttemptError,
} from "../connection/model.ts";
import * as ConnectionOnboarding from "../connection/onboarding.ts";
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
  { envId: Schema.String },
) {
  override get message(): string {
    return "This Hangar environment does not run T3 Code. Create it with the t3-server runtime.";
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

export interface AddHangarServerInput {
  readonly url: string;
  readonly token: string;
}

export interface CreateHangarEnvironmentInput {
  readonly template?: string;
  readonly repo?: { readonly url: string; readonly ref?: string };
  readonly useRepoConfig?: boolean;
}

export class Hangar extends Context.Service<
  Hangar,
  {
    readonly servers: SubscriptionRef.SubscriptionRef<ReadonlyArray<HangarServerRecord>>;
    readonly addServer: (
      input: AddHangarServerInput,
    ) => Effect.Effect<HangarServerRecord, HangarError>;
    readonly removeServer: (serverId: string) => Effect.Effect<void>;
    readonly listTemplates: (
      serverId: string,
    ) => Effect.Effect<ReadonlyArray<HangarTemplate>, HangarError>;
    readonly listEnvironments: (
      serverId: string,
    ) => Effect.Effect<ReadonlyArray<HangarEnvironment>, HangarError>;
    readonly createEnvironment: (
      serverId: string,
      input: CreateHangarEnvironmentInput,
    ) => Effect.Effect<HangarEnvironment, HangarError>;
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
  }
>()("@t3tools/client-runtime/hangar/service/Hangar") {}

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

  const addServer = Effect.fn("Hangar.addServer")(function* (input: AddHangarServerInput) {
    const wellKnown = yield* withHttp(HangarApi.discover(input.url.trim()));
    const serverAccess = { apiBase: wellKnown.apiBase, token: input.token.trim() };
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
    return gatewayHttpBaseUrl(endpoint.url);
  });

  const createEnvironment = withAccess((serverAccess, input: CreateHangarEnvironmentInput) =>
    HangarApi.createEnvironment(serverAccess, {
      ...(input.template ? { template: input.template } : {}),
      ...(input.repo ? { repo: input.repo } : {}),
      ...(input.useRepoConfig === undefined ? {} : { useRepoConfig: input.useRepoConfig }),
      runtimes: [HANGAR_T3_RUNTIME],
      labels: { harness: "t3code" },
    } satisfies HangarCreateEnvironmentRequest),
  );

  return Hangar.of({
    servers,
    addServer,
    removeServer,
    listTemplates: withAccess(HangarApi.listTemplates),
    listEnvironments: withAccess(HangarApi.listEnvironments),
    createEnvironment,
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
    return new ConnectionTransientError({ reason: "remote-unavailable", detail: error.message });
  }
  if (error._tag === "HangarNoT3EndpointError") {
    return new ConnectionBlockedError({
      reason: "configuration",
      ...translatableDetail(msg("This Hangar environment does not run T3 Code.")),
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

/** Connections through Hangar's gateway get their token from the saved Hangar server. */
export const layerGatewayAuthorization = Layer.effect(
  ConnectionGatewayAuthorization,
  Effect.map(Hangar, (hangar) =>
    ConnectionGatewayAuthorization.of({
      authorize: Effect.fn("Hangar.authorizeConnectionGateway")(function* (gateway) {
        yield* hangar.authorizeGateway(gateway).pipe(Effect.mapError(toConnectionError));
      }),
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
