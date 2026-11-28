import { EnvironmentId } from "@t3tools/contracts";
import type {
  HangarProblem,
  HangarZone,
  HangarZoneApp,
  HangarZoneApprovals,
} from "@t3tools/hangar/protocol";
import * as Effect from "effect/Effect";
import * as Schedule from "effect/Schedule";
import * as Stream from "effect/Stream";
import * as SubscriptionRef from "effect/SubscriptionRef";
import type * as HttpClient from "effect/http/HttpClient";
import { AsyncResult, Atom } from "effect/reactivity";

import * as ConnectionOnboarding from "../connection/onboarding.ts";
import * as EnvironmentRegistry from "../connection/registry.ts";
import type { ConnectionGateway } from "../connection/catalog.ts";
import * as Option from "effect/Option";
import { createAtomCommandScheduler, createRuntimeCommand } from "../state/runtime.ts";
import {
  type AddHangarServerInput,
  connectEnvironment,
  type CreateHangarEnvironmentInput,
  type HangarInterruptedRun,
  waitUntilReady,
  Hangar,
  hangarEnvironmentKey,
  type HangarEnvironmentScope,
  type HangarEnvironmentStatus,
  type HangarForgottenEnvironment,
  type HangarServerRecord,
} from "./service.ts";

// Environments change on the broker, not here; a mounted list refreshes on this beat.
const LIST_REFRESH = Schedule.spaced("5 seconds");

const environmentKey = hangarEnvironmentKey;

/** The Hangar environment behind a saved connection, if it goes through Hangar's gateway. */
const connectionGateway = Effect.fn("Hangar.connectionGateway")(function* (
  environmentId: EnvironmentId,
) {
  const registry = yield* EnvironmentRegistry.EnvironmentRegistry;
  const entry = (yield* SubscriptionRef.get(registry.entries)).get(environmentId);
  const profile = entry === undefined ? undefined : Option.getOrUndefined(entry.profile);
  return profile?._tag === "BearerConnectionProfile" ? profile.gateway : undefined;
});

/** The saved connection that goes through this Hangar environment's gateway, if one does. */
const gatewayConnection = Effect.fn("Hangar.gatewayConnection")(function* (
  gateway: ConnectionGateway,
) {
  const registry = yield* EnvironmentRegistry.EnvironmentRegistry;
  for (const entry of (yield* SubscriptionRef.get(registry.entries)).values()) {
    const profile = Option.getOrUndefined(entry.profile);
    if (
      profile?._tag === "BearerConnectionProfile" &&
      profile.gateway?.serverId === gateway.serverId &&
      profile.gateway.envId === gateway.envId
    ) {
      return entry.target.environmentId;
    }
  }
  return undefined;
});

/** Wakes a connection's environment and waits for the connection's next settled attempt. */
const wakeConnection = Effect.fn("Hangar.wakeConnection")(function* (
  environmentId: EnvironmentId,
  gateway: ConnectionGateway,
  explicit: boolean,
) {
  const hangar = yield* Hangar;
  const registry = yield* EnvironmentRegistry.EnvironmentRegistry;
  yield* hangar.wake(gateway, { explicit });
  // The settled environment also reconnects on its own; retrying here as well gives this
  // command a fresh attempt to wait for, whatever the other one already did.
  const before = (yield* registry.state(environmentId)).lastFailure;
  yield* registry.retryNow(environmentId);
  const settled = yield* registry.stateChanges(environmentId).pipe(
    Stream.filter(
      (state) =>
        state.phase === "connected" || (state.phase === "blocked" && state.lastFailure !== before),
    ),
    Stream.runHead,
  );
  const failure = Option.getOrUndefined(settled)?.lastFailure;
  if (failure) return yield* failure;
});

export function createHangarAtoms<R, E>(
  runtime: Atom.AtomRuntime<
    | Hangar
    | ConnectionOnboarding.ConnectionOnboarding
    | EnvironmentRegistry.EnvironmentRegistry
    | HttpClient.HttpClient
    | R,
    E
  >,
) {
  const scheduler = createAtomCommandScheduler();

  const serversAtom = runtime.atom(
    Stream.unwrap(Effect.map(Hangar, (hangar) => SubscriptionRef.changes(hangar.servers))),
    { initialValue: [] as ReadonlyArray<HangarServerRecord> },
  );
  const serversValueAtom = Atom.make((get) =>
    AsyncResult.getOrElse(get(serversAtom), () => [] as ReadonlyArray<HangarServerRecord>),
  ).pipe(Atom.withLabel("hangar-servers"));

  /** The server's environments while something shows them, refreshed every few seconds. */
  const environmentsAtom = Atom.family((serverId: string) =>
    runtime.atom(
      Stream.fromEffectSchedule(
        Effect.flatMap(Hangar, (hangar) => hangar.listEnvironments(serverId)),
        LIST_REFRESH,
      ),
    ),
  );

  const templatesAtom = Atom.family((serverId: string) =>
    runtime.atom(Effect.flatMap(Hangar, (hangar) => hangar.listTemplates(serverId))),
  );

  /** One environment as Hangar reports each change, for creation progress and the details panel. */
  const environmentAtom = Atom.family((key: string) => {
    const [serverId = "", envId = ""] = key.split("\u0000");
    return runtime.atom(
      Stream.unwrap(Effect.map(Hangar, (hangar) => hangar.environmentEvents(serverId, envId))),
    );
  });

  /** What the server at a URL offers for signing in. */
  const discoverServer = createRuntimeCommand(runtime, {
    label: "hangar:discover-server",
    concurrency: { mode: "latest", key: () => "discover" },
    execute: (url: string) => Effect.flatMap(Hangar, (hangar) => hangar.discoverServer(url)),
  });
  const addServer = createRuntimeCommand(runtime, {
    label: "hangar:add-server",
    scheduler,
    execute: (input: AddHangarServerInput) =>
      Effect.flatMap(Hangar, (hangar) => hangar.addServer(input)),
  });
  const removeServer = createRuntimeCommand(runtime, {
    label: "hangar:remove-server",
    scheduler,
    execute: (serverId: string) =>
      Effect.flatMap(Hangar, (hangar) => hangar.removeServer(serverId)),
  });

  type Lifecycle = { readonly serverId: string; readonly envId: string };
  /** An environment to add to T3 Code, with the template the person knows it by. */
  type Connectable = Lifecycle & { readonly template?: string };
  const gatewayFor = (input: Connectable): ConnectionGateway => ({
    kind: "hangar",
    serverId: input.serverId,
    envId: input.envId,
    ...(input.template === undefined ? {} : { template: input.template }),
  });
  /**
   * The person's Start. An environment added to T3 Code wakes through its connection, which
   * reconnects once it is up; any other only starts.
   */
  const startEnvironment = createRuntimeCommand(runtime, {
    label: "hangar:start-environment",
    concurrency: {
      mode: "singleFlight",
      key: (input: Lifecycle) => environmentKey(input.serverId, input.envId),
    },
    execute: Effect.fn("Hangar.startFromList")(function* (input: Lifecycle) {
      const gateway: ConnectionGateway = {
        kind: "hangar",
        serverId: input.serverId,
        envId: input.envId,
      };
      const environmentId = yield* gatewayConnection(gateway);
      if (environmentId !== undefined) return yield* wakeConnection(environmentId, gateway, true);
      const hangar = yield* Hangar;
      yield* hangar.startEnvironment(input.serverId, input.envId);
    }),
  });
  /**
   * Environments the person stopped from a thread this session, by T3 environment id. Opening
   * the thread does not wake them again; Start or a sent message does.
   */
  const stoppedOnPurposeAtom = Atom.make<Readonly<Record<string, true>>>({}).pipe(
    Atom.keepAlive,
    Atom.withLabel("hangar-stopped-on-purpose"),
  );
  const stopEnvironment = createRuntimeCommand(runtime, {
    label: "hangar:stop-environment",
    execute: (input: Lifecycle) =>
      Effect.flatMap(Hangar, (hangar) => hangar.stopEnvironment(input.serverId, input.envId)),
  });
  const deleteEnvironment = createRuntimeCommand(runtime, {
    label: "hangar:delete-environment",
    execute: (input: Lifecycle) =>
      Effect.flatMap(Hangar, (hangar) => hangar.deleteEnvironment(input.serverId, input.envId)),
  });
  /** Creates an environment, or shares the project's one when the server says so. */
  const provisionEnvironment = createRuntimeCommand(runtime, {
    label: "hangar:provision-environment",
    execute: (input: { readonly serverId: string } & CreateHangarEnvironmentInput) =>
      Effect.flatMap(Hangar, (hangar) => hangar.provisionEnvironment(input.serverId, input)),
  });
  /** Remembers the template a cloud thread started from, so the next one offers it first. */
  const rememberTemplate = createRuntimeCommand(runtime, {
    label: "hangar:remember-template",
    scheduler,
    execute: (input: { readonly serverId: string; readonly template: string }) =>
      Effect.flatMap(Hangar, (hangar) => hangar.rememberTemplate(input.serverId, input.template)),
  });
  const setEnvironmentScope = createRuntimeCommand(runtime, {
    label: "hangar:set-environment-scope",
    scheduler,
    execute: (input: { readonly serverId: string; readonly scope: HangarEnvironmentScope }) =>
      Effect.flatMap(Hangar, (hangar) => hangar.setEnvironmentScope(input.serverId, input.scope)),
  });
  /** Adds the environment to T3 Code; resolves to its T3 environment id. */
  const connect = createRuntimeCommand(runtime, {
    label: "hangar:connect-environment",
    concurrency: {
      mode: "singleFlight",
      key: (input: Connectable) => environmentKey(input.serverId, input.envId),
    },
    execute: (input: Connectable) => connectEnvironment(gatewayFor(input)),
  });

  /** Waits for a new environment to be ready, then adds it to T3 Code. */
  const connectWhenReady = createRuntimeCommand(runtime, {
    label: "hangar:connect-when-ready",
    concurrency: {
      mode: "singleFlight",
      key: (input: Connectable) => environmentKey(input.serverId, input.envId),
    },
    execute: Effect.fn("Hangar.connectWhenReady")(function* (input: Connectable) {
      const gateway = gatewayFor(input);
      // A project's shared environment may already be in T3 Code; waking it reconnects it.
      const existing = yield* gatewayConnection(gateway);
      if (existing !== undefined) {
        yield* wakeConnection(existing, gateway, false);
        return existing;
      }
      yield* waitUntilReady(input.serverId, input.envId).pipe(
        Effect.catchTags({
          HangarEnvironmentFailedError: (error) =>
            error.state === "stopped"
              ? Effect.flatMap(Hangar, (hangar) =>
                  hangar.startEnvironment(input.serverId, input.envId),
                ).pipe(Effect.andThen(waitUntilReady(input.serverId, input.envId)))
              : Effect.fail(error),
        }),
      );
      return yield* connectEnvironment(gateway);
    }),
  });

  const statusesAtom = runtime.atom(
    Stream.unwrap(Effect.map(Hangar, (hangar) => SubscriptionRef.changes(hangar.statuses))),
    { initialValue: new Map() as ReadonlyMap<string, HangarEnvironmentStatus> },
  );
  /** Why the Hangar environment behind a connection is not up, or undefined. */
  const statusAtom = Atom.family((gatewayKey: string) =>
    Atom.make((get) =>
      AsyncResult.getOrElse(
        get(statusesAtom),
        () => new Map() as ReadonlyMap<string, HangarEnvironmentStatus>,
      ).get(gatewayKey),
    ),
  );

  /**
   * Wakes the environment behind a connection because the person wants it (opened a thread on
   * it, pressed Start, sent a message) and resolves once the connection is up again. `explicit`
   * also restarts an environment Hangar gave up on.
   */
  const wake = createRuntimeCommand(runtime, {
    label: "hangar:wake-environment",
    scheduler,
    concurrency: {
      mode: "singleFlight",
      key: (input: { readonly environmentId: EnvironmentId; readonly explicit?: boolean }) =>
        input.environmentId,
    },
    execute: Effect.fn("Hangar.wakeEnvironment")(function* (input: {
      readonly environmentId: EnvironmentId;
      readonly explicit?: boolean;
    }) {
      const gateway = yield* connectionGateway(input.environmentId);
      if (gateway === undefined) return;
      yield* wakeConnection(input.environmentId, gateway, input.explicit === true);
    }),
  });

  /**
   * Why Hangar's environment cut a turn short, for a run that ended interrupted without anyone
   * stopping it. Keyed by environment id, run id and the run's start and end times.
   */
  const interruptionReasonAtom = Atom.family((key: string) => {
    const [environmentId = "", runId = "", startedAtMs = "0", completedAtMs = "0"] =
      key.split("\u0000");
    const run: HangarInterruptedRun = {
      runId,
      startedAtMs: Number(startedAtMs),
      completedAtMs: Number(completedAtMs),
    };
    return runtime.atom(
      Effect.gen(function* () {
        const gateway = yield* connectionGateway(EnvironmentId.make(environmentId));
        if (gateway === undefined) return undefined;
        return yield* Effect.flatMap(Hangar, (hangar) => hangar.interruptionReason(gateway, run));
      }),
    );
  });
  const interruptionReasonValueAtom = Atom.family((key: string) =>
    Atom.make((get) =>
      AsyncResult.getOrElse(
        get(interruptionReasonAtom(key)),
        (): HangarProblem | undefined => undefined,
      ),
    ),
  );

  /** The Hangar environment key behind a saved connection, or "" when it does not use Hangar. */
  const connectionGatewayKeyAtom = Atom.family((environmentId: string) =>
    runtime.atom(
      Stream.unwrap(
        Effect.map(EnvironmentRegistry.EnvironmentRegistry, (registry) =>
          SubscriptionRef.changes(registry.entries).pipe(
            Stream.map((entries) => {
              const entry = entries.get(EnvironmentId.make(environmentId));
              const profile =
                entry === undefined ? undefined : Option.getOrUndefined(entry.profile);
              const gateway =
                profile?._tag === "BearerConnectionProfile" ? profile.gateway : undefined;
              return gateway === undefined ? "" : environmentKey(gateway.serverId, gateway.envId);
            }),
            Stream.changes,
          ),
        ),
      ),
      { initialValue: "" },
    ),
  );
  /** Why the Hangar environment behind a saved connection is not up, by its T3 environment id. */
  const connectionStatusAtom = Atom.family((environmentId: string) =>
    Atom.make((get) => {
      const gatewayKey = AsyncResult.getOrElse(
        get(connectionGatewayKeyAtom(environmentId)),
        () => "",
      );
      return gatewayKey === "" ? undefined : get(statusAtom(gatewayKey));
    }),
  );

  /** An environment's zones while something shows them, from its event stream. */
  const zonesAtom = Atom.family((key: string) => {
    const [serverId = "", envId = ""] = key.split("\u0000");
    return runtime.atom(
      Stream.unwrap(Effect.map(Hangar, (hangar) => hangar.followZones(serverId, envId))),
    );
  });
  const zonesValueAtom = Atom.family((key: string) =>
    Atom.make((get) =>
      AsyncResult.getOrElse(
        get(zonesAtom(key)),
        (): ReadonlyArray<HangarZone> | undefined => undefined,
      ),
    ),
  );

  /**
   * The zones of the Hangar environment behind a saved connection, with its server and environment:
   * null when the connection does not go through Hangar, undefined before the first answer.
   */
  const connectionZonesAtom = Atom.family((environmentId: string) =>
    Atom.make((get) => {
      const gatewayKey = AsyncResult.getOrElse(
        get(connectionGatewayKeyAtom(environmentId)),
        () => "",
      );
      if (gatewayKey === "") return null;
      const [serverId = "", envId = ""] = gatewayKey.split("\u0000");
      const zones = get(zonesValueAtom(gatewayKey));
      return zones === undefined ? undefined : { serverId, envId, zones };
    }),
  );

  const connectionIsHangarAtom = Atom.family((environmentId: string) =>
    Atom.make(
      (get) => AsyncResult.getOrElse(get(connectionGatewayKeyAtom(environmentId)), () => "") !== "",
    ),
  );

  /** A zone's apps, refreshed every few seconds while shown. */
  const zoneAppsAtom = Atom.family((key: string) => {
    const [serverId = "", envId = "", zoneId = ""] = key.split("\u0000");
    return runtime.atom(
      Stream.fromEffectSchedule(
        Effect.flatMap(Hangar, (hangar) => hangar.zoneApps(serverId, envId, zoneId)),
        LIST_REFRESH,
      ),
    );
  });

  /** The zone requests this user decides on a server, as they change. */
  const approvalsAtom = Atom.family((serverId: string) =>
    runtime.atom(Stream.unwrap(Effect.map(Hangar, (hangar) => hangar.zoneApprovals(serverId)))),
  );
  const approvalsValueAtom = Atom.family((serverId: string) =>
    Atom.make((get) =>
      AsyncResult.getOrElse(
        get(approvalsAtom(serverId)),
        (): HangarZoneApprovals | undefined => undefined,
      ),
    ),
  );

  type ZoneTarget = { readonly serverId: string; readonly envId: string; readonly zoneId: string };
  const zoneKey = (input: ZoneTarget) =>
    `${environmentKey(input.serverId, input.envId)}\u0000${input.zoneId}`;
  const releaseZone = createRuntimeCommand(runtime, {
    label: "hangar:release-zone",
    concurrency: { mode: "singleFlight", key: zoneKey },
    execute: (input: ZoneTarget) =>
      Effect.flatMap(Hangar, (hangar) =>
        hangar.releaseZone(input.serverId, input.envId, input.zoneId),
      ),
  });
  const keepZone = createRuntimeCommand(runtime, {
    label: "hangar:keep-zone",
    concurrency: { mode: "singleFlight", key: zoneKey },
    execute: (input: ZoneTarget & { readonly duration: string }) =>
      Effect.flatMap(Hangar, (hangar) =>
        hangar.keepZone(input.serverId, input.envId, input.zoneId, input.duration),
      ),
  });
  const extendZone = createRuntimeCommand(runtime, {
    label: "hangar:extend-zone",
    concurrency: { mode: "singleFlight", key: zoneKey },
    execute: (input: ZoneTarget & { readonly by: string; readonly reason: string }) =>
      Effect.flatMap(Hangar, (hangar) =>
        hangar.extendZone(input.serverId, input.envId, input.zoneId, {
          by: input.by,
          reason: input.reason,
        }),
      ),
  });
  const decideZoneRequest = createRuntimeCommand(runtime, {
    label: "hangar:decide-zone-request",
    concurrency: {
      mode: "singleFlight",
      key: (input: { readonly serverId: string; readonly requestId: string }) =>
        `${input.serverId}\u0000${input.requestId}`,
    },
    execute: (input: {
      readonly serverId: string;
      readonly requestId: string;
      readonly approve: boolean;
      readonly note?: string;
    }) =>
      Effect.flatMap(Hangar, (hangar) =>
        hangar.decideZoneRequest(input.serverId, input.requestId, {
          approve: input.approve,
          ...(input.note ? { note: input.note } : {}),
        }),
      ),
  });

  const statusesValueAtom = Atom.make((get) =>
    AsyncResult.getOrElse(
      get(statusesAtom),
      () => new Map() as ReadonlyMap<string, HangarEnvironmentStatus>,
    ),
  ).pipe(Atom.withLabel("hangar-statuses"));

  const forgottenAtom = runtime.atom(
    Stream.unwrap(Effect.map(Hangar, (hangar) => SubscriptionRef.changes(hangar.forgotten))),
    { initialValue: new Map() as ReadonlyMap<string, HangarForgottenEnvironment> },
  );
  /** Why a saved environment is gone, when T3 Code forgot it because Hangar deleted it. */
  const forgottenEnvironmentAtom = Atom.family((environmentId: string) =>
    Atom.make((get) =>
      AsyncResult.getOrElse(
        get(forgottenAtom),
        () => new Map() as ReadonlyMap<string, HangarForgottenEnvironment>,
      ).get(environmentId),
    ),
  );

  return {
    connectWhenReady,
    rememberTemplate,
    stoppedOnPurposeAtom,
    forgottenEnvironmentAtom: (environmentId: EnvironmentId) =>
      forgottenEnvironmentAtom(environmentId),
    statusAtom: (gateway: ConnectionGateway) =>
      statusAtom(environmentKey(gateway.serverId, gateway.envId)),
    /** Every status by `hangarEnvironmentKey`, for lists that show many environments. */
    statusesValueAtom,
    connectionStatusAtom: (environmentId: EnvironmentId) => connectionStatusAtom(environmentId),
    interruptionReasonAtom: (
      environmentId: EnvironmentId,
      run: { readonly runId: string; readonly startedAtMs: number; readonly completedAtMs: number },
    ) =>
      interruptionReasonValueAtom(
        [environmentId, run.runId, run.startedAtMs, run.completedAtMs].join("\u0000"),
      ),
    discoverServer,
    wake,
    serversValueAtom,
    environmentsAtom,
    templatesAtom,
    environmentAtom: (serverId: string, envId: string) =>
      environmentAtom(environmentKey(serverId, envId)),
    /** An environment's zones (undefined until the first answer), live while shown. */
    zonesAtom: (serverId: string, envId: string) => zonesValueAtom(environmentKey(serverId, envId)),
    /** The zones of the Hangar environment behind a T3 environment, for its threads. */
    connectionZonesAtom: (environmentId: EnvironmentId) => connectionZonesAtom(environmentId),
    /** Whether a saved connection goes through Hangar; reads no stream. */
    connectionIsHangarAtom: (environmentId: EnvironmentId) => connectionIsHangarAtom(environmentId),
    zoneAppsAtom: (
      input: ZoneTarget,
    ): Atom.Atom<AsyncResult.AsyncResult<ReadonlyArray<HangarZoneApp>, unknown>> =>
      zoneAppsAtom(zoneKey(input)),
    /** Zone requests this user decides on the server (undefined until the first answer). */
    approvalsAtom: (serverId: string) => approvalsValueAtom(serverId),
    releaseZone,
    keepZone,
    extendZone,
    decideZoneRequest,
    addServer,
    removeServer,
    startEnvironment,
    stopEnvironment,
    deleteEnvironment,
    provisionEnvironment,
    setEnvironmentScope,
    connect,
  };
}
