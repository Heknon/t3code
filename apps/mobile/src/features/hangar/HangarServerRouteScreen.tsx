import { useAtomValue } from "@effect/atom-react";
import { useNavigation, type StaticScreenProps } from "@react-navigation/native";
import {
  type HangarEnvironment,
  type HangarTemplate,
  hangarStateTone,
} from "@t3tools/client-runtime/hangar";
import * as Cause from "effect/Cause";
import { AsyncResult } from "effect/reactivity";
import { useGT, useMessages } from "gt-react-native";
import { useState } from "react";
import { View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { AppActivityIndicator } from "../../components/ui/AppActivityIndicator";
import { AppText as Text } from "../../components/ui/AppText";
import * as Dialog from "../../components/ui/Dialog";
import { ListActionRow } from "../../components/ui/ListActionRow";
import { ListChoiceRow } from "../../components/ui/ListChoiceRow";
import { ListRowLayout } from "../../components/ui/ListRowLayout";
import { ListSection } from "../../components/ui/ListSection";
import { ScreenScrollView as ScrollView } from "../../components/ui/ScreenScrollView";
import { hangar } from "../../hangar/state";
import { cn } from "../../lib/cn";
import { useAtomCommand } from "../../state/use-atom-command";
import { ConnectionFormField } from "../connection/ConnectionFormField";
import { SettingsScreen } from "../settings/components/SettingsScreen";
import { leaveSettingsPage } from "../settings/settings-navigation";
import { workspaceHasColumns } from "../layout/workspace/workspace-selection-store";
import { hangarStateLabel, hangarStatusSentence } from "./hangarPresentation";

type HangarServerRouteParams = { readonly serverId: string };

const NO_TEMPLATE = "";

const failureText = (result: AsyncResult.AsyncResult<unknown, unknown>): string | null => {
  if (!AsyncResult.isFailure(result)) return null;
  const error = Cause.squash(result.cause);
  return error instanceof Error ? error.message : String(error);
};

/** One Hangar server: its environments with their state and actions, and a form for a new one. */
export function HangarServerRouteScreen({ route }: StaticScreenProps<HangarServerRouteParams>) {
  const gt = useGT();
  const navigation = useNavigation();
  const insets = useSafeAreaInsets();
  const serverId = route.params.serverId;
  const server = useAtomValue(hangar.serversValueAtom).find((entry) => entry.id === serverId);
  const environments = useAtomValue(hangar.environmentsAtom(serverId));
  const removeServer = useAtomCommand(hangar.removeServer);
  const setEnvironmentScope = useAtomCommand(hangar.setEnvironmentScope);
  const scope = server?.environmentScope ?? "thread";
  const rows = AsyncResult.getOrElse(environments, () => [] as ReadonlyArray<HangarEnvironment>);

  const confirmRemove = () =>
    Dialog.confirm({
      title: gt("Remove {name} from this device?", { name: server?.instanceName ?? serverId }),
      message: gt(
        "Its environments keep running in Hangar. Environments you added to T3 Code stop connecting until you add the server again.",
      ),
      confirmText: gt("Remove"),
      destructive: true,
      onConfirm: () => {
        void removeServer(serverId).then(() =>
          leaveSettingsPage(navigation, workspaceHasColumns(), "SettingsEnvironments"),
        );
      },
    });

  return (
    <SettingsScreen title={server?.instanceName ?? gt("Hangar")}>
      <ScrollView
        contentInsetAdjustmentBehavior="automatic"
        keyboardShouldPersistTaps="handled"
        showsVerticalScrollIndicator={false}
        className="flex-1"
        contentContainerStyle={{
          paddingHorizontal: 16,
          paddingTop: 8,
          paddingBottom: Math.max(insets.bottom, 18) + 18,
        }}
      >
        <View collapsable={false} className="gap-6">
          {AsyncResult.isInitial(environments) ? (
            <View className="items-center py-6">
              <AppActivityIndicator size="small" colorClassName="accent-icon-muted" />
            </View>
          ) : AsyncResult.isFailure(environments) && rows.length === 0 ? (
            <Text className="px-1 text-sm text-danger-foreground">
              {gt("Could not list environments: {error}", {
                error: failureText(environments) ?? "",
              })}
            </Text>
          ) : rows.length === 0 ? (
            <Text className="px-1 text-sm text-foreground-muted">{gt("No environments yet")}</Text>
          ) : (
            rows.map((environment) => (
              <HangarEnvironmentCard
                key={environment.envId}
                serverId={serverId}
                environment={environment}
              />
            ))
          )}
          <NewHangarEnvironmentForm serverId={serverId} />
          <ListSection
            title={gt("Cloud environments")}
            footer={gt(
              "Per project, a new thread for a repository shares that repository's environment. Threads without a repository always get their own.",
            )}
          >
            <ListChoiceRow
              label={gt("Per thread")}
              selected={scope === "thread"}
              onPress={() => void setEnvironmentScope({ serverId, scope: "thread" })}
            />
            <ListChoiceRow
              separated
              label={gt("Per project")}
              selected={scope === "project"}
              onPress={() => void setEnvironmentScope({ serverId, scope: "project" })}
            />
          </ListSection>
          <ListSection>
            <ListActionRow
              icon="trash"
              tone="danger"
              label={gt("Remove Hangar server")}
              onPress={confirmRemove}
            />
          </ListSection>
        </View>
      </ScrollView>
    </SettingsScreen>
  );
}

type Busy = null | "start" | "stop" | "delete" | "connect";

function HangarEnvironmentCard({
  serverId,
  environment,
}: {
  readonly serverId: string;
  readonly environment: HangarEnvironment;
}) {
  const gt = useGT();
  const messages = useMessages();
  const status = useAtomValue(
    hangar.statusAtom({ kind: "hangar", serverId, envId: environment.envId }),
  );
  const [busy, setBusy] = useState<Busy>(null);
  const start = useAtomCommand(hangar.startEnvironment, { reportFailure: false });
  const stop = useAtomCommand(hangar.stopEnvironment, { reportFailure: false });
  const remove = useAtomCommand(hangar.deleteEnvironment, { reportFailure: false });
  const connect = useAtomCommand(hangar.connect, { reportFailure: false });
  const target = { serverId, envId: environment.envId };
  const tone = hangarStateTone(environment.state);

  const run = async (
    action: NonNullable<Busy>,
    command: () => Promise<AsyncResult.AsyncResult<unknown, unknown>>,
  ) => {
    setBusy(action);
    const result = await command();
    setBusy(null);
    const failure = failureText(result);
    if (failure !== null) Dialog.alert(gt("Hangar refused that"), failure);
  };

  const description =
    (status ? hangarStatusSentence(status, messages) : undefined) ??
    environment.problem?.message ??
    (environment.state === "failed" ? environment.message : undefined) ??
    environment.phase;
  return (
    <ListSection
      title={
        environment.template ? `${environment.template} · ${environment.envId}` : environment.envId
      }
    >
      <View collapsable={false} className="bg-grouped-card">
        <ListRowLayout
          icon="cloud"
          label={hangarStateLabel(environment.state, messages)}
          tone={tone === "error" ? "danger" : "default"}
          {...(description ? { description } : {})}
        />
      </View>
      {environment.state === "ready" ? (
        <ListActionRow
          icon="link"
          label={gt("Add to T3 Code")}
          loading={busy === "connect"}
          disabled={busy !== null}
          onPress={() => void run("connect", () => connect(target))}
        />
      ) : null}
      {environment.state === "stopped" || environment.state === "failed" ? (
        <ListActionRow
          icon="play"
          label={gt("Start")}
          loading={busy === "start"}
          disabled={busy !== null}
          onPress={() => void run("start", () => start(target))}
        />
      ) : null}
      {environment.state === "ready" || environment.state === "bootstrapping" ? (
        <ListActionRow
          icon="stop.fill"
          label={gt("Stop")}
          loading={busy === "stop"}
          disabled={busy !== null}
          onPress={() => void run("stop", () => stop(target))}
        />
      ) : null}
      <ListActionRow
        icon="trash"
        tone="danger"
        label={gt("Delete")}
        loading={busy === "delete"}
        disabled={busy !== null}
        onPress={() =>
          Dialog.confirm({
            title: gt("Delete {environment}?", { environment: environment.envId }),
            message: gt("Its disk and everything on it are deleted in Hangar."),
            confirmText: gt("Delete"),
            destructive: true,
            onConfirm: () => void run("delete", () => remove(target)),
          })
        }
      />
    </ListSection>
  );
}

function NewHangarEnvironmentForm({ serverId }: { readonly serverId: string }) {
  const gt = useGT();
  const templates = useAtomValue(hangar.templatesAtom(serverId));
  const [template, setTemplate] = useState(NO_TEMPLATE);
  const [repoUrl, setRepoUrl] = useState("");
  const [state, setState] = useState<
    | { readonly _tag: "idle" }
    | { readonly _tag: "creating" }
    | { readonly _tag: "waiting"; readonly envId: string; readonly reused: boolean }
    | { readonly _tag: "failed"; readonly message: string }
    | { readonly _tag: "connected"; readonly reused: boolean }
  >({ _tag: "idle" });
  const provision = useAtomCommand(hangar.provisionEnvironment, { reportFailure: false });
  const connectWhenReady = useAtomCommand(hangar.connectWhenReady, { reportFailure: false });
  const options = AsyncResult.getOrElse(templates, () => [] as ReadonlyArray<HangarTemplate>);
  const working = state._tag === "creating" || state._tag === "waiting";

  const submit = async () => {
    if (working) return;
    setState({ _tag: "creating" });
    const created = await provision({
      serverId,
      ...(template === NO_TEMPLATE ? {} : { template }),
      ...(repoUrl.trim() === "" ? {} : { repo: { url: repoUrl.trim() } }),
    });
    if (!AsyncResult.isSuccess(created)) {
      setState({ _tag: "failed", message: failureText(created) ?? "" });
      return;
    }
    // Creation returns at once; the environment comes up over the next minutes.
    const { environment, reused } = created.value;
    setState({ _tag: "waiting", envId: environment.envId, reused });
    const connected = await connectWhenReady({ serverId, envId: environment.envId });
    setState(
      AsyncResult.isSuccess(connected)
        ? { _tag: "connected", reused }
        : { _tag: "failed", message: failureText(connected) ?? "" },
    );
    if (AsyncResult.isSuccess(connected)) setRepoUrl("");
  };

  const note =
    state._tag === "waiting"
      ? state.reused
        ? gt("Using this repository's environment {environment}…", {
            environment: state.envId,
          })
        : gt("Creating {environment}… T3 Code adds it once it is ready.", {
            environment: state.envId,
          })
      : state._tag === "connected"
        ? state.reused
          ? gt("Connected to this repository's environment")
          : gt("Added to T3 Code")
        : state._tag === "failed"
          ? state.message || gt("Could not create the environment")
          : null;

  return (
    <View collapsable={false} className="gap-3">
      <ListSection title={gt("New cloud environment")}>
        <ListChoiceRow
          label={gt("No template")}
          selected={template === NO_TEMPLATE}
          onPress={() => setTemplate(NO_TEMPLATE)}
        />
        {options.map((option) => (
          <ListChoiceRow
            key={option.name}
            separated
            label={option.name}
            {...(option.description ? { description: option.description } : {})}
            selected={template === option.name}
            onPress={() => setTemplate(option.name)}
          />
        ))}
      </ListSection>
      <ConnectionFormField
        label={gt("Repository (optional)")}
        keyboardType="url"
        autoCapitalize="none"
        autoCorrect={false}
        placeholder="https://github.com/owner/repo"
        value={repoUrl}
        onChangeText={setRepoUrl}
      />
      <ListSection>
        <ListActionRow
          icon="plus"
          label={gt("Create environment")}
          loading={working}
          onPress={() => void submit()}
        />
      </ListSection>
      {note ? (
        <Text
          accessibilityLiveRegion="polite"
          className={cn(
            "px-1 text-sm leading-normal",
            state._tag === "failed" ? "text-danger-foreground" : "text-foreground-muted",
          )}
        >
          {note}
        </Text>
      ) : null}
    </View>
  );
}
