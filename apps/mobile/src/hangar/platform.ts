import { Hangar } from "@t3tools/client-runtime/hangar";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";

import * as MobileSecureStorage from "../persistence/mobile-secure-storage";
import { gatewayTokens } from "./gatewayTokens";

const STORAGE_KEY = "t3code.hangar-servers.v1";
const ServersJson = Schema.fromJsonString(Schema.Array(Hangar.HangarServerRecord));
const decodeServers = Schema.decodeUnknownOption(ServersJson);
const encodeServers = Schema.encodeSync(ServersJson);

// The list of servers only; their API tokens live in the connection credential store.
const layerServerStore = Layer.effect(
  Hangar.HangarServerStore,
  Effect.gen(function* () {
    const storage = yield* MobileSecureStorage.MobileSecureStorage;
    return Hangar.HangarServerStore.of({
      load: storage.getItem(STORAGE_KEY).pipe(
        Effect.map((raw) => (raw === null ? [] : Option.getOrElse(decodeServers(raw), () => []))),
        Effect.orElseSucceed(() => []),
      ),
      save: Effect.fn("HangarServerStore.save")(function* (servers) {
        yield* storage
          .setItem(STORAGE_KEY, encodeServers(servers))
          .pipe(
            Effect.catch((error) =>
              Effect.logWarning("Could not save the Hangar server list.", { error: error.message }),
            ),
          );
      }),
    });
  }),
);

export const layer = Hangar.layerGatewayAuthorization.pipe(
  Layer.provideMerge(Hangar.layer),
  Layer.provide(layerServerStore),
  Layer.provide(Layer.succeed(Hangar.HangarGatewayTokenRegistry, gatewayTokens)),
);
