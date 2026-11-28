import { useAtomValue } from "@effect/atom-react";
import type { Hangar } from "@t3tools/client-runtime/hangar";
import type { HangarZoneApproval } from "@t3tools/hangar/protocol";
import { useNavigate } from "@tanstack/react-router";
import { T, useGT } from "gt-react";
import { useEffect, useRef, useState } from "react";

import { hangar } from "~/hangar/state";
import { useClientSettings } from "~/hooks/useSettings";
import { useAtomCommand } from "~/state/use-atom-command";
import { formatUpcomingTimestamp } from "~/timestampFormat";
import { Button } from "../ui/button";
import { Input } from "../ui/input";
import { Spinner } from "../ui/spinner";
import { toastManager } from "../ui/toast";
import { hangarFailureText } from "./hangarText";
import { useHangarZoneSizeText } from "./HangarZones";

/**
 * Zone requests past what policy grants on its own, for the people who decide them. Hidden for
 * anyone who decides none.
 */
export function HangarApprovals(props: { readonly server: Hangar.HangarServerRecord }) {
  const approvals = useAtomValue(hangar.approvalsAtom(props.server.id));
  if (approvals === undefined || (!approvals.approver && approvals.items.length === 0)) return null;
  return (
    <div className="flex flex-col gap-2 border-border border-t px-4 py-3">
      <h4 className="font-medium text-sm">
        <T>Zone approvals</T>
      </h4>
      {approvals.items.length === 0 ? (
        <p className="text-muted-foreground text-xs">
          <T>Nothing to decide. Requests past what policy grants on its own show up here.</T>
        </p>
      ) : (
        approvals.items.map((request) => (
          <HangarApprovalCard
            key={request.id}
            serverId={props.server.id}
            self={props.server.userId}
            request={request}
          />
        ))
      )}
    </div>
  );
}

function HangarApprovalCard(props: {
  readonly serverId: string;
  readonly self: string;
  readonly request: HangarZoneApproval;
}) {
  const { request } = props;
  const gt = useGT();
  const sizeText = useHangarZoneSizeText();
  const timestampFormat = useClientSettings((settings) => settings.timestampFormat);
  const decide = useAtomCommand(hangar.decideZoneRequest);
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState<null | "approve" | "deny">(null);
  const own = request.owner === props.self;
  const what =
    request.type === "create"
      ? gt("A new zone")
      : request.type === "resize"
        ? gt("More for a zone")
        : gt("More time for a zone");
  const kind =
    request.kind === "namespace"
      ? gt("Kubernetes namespace")
      : request.kind === "compose"
        ? gt("Compose network")
        : (request.kindDescription ?? request.kind);
  const asks = [
    request.size ? sizeText(request.size) : null,
    request.until
      ? gt("until {time}", { time: formatUpcomingTimestamp(request.until, timestampFormat) })
      : null,
    ...Object.entries(request.options ?? {}).map(([name, value]) => `${name} ${value}`),
  ].filter((part): part is string => part !== null);

  const run = async (approve: boolean) => {
    setBusy(approve ? "approve" : "deny");
    const result = await decide({
      serverId: props.serverId,
      requestId: request.id,
      approve,
      ...(note.trim() ? { note: note.trim() } : {}),
    });
    setBusy(null);
    const failure = hangarFailureText(result);
    toastManager.add(
      failure === null
        ? { type: "success", title: approve ? gt("Approved") : gt("Denied") }
        : {
            type: "error",
            title: gt("Hangar refused that"),
            description: failure,
          },
    );
  };

  return (
    <article className="flex flex-col gap-2 rounded-lg border border-border p-3 text-xs">
      <header className="flex flex-wrap items-baseline justify-between gap-2">
        <div>
          <span className="font-medium text-sm">{what}</span>
          {kind ? <span className="text-muted-foreground">{`: ${kind}`}</span> : null}
          <div className="text-muted-foreground">
            {gt("for {owner} · {environment} · rule {rule}", {
              owner: request.owner,
              environment:
                request.repo
                  ?.replace(/\.git$/, "")
                  .split("/")
                  .slice(-2)
                  .join("/") ?? request.envId,
              rule: request.rule,
            })}
          </div>
        </div>
        <span className="text-muted-foreground">
          {gt("Decide by {time}", {
            time: formatUpcomingTimestamp(request.decideBy, timestampFormat),
          })}
        </span>
      </header>
      <p className="text-sm">“{request.reason}”</p>
      {asks.length > 0 ? (
        <p>
          <span className="text-muted-foreground">
            <T>Asks for</T>{" "}
          </span>
          {asks.join(" · ")}
        </p>
      ) : null}
      <ul className="list-disc ps-4 text-muted-foreground">
        {request.exceeds.split("; ").map((line) => (
          <li key={line}>{line}</li>
        ))}
      </ul>
      {own ? (
        <p className="text-muted-foreground">
          <T>This is your own request; another approver decides it.</T>
        </p>
      ) : (
        <div className="flex flex-wrap items-center gap-2">
          <Input
            size="sm"
            className="min-w-40 flex-1"
            value={note}
            onChange={(event) => setNote(event.target.value)}
            placeholder={gt("Note for them (optional)")}
            aria-label={gt("Note for them (optional)")}
          />
          <Button
            size="sm"
            variant="ghost"
            disabled={busy !== null}
            onClick={() => void run(false)}
          >
            {busy === "deny" ? <Spinner /> : null}
            <T>Deny</T>
          </Button>
          <Button size="sm" disabled={busy !== null} onClick={() => void run(true)}>
            {busy === "approve" ? <Spinner /> : null}
            <T>Approve</T>
          </Button>
        </div>
      )}
    </article>
  );
}

/**
 * Tells an approver when a zone request arrives on any of their Hangar servers, wherever they are
 * in T3 Code. Mounted once; follows each server's approvals stream.
 */
export function HangarApprovalsNotifier() {
  const servers = useAtomValue(hangar.serversValueAtom);
  return (
    <>
      {servers.map((server) => (
        <ServerApprovalsNotifier key={server.id} server={server} />
      ))}
    </>
  );
}

function ServerApprovalsNotifier(props: { readonly server: Hangar.HangarServerRecord }) {
  const gt = useGT();
  const navigate = useNavigate();
  const approvals = useAtomValue(hangar.approvalsAtom(props.server.id));
  // The first answer is what was already waiting; only requests after it are news.
  const seen = useRef<ReadonlySet<string> | null>(null);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- announces new requests through the toast manager, an external system
  useEffect(() => {
    if (approvals === undefined) return;
    const previous = seen.current;
    seen.current = new Set(approvals.items.map((request) => request.id));
    if (previous === null) return;
    for (const request of approvals.items) {
      if (previous.has(request.id) || request.owner === props.server.userId) continue;
      const toastId = toastManager.add({
        type: "info",
        title: gt("{owner}'s agent asks for a zone", { owner: request.owner }),
        description: request.reason,
        actionProps: {
          children: gt("Review"),
          onClick: () => {
            toastManager.close(toastId);
            void navigate({ to: "/settings/connections", hash: "hangar" });
          },
        },
      });
    }
  }, [approvals, gt, navigate, props.server.userId]);
  return null;
}
