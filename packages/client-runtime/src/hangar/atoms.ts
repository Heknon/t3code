import type { EnvironmentId } from "@t3tools/contracts";
import type { HangarEnvironment } from "@t3tools/hangar/protocol";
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
  connectEnvironment,
  type CreateHangarEnvironmentInput,
  waitUntilReady,
  Hangar,
  hangarEnvironmentKey,
  type HangarEnvironmentStatus,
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

  const addServer = createRuntimeCommand(runtime, {
    label: "hangar:add-server",
    scheduler,
    execute: (input: { readonly url: string; readonly token: string }) =>
      Effect.flatMap(Hangar, (hangar) => hangar.addServer(input)),
  });
  const removeServer = createRuntimeCommand(runtime, {
    label: "hangar:remove-server",
    scheduler,
    execute: (serverId: string) =>
      Effect.flatMap(Hangar, (hangar) => hangar.removeServer(serverId)),
  });

  type Lifecycle = { readonly serverId: string; readonly envId: string };
  const startEnvironment = createRuntimeCommand(runtime, {
    label: "hangar:start-environment",
    execute: (input: Lifecycle) =>
      Effect.flatMap(Hangar, (hangar) => hangar.startEnvironment(input.serverId, input.envId)),
  });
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
  const createEnvironment = createRuntimeCommand(runtime, {
    label: "hangar:create-environment",
    execute: (input: { readonly serverId: string } & CreateHangarEnvironmentInput) =>
      Effect.flatMap(Hangar, (hangar) => hangar.createEnvironment(input.serverId, input)),
  });
  /** Adds the environment to T3 Code; resolves to its T3 environment id. */
  const connect = createRuntimeCommand(runtime, {
    label: "hangar:connect-environment",
    concurrency: {
      mode: "singleFlight",
      key: (input: Lifecycle) => environmentKey(input.serverId, input.envId),
    },
    execute: (input: Lifecycle) =>
      connectEnvironment({ kind: "hangar", serverId: input.serverId, envId: input.envId }),
  });

  /** Waits for a new environment to be ready, then adds it to T3 Code. */
  const connectWhenReady = createRuntimeCommand(runtime, {
    label: "hangar:connect-when-ready",
    concurrency: {
      mode: "singleFlight",
      key: (input: Lifecycle) => environmentKey(input.serverId, input.envId),
    },
    execute: (input: Lifecycle) =>
      waitUntilReady(input.serverId, input.envId).pipe(
        Effect.andThen(
          connectEnvironment({ kind: "hangar", serverId: input.serverId, envId: input.envId }),
        ),
      ),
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
    execute: Effect.fn("Hangar.wakeConnection")(function* (input: {
      readonly environmentId: EnvironmentId;
      readonly explicit?: boolean;
    }) {
      const gateway = yield* connectionGateway(input.environmentId);
      if (gateway === undefined) return;
      const hangar = yield* Hangar;
      const registry = yield* EnvironmentRegistry.EnvironmentRegistry;
      yield* hangar.wake(gateway, { explicit: input.explicit === true });
      // The settled environment also reconnects on its own; retrying here as well gives this
      // command a fresh attempt to wait for, whatever the other one already did.
      const before = (yield* registry.state(input.environmentId)).lastFailure;
      yield* registry.retryNow(input.environmentId);
      const settled = yield* registry.stateChanges(input.environmentId).pipe(
        Stream.filter(
          (state) =>
            state.phase === "connected" ||
            (state.phase === "blocked" && state.lastFailure !== before),
        ),
        Stream.runHead,
      );
      const failure = Option.getOrUndefined(settled)?.lastFailure;
      if (failure) return yield* failure;
    }),
  });

  return {
    connectWhenReady,
    statusAtom: (gateway: ConnectionGateway) =>
      statusAtom(environmentKey(gateway.serverId, gateway.envId)),
    wake,
    serversValueAtom,
    environmentsAtom,
    templatesAtom,
    environmentAtom: (serverId: string, envId: string) =>
      environmentAtom(environmentKey(serverId, envId)),
    addServer,
    removeServer,
    startEnvironment,
    stopEnvironment,
    deleteEnvironment,
    createEnvironment,
    connect,
  };
}

/** Which state badge an environment shows. */
export type HangarStateTone = "success" | "warning" | "error" | "secondary";

export const hangarStateTone = (state: HangarEnvironment["state"]): HangarStateTone => {
  switch (state) {
    case "ready":
      return "success";
    case "failed":
      return "error";
    case "pending":
    case "provisioning":
    case "bootstrapping":
    case "stopping":
      return "warning";
    case "stopped":
    case "deleted":
      return "secondary";
  }
};
