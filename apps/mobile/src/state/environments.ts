import { useAtomValue } from "@effect/atom-react";
import {
  connectionCatalogDisplayUrl,
  connectionCatalogGateway,
  hasRelayRoute,
  type ConnectionGateway,
  type EnvironmentPresentation as BaseEnvironmentPresentation,
} from "@t3tools/client-runtime/connection";
import { hangarCloudLabel } from "@t3tools/client-runtime/hangar";
import { useMessages } from "gt-react-native";
import type { ComposerEnvironmentCandidate } from "@t3tools/client-runtime/composerThreadItems";
import { type EnvironmentId, resolveEnvironmentMachineKind } from "@t3tools/contracts";

import { environmentCatalog } from "../connection/catalog";
import { m, type MessageResolver } from "../i18n/messages";
import { environmentPresentations } from "./presentation";

export interface EnvironmentPresentation extends BaseEnvironmentPresentation {
  readonly environmentId: EnvironmentId;
  readonly label: string;
  readonly displayUrl: string | null;
  readonly relayManaged: boolean;
  /** A cloud thread's instance, named by its template and left out of lists of machines. */
  readonly cloud?: ConnectionGateway;
}

export function projectEnvironmentPresentation(
  environmentId: EnvironmentId,
  presentation: BaseEnvironmentPresentation,
  resolve: MessageResolver = m,
): EnvironmentPresentation {
  const cloud = connectionCatalogGateway(presentation.entry);
  return {
    ...presentation,
    environmentId,
    label:
      cloud === undefined
        ? presentation.entry.target.label
        : hangarCloudLabel(cloud.template, resolve),
    displayUrl: connectionCatalogDisplayUrl(presentation.entry),
    relayManaged: hasRelayRoute(presentation.entry),
    ...(cloud === undefined ? {} : { cloud }),
  };
}

export function useEnvironments() {
  const resolve = useMessages();
  const catalog = useAtomValue(environmentCatalog.catalogValueAtom);
  const networkStatus = useAtomValue(environmentCatalog.networkStatusValueAtom);
  const presentationById = useAtomValue(environmentPresentations.presentationsAtom);

  const environments = [...presentationById.entries()].map(([environmentId, presentation]) =>
    projectEnvironmentPresentation(environmentId, presentation, resolve),
  );

  return {
    isReady: catalog.isReady,
    networkStatus,
    environments,
    presentationById,
  };
}

/** The user's machines as `@` mention candidates, drawn with their machine kind. */
export function useMentionableEnvironments(): ReadonlyArray<ComposerEnvironmentCandidate> {
  const { environments } = useEnvironments();
  return environments.map((environment) => ({
    environmentId: environment.environmentId,
    label: environment.label,
    machine: resolveEnvironmentMachineKind(environment.serverConfig),
  }));
}
