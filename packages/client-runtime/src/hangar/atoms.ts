import type { HangarEnvironment } from "@t3tools/hangar/protocol";
import * as Effect from "effect/Effect";
import * as Schedule from "effect/Schedule";
import * as Stream from "effect/Stream";
import * as SubscriptionRef from "effect/SubscriptionRef";
import type * as HttpClient from "effect/http/HttpClient";
import { AsyncResult, Atom } from "effect/reactivity";

import * as ConnectionOnboarding from "../connection/onboarding.ts";
import { createAtomCommandScheduler, createRuntimeCommand } from "../state/runtime.ts";
import {
  connectEnvironment,
  type CreateHangarEnvironmentInput,
  waitUntilReady,
  Hangar,
  type HangarServerRecord,
} from "./service.ts";

// Environments change on the broker, not here; a mounted list refreshes on this beat.
const LIST_REFRESH = Schedule.spaced("5 seconds");

const environmentKey = (serverId: string, envId: string) => `${serverId}\u0000${envId}`;

export function createHangarAtoms<R, E>(
  runtime: Atom.AtomRuntime<
    Hangar | ConnectionOnboarding.ConnectionOnboarding | HttpClient.HttpClient | R,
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

  return {
    connectWhenReady,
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
