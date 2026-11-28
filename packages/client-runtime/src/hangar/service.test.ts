import { describe, expect, it } from "@effect/vitest";
import { HangarRequestError } from "@t3tools/hangar/client";
import { HangarGatewayTokens } from "@t3tools/hangar/gateway";
import type { HangarEnvironment, HangarZone } from "@t3tools/hangar/protocol";
import { EnvironmentId } from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Stream from "effect/Stream";
import * as SubscriptionRef from "effect/SubscriptionRef";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientResponse from "effect/http/HttpClientResponse";

import {
  BearerConnectionCredential,
  BearerConnectionProfile,
  type ConnectionCatalogEntry,
} from "../connection/catalog.ts";
import { BearerConnectionTarget } from "../connection/model.ts";
import * as EnvironmentRegistry from "../connection/registry.ts";
import * as ConnectionCredentialStore from "../connection/credentialStore.ts";
import * as HangarService from "./service.ts";

const gateway = { kind: "hangar", serverId: "s1", envId: "env-1" } as const;
const key = HangarService.hangarEnvironmentKey("s1", "env-1");

const environment = (fields: Partial<HangarEnvironment>): HangarEnvironment => ({
  envId: "env-1",
  owner: "user",
  state: "ready",
  createdAt: "2026-11-27T00:00:00.000Z",
  lastActiveAt: "2026-11-27T00:00:00.000Z",
  provider: "kubernetes",
  ...fields,
});

const oom = { code: "out_of_memory", message: "Ran out of memory (limit 8 GB)." } as const;
const recovery = { attempt: 2, maxAttempts: 4, startedAt: "2026-11-27T00:00:00.000Z" } as const;

describe("hangarEnvironmentStatus", () => {
  it.each([
    ["healthy", environment({}), undefined],
    ["idle-stopped", environment({ state: "stopped" }), "stopped"],
    ["recovering", environment({ state: "bootstrapping", problem: oom, recovery }), "recovering"],
    ["recovering while ready", environment({ phase: "degraded", recovery }), "recovering"],
    ["gave up", environment({ state: "stopped", problem: oom }), "failed"],
    ["not recoverable", environment({ state: "failed", problem: oom }), "failed"],
    ["crash-looping runtime", environment({ phase: "degraded" }), "failed"],
    ["starting", environment({ state: "provisioning" }), "waking"],
    ["deleted", environment({ state: "deleted" }), "deleted"],
    ["gone", undefined, "deleted"],
  ])("maps %s", (_, input, expected) => {
    expect(HangarService.hangarEnvironmentStatus(input)?._tag).toBe(expected);
  });

  it("says what went down and how far Hangar's restarts are", () => {
    const status = HangarService.hangarEnvironmentStatus(
      environment({ state: "stopped", recovery: { ...recovery, lastProblem: oom } }),
    );
    expect(status && HangarService.hangarStatusText(status).detail).toBe(
      "Cloud environment went down: Ran out of memory (limit 8 GB). Restarting… (attempt 2 of 4)",
    );
    const gaveUp = HangarService.hangarEnvironmentStatus(
      environment({ state: "stopped", problem: oom }),
    );
    expect(gaveUp).toMatchObject({ _tag: "failed", detail: oom.message, problem: oom });
    expect(
      HangarService.hangarStatusText(
        HangarService.hangarEnvironmentStatus(
          environment({ state: "deleted", spec: { lifecycle: { ttl: "14d" } } }),
        )!,
      ).detail,
    ).toBe("This cloud environment was deleted after 14 days without use.");
  });
});

/** A broker that serves one environment: its current state, then `events` on the event stream. */
const makeBroker = (
  initial: HangarEnvironment,
  events: ReadonlyArray<HangarEnvironment>,
  endpointUrl = "wss://env-1--t3-server.gw.test",
  zoneEvents: ReadonlyArray<ReadonlyArray<HangarZone>> = [],
) => {
  const calls: Array<string> = [];
  let current = initial;
  const json = (request: Parameters<typeof HttpClientResponse.fromWeb>[0], body: unknown) =>
    HttpClientResponse.fromWeb(request, new Response(JSON.stringify(body), { status: 200 }));
  const http = HttpClient.make((request) =>
    Effect.sync(() => {
      const path = new URL(request.url).pathname;
      calls.push(`${request.method} ${path}`);
      if (path.endsWith(":start")) {
        current = environment({ state: "provisioning" });
        return json(request, current);
      }
      if (path.endsWith(":connect")) {
        if (current.state !== "ready") {
          return HttpClientResponse.fromWeb(
            request,
            new Response(JSON.stringify({ error: { code: "conflict", message: "not ready" } }), {
              status: 409,
            }),
          );
        }
        return json(request, {
          endpoints: [
            {
              runtime: "t3-server",
              kind: "ws",
              url: endpointUrl,
              token: "g1",
              expiresAt: "2099-01-01T00:00:00.000Z",
            },
          ],
        });
      }
      if (path.endsWith("/events")) {
        const stream = events.length > 0 ? events : [current];
        current = stream[stream.length - 1]!;
        return HttpClientResponse.fromWeb(
          request,
          new Response(
            stream.map((entry) => `event: status\ndata: ${JSON.stringify(entry)}\n\n`).join("") +
              zoneEvents
                .map((items) => `event: zones\ndata: ${JSON.stringify({ items })}\n\n`)
                .join(""),
          ),
        );
      }
      if (request.method === "DELETE" && path.includes("/zones/")) {
        return json(request, { ...zone({}), state: "released" });
      }
      return json(request, current);
    }),
  );
  const layer = HangarService.layer.pipe(
    Layer.provide(
      Layer.mergeAll(
        Layer.succeed(
          HangarService.HangarServerStore,
          HangarService.HangarServerStore.of({
            load: Effect.succeed([
              {
                id: "s1",
                url: "hangar.test",
                apiBase: "https://hangar.test/v1",
                instanceName: "Test",
                userId: "user",
              },
            ]),
            save: () => Effect.void,
          }),
        ),
        ConnectionCredentialStore.layerMemory([
          ["hangar:s1", new BearerConnectionCredential({ token: "api" })],
        ]),
        Layer.succeed(HangarService.HangarGatewayTokenRegistry, new HangarGatewayTokens()),
        Layer.succeed(HttpClient.HttpClient, http),
      ),
    ),
  );
  return { calls, layer };
};

const zone = (fields: Partial<HangarZone>): HangarZone => ({
  zoneId: "z-1",
  envId: "env-1",
  kind: "android-device",
  size: { units: { devices: 2 } },
  provider: "lab",
  state: "ready",
  reason: "UI tests on two phones",
  createdAt: "2026-11-27T00:00:00.000Z",
  pending: [],
  ...fields,
});

describe("Hangar zones", () => {
  it.effect("follows an environment's zones into the map, and an action updates it at once", () => {
    const broker = makeBroker(environment({}), [environment({})], undefined, [
      [zone({ state: "pending" })],
      [zone({})],
    ]);
    return Effect.gen(function* () {
      const hangar = yield* HangarService.Hangar;
      const seen = yield* hangar.followZones("s1", "env-1").pipe(Stream.take(2), Stream.runCollect);
      expect(Array.from(seen).map((list) => list.map((entry) => entry.state))).toEqual([
        ["pending"],
        ["ready"],
      ]);
      expect((yield* SubscriptionRef.get(hangar.zones)).get(key)?.[0]?.state).toBe("ready");
      yield* hangar.releaseZone("s1", "env-1", "z-1");
      expect((yield* SubscriptionRef.get(hangar.zones)).get(key)?.[0]?.state).toBe("released");
      expect(broker.calls).toContain("DELETE /v1/environments/env-1/zones/z-1");
    }).pipe(Effect.provide(broker.layer));
  });
});

const starts = (calls: ReadonlyArray<string>) => calls.filter((call) => call.endsWith(":start"));

describe("Hangar.wake", () => {
  it.effect("only follows an environment Hangar is recovering, then connects", () => {
    const broker = makeBroker(environment({ state: "stopped", problem: oom, recovery }), [
      environment({ state: "bootstrapping", recovery }),
      environment({ state: "ready" }),
    ]);
    return Effect.gen(function* () {
      const hangar = yield* HangarService.Hangar;
      yield* hangar.wake(gateway, { explicit: true });
      expect(starts(broker.calls)).toEqual([]);
      expect(broker.calls.at(-1)).toBe("POST /v1/environments/env-1:connect");
      expect((yield* SubscriptionRef.get(hangar.statuses)).get(key)).toBeUndefined();
    }).pipe(Effect.provide(broker.layer));
  });

  it.effect("starts an idle-stopped environment and gets a token for its new upstream", () => {
    const broker = makeBroker(environment({ state: "stopped" }), [
      environment({ state: "bootstrapping", phase: "pulling image" }),
      environment({ state: "ready" }),
    ]);
    return Effect.gen(function* () {
      const hangar = yield* HangarService.Hangar;
      yield* hangar.wake(gateway);
      expect(starts(broker.calls)).toHaveLength(1);
      expect(broker.calls.at(-1)).toBe("POST /v1/environments/env-1:connect");
    }).pipe(Effect.provide(broker.layer));
  });

  it.effect("leaves an environment Hangar gave up on to the person's Start", () => {
    const broker = makeBroker(environment({ state: "stopped", problem: oom }), []);
    return Effect.gen(function* () {
      const hangar = yield* HangarService.Hangar;
      const error = yield* Effect.flip(hangar.wake(gateway));
      expect(error).toMatchObject({
        _tag: "HangarEnvironmentFailedError",
        providerMessage: oom.message,
      });
      expect(starts(broker.calls)).toEqual([]);
    }).pipe(Effect.provide(broker.layer));
  });
});

describe("Hangar.authorizeGateway", () => {
  it.effect("refuses a gateway that routes by path, which T3 Code cannot serve behind", () => {
    const broker = makeBroker(environment({}), [], "ws://gw.test/e/env-1/t3-server/");
    return Effect.gen(function* () {
      const hangar = yield* HangarService.Hangar;
      const error = yield* Effect.flip(hangar.authorizeGateway(gateway));
      expect(error).toMatchObject({ _tag: "HangarNoT3EndpointError", routedByPath: true });
      expect(error.message).toContain("gatewayHostSuffix");
    }).pipe(Effect.provide(broker.layer));
  });
});

describe("Hangar.authorizeConnection", () => {
  it.effect("reports a stopped environment without starting it", () => {
    const broker = makeBroker(environment({ state: "stopped" }), []);
    return Effect.gen(function* () {
      const hangar = yield* HangarService.Hangar;
      const error = yield* Effect.flip(hangar.authorizeConnection(gateway));
      expect(error).toMatchObject({
        _tag: "ConnectionBlockedError",
        detail: "This environment is stopped.",
      });
      expect(error.hop).toBeUndefined();
      expect((yield* SubscriptionRef.get(hangar.statuses)).get(key)).toEqual({ _tag: "stopped" });
      expect(starts(broker.calls)).toEqual([]);
    }).pipe(Effect.provide(broker.layer));
  });

  it.effect("watches an environment Hangar is recovering and reconnects when it settles", () => {
    const broker = makeBroker(environment({ state: "bootstrapping", problem: oom, recovery }), [
      environment({ state: "bootstrapping", problem: oom, recovery }),
      environment({ state: "ready" }),
    ]);
    return Effect.gen(function* () {
      const hangar = yield* HangarService.Hangar;
      const settled = yield* hangar.settled.pipe(Stream.runHead, Effect.forkScoped);
      yield* Effect.yieldNow;
      const error = yield* Effect.flip(hangar.authorizeConnection(gateway));
      expect(error.detail).toBe(
        "Cloud environment went down: Ran out of memory (limit 8 GB). Restarting… (attempt 2 of 4)",
      );
      expect(Option.getOrUndefined(yield* Fiber.join(settled))).toEqual(gateway);
      expect(starts(broker.calls)).toEqual([]);
      yield* hangar.authorizeConnection(gateway);
      expect((yield* SubscriptionRef.get(hangar.statuses)).get(key)).toBeUndefined();
    }).pipe(Effect.provide(broker.layer));
  });
});

describe("Hangar.interruptionReason", () => {
  const sinceMs = Date.parse("2026-11-27T12:00:00.000Z");
  const since = DateTime.formatIso(DateTime.makeUnsafe(sinceMs));
  const run = (startedAtMs: number, completedAtMs: number) => ({
    runId: "run-1",
    startedAtMs,
    completedAtMs,
  });

  it.effect("keeps the problem across the recovery and gives it to one interrupted run", () => {
    const problem = { ...oom, since };
    const broker = makeBroker(environment({ state: "bootstrapping", problem, recovery }), [
      environment({ state: "ready" }),
    ]);
    return Effect.gen(function* () {
      const hangar = yield* HangarService.Hangar;
      yield* Effect.flip(hangar.authorizeConnection(gateway));
      yield* hangar.wake(gateway);
      expect((yield* SubscriptionRef.get(hangar.statuses)).get(key)).toBeUndefined();
      const interrupted = run(sinceMs - 60_000, sinceMs + 60_000);
      expect(yield* hangar.interruptionReason(gateway, interrupted)).toEqual(problem);
      // Asking again keeps the answer; a later run does not get the same problem.
      expect(yield* hangar.interruptionReason(gateway, interrupted)).toEqual(problem);
      expect(
        yield* hangar.interruptionReason(gateway, { ...interrupted, runId: "run-2" }),
      ).toBeUndefined();
    }).pipe(Effect.provide(broker.layer));
  });

  it.effect("does not explain a run that ended before the environment went down", () => {
    const broker = makeBroker(environment({ state: "stopped", problem: { ...oom, since } }), []);
    return Effect.gen(function* () {
      const hangar = yield* HangarService.Hangar;
      yield* Effect.flip(hangar.authorizeConnection(gateway));
      const earlier = run(sinceMs - 3_600_000, sinceMs - 1_800_000);
      expect(yield* hangar.interruptionReason(gateway, earlier)).toBeUndefined();
    }).pipe(Effect.provide(broker.layer));
  });
});

/** A broker that only signs people in, for adding a server. */
const makeSignInBroker = (login: () => Response) => {
  const calls: Array<string> = [];
  const http = HttpClient.make((request) =>
    Effect.sync(() => {
      const path = new URL(request.url).pathname;
      const auth = request.headers.authorization ?? "";
      calls.push(`${request.method} ${path} ${auth}`.trim());
      const json = (body: unknown, status = 200) =>
        HttpClientResponse.fromWeb(request, new Response(JSON.stringify(body), { status }));
      if (path === "/.well-known/hangar") {
        return json({
          name: "hangar",
          instanceName: "Corp",
          protocols: ["hangar/1"],
          apiBase: "https://hangar.test/v1",
          auth: { kind: "token", password: true },
        });
      }
      if (path === "/v1/auth/login") return HttpClientResponse.fromWeb(request, login());
      if (path === "/v1/me/tokens")
        return json({ id: "tok_1", name: "x", token: "hgr_device" }, 201);
      if (path === "/v1/auth/logout") return json({});
      if (path === "/v1/hello") return json({ protocol: "hangar/1", user: { id: "alice" } });
      return json({ error: { code: "not_found", message: "no route" } }, 404);
    }),
  );
  const layer = HangarService.layer.pipe(
    Layer.provideMerge(
      Layer.mergeAll(
        Layer.succeed(
          HangarService.HangarServerStore,
          HangarService.HangarServerStore.of({ load: Effect.succeed([]), save: () => Effect.void }),
        ),
        ConnectionCredentialStore.layerMemory([]),
        Layer.succeed(HangarService.HangarGatewayTokenRegistry, new HangarGatewayTokens()),
        Layer.succeed(HttpClient.HttpClient, http),
      ),
    ),
  );
  return { calls, layer };
};

describe("Hangar.addServer with a password", () => {
  const session = () =>
    new Response(
      JSON.stringify({
        token: "hgs_session",
        expiresAt: "2099-01-01T00:00:00Z",
        user: { id: "alice" },
      }),
    );

  it.effect("mints a device token, signs the session out and keeps only the token", () => {
    const broker = makeSignInBroker(session);
    return Effect.gen(function* () {
      const hangar = yield* HangarService.Hangar;
      expect(yield* hangar.discoverServer("hangar.test")).toEqual({
        instanceName: "Corp",
        password: true,
      });
      const record = yield* hangar.addServer({
        url: "hangar.test",
        username: "alice",
        password: "pw",
        tokenName: "T3 Code on Pixel 9",
      });
      expect(record.userId).toBe("alice");
      expect(broker.calls.filter((call) => !call.includes("well-known"))).toEqual([
        "POST /v1/auth/login",
        "POST /v1/me/tokens Bearer hgs_session",
        "POST /v1/auth/logout Bearer hgs_session",
        "POST /v1/hello Bearer hgr_device",
      ]);
      const store = yield* ConnectionCredentialStore.ConnectionCredentialStore;
      expect(Option.getOrUndefined(yield* store.get(`hangar:${record.id}`))).toEqual(
        new BearerConnectionCredential({ token: "hgr_device" }),
      );
    }).pipe(Effect.provide(broker.layer));
  });

  it.effect.each([
    [401, "unauthorized", {}, "Wrong username or password."],
    [
      503,
      "backend_unavailable",
      {},
      "Hangar cannot reach its user directory right now. Try again in a moment.",
    ],
    [
      429,
      "quota_exceeded",
      { "retry-after": "30" },
      "Too many sign-in attempts. Try again in 30 seconds.",
    ],
  ] as const)("says why a %s sign-in failed", ([status, code, headers, text]) => {
    const broker = makeSignInBroker(
      () => new Response(JSON.stringify({ error: { code, message: "raw" } }), { status, headers }),
    );
    return Effect.gen(function* () {
      const hangar = yield* HangarService.Hangar;
      const error = yield* Effect.flip(
        hangar.addServer({ url: "hangar.test", username: "a", password: "b", tokenName: "t" }),
      );
      expect(HangarService.hangarAddServerErrorText(error)).toBe(text);
      expect(broker.calls.some((call) => call.includes("/me/tokens"))).toBe(false);
    }).pipe(Effect.provide(broker.layer));
  });
});

describe("hangarDeviceTokenName", () => {
  it("names the device a person will recognize in Hangar's token list", () => {
    expect(HangarService.hangarDeviceTokenName({ deviceModel: "iPhone 16 Pro", os: "iOS" })).toBe(
      "T3 Code on iPhone 16 Pro",
    );
    expect(HangarService.hangarDeviceTokenName({ browser: "Firefox", os: "Linux" })).toBe(
      "T3 Code on Firefox on Linux",
    );
    expect(HangarService.hangarDeviceTokenName({ os: "macOS" })).toBe("T3 Code on macOS");
    expect(HangarService.hangarDeviceTokenName({ os: "unknown" })).toBe("T3 Code on this device");
  });
});

describe("Hangar sign-in form", () => {
  it("defaults to a password, keeps the person's pick, and falls back to a token", () => {
    expect(HangarService.hangarSignInMethod(null, null)).toBe("password");
    expect(HangarService.hangarSignInMethod(true, "token")).toBe("token");
    expect(HangarService.hangarSignInMethod(false, "password")).toBe("token");
  });

  it("adds only what the chosen method needs, once its fields are filled in", () => {
    const form = { url: "hangar.corp", username: "alice", password: "pw", token: "hgr_x" };
    expect(
      HangarService.hangarAddServerInput({ ...form, method: "password" }, "T3 Code on Mac"),
    ).toEqual({
      url: "hangar.corp",
      username: "alice",
      password: "pw",
      tokenName: "T3 Code on Mac",
    });
    expect(HangarService.hangarAddServerInput({ ...form, method: "token" }, "unused")).toEqual({
      url: "hangar.corp",
      token: "hgr_x",
    });
    expect(
      HangarService.hangarAddServerInput({ ...form, password: "", method: "password" }, "t"),
    ).toBeNull();
    expect(
      HangarService.hangarAddServerInput({ ...form, url: " ", method: "token" }, "t"),
    ).toBeNull();
  });

  it("says why a pasted token or an address did not work", () => {
    expect(
      HangarService.hangarAddServerErrorText(
        new HangarRequestError({ operation: "hello", status: 401 }),
      ),
    ).toBe("Hangar did not accept that API token.");
    expect(
      HangarService.hangarAddServerErrorText(new HangarRequestError({ operation: "discover" })),
    ).toBe("No Hangar server answered at that address.");
  });
});

describe("layerForgetDeleted", () => {
  const saved = (id: string, envId?: string): ConnectionCatalogEntry => {
    const environmentId = EnvironmentId.make(id);
    return {
      target: new BearerConnectionTarget({ environmentId, label: id, connectionId: id }),
      profile: Option.some(
        new BearerConnectionProfile({
          connectionId: id,
          environmentId,
          label: id,
          httpBaseUrl: "http://gw.test/",
          wsBaseUrl: "ws://gw.test/",
          ...(envId
            ? { gateway: { kind: "hangar" as const, serverId: "s1", envId, template: "default" } }
            : {}),
        }),
      ),
      enabled: true,
    };
  };

  it.effect("forgets a saved environment once Hangar says it was deleted, and nothing else", () => {
    const broker = makeBroker(environment({}), []);
    return Effect.gen(function* () {
      const entries = yield* SubscriptionRef.make(
        new Map([
          [EnvironmentId.make("cloud"), saved("cloud", "env-1")],
          [EnvironmentId.make("other-cloud"), saved("other-cloud", "env-2")],
          [EnvironmentId.make("desk"), saved("desk")],
        ]),
      );
      const removed: Array<string> = [];
      const done = yield* Deferred.make<void>();
      const registry = EnvironmentRegistry.EnvironmentRegistry.of({
        entries,
        remove: (environmentId: EnvironmentId) =>
          Effect.sync(() => removed.push(environmentId)).pipe(
            Effect.andThen(Deferred.succeed(done, undefined)),
          ),
      } as unknown as EnvironmentRegistry.EnvironmentRegistry["Service"]);
      const hangar = yield* HangarService.Hangar;
      yield* Effect.gen(function* () {
        yield* SubscriptionRef.set(hangar.statuses, new Map([[key, { _tag: "stopped" as const }]]));
        yield* SubscriptionRef.set(
          hangar.statuses,
          new Map([
            [key, { _tag: "deleted" as const }],
            [HangarService.hangarEnvironmentKey("s1", "env-2"), { _tag: "stopped" as const }],
          ]),
        );
        yield* Deferred.await(done);
      }).pipe(
        Effect.provide(
          HangarService.layerForgetDeleted.pipe(
            Layer.provide(Layer.succeed(HangarService.Hangar, hangar)),
            Layer.provide(Layer.succeed(EnvironmentRegistry.EnvironmentRegistry, registry)),
          ),
        ),
      );
      expect(removed).toEqual(["cloud"]);
      // A thread still open on it can say what happened.
      const forgotten = yield* SubscriptionRef.get(hangar.forgotten);
      expect([...forgotten.keys()]).toEqual(["cloud"]);
      expect(forgotten.get("cloud")?.template).toBe("default");
    }).pipe(Effect.provide(broker.layer));
  });
});
