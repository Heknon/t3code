import { HangarGatewayTokens } from "@t3tools/client-runtime/hangar";

/** One per app: the runtime's `fetch` and WebSocket constructor read it on every request. */
export const gatewayTokens = new HangarGatewayTokens();
