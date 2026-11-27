import { msg } from "gt-i18n";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";

import { translatableDetail } from "../errors/translatable.ts";
import type { ConnectionGateway } from "./catalog.ts";
import { ConnectionBlockedError, type ConnectionAttemptError } from "./model.ts";

/**
 * Makes sure requests to a gateway route carry a current gateway token before the connection
 * authorizes with T3 Code itself. The token lives outside the connection: HTTP and WebSocket
 * transports add it per request, so renewing it never touches an open socket.
 */
export class ConnectionGatewayAuthorization extends Context.Service<
  ConnectionGatewayAuthorization,
  {
    readonly authorize: (gateway: ConnectionGateway) => Effect.Effect<void, ConnectionAttemptError>;
  }
>()("@t3tools/client-runtime/connection/gateway/ConnectionGatewayAuthorization") {}

export const authorizeGatewayRoute = Effect.fn("clientRuntime.connection.gateway.authorize")(
  function* (
    service: Option.Option<ConnectionGatewayAuthorization["Service"]>,
    gateway: ConnectionGateway | undefined,
  ) {
    if (gateway === undefined) return;
    if (Option.isNone(service)) {
      return yield* new ConnectionBlockedError({
        reason: "unsupported",
        ...translatableDetail(msg("This app cannot connect to Hangar environments yet.")),
      });
    }
    yield* service.value.authorize(gateway);
  },
);
