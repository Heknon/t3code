import { RegistryContext } from "@effect/atom-react";
import { scopeProjectRef } from "@t3tools/client-runtime/environment";
import { type HangarCloudChoice, hangarCloudRepositoryUrl } from "@t3tools/client-runtime/hangar";
import type { ScopedProjectRef } from "@t3tools/contracts";
import { useContext } from "react";

import { useHandleNewThread } from "../hooks/useHandleNewThread";
import { useScratchProject } from "../hooks/useScratchProject";
import { readProject } from "../state/entities";
import { cloudPicks } from "./state";

/**
 * Opens a new thread's draft with a cloud template picked: the draft starts where a new thread
 * would, and moves to the template's environment once it is ready.
 */
export function useStartCloudThread() {
  const registry = useContext(RegistryContext);
  const { defaultProjectRef, handleNewThread } = useHandleNewThread();
  const { openScratchProject, scratchEnvironmentId } = useScratchProject();
  return async (choice: HangarCloudChoice, projectRef?: ScopedProjectRef | null) => {
    let target = projectRef ?? defaultProjectRef;
    if (target === null) {
      const environmentId = scratchEnvironmentId(null);
      const scratch = environmentId === null ? null : await openScratchProject(environmentId);
      if (scratch === null) return;
      target = scopeProjectRef(scratch.environmentId, scratch.id);
    }
    const created = await handleNewThread(target);
    if (created === null) return;
    void cloudPicks.start(registry, created.draftId, {
      ...choice,
      repoUrl: hangarCloudRepositoryUrl(readProject(target)),
    });
  };
}
