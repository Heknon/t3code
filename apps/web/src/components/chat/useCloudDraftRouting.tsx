import { RegistryContext, useAtomValue } from "@effect/atom-react";
import { resolveMarkedText } from "@t3tools/client-runtime/errors";
import {
  type HangarCloudChoice,
  hangarCloudPickText,
  hangarCloudRepositoryUrl,
} from "@t3tools/client-runtime/hangar";
import type { EnvironmentId, ProjectId } from "@t3tools/contracts";
import type { HangarEnvironment } from "@t3tools/hangar/protocol";
import { AsyncResult, Atom } from "effect/reactivity";
import { T, useGT, useMessages } from "gt-react";
import { useContext, useEffect } from "react";

import type { DraftId } from "../../composerDraftStore";
import { cloudPicks, cloudTemplateGroupsAtom, hangar } from "../../hangar/state";
import { useStableCallback } from "../../hooks/useStableCallback";
import { useEnvironmentShellStatus } from "../../state/shell";
import { isThreadRouteSnapshotAuthoritative } from "../../threadRoutes";
import { type CloudRunOn, type EnvironmentOption } from "../BranchToolbar.logic";
import { Button } from "../ui/button";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../ui/tooltip";

const NO_DRAFT = "";
const NO_ENVIRONMENT_EVENTS = Atom.make<Atom.Type<ReturnType<typeof hangar.environmentAtom>>>(
  AsyncResult.initial(),
).pipe(Atom.withLabel("hangar-cloud-pick:no-environment"));

interface CloudDraftRoutingInput {
  readonly draftId: DraftId | null;
  /** Whether this draft may still move: unsent, and not locked to its machine. */
  readonly canMove: boolean;
  readonly activeProject: Parameters<typeof hangarCloudRepositoryUrl>[0];
  readonly logicalProjectEnvironments: readonly EnvironmentOption[];
  readonly onEnvironmentChange: (
    environmentId: EnvironmentId,
    destination?: { readonly projectId: ProjectId | null },
  ) => void;
}

/**
 * A draft's move to a cloud template: makes (or, per project, reuses) the environment, adds it to
 * T3 Code and then routes the draft there like any machine switch. The draft stays where it is
 * until then, and its send waits with the progress shown.
 */
export function useCloudDraftRouting(input: CloudDraftRoutingInput) {
  const { draftId, canMove, activeProject, logicalProjectEnvironments, onEnvironmentChange } =
    input;
  const gt = useGT();
  const messages = useMessages();
  const registry = useContext(RegistryContext);
  const groups = useAtomValue(cloudTemplateGroupsAtom);
  const pick = useAtomValue(cloudPicks.pickAtom(draftId ?? NO_DRAFT));
  const events = useAtomValue(
    pick?._tag === "waiting"
      ? hangar.environmentAtom(pick.serverId, pick.envId)
      : NO_ENVIRONMENT_EVENTS,
  );
  const environment: HangarEnvironment | undefined = AsyncResult.getOrElse(events, () => undefined);
  const connectedEnvironmentId = pick?._tag === "connected" ? pick.environmentId : null;
  const shellLive = isThreadRouteSnapshotAuthoritative(
    useEnvironmentShellStatus(connectedEnvironmentId),
  );
  const repoUrl = hangarCloudRepositoryUrl(activeProject);
  const routeTarget =
    connectedEnvironmentId === null
      ? undefined
      : logicalProjectEnvironments.find(
          (candidate) => candidate.environmentId === connectedEnvironmentId,
        );
  const routeProjectId = routeTarget?.projectId ?? null;
  // Without a repository the environment has no copy of the project, so the thread starts there
  // without one once its project list has loaded.
  const routable =
    connectedEnvironmentId !== null && (routeProjectId !== null || (repoUrl === null && shellLive));
  const route = useStableCallback(() => {
    if (draftId === null || connectedEnvironmentId === null) return;
    cloudPicks.clear(registry, draftId);
    onEnvironmentChange(connectedEnvironmentId, { projectId: routeProjectId });
  });
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- moves the draft once its new cloud environment lists the project, which arrives over that environment's own connection
  useEffect(() => {
    if (routable) route();
  }, [routable, route]);

  const start = (choice: HangarCloudChoice) => {
    if (draftId === null) return;
    void cloudPicks.start(registry, draftId, { ...choice, repoUrl });
  };
  const clear = () => {
    if (draftId !== null && pick !== null) cloudPicks.clear(registry, draftId);
  };
  const pending =
    pick === null || pick._tag === "failed"
      ? null
      : { serverId: pick.serverId, template: pick.template };
  const text = pick === null ? null : hangarCloudPickText(pick, environment);
  const sentence =
    text === null
      ? null
      : text.i18nMessage
        ? resolveMarkedText(text.i18nMessage, messages)
        : text.detail;

  const cloud: CloudRunOn | undefined =
    canMove && draftId !== null && groups.length > 0
      ? { groups, pending, onPick: start }
      : undefined;
  const status =
    pick === null ? null : pick._tag === "failed" ? (
      // Only the space left over: the Run on group beside it keeps its width.
      <span
        className="flex min-w-0 flex-1 basis-0 items-center gap-1 px-1"
        data-composer-context-control
      >
        <Tooltip>
          <TooltipTrigger
            render={
              <span
                tabIndex={0}
                className="min-w-0 truncate rounded-sm text-destructive-foreground outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
              />
            }
          >
            {gt("Cloud environment did not start: {reason}", { reason: sentence ?? "" })}
          </TooltipTrigger>
          <TooltipPopup side="top" className="max-w-md">
            {gt("Cloud environment did not start: {reason}", { reason: sentence ?? "" })}
          </TooltipPopup>
        </Tooltip>
        <Button
          size="xs"
          variant="ghost"
          onClick={() => start({ serverId: pick.serverId, template: pick.template })}
        >
          <T>Retry</T>
        </Button>
        <Button size="xs" variant="ghost" onClick={clear}>
          <T>Dismiss</T>
        </Button>
      </span>
    ) : (
      <span
        className="min-w-0 flex-1 basis-0 truncate px-1 text-muted-foreground"
        data-composer-context-control
      >
        {sentence}
      </span>
    );
  const sendBlockedReason =
    pick === null
      ? null
      : pick._tag === "failed"
        ? gt("The cloud environment did not start. Retry, or dismiss to stay on this machine.")
        : sentence;

  return { cloud, status, sendBlockedReason, clearCloudPick: clear };
}
