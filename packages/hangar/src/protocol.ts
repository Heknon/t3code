import * as Schema from "effect/Schema";

/**
 * The parts of the Hangar API (`hangar/1`) that T3 Code reads. Hangar is versioned on its own, so
 * decoding ignores fields this client does not know.
 */
export const HANGAR_PROTOCOL = "hangar/1";

/** The runtime Hangar starts inside an environment to serve T3 Code. */
export const HANGAR_T3_RUNTIME = "t3-server";

export const HangarWellKnown = Schema.Struct({
  name: Schema.Literal("hangar"),
  instanceName: Schema.String,
  protocols: Schema.Array(Schema.String),
  apiBase: Schema.String,
  auth: Schema.Struct({
    kind: Schema.Literals(["oidc", "token"]),
    issuer: Schema.optionalKey(Schema.String),
    clientId: Schema.optionalKey(Schema.String),
  }),
});
export type HangarWellKnown = typeof HangarWellKnown.Type;

export const HangarHelloResponse = Schema.Struct({
  protocol: Schema.String,
  user: Schema.Struct({ id: Schema.String, name: Schema.optionalKey(Schema.String) }),
});
export type HangarHelloResponse = typeof HangarHelloResponse.Type;

export const HangarEnvironmentState = Schema.Literals([
  "pending",
  "provisioning",
  "bootstrapping",
  "ready",
  "stopping",
  "stopped",
  "failed",
  "deleted",
]);
export type HangarEnvironmentState = typeof HangarEnvironmentState.Type;

export const HangarRuntimeRequest = Schema.Struct({
  name: Schema.String,
  version: Schema.optionalKey(Schema.String),
});

export const HangarEnvironment = Schema.Struct({
  envId: Schema.String,
  owner: Schema.String,
  state: HangarEnvironmentState,
  phase: Schema.optionalKey(Schema.String),
  /** Set by the provider; for a failed environment, the last bootstrap error. */
  message: Schema.optionalKey(Schema.String),
  createdAt: Schema.String,
  lastActiveAt: Schema.String,
  labels: Schema.optionalKey(Schema.Record(Schema.String, Schema.String)),
  runtimes: Schema.optionalKey(Schema.Array(HangarRuntimeRequest)),
  provider: Schema.String,
  template: Schema.optionalKey(Schema.String),
});
export type HangarEnvironment = typeof HangarEnvironment.Type;

export const HangarTemplate = Schema.Struct({
  name: Schema.String,
  description: Schema.optionalKey(Schema.String),
});
export type HangarTemplate = typeof HangarTemplate.Type;

export const HangarCreateEnvironmentRequest = Schema.Struct({
  requestId: Schema.optionalKey(Schema.String),
  template: Schema.optionalKey(Schema.String),
  repo: Schema.optionalKey(
    Schema.Struct({ url: Schema.String, ref: Schema.optionalKey(Schema.String) }),
  ),
  useRepoConfig: Schema.optionalKey(Schema.Boolean),
  runtimes: Schema.Array(Schema.String),
  labels: Schema.optionalKey(Schema.Record(Schema.String, Schema.String)),
});
export type HangarCreateEnvironmentRequest = typeof HangarCreateEnvironmentRequest.Type;

export const HangarWsEndpoint = Schema.Struct({
  runtime: Schema.String,
  kind: Schema.Literal("ws"),
  url: Schema.String,
  token: Schema.optionalKey(Schema.String),
  expiresAt: Schema.optionalKey(Schema.String),
});
export type HangarWsEndpoint = typeof HangarWsEndpoint.Type;

const HangarSshEndpoint = Schema.Struct({ runtime: Schema.String, kind: Schema.Literal("ssh") });

export const HangarConnectResponse = Schema.Struct({
  endpoints: Schema.Array(Schema.Union([HangarWsEndpoint, HangarSshEndpoint])),
});
export type HangarConnectResponse = typeof HangarConnectResponse.Type;

export const HangarErrorResponse = Schema.Struct({
  error: Schema.Struct({
    code: Schema.String,
    message: Schema.String,
    retryable: Schema.optionalKey(Schema.Boolean),
  }),
});

/** States an environment leaves on its own; a client following events waits through them. */
export const isHangarTransitionalState = (state: HangarEnvironmentState): boolean =>
  state === "pending" ||
  state === "provisioning" ||
  state === "bootstrapping" ||
  state === "stopping";
