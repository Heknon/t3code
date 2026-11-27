import { useAtomValue } from "@effect/atom-react";
import type { HangarEnvironment, HangarEnvironmentState } from "@t3tools/hangar/protocol";
import * as Cause from "effect/Cause";
import { AsyncResult } from "effect/reactivity";
import { T, useGT, Var } from "gt-react";
import { useState } from "react";

import { hangar } from "~/hangar/state";
import { useAtomCommand } from "~/state/use-atom-command";
import { requestConfirmDialog } from "~/confirmDialog";
import { Alert, AlertDescription, AlertTitle } from "../ui/alert";
import { Button } from "../ui/button";
import { Spinner } from "../ui/spinner";
import { toastManager } from "../ui/toast";

export function useHangarStateLabel() {
  const gt = useGT();
  return (state: HangarEnvironmentState): string => {
    switch (state) {
      case "pending":
        return gt("Queued", { $context: "cloud environment state" });
      case "provisioning":
        return gt("Provisioning", { $context: "cloud environment state" });
      case "bootstrapping":
        return gt("Setting up", { $context: "cloud environment state" });
      case "ready":
        return gt("Ready", { $context: "cloud environment state" });
      case "stopping":
        return gt("Stopping", { $context: "cloud environment state" });
      case "stopped":
        return gt("Stopped", { $context: "cloud environment state" });
      case "failed":
        return gt("Failed", { $context: "cloud environment state" });
      case "deleted":
        return gt("Deleted", { $context: "cloud environment state" });
    }
  };
}

export const hangarFailureText = (result: AsyncResult.AsyncResult<unknown, unknown>) =>
  AsyncResult.isFailure(result) ? Cause.squash(result.cause) : null;

const errorText = (value: unknown) => (value instanceof Error ? value.message : String(value));

/** State, the provider's last message (for a failed environment, its bootstrap error) and actions. */
export function HangarEnvironmentDetails({
  serverId,
  environment: listed,
}: {
  readonly serverId: string;
  readonly environment: HangarEnvironment;
}) {
  const gt = useGT();
  const stateLabel = useHangarStateLabel();
  const live = useAtomValue(hangar.environmentAtom(serverId, listed.envId));
  const environment = AsyncResult.getOrElse(live, () => listed);
  const [busy, setBusy] = useState<null | "start" | "stop" | "delete" | "connect">(null);
  const start = useAtomCommand(hangar.startEnvironment);
  const stop = useAtomCommand(hangar.stopEnvironment);
  const remove = useAtomCommand(hangar.deleteEnvironment);
  const connect = useAtomCommand(hangar.connect, { label: "add Hangar environment to T3 Code" });
  const target = { serverId, envId: environment.envId };

  const run = async (
    action: NonNullable<typeof busy>,
    command: () => Promise<AsyncResult.AsyncResult<unknown, unknown>>,
  ) => {
    setBusy(action);
    const result = await command();
    setBusy(null);
    const failure = hangarFailureText(result);
    if (failure !== null) {
      toastManager.add({
        type: "error",
        title: gt("Hangar refused that"),
        description: errorText(failure),
      });
    } else if (action === "connect") {
      toastManager.add({ type: "success", title: gt("Added to T3 Code") });
    }
  };

  const confirmDelete = async () => {
    const confirmed = await requestConfirmDialog(
      gt("Delete {environment}?\nIts disk and everything on it are deleted in Hangar.", {
        environment: environment.envId,
      }),
      { variant: "destructive" },
    );
    if (confirmed === true) void run("delete", () => remove(target));
  };

  return (
    <div className="mt-2 flex flex-col gap-3">
      <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1 text-muted-foreground text-xs">
        <dt>
          <T>State</T>
        </dt>
        <dd>
          {stateLabel(environment.state)}
          {environment.phase ? ` · ${environment.phase}` : ""}
        </dd>
        <dt>
          <T>Provider</T>
        </dt>
        <dd>{environment.provider}</dd>
        <dt>
          <T>Created</T>
        </dt>
        <dd>{new Date(environment.createdAt).toLocaleString()}</dd>
        <dt>
          <T>Last active</T>
        </dt>
        <dd>{new Date(environment.lastActiveAt).toLocaleString()}</dd>
      </dl>
      {environment.state === "failed" && environment.message ? (
        <Alert variant="error">
          <AlertTitle>
            <T>Setup failed</T>
          </AlertTitle>
          <AlertDescription>
            <T>
              <Var>{environment.message}</Var>
            </T>
          </AlertDescription>
        </Alert>
      ) : null}
      <div className="flex flex-wrap gap-2">
        {environment.state === "ready" ? (
          <Button
            size="sm"
            disabled={busy !== null}
            onClick={() => void run("connect", () => connect(target))}
          >
            {busy === "connect" ? <Spinner /> : null}
            <T>Add to T3 Code</T>
          </Button>
        ) : null}
        {environment.state === "stopped" || environment.state === "failed" ? (
          <Button
            size="sm"
            variant="outline"
            disabled={busy !== null}
            onClick={() => void run("start", () => start(target))}
          >
            {busy === "start" ? <Spinner /> : null}
            <T>Start</T>
          </Button>
        ) : null}
        {environment.state === "ready" || environment.state === "bootstrapping" ? (
          <Button
            size="sm"
            variant="outline"
            disabled={busy !== null}
            onClick={() => void run("stop", () => stop(target))}
          >
            {busy === "stop" ? <Spinner /> : null}
            <T>Stop</T>
          </Button>
        ) : null}
        <Button
          size="sm"
          variant="ghost-destructive"
          disabled={busy !== null}
          onClick={() => void confirmDelete()}
        >
          {busy === "delete" ? <Spinner /> : null}
          <T>Delete</T>
        </Button>
      </div>
    </div>
  );
}
