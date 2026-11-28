import { resolveMarkedText } from "@t3tools/client-runtime/errors";
import {
  Hangar,
  type HangarEnvironmentState,
  type HangarZone,
  hangarZoneSizeParts,
} from "@t3tools/client-runtime/hangar";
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

const ZONE_STATE_LABELS: Record<string, string> = {
  pending: msg("Waiting for approval", { $context: "cloud zone state" }),
  provisioning: msg("Setting up", { $context: "cloud zone state" }),
  ready: msg("Ready", { $context: "cloud zone state" }),
  checkpoint: msg("Needs an answer", { $context: "cloud zone state" }),
  releasing: msg("Releasing", { $context: "cloud zone state" }),
  released: msg("Released", { $context: "cloud zone state" }),
  denied: msg("Denied", { $context: "cloud zone state" }),
  failed: msg("Failed", { $context: "cloud zone state" }),
};

export function hangarZoneStateLabel(state: string, resolve: MessageResolver = m) {
  const label = ZONE_STATE_LABELS[state];
  return label === undefined ? state : resolve(label);
}

/** What a zone is and how big, in one line: "Kubernetes namespace · 4 CPUs · 8 GB". */
export function hangarZoneSummary(
  zone: Pick<HangarZone, "kind" | "kindInfo" | "size" | "options">,
  resolve: MessageResolver = m,
): string {
  const kind =
    zone.kind === "namespace"
      ? resolve(msg("Kubernetes namespace"))
      : zone.kind === "compose"
        ? resolve(msg("Compose network"))
        : (zone.kindInfo?.description ?? zone.kind);
  const size = hangarZoneSizeParts(zone.size).map((part) => {
    switch (part.kind) {
      case "cpus":
        return resolve(
          msg("{count, plural, one {{count} CPU} other {{count} CPUs}}", { count: part.count }),
        );
      case "memory":
        return part.text;
      case "pods":
        return resolve(
          msg("{count, plural, one {{count} pod} other {{count} pods}}", { count: part.count }),
        );
      case "unit":
        // Units are the zone provider's own words, such as devices or vms.
        return `${part.count} ${part.count === 1 ? part.unit.replace(/s$/, "") : part.unit}`;
    }
  });
  const options = Object.entries(zone.options ?? {}).map(([name, value]) => `${name} ${value}`);
  return [kind, ...size, ...options].join(" · ");
}
