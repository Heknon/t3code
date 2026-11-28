import { resolveMarkedText } from "@t3tools/client-runtime/errors";
import { Hangar, type HangarEnvironmentState } from "@t3tools/client-runtime/hangar";
import { msg } from "gt-react-native";

import { m, type MessageResolver } from "../../i18n/messages";

const STATE_LABELS = {
  pending: msg("Queued", { $context: "cloud environment state" }),
  provisioning: msg("Provisioning", { $context: "cloud environment state" }),
  bootstrapping: msg("Setting up", { $context: "cloud environment state" }),
  ready: msg("Ready", { $context: "cloud environment state" }),
  stopping: msg("Stopping", { $context: "cloud environment state" }),
  stopped: msg("Stopped", { $context: "cloud environment state" }),
  failed: msg("Failed", { $context: "cloud environment state" }),
  deleted: msg("Deleted", { $context: "cloud environment state" }),
} satisfies Record<HangarEnvironmentState, string>;

export function hangarStateLabel(state: HangarEnvironmentState, resolve: MessageResolver = m) {
  return resolve(STATE_LABELS[state]);
}

/** The Hangar state sentence ("Waking the environment… (bootstrapping)") in the active language. */
export function hangarStatusSentence(
  status: Hangar.HangarEnvironmentStatus,
  resolve: MessageResolver = m,
): string {
  const text = Hangar.hangarStatusText(status);
  return text.i18nMessage ? resolveMarkedText(text.i18nMessage, resolve) : text.detail;
}

/** Whether a message sent now can wait for the environment, because it is coming back. */
export const hangarStatusQueuesSends = (status: Hangar.HangarEnvironmentStatus | undefined) =>
  status?._tag === "stopped" || status?._tag === "waking" || status?._tag === "recovering";
