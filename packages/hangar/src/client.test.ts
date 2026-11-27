import { describe, expect, it } from "@effect/vitest";

import { feedServerSentEvents } from "./client.ts";
import { HangarGatewayTokens } from "./gateway.ts";

describe("feedServerSentEvents", () => {
  it("emits each status event's data across chunk boundaries and ignores other events", () => {
    const chunks = [
      'event: status\ndata: {"a":1}\n',
      "\nevent: ping\ndata: x\n\nevent: sta",
      'tus\r\ndata: {"a":\ndata: 2}\n\n',
    ];
    let state = { buffer: "", event: "", data: [] as ReadonlyArray<string> };
    const out: Array<string> = [];
    for (const chunk of chunks) {
      const [next, events] = feedServerSentEvents(state, chunk);
      state = next;
      out.push(...events);
    }
    expect(out).toEqual(['{"a":1}', '{"a":\n2}']);
  });
});

describe("HangarGatewayTokens", () => {
  it("adds the current token to HTTP and WebSocket URLs of a gateway origin only", () => {
    const tokens = new HangarGatewayTokens();
    tokens.set("wss://env-1--t3-server.gw.test/", "t1", 0);
    expect(tokens.decorate("https://env-1--t3-server.gw.test/api/x?a=1")).toBe(
      "https://env-1--t3-server.gw.test/api/x?a=1&hangar_token=t1",
    );
    expect(tokens.decorate("wss://env-1--t3-server.gw.test/ws")).toBe(
      "wss://env-1--t3-server.gw.test/ws?hangar_token=t1",
    );
    expect(tokens.decorate("https://other.test/api")).toBe("https://other.test/api");
    tokens.set("https://env-1--t3-server.gw.test", "t2", 0);
    expect(tokens.decorate("https://env-1--t3-server.gw.test/")).toBe(
      "https://env-1--t3-server.gw.test/?hangar_token=t2",
    );
  });
});
