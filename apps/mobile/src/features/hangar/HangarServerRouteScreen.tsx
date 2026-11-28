import { useAtomValue } from "@effect/atom-react";
import { useNavigation, type StaticScreenProps } from "@react-navigation/native";
import type { HangarTemplate } from "@t3tools/client-runtime/hangar";
import * as Cause from "effect/Cause";
import { AsyncResult } from "effect/reactivity";
import { useGT } from "gt-react-native";
import { useState } from "react";
import { Linking, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { AppText as Text } from "../../components/ui/AppText";
import * as Dialog from "../../components/ui/Dialog";
import { ListActionRow } from "../../components/ui/ListActionRow";
import { ListChoiceRow } from "../../components/ui/ListChoiceRow";
import { ListSection } from "../../components/ui/ListSection";
import { ScreenScrollView as ScrollView } from "../../components/ui/ScreenScrollView";
import { hangar } from "../../hangar/state";
import { cn } from "../../lib/cn";
import { useAtomCommand } from "../../state/use-atom-command";
import { ConnectionFormField } from "../connection/ConnectionFormField";
import { SettingsScreen } from "../settings/components/SettingsScreen";
import { leaveSettingsPage } from "../settings/settings-navigation";
import { workspaceHasColumns } from "../layout/workspace/workspace-selection-store";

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
  const removeServer = useAtomCommand(hangar.removeServer);
  const setEnvironmentScope = useAtomCommand(hangar.setEnvironmentScope);
  const scope = server?.environmentScope ?? "thread";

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
            {server ? (
              <ListActionRow
                icon="globe"
                label={gt("Open Hangar")}
                onPress={() => void Linking.openURL(new URL(server.apiBase).origin)}
              />
            ) : null}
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
