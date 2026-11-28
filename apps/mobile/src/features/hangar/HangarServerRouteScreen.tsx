import { useAtomValue } from "@effect/atom-react";
import { useNavigation, type StaticScreenProps } from "@react-navigation/native";
import type { HangarTemplate } from "@t3tools/client-runtime/hangar";
import * as Cause from "effect/Cause";
import { AsyncResult } from "effect/reactivity";
import { useGT } from "gt-react-native";
import { Linking, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { AppText as Text } from "../../components/ui/AppText";
import * as Dialog from "../../components/ui/Dialog";
import { ListActionRow } from "../../components/ui/ListActionRow";
import { ListChoiceRow } from "../../components/ui/ListChoiceRow";
import { ListRowLayout } from "../../components/ui/ListRowLayout";
import { ListSection } from "../../components/ui/ListSection";
import { ScreenScrollView as ScrollView } from "../../components/ui/ScreenScrollView";
import { hangar } from "../../hangar/state";
import { useAtomCommand } from "../../state/use-atom-command";
import { SettingsScreen } from "../settings/components/SettingsScreen";
import { leaveSettingsPage } from "../settings/settings-navigation";
import { workspaceHasColumns } from "../layout/workspace/workspace-selection-store";
import { HangarApprovalsSection } from "./HangarZoneSections";

type HangarServerRouteParams = { readonly serverId: string };

const failureText = (result: AsyncResult.AsyncResult<unknown, unknown>): string | null => {
  if (!AsyncResult.isFailure(result)) return null;
  const error = Cause.squash(result.cause);
  return error instanceof Error ? error.message : String(error);
};

/** One Hangar server: its templates, how new cloud threads share environments, and its console. */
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
          <HangarTemplatesSection serverId={serverId} />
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
          {server ? <HangarApprovalsSection serverId={serverId} userId={server.userId} /> : null}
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

/** The server's templates: what a new task can run on, picked under "Environment" in the task. */
function HangarTemplatesSection({ serverId }: { readonly serverId: string }) {
  const gt = useGT();
  const templates = useAtomValue(hangar.templatesAtom(serverId));
  const options = AsyncResult.getOrElse(templates, () => [] as ReadonlyArray<HangarTemplate>);
  const failure = failureText(templates);
  return (
    <ListSection
      title={gt("Templates")}
      footer={gt(
        "Choose a template under Environment when you start a new thread. Hangar creates its cloud environment, and you manage instances in Hangar.",
      )}
    >
      {options.map((option) => (
        <View key={option.name} className="bg-grouped-card">
          <ListRowLayout
            icon="cloud"
            label={option.name}
            {...(option.description ? { description: option.description } : {})}
          />
        </View>
      ))}
      {options.length === 0 ? (
        <Text className="px-4 py-3 text-sm text-foreground-muted">
          {failure ?? gt("This Hangar server offers no templates yet.")}
        </Text>
      ) : null}
    </ListSection>
  );
}
