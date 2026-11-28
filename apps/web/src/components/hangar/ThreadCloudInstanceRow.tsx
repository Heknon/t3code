import { useAtomSet, useAtomValue } from "@effect/atom-react";
import type { EnvironmentId } from "@t3tools/contracts";
import { T, useGT } from "gt-react";
import { ExternalLinkIcon, ServerIcon, SquareIcon } from "lucide-react";

import { hangar } from "~/hangar/state";
import { useEnvironment } from "~/state/environments";
import { useAtomCommand } from "~/state/use-atom-command";
import { ThreadDetailsControl } from "../chat/ThreadDetailsControl";
import {
  THREAD_DETAILS_PANEL_ICON_CLASS,
  THREAD_DETAILS_PANEL_LABEL_CLASS,
} from "../chat/threadDetailsPanelStyles";
import { hangarConsoleEnvironmentUrl, useHangarConnectionStatus } from "./HangarConnectionBanner";

/**
 * A cloud thread's instance, in the thread's details: its id, a way to stop it now, and the
 * Hangar console, where instances are managed. Lists of machines never show it.
 */
export function ThreadCloudInstanceRow({ environmentId }: { environmentId: EnvironmentId }) {
  const gt = useGT();
  const environment = useEnvironment(environmentId);
  const servers = useAtomValue(hangar.serversValueAtom);
  const status = useHangarConnectionStatus(environment);
  const stop = useAtomCommand(hangar.stopEnvironment, { label: "stop cloud environment" });
  const setStoppedOnPurpose = useAtomSet(hangar.stoppedOnPurposeAtom);
  const cloud = environment?.cloud;
  if (cloud === undefined) return null;
  const consoleHref = hangarConsoleEnvironmentUrl(
    servers.find((server) => server.id === cloud.serverId)?.apiBase,
    cloud.envId,
  );
  // Hangar's own state decides: a stopped or starting instance has nothing to stop.
  const running = environment?.connection.phase === "connected" && status === undefined;
  return (
    <div className="flex h-8 min-w-0 items-center gap-1 ps-2.5 text-foreground/80 text-sm">
      <ServerIcon className={THREAD_DETAILS_PANEL_ICON_CLASS} aria-hidden="true" />
      <span
        className={`${THREAD_DETAILS_PANEL_LABEL_CLASS} min-w-0 flex-1 truncate font-mono text-muted-foreground text-xs`}
        aria-label={gt("Cloud instance {envId}", { envId: cloud.envId })}
      >
        {cloud.envId}
      </span>
      {running ? (
        <ThreadDetailsControl
          part="meta"
          onClick={() => {
            // Kept stopped while the thread stays open, instead of waking on the next check.
            setStoppedOnPurpose((current) => ({ ...current, [environmentId]: true }));
            void stop({ serverId: cloud.serverId, envId: cloud.envId });
          }}
        >
          <SquareIcon aria-hidden="true" className="size-3" />
          <T>Stop</T>
        </ThreadDetailsControl>
      ) : null}
      {consoleHref ? (
        <ThreadDetailsControl
          part="meta"
          render={<a href={consoleHref} target="_blank" rel="noopener noreferrer" />}
        >
          <ExternalLinkIcon aria-hidden="true" className="size-3" />
          <T>Open Hangar</T>
        </ThreadDetailsControl>
      ) : null}
    </div>
  );
}
