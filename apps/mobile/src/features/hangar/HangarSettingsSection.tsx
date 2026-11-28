import { useAtomValue } from "@effect/atom-react";
import { useNavigation } from "@react-navigation/native";
import { useGT } from "gt-react-native";
import { View } from "react-native";

import { ListRow } from "../../components/ui/ListRow";
import { ListSection } from "../../components/ui/ListSection";
import { hangar } from "../../hangar/state";

/** The Hangar servers this device signed in to, on the Environments page. */
export function HangarSettingsSection() {
  const gt = useGT();
  const navigation = useNavigation();
  const servers = useAtomValue(hangar.serversValueAtom);
  return (
    <View collapsable={false} className="mt-6">
      <ListSection title={gt("Hangar")} footer={gt("Hangar runs cloud environments for T3 Code.")}>
        {servers.map((server) => (
          <ListRow
            key={server.id}
            icon="cloud"
            label={server.instanceName}
            description={gt("{url} · signed in as {user}", {
              url: server.url,
              user: server.userId,
            })}
            onPress={() => navigation.navigate("SettingsHangarServer", { serverId: server.id })}
          />
        ))}
        <ListRow
          icon="plus"
          label={gt("Add a Hangar server")}
          onPress={() => navigation.navigate("SettingsHangarNew")}
        />
      </ListSection>
    </View>
  );
}
