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
  /** In lists: how many zones it holds and how many requests wait for an approver. */
  zones: Schema.optionalKey(Schema.Struct({ live: Schema.Number, pending: Schema.Number })),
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

/**
 * A size: CPU and memory for namespaces and compose networks, named units (`devices`, `vms`) for
 * what a zone plugin builds.
 */
export const HangarZoneSize = Schema.Struct({
  cpus: Schema.optionalKey(Schema.Number),
  memory: Schema.optionalKey(Schema.String),
  pods: Schema.optionalKey(Schema.Number),
  units: Schema.optionalKey(Schema.Record(Schema.String, Schema.Number)),
});
export type HangarZoneSize = typeof HangarZoneSize.Type;

/** A request past what policy grants on its own, waiting for (or decided by) an approver. */
export const HangarZoneApproval = Schema.Struct({
  id: Schema.String,
  zoneId: Schema.String,
  envId: Schema.String,
  owner: Schema.String,
  /** `create`, `resize` or `extend`; decodes as any string so newer types still read. */
  type: Schema.String,
  size: Schema.optionalKey(HangarZoneSize),
  until: Schema.optionalKey(Schema.String),
  reason: Schema.String,
  /** What it is past, one clause per `; `, written by Hangar for people. */
  exceeds: Schema.String,
  rule: Schema.String,
  state: Schema.String,
  createdAt: Schema.String,
  decideBy: Schema.String,
  decidedBy: Schema.optionalKey(Schema.String),
  note: Schema.optionalKey(Schema.String),
  repo: Schema.optionalKey(Schema.String),
  kind: Schema.optionalKey(Schema.String),
  kindDescription: Schema.optionalKey(Schema.String),
  options: Schema.optionalKey(Schema.Record(Schema.String, Schema.String)),
});
export type HangarZoneApproval = typeof HangarZoneApproval.Type;

export const HangarZoneApprovals = Schema.Struct({
  items: Schema.Array(HangarZoneApproval),
  /** Whether this user decides zone requests at all. */
  approver: Schema.Boolean,
});
export type HangarZoneApprovals = typeof HangarZoneApprovals.Type;

/**
 * Capacity an environment's agent asked for beyond the environment: a Kubernetes namespace, a
 * compose network, VMs or devices from a zone plugin. `state` decodes as any string so newer states
 * still read; the ones T3 Code knows are in `HangarZoneState`.
 */
export const HangarZone = Schema.Struct({
  zoneId: Schema.String,
  envId: Schema.String,
  kind: Schema.String,
  size: HangarZoneSize,
  options: Schema.optionalKey(Schema.Record(Schema.String, Schema.String)),
  /** The zone provider that built it, when it is not the environment's own. */
  provider: Schema.optionalKey(Schema.String),
  kindInfo: Schema.optionalKey(
    Schema.Struct({
      description: Schema.optionalKey(Schema.String),
      /** Whether it holds apps deployed through Hangar. */
      apps: Schema.optionalKey(Schema.Boolean),
    }),
  ),
  state: Schema.String,
  /** The namespace, network or lease name. */
  handle: Schema.optionalKey(Schema.String),
  reason: Schema.String,
  createdAt: Schema.String,
  /** The lifetime checkpoint. */
  expiresAt: Schema.optionalKey(Schema.String),
  /** Kept past the environment going idle until then. */
  keepUntil: Schema.optionalKey(Schema.String),
  checkpoint: Schema.optionalKey(
    Schema.Struct({ respondBy: Schema.String, waitingFor: Schema.String }),
  ),
  pending: Schema.Array(HangarZoneApproval),
  message: Schema.optionalKey(Schema.String),
});
export type HangarZone = typeof HangarZone.Type;

export type HangarZoneState =
  | "pending"
  | "provisioning"
  | "ready"
  | "checkpoint"
  | "releasing"
  | "released"
  | "denied"
  | "failed";

/** A zone that holds capacity or waits for an approver; released, denied and failed ones are history. */
export const isHangarZoneLive = (zone: HangarZone): boolean =>
  zone.state !== "released" && zone.state !== "denied" && zone.state !== "failed";

export const HangarZoneApp = Schema.Struct({
  name: Schema.String,
  state: Schema.String,
  objects: Schema.Array(
    Schema.Struct({
      kind: Schema.String,
      name: Schema.String,
      ready: Schema.optionalKey(Schema.Boolean),
      status: Schema.optionalKey(Schema.String),
    }),
  ),
  message: Schema.optionalKey(Schema.String),
});
export type HangarZoneApp = typeof HangarZoneApp.Type;

/** States an environment leaves on its own; a client following events waits through them. */
export const isHangarTransitionalState = (state: HangarEnvironmentState): boolean =>
  state === "pending" ||
  state === "provisioning" ||
  state === "bootstrapping" ||
  state === "stopping";
