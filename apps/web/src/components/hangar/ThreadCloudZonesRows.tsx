import { useAtomValue } from "@effect/atom-react";
import { isHangarZoneLive, sortHangarZones } from "@t3tools/client-runtime/hangar";
import type { EnvironmentId, ThreadId } from "@t3tools/contracts";
import { useGT } from "gt-react";
import { BoxIcon } from "lucide-react";

import { hangar } from "~/hangar/state";
import { useRightPanelStore } from "~/rightPanelStore";
import { ThreadDetailsControl } from "../chat/ThreadDetailsControl";
import {
  THREAD_DETAILS_PANEL_ICON_CLASS,
  THREAD_DETAILS_PANEL_LABEL_CLASS,
} from "../chat/threadDetailsPanelStyles";

/**
 * The zones a cloud thread's environment holds, under its instance in the thread's details: what
 * each is and whether it waits on someone. A row opens the Cloud tab, where the zone's apps,
 * approvals and actions are.
 */
export function ThreadCloudZonesRows(props: {
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
}) {
  const isHangar = useAtomValue(hangar.connectionIsHangarAtom(props.environmentId));
  return isHangar ? <ZoneRows {...props} /> : null;
}

function ZoneRows(props: { readonly environmentId: EnvironmentId; readonly threadId: ThreadId }) {
  const gt = useGT();
  const connection = useAtomValue(hangar.connectionZonesAtom(props.environmentId));
  if (!connection) return null;
  const live = sortHangarZones(connection.zones).filter(isHangarZoneLive);
  if (live.length === 0) return null;
  const open = () =>
    useRightPanelStore
      .getState()
      .open({ environmentId: props.environmentId, threadId: props.threadId }, "cloud");
  return (
    <>
      {live.map((zone) => {
        const waiting =
          zone.state === "pending"
            ? gt("waiting for approval")
            : zone.checkpoint?.waitingFor === "agent"
              ? gt("needs an answer")
              : null;
        const what =
          zone.kind === "namespace"
            ? gt("namespace")
            : zone.kind === "compose"
              ? gt("compose network")
              : zone.kind;
        return (
          <ThreadDetailsControl key={zone.zoneId} onClick={open}>
            <BoxIcon className={THREAD_DETAILS_PANEL_ICON_CLASS} aria-hidden="true" />
            <span className={`${THREAD_DETAILS_PANEL_LABEL_CLASS} min-w-0 flex-1 truncate`}>
              {zone.handle ?? gt("Requested zone")}
              <span className="text-muted-foreground">{` · ${what}`}</span>
            </span>
            {waiting ? (
              <span className="shrink-0 text-warning-foreground text-xs">{waiting}</span>
            ) : null}
          </ThreadDetailsControl>
        );
      })}
    </>
  );
}
