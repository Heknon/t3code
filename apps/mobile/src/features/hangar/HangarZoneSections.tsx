import { useAtomValue } from "@effect/atom-react";
import type { HangarZoneApproval } from "@t3tools/client-runtime/hangar";
import * as Cause from "effect/Cause";
import { AsyncResult } from "effect/reactivity";
import { useGT, useMessages } from "gt-react-native";
import { useState } from "react";
import { View } from "react-native";

import * as Dialog from "../../components/ui/Dialog";
import { ListActionRow } from "../../components/ui/ListActionRow";
import { ListRowLayout } from "../../components/ui/ListRowLayout";
import { ListSection } from "../../components/ui/ListSection";
import { hangar } from "../../hangar/state";
import { useAtomCommand } from "../../state/use-atom-command";
import { hangarZoneSummary } from "./hangarPresentation";

const failureText = (result: AsyncResult.AsyncResult<unknown, unknown>): string | null => {
  if (!AsyncResult.isFailure(result)) return null;
  const error = Cause.squash(result.cause);
  return error instanceof Error ? error.message : String(error);
};

/** Zone requests this user decides on the server, with Approve and Deny. Hidden for others. */
export function HangarApprovalsSection(props: {
  readonly serverId: string;
  readonly userId: string;
}) {
  const gt = useGT();
  const approvals = useAtomValue(hangar.approvalsAtom(props.serverId));
  if (approvals === undefined || (!approvals.approver && approvals.items.length === 0)) return null;
  return (
    <ListSection title={gt("Zone approvals")}>
      {approvals.items.length === 0 ? (
        <View collapsable={false} className="bg-grouped-card">
          <ListRowLayout icon="checkmark.circle" label={gt("Nothing to decide")} />
        </View>
      ) : (
        approvals.items.map((request) => (
          <ApprovalRows
            key={request.id}
            serverId={props.serverId}
            self={props.userId}
            request={request}
          />
        ))
      )}
    </ListSection>
  );
}

function ApprovalRows(props: {
  readonly serverId: string;
  readonly self: string;
  readonly request: HangarZoneApproval;
}) {
  const { request } = props;
  const gt = useGT();
  const messages = useMessages();
  const decide = useAtomCommand(hangar.decideZoneRequest, { reportFailure: false });
  const [busy, setBusy] = useState<null | "approve" | "deny">(null);
  const run = async (approve: boolean) => {
    setBusy(approve ? "approve" : "deny");
    const result = await decide({ serverId: props.serverId, requestId: request.id, approve });
    setBusy(null);
    const failure = failureText(result);
    if (failure !== null) Dialog.alert(gt("Hangar refused that"), failure);
  };
  const what =
    request.size !== undefined
      ? hangarZoneSummary(
          {
            kind: request.kind ?? "",
            ...(request.kindDescription
              ? { kindInfo: { description: request.kindDescription } }
              : {}),
            size: request.size,
            ...(request.options ? { options: request.options } : {}),
          },
          messages,
        )
      : (request.kindDescription ?? request.kind ?? "");
  return (
    <View collapsable={false}>
      <View collapsable={false} className="bg-grouped-card">
        <ListRowLayout
          icon="exclamationmark.circle"
          label={gt("{owner}: “{reason}”", { owner: request.owner, reason: request.reason })}
          description={[what, ...request.exceeds.split("; ")].filter(Boolean).join("\n")}
        />
      </View>
      {request.owner === props.self ? null : (
        <>
          <ListActionRow
            icon="checkmark.circle"
            label={gt("Approve")}
            loading={busy === "approve"}
            disabled={busy !== null}
            onPress={() => void run(true)}
          />
          <ListActionRow
            icon="xmark.circle.fill"
            tone="danger"
            label={gt("Deny")}
            loading={busy === "deny"}
            disabled={busy !== null}
            onPress={() => void run(false)}
          />
        </>
      )}
    </View>
  );
}
