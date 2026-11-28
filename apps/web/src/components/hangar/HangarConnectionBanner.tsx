import { useAtom, useAtomValue } from "@effect/atom-react";
import type { ConnectionGateway } from "@t3tools/client-runtime/connection";
import { resolveMarkedText } from "@t3tools/client-runtime/errors";
import { Hangar } from "@t3tools/client-runtime/hangar";
import { EnvironmentId } from "@t3tools/contracts";
import type { HangarProblem } from "@t3tools/hangar/protocol";
import { T, useGT, useMessages } from "gt-react";
import { CloudOffIcon, ExternalLinkIcon } from "lucide-react";
import * as Option from "effect/Option";
import { useEffect } from "react";

import { hangar } from "~/hangar/state";
import { useAtomCommand } from "~/state/use-atom-command";
import type { EnvironmentPresentation } from "~/state/environments";
import type { ComposerBannerStackItem } from "../chat/ComposerBannerStack";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { Collapsible, CollapsiblePanel, CollapsibleTrigger } from "../ui/collapsible";
import { Spinner } from "../ui/spinner";

const NO_GATEWAY: ConnectionGateway = { kind: "hangar", serverId: "", envId: "" };
const NO_ENVIRONMENT = EnvironmentId.make("none");

/** The Hangar environment behind a saved connection, when it goes through Hangar's gateway. */
export function hangarGatewayOf(
  environment: Pick<EnvironmentPresentation, "entry"> | null,
): ConnectionGateway | undefined {
  const profile =
    environment === null ? undefined : Option.getOrUndefined(environment.entry.profile);
  return profile?._tag === "BearerConnectionProfile" ? profile.gateway : undefined;
}

/** Why the environment's Hangar environment is not up, while its connection is down. */
export function useHangarConnectionStatus(
  environment: EnvironmentPresentation | null,
): Hangar.HangarEnvironmentStatus | undefined {
  const status = useAtomValue(hangar.statusAtom(hangarGatewayOf(environment) ?? NO_GATEWAY));
  return environment === null || environment.connection.phase === "connected" ? undefined : status;
}

const NO_RUN = { runId: "", startedAtMs: 0, completedAtMs: 0 } as const;

/**
 * Hangar's reason for a turn that ended interrupted without anyone stopping it, such as the
 * environment running out of memory, while Hangar's memory of it is fresh.
 */
export function useHangarInterruptionReason(
  environmentId: EnvironmentId | null,
  run: {
    readonly runId: string;
    readonly startedAtMs: number;
    readonly completedAtMs: number;
  } | null,
): HangarProblem | undefined {
  return useAtomValue(
    hangar.interruptionReasonAtom(
      environmentId ?? NO_ENVIRONMENT,
      environmentId === null || run === null ? NO_RUN : run,
    ),
  );
}

/** The Hangar state sentence ("Waking the environment… (bootstrapping)") in the active language. */
export function hangarStatusSentence(
  status: Hangar.HangarEnvironmentStatus,
  resolve: ReturnType<typeof useMessages>,
): string {
  const text = Hangar.hangarStatusText(status);
  return text.i18nMessage ? resolveMarkedText(text.i18nMessage, resolve) : text.detail;
}

/** Whether a message sent now can wait for the environment, because it is coming back. */
export const hangarStatusQueuesSends = (status: Hangar.HangarEnvironmentStatus | undefined) =>
  status?._tag === "stopped" || status?._tag === "waking" || status?._tag === "recovering";

/**
 * Opening a thread on an environment that stopped for being idle is the person asking for it,
 * so it wakes. Listing environments or loading the app never does.
 */
export function useWakeHangarOnOpen(
  environmentId: EnvironmentId | null,
  status: Hangar.HangarEnvironmentStatus | undefined,
) {
  const wake = useAtomCommand(hangar.wake, { reportFailure: false });
  const stoppedOnPurpose = useAtomValue(hangar.stoppedOnPurposeAtom);
  const stopped =
    status?._tag === "stopped" && environmentId !== null && !stoppedOnPurpose[environmentId];
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- starts the Hangar environment once the opened thread's connection reports it stopped
  useEffect(() => {
    if (stopped && environmentId !== null) void wake({ environmentId });
  }, [stopped, environmentId, wake]);
}

/** The Hangar console page for one environment, where its instance is managed. */
export function hangarConsoleEnvironmentUrl(
  apiBase: string | undefined,
  envId: string,
): string | null {
  if (apiBase === undefined) return null;
  try {
    return `${new URL(apiBase).origin}/environments/${encodeURIComponent(envId)}`;
  } catch {
    return null;
  }
}

function ProblemDetails({ status }: { readonly status: Hangar.HangarEnvironmentStatus }) {
  if (status._tag !== "recovering" && status._tag !== "failed") return null;
  const problem = status.problem;
  const diagnostics = status.diagnostics;
  const lines = [
    ...(problem?.detail ? [problem.detail] : []),
    ...(diagnostics?.pod
      ? [
          [diagnostics.pod.phase, diagnostics.pod.reason, diagnostics.pod.message]
            .filter(Boolean)
            .join(": "),
        ]
      : []),
    ...(diagnostics?.events ?? []).slice(0, 5).map((event) => `${event.reason}: ${event.message}`),
  ];
  if (problem === undefined && lines.length === 0) return null;
  return (
    <div className="flex flex-col gap-1">
      {problem ? (
        <div>
          <Badge size="sm" variant="error">
            {problem.code}
          </Badge>
        </div>
      ) : null}
      {lines.length > 0 ? (
        <Collapsible>
          <CollapsibleTrigger className="text-xs text-muted-foreground underline-offset-2 hover:underline">
            <T>Details</T>
          </CollapsibleTrigger>
          <CollapsiblePanel>
            <pre className="mt-1 max-h-40 overflow-auto whitespace-pre-wrap text-xs text-muted-foreground">
              {lines.join("\n")}
            </pre>
          </CollapsiblePanel>
        </Collapsible>
      ) : null}
    </div>
  );
}

/** The composer banner for an environment Hangar has down, stopped, starting or gone. */
export function useHangarComposerBanner(
  environment: EnvironmentPresentation | null,
  status: Hangar.HangarEnvironmentStatus | undefined,
): ComposerBannerStackItem | null {
  const gt = useGT();
  const messages = useMessages();
  const servers = useAtomValue(hangar.serversValueAtom);
  const wake = useAtomCommand(hangar.wake, { reportFailure: false });
  const [stoppedOnPurpose, setStoppedOnPurpose] = useAtom(hangar.stoppedOnPurposeAtom);
  const gateway = hangarGatewayOf(environment);
  if (environment === null || gateway === undefined || status === undefined) return null;
  const environmentId = environment.environmentId;
  // A failed start shows in this banner through the status.
  const start = (explicit: boolean) => {
    if (stoppedOnPurpose[environmentId]) {
      setStoppedOnPurpose(
        Object.fromEntries(
          Object.entries(stoppedOnPurpose).filter(([id]) => id !== environmentId),
        ) as Record<string, true>,
      );
    }
    void wake({ environmentId, explicit });
  };
  const description = hangarStatusSentence(status, messages);
  const openInHangar = hangarConsoleEnvironmentUrl(
    servers.find((server) => server.id === gateway.serverId)?.apiBase,
    gateway.envId,
  );
  const id = `hangar-environment:${environmentId}`;
  switch (status._tag) {
    case "stopped":
      return {
        id,
        variant: "info",
        group: "environment",
        icon: <CloudOffIcon />,
        title: gt("This environment is stopped"),
        description: gt("Hangar stopped it after a while without use. Start it to keep working."),
        actions: (
          <Button size="xs" variant="ghost" onClick={() => start(false)}>
            <T>Start</T>
          </Button>
        ),
      };
    case "waking":
      return {
        id,
        variant: "info",
        group: "environment",
        icon: <Spinner />,
        title: gt("Waking environment… ({phase})", { phase: status.phase ?? status.state }),
        description: gt("Messages you send now go out once it is ready."),
      };
    case "recovering":
      return {
        id,
        variant: "warning",
        group: "environment",
        icon: <Spinner />,
        title: gt("Cloud environment went down"),
        description,
        children: <ProblemDetails status={status} />,
      };
    case "failed":
      return {
        id,
        variant: "error",
        group: "environment",
        icon: <CloudOffIcon />,
        title: gt("Cloud environment is down"),
        description,
        children: <ProblemDetails status={status} />,
        actions: (
          <>
            <Button size="xs" variant="ghost" onClick={() => start(true)}>
              <T>Start</T>
            </Button>
            {openInHangar ? (
              <Button
                size="xs"
                variant="ghost"
                render={<a href={openInHangar} target="_blank" rel="noopener noreferrer" />}
              >
                <ExternalLinkIcon />
                <T>Open in Hangar</T>
              </Button>
            ) : null}
          </>
        ),
      };
    case "deleted":
      return {
        id,
        variant: "default",
        group: "environment",
        icon: <CloudOffIcon />,
        title: gt("Cloud environment deleted"),
        description,
      };
  }
}
