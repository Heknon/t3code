import { useAtomValue } from "@effect/atom-react";
import type { Hangar } from "@t3tools/client-runtime/hangar";
import { EnvironmentId } from "@t3tools/contracts";
import { useEffect } from "react";

import { hangar } from "../../hangar/state";
import { useAtomCommand } from "../../state/use-atom-command";

const NO_ENVIRONMENT = EnvironmentId.make("none");

/** Why the Hangar environment behind a connection is not up, while the connection is down. */
export function useHangarConnectionStatus(
  environmentId: EnvironmentId | null,
  connected: boolean,
): Hangar.HangarEnvironmentStatus | undefined {
  const status = useAtomValue(hangar.connectionStatusAtom(environmentId ?? NO_ENVIRONMENT));
  return environmentId === null || connected ? undefined : status;
}

/**
 * Opening a thread on an environment, or choosing it for a new one, is the person asking for it,
 * so a stopped Hangar environment wakes. Listing environments or launching the app never does.
 */
export function useWakeHangarOnOpen(
  environmentId: EnvironmentId | null,
  status: Hangar.HangarEnvironmentStatus | undefined,
) {
  const wake = useAtomCommand(hangar.wake, { reportFailure: false });
  const stopped = status?._tag === "stopped";
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- starts the Hangar environment once the opened thread's connection reports it stopped
  useEffect(() => {
    if (stopped && environmentId !== null) void wake({ environmentId });
  }, [stopped, environmentId, wake]);
}

/** Starts the environment from its status pill: a stopped one wakes, a failed one starts again. */
export function useStartHangarEnvironment() {
  const wake = useAtomCommand(hangar.wake, { reportFailure: false });
  return (environmentId: EnvironmentId, status: Hangar.HangarEnvironmentStatus) => {
    if (status._tag === "stopped" || status._tag === "failed") {
      void wake({ environmentId, explicit: status._tag === "failed" });
    }
  };
}
