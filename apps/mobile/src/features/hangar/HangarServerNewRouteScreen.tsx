import {
  hangarAddServerErrorText,
  hangarAddServerInput,
  hangarDeviceTokenName,
  hangarSignInMethod,
  type HangarSignInMethod,
} from "@t3tools/client-runtime/hangar/sign-in";
import { AsyncResult } from "effect/reactivity";
import * as Cause from "effect/Cause";
import Constants from "expo-constants";
import { useNavigation } from "@react-navigation/native";
import { useGT, useMessages } from "gt-react-native";
import { useState } from "react";
import { View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { AppText as Text } from "../../components/ui/AppText";
import { ListChoiceRow } from "../../components/ui/ListChoiceRow";
import { ListSection } from "../../components/ui/ListSection";
import { ScreenScrollView as ScrollView } from "../../components/ui/ScreenScrollView";
import { hangar } from "../../hangar/state";
import { authClientMetadata } from "../../lib/authClientMetadata";
import { cn } from "../../lib/cn";
import { useAtomCommand } from "../../state/use-atom-command";
import { ConnectionFormField } from "../connection/ConnectionFormField";
import { SettingsScreen } from "../settings/components/SettingsScreen";
import { leaveSettingsPage } from "../settings/settings-navigation";
import { workspaceHasColumns } from "../layout/workspace/workspace-selection-store";

/** Adds a Hangar server: signs in with a password (keeping only a device token) or a pasted token. */
export function HangarServerNewRouteScreen() {
  const gt = useGT();
  const messages = useMessages();
  const navigation = useNavigation();
  const insets = useSafeAreaInsets();
  const [url, setUrl] = useState("");
  const [signIn, setSignIn] = useState<{ readonly url: string; readonly password: boolean } | null>(
    null,
  );
  const [pickedMethod, setPickedMethod] = useState<HangarSignInMethod | null>(null);
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const [token, setToken] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const discover = useAtomCommand(hangar.discoverServer, { reportFailure: false });
  const addServer = useAtomCommand(hangar.addServer, {
    // The fields hold a password or an API token; keep them out of the logs.
    reportFailure: false,
    reportDefect: false,
  });

  const offersPassword = signIn?.url === url.trim() ? signIn.password : null;
  const method = hangarSignInMethod(offersPassword, pickedMethod);
  const input = hangarAddServerInput(
    { url, method, username, password, token },
    hangarDeviceTokenName(authClientMetadata(Constants.expoConfig?.version)),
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
    setError(null);
    const result = await addServer(input);
    setBusy(false);
    if (AsyncResult.isSuccess(result)) {
      leaveSettingsPage(navigation, workspaceHasColumns(), "SettingsEnvironments");
      return;
    }
    setError(
      AsyncResult.isFailure(result)
        ? hangarAddServerErrorText(Cause.squash(result.cause), messages)
        : gt("Could not add the Hangar server"),
    );
  };

  return (
    <SettingsScreen
      title={gt("Add a Hangar server")}
      actions={[
        {
          accessibilityLabel: method === "token" ? gt("Add") : gt("Sign in"),
          loading: busy,
          icon: "checkmark",
          disabled: busy || input === null,
          onPress: () => void submit(),
        },
      ]}
    >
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
        <View collapsable={false} className="gap-5">
          <ConnectionFormField
            label={gt("Hangar URL")}
            keyboardType="url"
            autoCapitalize="none"
            autoCorrect={false}
            placeholder="https://hangar.example.com"
            value={url}
            onChangeText={(value) => {
              setUrl(value);
              setError(null);
            }}
            onEndEditing={() => void discoverUrl()}
          />
          {offersPassword === false ? null : (
            <ListSection title={gt("Sign in with")}>
              <ListChoiceRow
                label={gt("Username and password")}
                selected={method === "password"}
                onPress={() => setPickedMethod("password")}
              />
              <ListChoiceRow
                label={gt("API token")}
                separated
                selected={method === "token"}
                onPress={() => setPickedMethod("token")}
              />
            </ListSection>
          )}
          {method === "token" ? (
            <ConnectionFormField
              label={gt("API token")}
              autoCapitalize="none"
              autoCorrect={false}
              secureTextEntry
              value={token}
              onChangeText={(value) => {
                setToken(value);
                setError(null);
              }}
              onSubmitEditing={() => void submit()}
            />
          ) : (
            <>
              <ConnectionFormField
                label={gt("Username")}
                autoCapitalize="none"
                autoCorrect={false}
                autoComplete="username"
                textContentType="username"
                value={username}
                onChangeText={(value) => {
                  setUsername(value);
                  setError(null);
                }}
              />
              <ConnectionFormField
                label={gt("Password")}
                autoCapitalize="none"
                autoCorrect={false}
                autoComplete="current-password"
                textContentType="password"
                secureTextEntry
                value={password}
                onChangeText={(value) => {
                  setPassword(value);
                  setError(null);
                }}
                onSubmitEditing={() => void submit()}
              />
            </>
          )}
          <Text
            accessibilityLiveRegion="polite"
            className={cn(
              "px-1 text-sm leading-normal",
              error ? "text-danger-foreground" : "text-foreground-muted",
            )}
          >
            {error ??
              (offersPassword === false
                ? gt("This Hangar server signs in with API tokens only.")
                : method === "password"
                  ? gt(
                      "T3 Code keeps an API token for this device, never your password. You can revoke it in Hangar.",
                    )
                  : gt("Paste an API token from your Hangar operator."))}
          </Text>
        </View>
      </ScrollView>
    </SettingsScreen>
  );
}
