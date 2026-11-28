import { useAtomValue } from "@effect/atom-react";
import { Hangar } from "@t3tools/client-runtime/hangar";
import type { HangarTemplate } from "@t3tools/hangar/protocol";
import * as Cause from "effect/Cause";
import { AsyncResult } from "effect/reactivity";
import { T, useGT, useMessages, Var } from "gt-react";
import { CloudIcon } from "lucide-react";
import { useState } from "react";

import { currentClientMetadata } from "~/connection/platform";
import { hangar } from "~/hangar/state";
import { useAtomCommand } from "~/state/use-atom-command";
import { requestConfirmDialog } from "~/confirmDialog";
import { Button } from "../ui/button";
import { Input } from "../ui/input";
import { Spinner } from "../ui/spinner";
import { toastManager } from "../ui/toast";
import { Toggle, ToggleGroup } from "../ui/toggle-group";
import { HangarCloudDialog } from "../hangar/HangarCloudDialog";
import { hangarFailureText } from "../hangar/hangarText";
import { SettingsRow, SettingsSection } from "./settingsLayout";

export function HangarSettings() {
  const gt = useGT();
  const messages = useMessages();
  const servers = useAtomValue(hangar.serversValueAtom);
  const [url, setUrl] = useState("");
  // What the server at `url` offers, once it has said; `null` until then.
  const [signIn, setSignIn] = useState<{ readonly url: string; readonly password: boolean } | null>(
    null,
  );
  const [pickedMethod, setPickedMethod] = useState<Hangar.HangarSignInMethod | null>(null);
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const [token, setToken] = useState("");
  const [busy, setBusy] = useState(false);
  const discover = useAtomCommand(hangar.discoverServer, { reportFailure: false });
  const addServer = useAtomCommand(hangar.addServer, {
    label: "add Hangar server",
    // The inputs hold a password or an API token; keep them out of the console.
    reportFailure: false,
    reportDefect: false,
  });

  const offersPassword = signIn?.url === url.trim() ? signIn.password : null;
  const method = Hangar.hangarSignInMethod(offersPassword, pickedMethod);
  const input = Hangar.hangarAddServerInput(
    { url, method, username, password, token },
    Hangar.hangarDeviceTokenName(currentClientMetadata()),
  );

  const discoverUrl = async () => {
    const typed = url.trim();
    if (typed === "" || signIn?.url === typed) return;
    const result = await discover(typed);
    if (AsyncResult.isSuccess(result)) setSignIn({ url: typed, password: result.value.password });
  };

  const submit = async () => {
    if (busy || input === null) return;
    setBusy(true);
    const result = await addServer(input);
    setBusy(false);
    if (AsyncResult.isSuccess(result)) {
      setUrl("");
      setUsername("");
      setPassword("");
      setToken("");
      setSignIn(null);
      return;
    }
    toastManager.add({
      type: "error",
      title: gt("Could not add the Hangar server"),
      description: AsyncResult.isFailure(result)
        ? Hangar.hangarAddServerErrorText(Cause.squash(result.cause), messages)
        : undefined,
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
            Hangar runs cloud environments for T3 Code. Enter its URL, then sign in or paste an API
            token from your Hangar operator.
          </T>
        }
        control={
          offersPassword === false ? null : (
            <ToggleGroup
              aria-label={gt("How to sign in to Hangar")}
              value={[method]}
              onValueChange={(next) => {
                const value = next[0];
                if (value === "password" || value === "token") setPickedMethod(value);
              }}
            >
              <Toggle value="password">{gt("Password", { $context: "sign-in method" })}</Toggle>
              <Toggle value="token">{gt("API token", { $context: "sign-in method" })}</Toggle>
            </ToggleGroup>
          )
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
            onBlur={() => void discoverUrl()}
          />
          {method === "token" ? (
            <Input
              aria-label={gt("Hangar API token")}
              placeholder={gt("API token")}
              type="password"
              autoComplete="off"
              value={token}
              onChange={(event) => setToken(event.currentTarget.value)}
            />
          ) : (
            <>
              <Input
                aria-label={gt("Hangar username")}
                placeholder={gt("Username")}
                autoComplete="username"
                value={username}
                onChange={(event) => setUsername(event.currentTarget.value)}
              />
              <Input
                aria-label={gt("Hangar password")}
                placeholder={gt("Password")}
                type="password"
                autoComplete="current-password"
                value={password}
                onChange={(event) => setPassword(event.currentTarget.value)}
              />
            </>
          )}
          <Button type="submit" disabled={busy || input === null}>
            {busy ? <Spinner /> : null}
            {method === "token" ? <T>Add</T> : <T>Sign in</T>}
          </Button>
        </form>
        {offersPassword === false ? (
          <p className="mt-1 text-muted-foreground text-xs">
            <T>This Hangar server signs in with API tokens only.</T>
          </p>
        ) : method === "password" ? (
          <p className="mt-1 text-muted-foreground text-xs">
            <T>
              T3 Code keeps an API token for this device, never your password. You can revoke it in
              Hangar.
            </T>
          </p>
        ) : null}
      </SettingsRow>
    </SettingsSection>
  );
}

function HangarServerRows({ server }: { readonly server: Hangar.HangarServerRecord }) {
  const gt = useGT();
  const templates = useAtomValue(hangar.templatesAtom(server.id));
  const removeServer = useAtomCommand(hangar.removeServer);
  const setEnvironmentScope = useAtomCommand(hangar.setEnvironmentScope);
  // The template the "New cloud environment" dialog opens with; null while it is closed.
  const [creating, setCreating] = useState<string | null>(null);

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

  const rows = AsyncResult.getOrElse(templates, () => [] as ReadonlyArray<HangarTemplate>);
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
            <Button size="sm" onClick={() => setCreating("")}>
              <T>New cloud environment</T>
            </Button>
            <Button
              size="sm"
              variant="ghost"
              render={<a href={hangarConsoleUrl(server)} target="_blank" rel="noreferrer" />}
            >
              <T>Open Hangar</T>
            </Button>
            <Button size="sm" variant="ghost" onClick={() => void remove()}>
              <T>Remove</T>
            </Button>
          </div>
        }
      />
      <SettingsRow
        title={gt("Cloud environments")}
        description={gt(
          "Per project, a new thread for a repository shares that repository's environment. Threads without a repository always get their own.",
        )}
        control={
          <ToggleGroup
            aria-label={gt("Cloud environments")}
            value={[server.environmentScope ?? "thread"]}
            onValueChange={(next) => {
              const scope = next[0];
              if (scope === "thread" || scope === "project") {
                void setEnvironmentScope({ serverId: server.id, scope });
              }
            }}
          >
            <Toggle value="thread">{gt("Per thread")}</Toggle>
            <Toggle value="project">{gt("Per project")}</Toggle>
          </ToggleGroup>
        }
      />
      {AsyncResult.isFailure(templates) && rows.length === 0 ? (
        <SettingsRow
          title={gt("Could not list templates")}
          description={hangarFailureText(templates) ?? undefined}
        />
      ) : null}
      {AsyncResult.isInitial(templates) ? <SettingsRow title={<Spinner />} /> : null}
      {rows.map((template) => (
        <SettingsRow
          key={template.name}
          title={<span className="font-mono text-xs">{template.name}</span>}
          description={template.description ?? null}
          control={
            <Button size="sm" variant="outline" onClick={() => setCreating(template.name)}>
              <T>New environment</T>
            </Button>
          }
        />
      ))}
      <HangarCloudDialog
        key={creating ?? ""}
        open={creating !== null}
        onOpenChange={(open) => !open && setCreating(null)}
        serverId={server.id}
        {...(creating ? { template: creating } : {})}
        startThread={false}
      />
    </>
  );
}

/** The Hangar console, served at the root of the broker's origin. */
const hangarConsoleUrl = (server: Hangar.HangarServerRecord) => new URL(server.apiBase).origin;
