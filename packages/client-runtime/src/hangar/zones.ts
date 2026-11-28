import type { HangarZone, HangarZoneSize } from "@t3tools/hangar/protocol";

/** A zone that holds capacity or waits for an approver; released, denied and failed ones are history. */
export const isHangarZoneLive = (zone: HangarZone): boolean =>
  zone.state !== "released" && zone.state !== "denied" && zone.state !== "failed";

/** Zones in use first, then those waiting on someone; history last, newest first. */
export const sortHangarZones = (zones: ReadonlyArray<HangarZone>): ReadonlyArray<HangarZone> => {
  const rank = (zone: HangarZone) =>
    !isHangarZoneLive(zone) ? 2 : zone.state === "pending" ? 1 : 0;
  return [...zones].sort((a, b) => rank(a) - rank(b) || b.createdAt.localeCompare(a.createdAt));
};

/** Which badge tone a zone state shows. */
export type HangarZoneTone = "success" | "warning" | "error" | "secondary";

export const hangarZoneTone = (state: string): HangarZoneTone => {
  switch (state) {
    case "ready":
      return "success";
    case "failed":
    case "denied":
      return "error";
    case "released":
      return "secondary";
    default:
      return "warning";
  }
};

/** Whether the zone holds apps deployed through Hangar (namespaces and compose networks do; VMs and devices from a plugin usually do not). */
export const hangarZoneHoldsApps = (zone: HangarZone): boolean =>
  zone.kindInfo?.apps ?? (zone.kind === "namespace" || zone.kind === "compose");

/** The quantities of a size in order, for clients to word: CPUs, memory as Hangar wrote it, pods, then units. */
export const hangarZoneSizeParts = (
  size: HangarZoneSize,
): ReadonlyArray<
  | { readonly kind: "cpus"; readonly count: number }
  | { readonly kind: "memory"; readonly text: string }
  | { readonly kind: "pods"; readonly count: number }
  | { readonly kind: "unit"; readonly unit: string; readonly count: number }
> => [
  ...(size.cpus === undefined ? [] : [{ kind: "cpus" as const, count: size.cpus }]),
  ...(size.memory === undefined
    ? []
    : [
        {
          kind: "memory" as const,
          text: size.memory.replace(
            /^(\d+(?:\.\d+)?)\s*(kb|mb|gb|tb)$/i,
            (_, n: string, u: string) => `${n} ${u.toUpperCase()}`,
          ),
        },
      ]),
  ...(size.pods === undefined ? [] : [{ kind: "pods" as const, count: size.pods }]),
  ...Object.entries(size.units ?? {}).map(([unit, count]) => ({
    kind: "unit" as const,
    unit,
    count,
  })),
];
