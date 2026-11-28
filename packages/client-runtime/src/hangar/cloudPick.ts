import type { EnvironmentId, RepositoryIdentity } from "@t3tools/contracts";
import { withoutRemoteUrlCredentials } from "@t3tools/shared/cloneUrl";
import {
  isHangarTransitionalState,
  type HangarEnvironment,
  type HangarTemplate,
} from "@t3tools/hangar/protocol";
import * as Cause from "effect/Cause";
import { AsyncResult, Atom, type AtomRegistry } from "effect/reactivity";
import { mFallback, msg } from "gt-i18n";
import type { MFunctionType } from "gt-i18n/types";

import { type MarkedText, translatableDetail } from "../errors/translatable.ts";
import {
  type AtomCommandResult,
  isAtomCommandInterrupted,
  runAtomCommand,
} from "../state/runtime.ts";
import type { createHangarAtoms } from "./atoms.ts";
import {
  hangarStatusText,
  type HangarProvisionedEnvironment,
  type HangarServerRecord,
} from "./service.ts";

/** The template a draft asked to run on, while T3 Code makes or wakes its environment. */
export interface HangarCloudChoice {
  readonly serverId: string;
  readonly template: string;
}

export type HangarCloudPick = HangarCloudChoice &
  (
    | { readonly _tag: "provisioning" }
    | { readonly _tag: "waiting"; readonly envId: string; readonly reused: boolean }
    /** Added to T3 Code; the draft moves there once the environment lists its project. */
    | { readonly _tag: "connected"; readonly envId: string; readonly environmentId: EnvironmentId }
    | { readonly _tag: "failed"; readonly message: string }
  );

/** How a draft's cloud environment comes about, as steps the flow can be tested against. */
export interface HangarCloudPickSteps {
  readonly provision: (
    input: HangarCloudChoice & { readonly repoUrl: string | null },
  ) => Promise<AtomCommandResult<HangarProvisionedEnvironment, unknown>>;
  readonly connect: (
    input: HangarCloudChoice & { readonly envId: string },
  ) => Promise<AtomCommandResult<EnvironmentId, unknown>>;
  readonly remember: (choice: HangarCloudChoice) => void;
  readonly read: () => HangarCloudPick | null;
  readonly write: (pick: HangarCloudPick) => void;
}

const failureMessage = (result: { readonly cause: Cause.Cause<unknown> }): string => {
  const error = Cause.squash(result.cause);
  return error instanceof Error ? error.message : String(error);
};

/**
 * Creates (or, per project, reuses) the template's environment and adds it to T3 Code. A newer
 * pick, or the person choosing a machine, replaces the state, and this one then stops writing.
 */
export async function runHangarCloudPick(
  choice: HangarCloudChoice & { readonly repoUrl: string | null },
  steps: HangarCloudPickSteps,
): Promise<void> {
  const { serverId, template } = choice;
  let latest: HangarCloudPick = { _tag: "provisioning", serverId, template };
  steps.write(latest);
  const advance = (next: HangarCloudPick) => {
    if (steps.read() !== latest) return false;
    latest = next;
    steps.write(next);
    return true;
  };
  const fail = (result: AtomCommandResult<unknown, unknown>) =>
    result._tag === "Failure" && !isAtomCommandInterrupted(result)
      ? advance({ _tag: "failed", serverId, template, message: failureMessage(result) })
      : false;
  const provisioned = await steps.provision(choice);
  if (provisioned._tag !== "Success") return void fail(provisioned);
  const envId = provisioned.value.environment.envId;
  if (!advance({ _tag: "waiting", serverId, template, envId, reused: provisioned.value.reused })) {
    return;
  }
  const connected = await steps.connect({ serverId, template, envId });
  if (connected._tag !== "Success") return void fail(connected);
  if (advance({ _tag: "connected", serverId, template, envId, environmentId: connected.value })) {
    steps.remember({ serverId, template });
  }
}

/** A Hangar server's templates, as "Run on" lists them under the server. */
export interface HangarCloudTemplateGroup {
  readonly serverId: string;
  readonly serverName: string;
  readonly templates: ReadonlyArray<HangarTemplate>;
}

const NO_TEMPLATES: ReadonlyArray<HangarTemplate> = [];

/** One cloud pick per draft, kept while the person leaves the draft and comes back. */
export function createHangarCloudPicks(hangar: ReturnType<typeof createHangarAtoms>) {
  /** The templates each signed-in server offers; a server that offers none, or fails, is left out. */
  const templateGroupsAtom = Atom.make((get): ReadonlyArray<HangarCloudTemplateGroup> =>
    get(hangar.serversValueAtom).flatMap((server) => {
      const templates = AsyncResult.getOrElse(
        get(hangar.templatesAtom(server.id)),
        () => NO_TEMPLATES,
      );
      return templates.length === 0
        ? []
        : [{ serverId: server.id, serverName: server.instanceName, templates }];
    }),
  ).pipe(Atom.withLabel("hangar-cloud-template-groups"));
  const pickAtom = Atom.family((draftKey: string) =>
    Atom.make<HangarCloudPick | null>(null).pipe(
      Atom.keepAlive,
      Atom.withLabel(`hangar-cloud-pick:${draftKey}`),
    ),
  );
  const quiet = { reportFailure: false } as const;
  return {
    templateGroupsAtom,
    pickAtom,
    start: (
      registry: AtomRegistry.AtomRegistry,
      draftKey: string,
      choice: HangarCloudChoice & { readonly repoUrl: string | null },
    ) =>
      runHangarCloudPick(choice, {
        provision: (input) =>
          runAtomCommand(
            registry,
            hangar.provisionEnvironment,
            {
              serverId: input.serverId,
              template: input.template,
              ...(input.repoUrl === null ? {} : { repo: { url: input.repoUrl } }),
            },
            quiet,
          ),
        connect: (input) => runAtomCommand(registry, hangar.connectWhenReady, input, quiet),
        remember: (input) => void runAtomCommand(registry, hangar.rememberTemplate, input, quiet),
        read: () => registry.get(pickAtom(draftKey)),
        write: (pick) => registry.set(pickAtom(draftKey), pick),
      }),
    clear: (registry: AtomRegistry.AtomRegistry, draftKey: string) =>
      registry.set(pickAtom(draftKey), null),
  };
}

/** What the composer says while a cloud pick is under way, or why it failed. */
export function hangarCloudPickText(
  pick: HangarCloudPick,
  environment: HangarEnvironment | undefined,
): { readonly detail: string; readonly i18nMessage?: MarkedText } {
  switch (pick._tag) {
    case "provisioning":
      return translatableDetail(msg("Creating the cloud environment…"));
    case "waiting":
      return environment !== undefined && isHangarTransitionalState(environment.state)
        ? hangarStatusText({
            _tag: "waking",
            state: environment.state,
            ...(environment.phase ? { phase: environment.phase } : {}),
          })
        : translatableDetail(msg("Connecting to the cloud environment…"));
    case "connected":
      return translatableDetail(msg("Opening the project in the cloud environment…"));
    case "failed":
      return { detail: pick.message };
  }
}

/** How a cloud environment is named wherever a machine's name would show. */
export const hangarCloudLabel = (
  template: string | undefined,
  resolve: MFunctionType = mFallback,
): string =>
  template === undefined || template === ""
    ? resolve(msg("Cloud", { $context: "where a thread runs: a cloud environment" }))
    : resolve(msg("Cloud · {template}", { template }));

/**
 * The template a new cloud thread starts from without the person choosing: the one they used
 * last, else the first a server offers.
 */
export function preferredHangarCloudChoice(
  servers: ReadonlyArray<Pick<HangarServerRecord, "id" | "lastTemplate">>,
  templatesFor: (serverId: string) => ReadonlyArray<{ readonly name: string }>,
): HangarCloudChoice | null {
  const remembered = servers.find((server) => server.lastTemplate !== undefined);
  if (remembered?.lastTemplate !== undefined) {
    return { serverId: remembered.id, template: remembered.lastTemplate };
  }
  for (const server of servers) {
    const first = templatesFor(server.id)[0];
    if (first !== undefined) return { serverId: server.id, template: first.name };
  }
  return null;
}

/** The repository a cloud environment clones for a project, without any login in its URL. */
export function hangarCloudRepositoryUrl(
  project: { readonly repositoryIdentity?: RepositoryIdentity | null | undefined } | null,
): string | null {
  const identity = project?.repositoryIdentity;
  // `origin` is the person's own remote when it differs from the upstream the locator names.
  const url = identity?.origin?.remoteUrl ?? identity?.locator.remoteUrl;
  return url === undefined ? null : withoutRemoteUrlCredentials(url);
}
