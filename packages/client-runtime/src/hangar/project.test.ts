import { describe, expect, it } from "@effect/vitest";
import { HangarGatewayTokens } from "@t3tools/hangar/gateway";
import type { HangarEnvironment } from "@t3tools/hangar/protocol";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as SubscriptionRef from "effect/SubscriptionRef";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientResponse from "effect/http/HttpClientResponse";
import * as UrlParams from "effect/http/UrlParams";

import { BearerConnectionCredential } from "../connection/catalog.ts";
import * as ConnectionCredentialStore from "../connection/credentialStore.ts";
import * as HangarService from "./service.ts";

const environment = (fields: Partial<HangarEnvironment>): HangarEnvironment => ({
  envId: "env-1",
  owner: "user",
  state: "ready",
  createdAt: "2026-11-27T00:00:00.000Z",
  lastActiveAt: "2026-11-27T00:00:00.000Z",
  provider: "kubernetes",
  ...fields,
});

const repo = { url: "https://GitHub.com/acme/app.git" };
const projectLabels = { "t3code.project": "github.com/acme/app", "t3code.template": "" };

/** A broker whose list ignores filters (like an older broker) and records every request. */
const makeBroker = (
  listed: ReadonlyArray<HangarEnvironment>,
  scope?: HangarService.HangarEnvironmentScope,
) => {
  const calls: Array<string> = [];
  const created: Array<unknown> = [];
  const http = HttpClient.make((request) =>
    Effect.sync(() => {
      const url = new URL(request.url);
      const search = UrlParams.toString(request.urlParams);
      calls.push(`${request.method} ${url.pathname}${search ? `?${search}` : ""}`);
      const json = (body: unknown) =>
        HttpClientResponse.fromWeb(request, new Response(JSON.stringify(body), { status: 200 }));
      if (request.method === "GET") return json({ items: listed });
      if (url.pathname.endsWith(":start")) {
        return json(environment({ envId: "env-stopped", state: "pending" }));
      }
      if (request.body._tag === "Uint8Array") {
        created.push(JSON.parse(new TextDecoder().decode(request.body.body)));
      }
      return json(environment({ envId: "env-new", state: "pending" }));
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
                ...(scope ? { environmentScope: scope } : {}),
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
  return { calls, created, layer };
};

describe("normalizeRepoUrl", () => {
  it.each([
    ["https://GitHub.com/acme/app.git", "github.com/acme/app"],
    ["https://user@github.com/acme/app/", "github.com/acme/app"],
    ["git@github.com:acme/app.git", "github.com/acme/app"],
    ["ssh://git@gitlab.corp:2222/group/sub/app", "gitlab.corp:2222/group/sub/app"],
    ["github.com/acme/app", "github.com/acme/app"],
  ])("%s", (input, expected) => {
    expect(HangarService.normalizeRepoUrl(input)).toBe(expected);
  });
});

describe("pickProjectEnvironment", () => {
  it("prefers a running environment, then the most recently used, and never a failed one", () => {
    const pick = HangarService.pickProjectEnvironment([
      environment({ envId: "failed", state: "failed", lastActiveAt: "2026-11-28T00:00:00Z" }),
      environment({ envId: "old-stopped", state: "stopped", lastActiveAt: "2026-11-01T00:00:00Z" }),
      environment({ envId: "new-stopped", state: "stopped", lastActiveAt: "2026-11-20T00:00:00Z" }),
    ]);
    expect(pick?.envId).toBe("new-stopped");
    expect(
      HangarService.pickProjectEnvironment([
        environment({ envId: "stopped", state: "stopped", lastActiveAt: "2026-11-28T00:00:00Z" }),
        environment({ envId: "ready", lastActiveAt: "2026-11-01T00:00:00Z" }),
      ])?.envId,
    ).toBe("ready");
    expect(
      HangarService.pickProjectEnvironment([environment({ state: "failed" })]),
    ).toBeUndefined();
  });
});

describe("Hangar.provisionEnvironment", () => {
  it.effect("creates a new environment per thread by default, labelled with its project", () => {
    const broker = makeBroker([environment({ envId: "shared", labels: projectLabels })]);
    return Effect.gen(function* () {
      const hangar = yield* HangarService.Hangar;
      const result = yield* hangar.provisionEnvironment("s1", { repo });
      expect(result).toMatchObject({ reused: false, environment: { envId: "env-new" } });
      expect(broker.calls).toEqual(["POST /v1/environments"]);
      expect(broker.created[0]).toMatchObject({
        repo,
        labels: { harness: "t3code", ...projectLabels },
      });
    }).pipe(Effect.provide(broker.layer));
  });

  it.effect("reuses the project's environment and starts it when stopped", () => {
    const broker = makeBroker(
      [
        environment({ envId: "other", labels: { "t3code.project": "github.com/acme/other" } }),
        environment({ envId: "env-stopped", state: "stopped", labels: projectLabels }),
      ],
      "project",
    );
    return Effect.gen(function* () {
      const hangar = yield* HangarService.Hangar;
      const result = yield* hangar.provisionEnvironment("s1", {
        repo: { url: "git@github.com:acme/app" },
      });
      expect(result).toMatchObject({ reused: true, environment: { envId: "env-stopped" } });
      expect(broker.calls).toEqual([
        "GET /v1/environments?label=t3code.project%3Dgithub.com%2Facme%2Fapp&label=t3code.template%3D",
        "POST /v1/environments/env-stopped:start",
      ]);
    }).pipe(Effect.provide(broker.layer));
  });

  it.effect("creates one when the project has none, or the thread has no project", () => {
    const broker = makeBroker(
      [environment({ envId: "templated", labels: { ...projectLabels, "t3code.template": "gpu" } })],
      "project",
    );
    return Effect.gen(function* () {
      const hangar = yield* HangarService.Hangar;
      expect((yield* hangar.provisionEnvironment("s1", { repo })).reused).toBe(false);
      expect((yield* hangar.provisionEnvironment("s1", {})).reused).toBe(false);
      expect(broker.calls.filter((call) => call.startsWith("POST"))).toHaveLength(2);
      expect(broker.calls.filter((call) => call.startsWith("GET"))).toHaveLength(1);
    }).pipe(Effect.provide(broker.layer));
  });

  it.effect("remembers the server's scope", () => {
    const broker = makeBroker([]);
    return Effect.gen(function* () {
      const hangar = yield* HangarService.Hangar;
      yield* hangar.setEnvironmentScope("s1", "project");
      expect((yield* SubscriptionRef.get(hangar.servers))[0]?.environmentScope).toBe("project");
    }).pipe(Effect.provide(broker.layer));
  });
});
