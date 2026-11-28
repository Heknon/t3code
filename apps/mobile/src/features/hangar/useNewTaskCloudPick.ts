import { RegistryContext, useAtomValue } from "@effect/atom-react";
import { resolveMarkedText } from "@t3tools/client-runtime/errors";
import {
  type HangarCloudChoice,
  type HangarEnvironment,
  hangarCloudPickText,
  hangarCloudRepositoryUrl,
} from "@t3tools/client-runtime/hangar";
import type { EnvironmentProject } from "@t3tools/client-runtime/state/shell";
import { repositoryGroupingKeyOf } from "@t3tools/contracts";
import { AsyncResult, Atom } from "effect/reactivity";
import { useMessages } from "gt-react-native";
import { useContext, useEffect, useEffectEvent } from "react";

import { cloudPicks, hangar } from "../../hangar/state";
import { useProjects } from "../../state/entities";
import { useRemoteEnvironmentRuntime } from "../../state/use-remote-environment-registry";
import { useNewTaskFlow } from "../threads/new-task-flow-provider";

// The new-task flow has one draft at a time; its move to the cloud is kept under one key.
const NEW_TASK_PICK = "mobile:new-task";
const NO_ENVIRONMENT_EVENTS = Atom.make<Atom.Type<ReturnType<typeof hangar.environmentAtom>>>(
  AsyncResult.initial(),
).pipe(Atom.withLabel("mobile:hangar-cloud-pick:no-environment"));

const repositoryKey = (project: EnvironmentProject | null) =>
  project?.repositoryIdentity ? repositoryGroupingKeyOf(project.repositoryIdentity) : null;

/**
 * A new task's move to a cloud template: makes (or, per project, reuses) the environment, adds it
 * to T3 Code, then switches the task there once that environment lists the project. The task
 * stays where it is meanwhile, and cannot start until then.
 */
export function useNewTaskCloudPick() {
  const flow = useNewTaskFlow();
  const projects = useProjects();
  const registry = useContext(RegistryContext);
  const messages = useMessages();
  const groups = useAtomValue(cloudPicks.templateGroupsAtom);
  const pick = useAtomValue(cloudPicks.pickAtom(NEW_TASK_PICK));
  const events = useAtomValue(
    pick?._tag === "waiting"
      ? hangar.environmentAtom(pick.serverId, pick.envId)
      : NO_ENVIRONMENT_EVENTS,
  );
  const environment: HangarEnvironment | undefined = AsyncResult.getOrElse(events, () => undefined);
  const connectedEnvironmentId = pick?._tag === "connected" ? pick.environmentId : null;
  const runtime = useRemoteEnvironmentRuntime(connectedEnvironmentId);
  const wantedRepository = repositoryKey(flow.selectedProject);
  const routable =
    connectedEnvironmentId !== null &&
    (flow.isScratchDraft
      ? runtime?.connectionState === "connected" && runtime.serverConfig !== null
      : projects.some(
          (project) =>
            project.environmentId === connectedEnvironmentId &&
            (wantedRepository === null || repositoryKey(project) === wantedRepository),
        ));
  const route = useEffectEvent(() => {
    if (connectedEnvironmentId === null) return;
    cloudPicks.clear(registry, NEW_TASK_PICK);
    void flow.switchEnvironment(connectedEnvironmentId);
  });
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- switches the task once its new cloud environment lists the project, which arrives over that environment's own connection
  useEffect(() => {
    if (routable) route();
  }, [routable]);

  const start = (choice: HangarCloudChoice) =>
    void cloudPicks.start(registry, NEW_TASK_PICK, {
      ...choice,
      repoUrl: hangarCloudRepositoryUrl(flow.selectedProject),
    });
  const dismiss = () => cloudPicks.clear(registry, NEW_TASK_PICK);
  const text = pick === null ? null : hangarCloudPickText(pick, environment);
  const sentence =
    text === null
      ? null
      : text.i18nMessage
        ? resolveMarkedText(text.i18nMessage, messages)
        : text.detail;
  return {
    groups,
    pick,
    /** The template the task is moving to, while its environment is made or woken. */
    pending:
      pick === null || pick._tag === "failed"
        ? null
        : { serverId: pick.serverId, template: pick.template },
    sentence,
    start,
    dismiss,
  };
}
