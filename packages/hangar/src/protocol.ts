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
    /** `POST /v1/auth/login` takes a username and password (LDAP); older brokers omit it. */
    password: Schema.optionalKey(Schema.Boolean),
  }),
});
export type HangarWellKnown = typeof HangarWellKnown.Type;

/** A console session: short-lived, used here only to mint a personal API token. */
export const HangarLoginResponse = Schema.Struct({
  token: Schema.String,
  expiresAt: Schema.String,
  user: Schema.Struct({ id: Schema.String, name: Schema.optionalKey(Schema.String) }),
});
export type HangarLoginResponse = typeof HangarLoginResponse.Type;

/** A personal API token (`hgr_…`); Hangar returns its value exactly once. */
export const HangarCreatedApiToken = Schema.Struct({
  id: Schema.String,
  name: Schema.String,
  token: Schema.String,
});
export type HangarCreatedApiToken = typeof HangarCreatedApiToken.Type;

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

/**
 * Why an environment is down. `code` is provider-neutral (`out_of_memory`, `evicted`, ...) and
 * decodes as any string so newer codes still read; `message` is shown as is; `detail` is the
 * provider's raw reason.
 */
export const HangarProblem = Schema.Struct({
  code: Schema.String,
  message: Schema.String,
  retryable: Schema.optionalKey(Schema.Boolean),
  phase: Schema.optionalKey(Schema.String),
  since: Schema.optionalKey(Schema.String),
  detail: Schema.optionalKey(Schema.String),
});
export type HangarProblem = typeof HangarProblem.Type;

/** Present while Hangar itself brings a crashed environment back; clients only watch. */
export const HangarRecovery = Schema.Struct({
  attempt: Schema.Number,
  maxAttempts: Schema.Number,
  startedAt: Schema.String,
  nextAttemptAt: Schema.optionalKey(Schema.String),
  lastProblem: Schema.optionalKey(HangarProblem),
});
export type HangarRecovery = typeof HangarRecovery.Type;

/** The part of the provider's diagnostics T3 Code summarizes behind "Details". */
export const HangarDiagnostics = Schema.Struct({
  pod: Schema.optionalKey(
    Schema.Struct({
      phase: Schema.String,
      reason: Schema.optionalKey(Schema.String),
      message: Schema.optionalKey(Schema.String),
    }),
  ),
  events: Schema.optionalKey(
    Schema.Array(Schema.Struct({ reason: Schema.String, message: Schema.String })),
  ),
});
export type HangarDiagnostics = typeof HangarDiagnostics.Type;

export const HangarEnvironment = Schema.Struct({
  envId: Schema.String,
  owner: Schema.String,
  state: HangarEnvironmentState,
  phase: Schema.optionalKey(Schema.String),
  /** Set by the provider; for a failed environment, the last bootstrap error. */
  message: Schema.optionalKey(Schema.String),
  problem: Schema.optionalKey(HangarProblem),
  recovery: Schema.optionalKey(HangarRecovery),
  diagnostics: Schema.optionalKey(HangarDiagnostics),
  createdAt: Schema.String,
  lastActiveAt: Schema.String,
  labels: Schema.optionalKey(Schema.Record(Schema.String, Schema.String)),
  runtimes: Schema.optionalKey(Schema.Array(HangarRuntimeRequest)),
  provider: Schema.String,
  template: Schema.optionalKey(Schema.String),
  /** The resolved spec; T3 Code reads only its lifecycle. Durations look like `30m`, `2h`, `7d`. */
  spec: Schema.optionalKey(
    Schema.Struct({
      lifecycle: Schema.optionalKey(
        Schema.Struct({
          /** Stops the environment after this long without activity. */
          idleTimeout: Schema.optionalKey(Schema.String),
          /** Deletes the environment and its disk after this long without activity. */
          ttl: Schema.optionalKey(Schema.String),
        }),
      ),
    }),
  ),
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
