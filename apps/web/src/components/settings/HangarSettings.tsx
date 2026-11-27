import { useAtomValue } from "@effect/atom-react";
import { hangarStateTone } from "@t3tools/client-runtime/hangar";
import type { Hangar } from "@t3tools/client-runtime/hangar";
import type { HangarEnvironment } from "@t3tools/hangar/protocol";
import { AsyncResult } from "effect/reactivity";
import { T, useGT, Var } from "gt-react";
import { CloudIcon } from "lucide-react";
import { useState } from "react";

import { hangar } from "~/hangar/state";
import { useAtomCommand } from "~/state/use-atom-command";
import { requestConfirmDialog } from "~/confirmDialog";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { Input } from "../ui/input";
import { Spinner } from "../ui/spinner";
import { toastManager } from "../ui/toast";
import { HangarCloudDialog } from "../hangar/HangarCloudDialog";
import { HangarEnvironmentDetails, useHangarStateLabel } from "../hangar/HangarEnvironmentDetails";
import { SettingsRow, SettingsSection } from "./settingsLayout";

const failureMessage = (result: { readonly _tag: string; readonly cause?: unknown }) =>
  result._tag === "Failure" && result.cause instanceof Object && "toString" in result.cause
    ? String(result.cause)
    : null;

export function HangarSettings() {
  const gt = useGT();
  const servers = useAtomValue(hangar.serversValueAtom);
  const [url, setUrl] = useState("");
  const [token, setToken] = useState("");
  const [busy, setBusy] = useState(false);
  const addServer = useAtomCommand(hangar.addServer, {
    label: "add Hangar server",
    // The input holds the API token; keep it out of the console.
    reportFailure: false,
    reportDefect: false,
  });

  const submit = async () => {
    if (busy || url.trim() === "" || token.trim() === "") return;
    setBusy(true);
    const result = await addServer({ url, token });
    setBusy(false);
    if (AsyncResult.isSuccess(result)) {
      setUrl("");
      setToken("");
      return;
    }
    toastManager.add({
      type: "error",
      title: gt("Could not add the Hangar server"),
      description: failureMessage(result) ?? undefined,
    });
  };

  return (
    <SettingsSection title={gt("Hangar")} icon={<CloudIcon />} id="hangar">
      {servers.map((server) => (
        <HangarServerRows key={server.id} server={server} />
      ))}
      <SettingsRow
        title={gt("Add a Hangar server")}
        description={
          <T>
            Hangar runs cloud environments for T3 Code. Enter its URL and an API token from your
            Hangar operator.
          </T>
        }
      >
        <form
          className="mt-2 flex flex-col gap-2 sm:flex-row"
          onSubmit={(event) => {
            event.preventDefault();
            void submit();
          }}
        >
          <Input
            aria-label={gt("Hangar URL")}
            placeholder="https://hangar.example.com"
            value={url}
            onChange={(event) => setUrl(event.currentTarget.value)}
          />
          <Input
            aria-label={gt("Hangar API token")}
            placeholder={gt("API token")}
            type="password"
            autoComplete="off"
            value={token}
            onChange={(event) => setToken(event.currentTarget.value)}
          />
          <Button type="submit" disabled={busy || url.trim() === "" || token.trim() === ""}>
            {busy ? <Spinner /> : null}
            <T>Add</T>
          </Button>
        </form>
      </SettingsRow>
    </SettingsSection>
  );
}

function HangarServerRows({ server }: { readonly server: Hangar.HangarServerRecord }) {
  const gt = useGT();
  const environments = useAtomValue(hangar.environmentsAtom(server.id));
  const removeServer = useAtomCommand(hangar.removeServer);
  const [creating, setCreating] = useState(false);
  const [expanded, setExpanded] = useState<string | null>(null);

  const remove = async () => {
    const confirmed = await requestConfirmDialog(
      gt(
        "Remove {name} from this device?\nIts environments keep running in Hangar. Environments you added to T3 Code stop connecting until you add the server again.",
        { name: server.instanceName },
      ),
      { variant: "destructive" },
    );
    if (confirmed === true) void removeServer(server.id);
  };

  const rows = AsyncResult.getOrElse(environments, () => [] as ReadonlyArray<HangarEnvironment>);
  return (
    <>
      <SettingsRow
        title={server.instanceName}
        description={
          <T>
            <Var>{server.url}</Var> · signed in as <Var>{server.userId}</Var>
          </T>
        }
        control={
          <div className="flex gap-2">
            <Button size="sm" onClick={() => setCreating(true)}>
              <T>New cloud environment</T>
            </Button>
            <Button size="sm" variant="ghost" onClick={() => void remove()}>
              <T>Remove</T>
            </Button>
          </div>
        }
      />
      {AsyncResult.isFailure(environments) && rows.length === 0 ? (
        <SettingsRow
          title={gt("Could not list environments")}
          description={failureMessage(environments) ?? undefined}
        />
      ) : null}
      {AsyncResult.isInitial(environments) ? (
        <SettingsRow title={<Spinner />} />
      ) : rows.length === 0 && AsyncResult.isSuccess(environments) ? (
        <SettingsRow title={gt("No environments yet")} />
      ) : null}
      {rows.map((environment) => (
        <HangarEnvironmentRow
          key={environment.envId}
          serverId={server.id}
          environment={environment}
          expanded={expanded === environment.envId}
          onToggle={() =>
            setExpanded((current) => (current === environment.envId ? null : environment.envId))
          }
        />
      ))}
      <HangarCloudDialog
        open={creating}
        onOpenChange={setCreating}
        serverId={server.id}
        startThread={false}
      />
    </>
  );
}

function HangarEnvironmentRow({
  serverId,
  environment,
  expanded,
  onToggle,
}: {
  readonly serverId: string;
  readonly environment: HangarEnvironment;
  readonly expanded: boolean;
  readonly onToggle: () => void;
}) {
  const stateLabel = useHangarStateLabel();
  return (
    <SettingsRow
      title={
        <button type="button" className="text-left" onClick={onToggle}>
          {environment.template ? `${environment.template} · ` : ""}
          {environment.envId}
        </button>
      }
      status={
        <Badge variant={hangarStateTone(environment.state)} size="sm">
          {stateLabel(environment.state)}
        </Badge>
      }
    >
      {expanded ? <HangarEnvironmentDetails serverId={serverId} environment={environment} /> : null}
    </SettingsRow>
  );
}
