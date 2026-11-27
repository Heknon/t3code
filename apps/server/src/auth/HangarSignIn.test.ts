// @effect-diagnostics-next-line nodeBuiltinImport:off -- Test fixture signs JWTs the way Hangar's broker does.
import * as NodeCrypto from "node:crypto";
import * as EffectNodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import {
  AuthAccessTokenType,
  AuthEnvironmentBootstrapTokenType,
  AuthTokenExchangeGrantType,
  EnvironmentHttpApi,
} from "@t3tools/contracts";
import { expect, it } from "@effect/vitest";
import * as ConfigProvider from "effect/ConfigProvider";
import * as Context from "effect/Context";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import { HttpClient, HttpClientResponse } from "effect/http";
import * as Etag from "effect/http/Etag";
import * as HttpPlatform from "effect/http/HttpPlatform";
import * as HttpRouter from "effect/http/HttpRouter";
import * as HttpApi from "effect/http-api/HttpApi";
import * as HttpApiBuilder from "effect/http-api/HttpApiBuilder";

import * as ServerConfig from "../config.ts";
import * as ServerEnvironment from "../environment/ServerEnvironment.ts";
import * as SqlitePersistence from "../persistence/Sqlite.ts";
import * as ManagedPolicy from "../policy/ManagedPolicy.ts";
import * as EnvironmentAuth from "./EnvironmentAuth.ts";
import * as HangarSignIn from "./HangarSignIn.ts";
import * as ServerSecretStore from "./ServerSecretStore.ts";
import * as AuthHttp from "./http.ts";

class AuthTestApi extends HttpApi.make("environment").add(EnvironmentHttpApi.groups.auth) {}

const ISSUER = "https://hangar.test";
const JWKS_URL = `${ISSUER}/.well-known/jwks.json`;

const makeSigner = (kid: string) => {
  const { privateKey, publicKey } = NodeCrypto.generateKeyPairSync("ec", {
    namedCurve: "P-256",
  });
  const jwk = { ...publicKey.export({ format: "jwk" }), kid, alg: "ES256", use: "sig" };
  const encode = (value: unknown) => Buffer.from(JSON.stringify(value)).toString("base64url");
  const sign = (claims: Record<string, unknown>) => {
    const input = `${encode({ alg: "ES256", kid, typ: "JWT" })}.${encode(claims)}`;
    const signature = NodeCrypto.sign("sha256", Buffer.from(input), {
      key: privateKey,
      dsaEncoding: "ieee-p1363",
    });
    return `${input}.${signature.toString("base64url")}`;
  };
  return { jwk, sign };
};

const broker = makeSigner("broker-key");
const attacker = makeSigner("broker-key");
// A fixed future expiry: the route reads the clock through Effect, and these run live.
const EXPIRES_AT = 4_102_444_800;
const validClaims = () => ({
  iss: ISSUER,
  aud: "env-abc",
  sub: "alice",
  exp: EXPIRES_AT,
  upstream: "http://10.0.0.2:3773",
  runtime: "t3-server",
});

const layerJwks = Layer.succeed(
  HttpClient.HttpClient,
  HttpClient.make((request) =>
    Effect.sync(() =>
      HttpClientResponse.fromWeb(
        request,
        request.url === JWKS_URL
          ? Response.json({ keys: [broker.jwk] })
          : new Response("not found", { status: 404 }),
      ),
    ),
  ),
);

const makeHandler = (env: Record<string, string>) => {
  const layerConfig = ServerConfig.layerTest(process.cwd(), { prefix: "t3-hangar-sign-in-test-" });
  const layerEnvironmentAuth = EnvironmentAuth.layer.pipe(
    Layer.provide(ManagedPolicy.layerTest()),
    Layer.provide(SqlitePersistence.layerMemory),
    Layer.provide(ServerSecretStore.layer),
    Layer.provide(ServerEnvironment.layerIdentity),
    Layer.provide(layerConfig),
  );
  const layerRoutes = HttpApiBuilder.layer(AuthTestApi).pipe(
    Layer.provide(
      AuthHttp.layer.pipe(
        Layer.provide(HangarSignIn.layer),
        Layer.provide(layerJwks),
        Layer.provide(ConfigProvider.layer(ConfigProvider.fromEnv({ env }))),
      ),
    ),
    Layer.provide(AuthHttp.layerAuthenticatedAuth),
    Layer.provideMerge(layerEnvironmentAuth),
    Layer.provideMerge(
      HttpPlatform.layer.pipe(
        Layer.provideMerge(Layer.mergeAll(NodeServices.layer, EffectNodeCrypto.layer)),
        Layer.provideMerge(Etag.layerWeak),
      ),
    ),
    Layer.provide(Layer.mergeAll(NodeServices.layer, EffectNodeCrypto.layer)),
  );
  return HttpRouter.toWebHandler(layerRoutes, { disableLogger: true });
};

const withHandler = (
  env: Record<string, string>,
  use: (call: (request: Request) => Promise<Response>) => Promise<void>,
) =>
  Effect.gen(function* () {
    const random = yield* SecureRandom.SecureRandom;
    const context = Context.make(SecureRandom.SecureRandom, random).pipe(
      Context.add(
        ServerSecretStore.ServerSecretStore,
        ServerSecretStore.ServerSecretStore.of({
          get: () => Effect.succeedNone,
          set: () => Effect.void,
          create: () => Effect.void,
          getOrCreateRandom: () => Effect.die("Not used by these routes."),
          remove: () => Effect.void,
        }),
      ),
    );
    yield* Effect.acquireUseRelease(
      Effect.sync(() => makeHandler(env)),
      ({ handler }) => Effect.promise(() => use((request) => handler(request, context))),
      ({ dispose }) => Effect.promise(dispose),
    );
  }).pipe(Effect.provide(EffectNodeCrypto.layer));

const HANGAR_ENV = {
  HANGAR_ENV_ID: "env-abc",
  HANGAR_OWNER: "alice",
  HANGAR_ASSERTION_ISSUER: ISSUER,
  HANGAR_ASSERTION_JWKS_URL: JWKS_URL,
};

const signInRequest = (assertion?: string) =>
  new Request("http://127.0.0.1/api/auth/hangar", {
    method: "POST",
    headers: assertion === undefined ? {} : { "x-hangar-assertion": assertion },
  });

it.effect("signs the environment's owner in from the gateway's assertion as a new client", () =>
  withHandler(HANGAR_ENV, async (call) => {
    const response = await call(signInRequest(broker.sign(validClaims())));
    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toBe("no-store");
    const pairing = (await response.json()) as { credential: string; label: string };
    expect(pairing.label).toBe("Hangar");

    const exchange = await call(
      new Request("http://127.0.0.1/oauth/token", {
        method: "POST",
        body: new URLSearchParams({
          grant_type: AuthTokenExchangeGrantType,
          subject_token: pairing.credential,
          subject_token_type: AuthEnvironmentBootstrapTokenType,
          requested_token_type: AuthAccessTokenType,
        }),
      }),
    );
    expect(exchange.status).toBe(200);
    const access = (await exchange.json()) as { scope: string };
    expect(access.scope.split(" ")).toContain("orchestration:operate");
    expect(access.scope.split(" ")).toContain("access:write");
  }),
);

it.effect("refuses a request without a valid assertion for this environment and owner", () =>
  withHandler(HANGAR_ENV, async (call) => {
    const refused = [
      undefined,
      "not-a-jwt",
      attacker.sign(validClaims()),
      broker.sign({ ...validClaims(), sub: "mallory" }),
      broker.sign({ ...validClaims(), aud: "env-other" }),
      broker.sign({ ...validClaims(), iss: "https://elsewhere.test" }),
      broker.sign({ ...validClaims(), exp: 1_000_000_000 }),
    ];
    for (const assertion of refused) {
      const response = await call(signInRequest(assertion));
      expect(response.status).toBe(401);
      expect(await response.json()).not.toHaveProperty("credential");
    }
  }),
);

it.effect("has no Hangar sign-in on a server Hangar did not start", () =>
  withHandler({ HANGAR_ENV_ID: "env-abc", HANGAR_OWNER: "alice" }, async (call) => {
    const response = await call(signInRequest(broker.sign(validClaims())));
    expect(response.status).toBe(404);
    expect(await response.json()).toMatchObject({ reason: "hangar_not_configured" });
  }),
);
