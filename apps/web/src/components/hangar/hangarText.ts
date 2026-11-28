import type { HangarEnvironmentState } from "@t3tools/hangar/protocol";
import * as Cause from "effect/Cause";
import { AsyncResult } from "effect/reactivity";
import { useGT } from "gt-react";

export function useHangarStateLabel() {
  const gt = useGT();
  return (state: HangarEnvironmentState): string => {
    switch (state) {
      case "pending":
        return gt("Queued", { $context: "cloud environment state" });
      case "provisioning":
        return gt("Provisioning", { $context: "cloud environment state" });
      case "bootstrapping":
        return gt("Setting up", { $context: "cloud environment state" });
      case "ready":
        return gt("Ready", { $context: "cloud environment state" });
      case "stopping":
        return gt("Stopping", { $context: "cloud environment state" });
      case "stopped":
        return gt("Stopped", { $context: "cloud environment state" });
      case "failed":
        return gt("Failed", { $context: "cloud environment state" });
      case "deleted":
        return gt("Deleted", { $context: "cloud environment state" });
    }
  };
}

/** The failure's own message, without the error's class name. */
export const hangarFailureText = (
  result: AsyncResult.AsyncResult<unknown, unknown>,
): string | null => {
  if (!AsyncResult.isFailure(result)) return null;
  const error = Cause.squash(result.cause);
  return error instanceof Error ? error.message : String(error);
};
