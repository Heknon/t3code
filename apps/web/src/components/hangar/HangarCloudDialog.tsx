import { useAtomValue } from "@effect/atom-react";
import type { EnvironmentId } from "@t3tools/contracts";
import type { HangarEnvironment, HangarTemplate } from "@t3tools/hangar/protocol";
import { AsyncResult } from "effect/reactivity";
import { T, useGT, Var } from "gt-react";
import { useState } from "react";

import { hangar } from "~/hangar/state";
import { useNewThreadHandler } from "~/hooks/useHandleNewThread";
import { useScratchProject } from "~/hooks/useScratchProject";
import { useProjects } from "~/state/entities";
import { useAtomCommand } from "~/state/use-atom-command";
import { Alert, AlertDescription, AlertTitle } from "../ui/alert";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import {
  Dialog,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
} from "../ui/dialog";
import { Input } from "../ui/input";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../ui/select";
import { Spinner } from "../ui/spinner";
import { Switch } from "../ui/switch";
import { hangarStateTone } from "@t3tools/client-runtime/hangar";
import { hangarFailureText, useHangarStateLabel } from "./hangarText";

const NO_TEMPLATE = "";

type Step =
  | { readonly _tag: "form" }
  | { readonly _tag: "creating" }
  | { readonly _tag: "waiting"; readonly envId: string }
  | { readonly _tag: "failed"; readonly envId: string; readonly message: string }
  | { readonly _tag: "connected"; readonly envId: string; readonly environmentId: EnvironmentId };

/**
 * The "Cloud" target: creates a Hangar environment from a template (and optionally a repository),
 * follows its progress, adds it to T3 Code and, with `startThread`, opens a new thread there.
 */
export function HangarCloudDialog({
  open,
  onOpenChange,
  serverId: fixedServerId,
  template: initialTemplate,
  startThread,
}: {
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly serverId?: string;
  /** Preselected template; remount the dialog (`key`) to change it. */
  readonly template?: string;
  readonly startThread: boolean;
}) {
  const gt = useGT();
  const servers = useAtomValue(hangar.serversValueAtom);
  const [pickedServerId, setPickedServerId] = useState<string | null>(null);
  const serverId = fixedServerId ?? pickedServerId ?? servers[0]?.id ?? null;
  const [template, setTemplate] = useState(initialTemplate ?? NO_TEMPLATE);
  const [repoUrl, setRepoUrl] = useState("");
  const [repoRef, setRepoRef] = useState("");
  const [useRepoConfig, setUseRepoConfig] = useState(true);
  const [step, setStep] = useState<Step>({ _tag: "form" });
  const [error, setError] = useState<string | null>(null);
  const provision = useAtomCommand(hangar.provisionEnvironment);
  const [reused, setReused] = useState(false);
  const connectWhenReady = useAtomCommand(hangar.connectWhenReady);

  const close = (next: boolean) => {
    onOpenChange(next);
    if (!next) {
      setStep({ _tag: "form" });
      setError(null);
    }
  };

  const submit = async () => {
    if (serverId === null) return;
    setError(null);
    setStep({ _tag: "creating" });
    const repo = repoUrl.trim();
    const result = await provision({
      serverId,
      ...(template === NO_TEMPLATE ? {} : { template }),
      ...(repo === ""
        ? {}
        : {
            repo: { url: repo, ...(repoRef.trim() ? { ref: repoRef.trim() } : {}) },
            useRepoConfig,
          }),
    });
    if (AsyncResult.isSuccess(result)) {
      const envId = result.value.environment.envId;
      setReused(result.value.reused);
      setStep({ _tag: "waiting", envId });
      const connected = await connectWhenReady({ serverId, envId });
      if (AsyncResult.isSuccess(connected)) {
        setStep({ _tag: "connected", envId, environmentId: connected.value });
      } else {
        setStep({ _tag: "failed", envId, message: hangarFailureText(connected) ?? "" });
      }
      return;
    }
    setStep({ _tag: "form" });
    setError(hangarFailureText(result) ?? "");
  };

  return (
    <Dialog open={open} onOpenChange={close}>
      <DialogPopup className="sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>
            <T>New cloud environment</T>
          </DialogTitle>
          <DialogDescription>
            <T>Hangar creates an isolated machine that keeps running after you close this app.</T>
          </DialogDescription>
        </DialogHeader>
        <DialogPanel>
          {serverId === null ? (
            <T>Add a Hangar server in Settings → Connections first.</T>
          ) : step._tag === "form" || step._tag === "creating" ? (
            <form
              id="hangar-cloud-form"
              className="flex flex-col gap-3"
              onSubmit={(event) => {
                event.preventDefault();
                void submit();
              }}
            >
              {fixedServerId === undefined && servers.length > 1 ? (
                <Select
                  value={serverId}
                  onValueChange={(next) => typeof next === "string" && setPickedServerId(next)}
                >
                  <SelectTrigger aria-label={gt("Hangar server")}>
                    <SelectValue />
                  </SelectTrigger>
                  <SelectPopup>
                    {servers.map((server) => (
                      <SelectItem key={server.id} value={server.id}>
                        {server.instanceName}
                      </SelectItem>
                    ))}
                  </SelectPopup>
                </Select>
              ) : null}
              <TemplatePicker serverId={serverId} value={template} onChange={setTemplate} />
              <Input
                aria-label={gt("Repository URL")}
                placeholder={gt("Repository URL (optional)")}
                value={repoUrl}
                onChange={(event) => setRepoUrl(event.currentTarget.value)}
              />
              {repoUrl.trim() !== "" ? (
                <>
                  <Input
                    aria-label={gt("Branch, tag or commit")}
                    placeholder={gt("Branch, tag or commit (optional)")}
                    value={repoRef}
                    onChange={(event) => setRepoRef(event.currentTarget.value)}
                  />
                  <label className="flex items-center gap-2 text-sm">
                    <Switch checked={useRepoConfig} onCheckedChange={setUseRepoConfig} />
                    <T>Use the repository's own environment config</T>
                  </label>
                </>
              ) : null}
              {error ? (
                <Alert variant="error">
                  <AlertTitle>
                    <T>Hangar could not create the environment</T>
                  </AlertTitle>
                  <AlertDescription>{error}</AlertDescription>
                </Alert>
              ) : null}
            </form>
          ) : (
            <CloudProgress
              serverId={serverId}
              envId={step.envId}
              reused={reused}
              startThread={startThread}
              onDone={() => close(false)}
              connectedEnvironmentId={step._tag === "connected" ? step.environmentId : null}
              failure={step._tag === "failed" ? step.message : null}
            />
          )}
        </DialogPanel>
        {step._tag === "form" || step._tag === "creating" ? (
          <DialogFooter>
            <Button variant="ghost" onClick={() => close(false)}>
              <T>Cancel</T>
            </Button>
            <Button
              type="submit"
              form="hangar-cloud-form"
              disabled={serverId === null || step._tag === "creating"}
            >
              {step._tag === "creating" ? <Spinner /> : null}
              <T>Create</T>
            </Button>
          </DialogFooter>
        ) : null}
      </DialogPopup>
    </Dialog>
  );
}

function TemplatePicker({
  serverId,
  value,
  onChange,
}: {
  readonly serverId: string;
  readonly value: string;
  readonly onChange: (template: string) => void;
}) {
  const gt = useGT();
  const templates = AsyncResult.getOrElse(
    useAtomValue(hangar.templatesAtom(serverId)),
    () => [] as ReadonlyArray<HangarTemplate>,
  );
  const label = (name: string) =>
    name === NO_TEMPLATE
      ? gt("Default template")
      : (templates.find((t) => t.name === name)?.description ?? name);
  return (
    <Select value={value} onValueChange={(next) => typeof next === "string" && onChange(next)}>
      <SelectTrigger aria-label={gt("Template")}>
        <SelectValue>{(selected: string) => label(selected)}</SelectValue>
      </SelectTrigger>
      <SelectPopup>
        <SelectItem value={NO_TEMPLATE}>{label(NO_TEMPLATE)}</SelectItem>
        {templates.map((template) => (
          <SelectItem key={template.name} value={template.name}>
            {template.description ? `${template.name} · ${template.description}` : template.name}
          </SelectItem>
        ))}
      </SelectPopup>
    </Select>
  );
}

function CloudProgress({
  serverId,
  envId,
  reused,
  startThread,
  connectedEnvironmentId,
  failure,
  onDone,
}: {
  readonly serverId: string;
  readonly envId: string;
  readonly reused: boolean;
  readonly startThread: boolean;
  readonly connectedEnvironmentId: EnvironmentId | null;
  readonly failure: string | null;
  readonly onDone: () => void;
}) {
  const stateLabel = useHangarStateLabel();
  const events = useAtomValue(hangar.environmentAtom(serverId, envId));
  const environment: HangarEnvironment | null = AsyncResult.getOrElse(events, () => null);
  const newThread = useNewThreadHandler();
  const { startScratchThread } = useScratchProject();
  const projects = useProjects();
  const ready = environment?.state === "ready";
  const working = failure === null && connectedEnvironmentId === null;
  const project =
    connectedEnvironmentId === null
      ? undefined
      : projects.find((candidate) => candidate.environmentId === connectedEnvironmentId);

  const [starting, setStarting] = useState(false);
  // A repository becomes the environment's project; without one the thread starts without a project.
  const start = async () => {
    if (connectedEnvironmentId === null) return;
    setStarting(true);
    if (project) await newThread({ environmentId: project.environmentId, projectId: project.id });
    else await startScratchThread(connectedEnvironmentId);
    onDone();
  };

  return (
    <div className="flex flex-col gap-3">
      <div className="flex items-center gap-2 text-sm">
        {working ? <Spinner /> : null}
        <span className="font-mono text-xs">{envId}</span>
        {environment ? (
          <Badge variant={hangarStateTone(environment.state)} size="sm">
            {stateLabel(environment.state)}
          </Badge>
        ) : null}
      </div>
      {reused ? (
        <p className="text-muted-foreground text-sm">
          <T>This repository already has an environment, so the new thread shares it.</T>
        </p>
      ) : null}
      {environment?.phase && !ready && failure === null ? (
        <p className="text-muted-foreground text-sm">
          <T>
            Step: <Var>{environment.phase}</Var>
          </T>
        </p>
      ) : null}
      {working && ready ? (
        <p className="text-muted-foreground text-sm">
          <T>Connecting T3 Code…</T>
        </p>
      ) : null}
      {failure !== null ? (
        <Alert variant="error">
          <AlertTitle>
            <T>The environment did not become ready</T>
          </AlertTitle>
          {failure ? <AlertDescription>{failure}</AlertDescription> : null}
        </Alert>
      ) : null}
      {connectedEnvironmentId !== null ? (
        startThread ? (
          <div className="flex items-center justify-between gap-2 text-sm">
            <T>Connected to T3 Code.</T>
            <Button size="sm" disabled={starting} onClick={() => void start()}>
              {starting ? <Spinner /> : null}
              <T>Start thread</T>
            </Button>
          </div>
        ) : (
          <div className="flex items-center justify-between gap-2 text-sm">
            <T>Added to T3 Code.</T>
            <Button size="sm" onClick={onDone}>
              <T>Done</T>
            </Button>
          </div>
        )
      ) : null}
    </div>
  );
}
