import { useAtomValue } from "@effect/atom-react";
import type { EnvironmentId } from "@t3tools/contracts";
import { AsyncResult } from "effect/reactivity";
import { CloudIcon } from "lucide-react";
import { T } from "gt-react";

import { hangar } from "~/hangar/state";
import { Spinner } from "../ui/spinner";
import { HangarZoneList } from "./HangarZones";

/**
 * A thread's cloud environment in its side panel: the Hangar environment it runs in, and the zones
 * that environment's agent holds (namespaces, compose networks, VMs, devices), with their approvals.
 */
export function HangarThreadPanel(props: { readonly environmentId: EnvironmentId }) {
  const connection = useAtomValue(hangar.connectionZonesAtom(props.environmentId));
  if (connection === null) {
    return (
      <div className="flex h-full flex-col items-center justify-center gap-2 p-6 text-center text-muted-foreground text-sm">
        <CloudIcon className="size-5" />
        <T>This thread does not run in a Hangar cloud environment, so it has no zones.</T>
      </div>
    );
  }
  if (connection === undefined) {
    return (
      <div className="flex h-full items-center justify-center p-6">
        <Spinner />
      </div>
    );
  }
  return (
    <div className="flex h-full flex-col gap-4 overflow-y-auto p-4">
      <HangarEnvironmentSummary serverId={connection.serverId} envId={connection.envId} />
      <section className="flex flex-col gap-2" aria-labelledby="hangar-thread-zones">
        <h3 id="hangar-thread-zones" className="font-medium text-muted-foreground text-xs">
          <T>Zones</T>
        </h3>
        <HangarZoneList
          serverId={connection.serverId}
          envId={connection.envId}
          zones={connection.zones}
        />
      </section>
    </div>
  );
}

function HangarEnvironmentSummary(props: { readonly serverId: string; readonly envId: string }) {
  const live = useAtomValue(hangar.environmentAtom(props.serverId, props.envId));
  const environment = AsyncResult.getOrElse(live, () => undefined);
  return (
    <section className="flex items-start gap-2">
      <CloudIcon className="mt-0.5 size-4 shrink-0 text-muted-foreground" />
      <div className="min-w-0 flex-1 space-y-0.5">
        <div className="truncate font-medium text-sm leading-5">
          {environment?.template ?? props.envId}
        </div>
        <div className="truncate text-muted-foreground text-xs leading-4">
          {[environment?.template ? props.envId : null, environment?.provider]
            .filter(Boolean)
            .join(" · ")}
        </div>
      </div>
    </section>
  );
}
