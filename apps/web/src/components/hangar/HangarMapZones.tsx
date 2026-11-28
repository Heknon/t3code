import { useAtomValue } from "@effect/atom-react";
import { isHangarZoneLive } from "@t3tools/client-runtime/hangar";
import type { EnvironmentId } from "@t3tools/contracts";
import { useGT } from "gt-react";

import { hangar } from "~/hangar/state";
import { HangarZoneList } from "./HangarZones";

/**
 * After an environment's status on the map: how many zones its Hangar environment holds and how
 * many wait for an approver. Nothing for an environment that does not run in Hangar.
 */
export function HangarZoneCountSuffix(props: { readonly environmentId: EnvironmentId }) {
  const isHangar = useAtomValue(hangar.connectionIsHangarAtom(props.environmentId));
  return isHangar ? <ZoneCount environmentId={props.environmentId} /> : null;
}

function ZoneCount(props: { readonly environmentId: EnvironmentId }) {
  const gt = useGT();
  const connection = useAtomValue(hangar.connectionZonesAtom(props.environmentId));
  if (!connection) return null;
  const live = connection.zones.filter(isHangarZoneLive);
  const waiting = live.filter((zone) => zone.state === "pending" || zone.checkpoint !== undefined);
  if (live.length === 0) return null;
  return (
    <>
      {" · "}
      {waiting.length > 0
        ? gt("{count, plural, one {{count} zone} other {{count} zones}}, {waiting} waiting", {
            count: live.length,
            waiting: waiting.length,
          })
        : gt("{count, plural, one {{count} zone} other {{count} zones}}", { count: live.length })}
    </>
  );
}

/** The zones section of a selected environment on the map, for one that runs in Hangar. */
export function HangarMapZones(props: { readonly environmentId: EnvironmentId }) {
  const isHangar = useAtomValue(hangar.connectionIsHangarAtom(props.environmentId));
  return isHangar ? <MapZones environmentId={props.environmentId} /> : null;
}

function MapZones(props: { readonly environmentId: EnvironmentId }) {
  const gt = useGT();
  const connection = useAtomValue(hangar.connectionZonesAtom(props.environmentId));
  if (!connection) return null;
  return (
    <section className="space-y-2">
      <h4 className="font-medium text-xs">{gt("Zones")}</h4>
      <HangarZoneList
        serverId={connection.serverId}
        envId={connection.envId}
        zones={connection.zones}
      />
    </section>
  );
}
