import { HangarGatewayTokens } from "@t3tools/hangar/gateway";

/** One per page: the web runtime's `fetch` and WebSocket constructor read it on every request. */
export const gatewayTokens = new HangarGatewayTokens();
