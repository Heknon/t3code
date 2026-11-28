import { useAtomValue } from "@effect/atom-react";
import {
  hangarZoneHoldsApps,
  hangarZoneSizeParts,
  hangarZoneTone,
  isHangarZoneLive,
  sortHangarZones,
} from "@t3tools/client-runtime/hangar";
import type { HangarZone, HangarZoneApproval, HangarZoneSize } from "@t3tools/hangar/protocol";
import { BoxIcon } from "lucide-react";
import { AsyncResult } from "effect/reactivity";
import { T, useGT, Var } from "gt-react";
import { useState } from "react";

import { hangar } from "~/hangar/state";
import { useClientSettings } from "~/hooks/useSettings";
import { useAtomCommand } from "~/state/use-atom-command";
import { requestConfirmDialog } from "~/confirmDialog";
import { formatUpcomingTimestamp } from "~/timestampFormat";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { Input } from "../ui/input";
import { Spinner } from "../ui/spinner";
import { toastManager } from "../ui/toast";
import { hangarFailureText } from "./hangarText";

export function useHangarZoneSizeText() {
  const gt = useGT();
  return (size: HangarZoneSize): string =>
    hangarZoneSizeParts(size)
      .map((part) => {
        switch (part.kind) {
          case "cpus":
            return gt("{count, plural, one {{count} CPU} other {{count} CPUs}}", {
              count: part.count,
            });
          case "memory":
            return part.text;
          case "pods":
            return gt("{count, plural, one {{count} pod} other {{count} pods}}", {
              count: part.count,
            });
          case "unit":
            // Units are the zone provider's own words, such as devices or vms.
            return `${part.count} ${part.count === 1 ? part.unit.replace(/s$/, "") : part.unit}`;
        }
      })
      .join(" · ");
}

function useZoneStateLabel() {
  const gt = useGT();
  return (state: string): string => {
    switch (state) {
      case "pending":
        return gt("Waiting for approval", { $context: "cloud zone state" });
      case "provisioning":
        return gt("Setting up", { $context: "cloud zone state" });
      case "ready":
        return gt("Ready", { $context: "cloud zone state" });
      case "checkpoint":
        return gt("Needs an answer", { $context: "cloud zone state" });
      case "releasing":
        return gt("Releasing", { $context: "cloud zone state" });
      case "released":
        return gt("Released", { $context: "cloud zone state" });
      case "denied":
        return gt("Denied", { $context: "cloud zone state" });
      case "failed":
        return gt("Failed", { $context: "cloud zone state" });
      default:
        return state;
    }
  };
}

/** What a zone is, in words: the provider's description of its kind, or the built-in name. */
function useZoneKindText() {
  const gt = useGT();
  return (zone: HangarZone): string =>
    zone.kind === "namespace"
      ? gt("Kubernetes namespace")
      : zone.kind === "compose"
        ? gt("Compose network")
        : (zone.kindInfo?.description ?? zone.kind);
}

const errorText = (value: unknown) => (value instanceof Error ? value.message : String(value));

/**
 * An environment's zones: what each is, its state, approvals it waits for, its lifetime checkpoint,
 * its apps, and Keep and Release. Live zones first; released and denied ones fold away.
 */
export function HangarZoneList(props: {
  readonly serverId: string;
  readonly envId: string;
  readonly zones: ReadonlyArray<HangarZone>;
}) {
  const sorted = sortHangarZones(props.zones);
  const live = sorted.filter(isHangarZoneLive);
  const past = sorted.filter((zone) => !isHangarZoneLive(zone));
  return (
    <div className="flex flex-col gap-2">
      {live.length === 0 ? (
        <p className="text-muted-foreground text-xs">
          <T>
            No zones. The agent asks for one with hangar-zone when it needs a place to deploy, test
            or debug; small requests are granted at once, larger ones wait for an approver.
          </T>
        </p>
      ) : (
        live.map((zone) => (
          <HangarZoneCard
            key={zone.zoneId}
            serverId={props.serverId}
            envId={props.envId}
            zone={zone}
          />
        ))
      )}
      {past.length > 0 ? (
        <details className="text-muted-foreground text-xs">
          <summary className="cursor-pointer select-none">
            <T>
              Past zones (<Var>{past.length}</Var>)
            </T>
          </summary>
          <ul className="mt-1 flex flex-col gap-1">
            {past.map((zone) => (
              <li key={zone.zoneId} className="truncate">
                <span className="font-mono">{zone.handle ?? zone.zoneId}</span>
                {" · "}
                {zone.message ?? zone.reason}
              </li>
            ))}
          </ul>
        </details>
      ) : null}
    </div>
  );
}

function HangarZoneCard(props: {
  readonly serverId: string;
  readonly envId: string;
  readonly zone: HangarZone;
}) {
  const { zone } = props;
  const gt = useGT();
  const stateLabel = useZoneStateLabel();
  const kindText = useZoneKindText();
  const sizeText = useHangarZoneSizeText();
  const timestampFormat = useClientSettings((settings) => settings.timestampFormat);
  const [busy, setBusy] = useState<null | "keep" | "release" | "extend">(null);
  const [extendReason, setExtendReason] = useState("");
  const release = useAtomCommand(hangar.releaseZone);
  const keep = useAtomCommand(hangar.keepZone);
  const extend = useAtomCommand(hangar.extendZone);
  const target = { serverId: props.serverId, envId: props.envId, zoneId: zone.zoneId };
  const usable = zone.state === "ready" || zone.state === "checkpoint";
  const withApps = hangarZoneHoldsApps(zone);
  const pending = zone.pending.filter((request) => request.state === "pending");
  const options = Object.entries(zone.options ?? {});
  const upcoming = (iso: string) => formatUpcomingTimestamp(iso, timestampFormat);

  const run = async (
    action: NonNullable<typeof busy>,
    command: () => Promise<AsyncResult.AsyncResult<unknown, unknown>>,
    success: string,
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
    } else {
      toastManager.add({ type: "success", title: success });
    }
  };

  const confirmRelease = async () => {
    const confirmed = await requestConfirmDialog(
      withApps
        ? gt("Release {zone}?\nHangar removes everything deployed in it, and nothing else.", {
            zone: zone.handle ?? zone.zoneId,
          })
        : gt("Release {zone}?\nIt goes back to its provider and the agent loses access to it.", {
            zone: zone.handle ?? zone.zoneId,
          }),
      { variant: "destructive" },
    );
    if (confirmed === true) void run("release", () => release(target), gt("Zone released"));
  };

  return (
    <article className="flex flex-col gap-2.5 rounded-lg border border-border bg-card p-3">
      <header className="flex items-start gap-2">
        <BoxIcon className="mt-0.5 size-3.5 shrink-0 text-muted-foreground" />
        <div className="min-w-0 flex-1 space-y-0.5">
          <div className="truncate font-medium text-sm leading-5">
            {zone.handle ?? gt("Requested zone")}
          </div>
          <div className="line-clamp-2 text-muted-foreground text-xs leading-4">
            {[
              kindText(zone),
              sizeText(zone.size),
              ...options.map(([name, value]) => `${name} ${value}`),
              ...(zone.provider ? [gt("from {provider}", { provider: zone.provider })] : []),
            ].join(" · ")}
          </div>
        </div>
        <Badge variant={hangarZoneTone(zone.state)} size="sm" className="mt-0.5 shrink-0">
          {stateLabel(zone.state)}
        </Badge>
      </header>
      <p className="text-foreground/80 text-xs leading-4">“{zone.reason}”</p>

      {pending.map((request) => (
        <HangarZoneRequest
          key={request.id}
          serverId={props.serverId}
          request={request}
          decideBy={upcoming(request.decideBy)}
        />
      ))}

      {zone.checkpoint?.waitingFor === "agent" ? (
        <div className="flex flex-col gap-2 rounded-md border border-warning/30 bg-warning/6 p-2.5">
          <p className="font-medium text-xs leading-4">
            {gt(
              "Reached its lifetime: extend it by {time} or it is released with everything in it.",
              {
                time: upcoming(zone.checkpoint.respondBy),
              },
            )}
          </p>
          <div className="flex gap-2">
            <Input
              size="sm"
              value={extendReason}
              onChange={(event) => setExtendReason(event.target.value)}
              placeholder={gt("Why it needs more time")}
              aria-label={gt("Why it needs more time")}
            />
            <Button
              size="xs"
              disabled={busy !== null || extendReason.trim() === ""}
              onClick={() =>
                void run(
                  "extend",
                  () => extend({ ...target, by: "4h", reason: extendReason.trim() }),
                  gt("Asked for 4 more hours"),
                )
              }
            >
              {busy === "extend" ? <Spinner /> : null}
              <T>Extend 4 hours</T>
            </Button>
          </div>
        </div>
      ) : null}

      {(zone.state === "failed" || zone.state === "denied") && zone.message ? (
        <p className="text-destructive-foreground text-xs leading-4">{zone.message}</p>
      ) : null}

      {usable && withApps ? (
        <HangarZoneApps serverId={props.serverId} envId={props.envId} zoneId={zone.zoneId} />
      ) : null}
      {usable && !withApps ? (
        <p className="text-muted-foreground text-xs leading-4">
          <T>
            The agent reaches it with <code>hangar-zone connect</code>.
          </T>
        </p>
      ) : null}

      {usable || zone.state === "pending" ? (
        <footer className="-mx-3 -mb-3 flex items-center gap-2 border-border/60 border-t px-3 py-1.5">
          <span className="me-auto min-w-0 truncate text-2xs text-muted-foreground">
            {zone.keepUntil
              ? gt("Kept until {time} after the environment goes idle", {
                  time: upcoming(zone.keepUntil),
                })
              : zone.expiresAt && zone.state === "ready"
                ? gt("Checkpoint {time}", { time: upcoming(zone.expiresAt) })
                : null}
          </span>
          {usable ? (
            <Button
              size="xs"
              variant="ghost"
              disabled={busy !== null}
              onClick={() =>
                void run("keep", () => keep({ ...target, duration: "4h" }), gt("Kept for 4 hours"))
              }
            >
              {busy === "keep" ? <Spinner /> : null}
              <T>Keep 4 hours</T>
            </Button>
          ) : null}
          <Button
            size="xs"
            variant="ghost-destructive"
            disabled={busy !== null}
            onClick={() => void confirmRelease()}
          >
            {busy === "release" ? <Spinner /> : null}
            {zone.state === "pending" ? <T>Withdraw</T> : <T>Release</T>}
          </Button>
        </footer>
      ) : null}
    </article>
  );
}

/**
 * A request on the zone waiting for an approver: what it asks and what it is past, with Approve and
 * Deny when Hangar says this person decides it.
 */
function HangarZoneRequest(props: {
  readonly serverId: string;
  readonly request: HangarZoneApproval;
  readonly decideBy: string;
}) {
  const { request } = props;
  const gt = useGT();
  const approvals = useAtomValue(hangar.approvalsAtom(props.serverId));
  const decide = useAtomCommand(hangar.decideZoneRequest);
  const [busy, setBusy] = useState<null | "approve" | "deny">(null);
  const decides = approvals?.items.some((item) => item.id === request.id) === true;
  const run = async (approve: boolean) => {
    setBusy(approve ? "approve" : "deny");
    const result = await decide({ serverId: props.serverId, requestId: request.id, approve });
    setBusy(null);
    const failure = hangarFailureText(result);
    toastManager.add(
      failure === null
        ? { type: "success", title: approve ? gt("Approved") : gt("Denied") }
        : { type: "error", title: gt("Hangar refused that"), description: errorText(failure) },
    );
  };
  return (
    <div className="flex flex-col gap-1.5 rounded-md border border-warning/30 bg-warning/6 p-2.5">
      <p className="font-medium text-xs leading-4">
        {decides
          ? request.type === "create"
            ? gt("Needs your approval by {time}", { time: props.decideBy })
            : request.type === "extend"
              ? gt("Asks for more time; decide by {time}", { time: props.decideBy })
              : gt("Asks for more capacity; decide by {time}", { time: props.decideBy })
          : request.type === "create"
            ? gt("An approver decides by {time}", { time: props.decideBy })
            : request.type === "extend"
              ? gt("More time asked; an approver decides by {time}", { time: props.decideBy })
              : gt("More capacity asked; an approver decides by {time}", {
                  time: props.decideBy,
                })}
      </p>
      <ul className="list-disc space-y-0.5 ps-4 text-muted-foreground text-xs leading-4">
        {request.exceeds.split("; ").map((line) => (
          <li key={line}>{line}</li>
        ))}
      </ul>
      {decides ? (
        <div className="flex justify-end gap-1.5 pt-0.5">
          <Button
            size="xs"
            variant="ghost"
            disabled={busy !== null}
            onClick={() => void run(false)}
          >
            {busy === "deny" ? <Spinner /> : null}
            <T>Deny</T>
          </Button>
          <Button size="xs" disabled={busy !== null} onClick={() => void run(true)}>
            {busy === "approve" ? <Spinner /> : null}
            <T>Approve</T>
          </Button>
        </div>
      ) : null}
    </div>
  );
}

function HangarZoneApps(props: {
  readonly serverId: string;
  readonly envId: string;
  readonly zoneId: string;
}) {
  const gt = useGT();
  const apps = useAtomValue(hangar.zoneAppsAtom(props));
  const appState = (state: string) =>
    state === "deploying"
      ? gt("Deploying", { $context: "zone app state" })
      : state === "ready"
        ? gt("Ready", { $context: "zone app state" })
        : state === "degraded"
          ? gt("Degraded", { $context: "zone app state" })
          : state === "failed"
            ? gt("Failed", { $context: "zone app state" })
            : state;
  const list = AsyncResult.getOrElse(apps, () => undefined);
  if (list === undefined) return null;
  if (list.length === 0) {
    return (
      <p className="text-muted-foreground text-xs leading-4">
        <T>
          Nothing deployed yet. The agent deploys with <code>hangar-zone deploy</code>.
        </T>
      </p>
    );
  }
  return (
    <ul className="flex flex-col gap-1.5">
      {list.map((app) => (
        <li key={app.name} className="min-w-0">
          <div className="flex items-center gap-1.5">
            <span className="truncate font-medium text-xs leading-4">{app.name}</span>
            <Badge
              variant={hangarZoneTone(app.state === "deploying" ? "provisioning" : app.state)}
              size="sm"
            >
              {appState(app.state)}
            </Badge>
          </div>
          <div className="truncate text-2xs text-muted-foreground leading-4">
            {app.objects.map((object) => `${object.kind}/${object.name}`).join(", ")}
          </div>
        </li>
      ))}
    </ul>
  );
}
