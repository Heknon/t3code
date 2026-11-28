import { describe, expect, it } from "@effect/vitest";

import { feedServerSentEvents } from "./client.ts";
import { HangarGatewayRejectedError, HangarGatewayTokens } from "./gateway.ts";

describe("feedServerSentEvents", () => {
  it("emits each event with its name across chunk boundaries", () => {
    const chunks = [
      'event: status\ndata: {"a":1}\n',
      "\nevent: ping\ndata: x\n\nevent: sta",
      'tus\r\ndata: {"a":\ndata: 2}\n\n',
    ];
    let state = { buffer: "", event: "", data: [] as ReadonlyArray<string> };
    const out: Array<{ event: string; data: string }> = [];
    for (const chunk of chunks) {
      const [next, events] = feedServerSentEvents(state, chunk);
      state = next;
      out.push(...events);
    }
    expect(out).toEqual([
      { event: "status", data: '{"a":1}' },
      { event: "ping", data: "x" },
      { event: "status", data: '{"a":\n2}' },
    ]);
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

describe("HangarGatewayTokens.fetch", () => {
  const gateway = "https://env-1--t3-server.gw.test";
  const marked = (status: number, marker?: string) =>
    new Response("{}", { status, headers: marker ? { "x-hangar-gateway": marker } : {} });

  const setup = (answers: Array<Response>, renewals: Array<boolean>) => {
    const tokens = new HangarGatewayTokens();
    tokens.set(gateway, "t1", 0);
    const seen: Array<string> = [];
    let renewCount = 0;
    tokens.setRenewer(gateway, async () => {
      renewCount += 1;
      const renewed = renewals.shift() ?? false;
      if (renewed) tokens.set(gateway, `t${renewCount + 1}`, 0);
      return renewed;
    });
    const fetch = tokens.fetch(async (input) => {
      seen.push(String(input));
      return answers.shift() ?? marked(500);
    });
    return { tokens, fetch, seen, renewCount: () => renewCount };
  };

  it("passes T3 Code's own 401 through untouched", async () => {
    const { fetch, renewCount } = setup([marked(401)], []);
    expect((await fetch(`${gateway}/api/x`)).status).toBe(401);
    expect(renewCount()).toBe(0);
  });

  it("renews a rejected gateway token once and retries with the new one", async () => {
    const { fetch, seen } = setup([marked(401, "token-rejected"), marked(200)], [true]);
    expect((await fetch(`${gateway}/api/x`)).status).toBe(200);
    expect(seen).toEqual([`${gateway}/api/x?hangar_token=t1`, `${gateway}/api/x?hangar_token=t2`]);
  });

  it("rejects as a gateway refusal when renewal fails or the retry is refused too", async () => {
    const failed = setup([marked(401, "token-rejected")], [false]);
    await expect(failed.fetch(`${gateway}/api/x`)).rejects.toBeInstanceOf(
      HangarGatewayRejectedError,
    );
    const refusedAgain = setup(
      [marked(401, "token-rejected"), marked(401, "token-rejected")],
      [true],
    );
    await expect(refusedAgain.fetch(`${gateway}/api/x`)).rejects.toMatchObject({
      rejection: "token-rejected",
    });
    expect(refusedAgain.renewCount()).toBe(1);
  });

  it("shares one renewal between requests rejected together", async () => {
    const { fetch, renewCount } = setup(
      [marked(401, "token-rejected"), marked(401, "token-rejected"), marked(200), marked(200)],
      [true],
    );
    const results = await Promise.all([fetch(`${gateway}/a`), fetch(`${gateway}/b`)]);
    expect(results.map((response) => response.status)).toEqual([200, 200]);
    expect(renewCount()).toBe(1);
  });

  it("records an unreachable environment and rejects without retrying", async () => {
    const { tokens, fetch, renewCount } = setup([marked(502, "upstream-unavailable")], []);
    await expect(fetch(`${gateway}/api/x`)).rejects.toMatchObject({
      rejection: "upstream-unavailable",
      status: 502,
    });
    expect(renewCount()).toBe(0);
    expect(tokens.takeUpstreamUnavailable(`${gateway}/`)).toBe(true);
    expect(tokens.takeUpstreamUnavailable(`${gateway}/`)).toBe(false);
  });
});
