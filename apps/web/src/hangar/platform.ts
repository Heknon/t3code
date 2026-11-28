import { Hangar } from "@t3tools/client-runtime/hangar";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";

import { gatewayTokens } from "./gatewayTokens";

const STORAGE_KEY = "t3code:hangar-servers:v1";
const ServersJson = Schema.fromJsonString(Schema.Array(Hangar.HangarServerRecord));
const decodeServers = Schema.decodeUnknownOption(ServersJson);
const encodeServers = Schema.encodeSync(ServersJson);

// The list of servers only; their API tokens live in the connection credential store.
const layerServerStore = Layer.succeed(
  Hangar.HangarServerStore,
  Hangar.HangarServerStore.of({
    load: Effect.sync(() => {
      try {
        const raw = window.localStorage.getItem(STORAGE_KEY);
        return raw === null ? [] : Option.getOrElse(decodeServers(raw), () => []);
      } catch {
        return [];
      }
    }),
    save: Effect.fn("HangarServerStore.save")(function* (servers) {
      yield* Effect.sync(() => {
        try {
          window.localStorage.setItem(STORAGE_KEY, encodeServers(servers));
        } catch {
          // Storage can be unavailable (private windows); the list then lasts for this page.
        }
      });
    }),
  }),
);

export const layer = Hangar.layerGatewayAuthorization.pipe(
  Layer.provideMerge(Hangar.layer),
  Layer.provide(layerServerStore),
  Layer.provide(Layer.succeed(Hangar.HangarGatewayTokenRegistry, gatewayTokens)),
);
