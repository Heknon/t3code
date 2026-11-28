import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientRequest from "effect/http/HttpClientRequest";
import type * as HttpClientResponse from "effect/http/HttpClientResponse";

import {
  HANGAR_PROTOCOL,
  HANGAR_T3_RUNTIME,
  HangarConnectResponse,
  HangarEnvironment,
  HangarErrorResponse,
  HangarCreatedApiToken,
  HangarHelloResponse,
  HangarLoginResponse,
  HangarTemplate,
  HangarWellKnown,
  type HangarCreateEnvironmentRequest,
} from "./protocol.ts";

/** A signed-in Hangar broker: its API base (from discovery) and the user's API token. */
export interface HangarServerAccess {
  readonly apiBase: string;
  readonly token: string;
}

export type HangarOperation =
  | "discover"
  | "login"
  | "createApiToken"
  | "logout"
  | "hello"
  | "listTemplates"
  | "listEnvironments"
  | "getEnvironment"
  | "createEnvironment"
  | "startEnvironment"
  | "stopEnvironment"
  | "deleteEnvironment"
  | "connectEnvironment"
  | "environmentEvents";

export class HangarRequestError extends Schema.TaggedError<HangarRequestError>()(
  "HangarRequestError",
  {
    operation: Schema.String,
    /** Absent when the broker could not be reached or answered with something that is not Hangar. */
    status: Schema.optionalKey(Schema.Number),
    /** Hangar's error code (`not_found`, `unauthorized`, `policy_denied`, ...). */
    code: Schema.optionalKey(Schema.String),
    /** Hangar's own message, which it writes for people to read. */
    serverMessage: Schema.optionalKey(Schema.String),
    /** From `Retry-After`, when Hangar is rate limiting (`quota_exceeded`, 429). */
    retryAfterSeconds: Schema.optionalKey(Schema.Number),
    cause: Schema.optionalKey(Schema.Defect()),
  },
) {
  override get message(): string {
    if (this.serverMessage !== undefined) return this.serverMessage;
    return this.status === undefined
      ? `Hangar could not be reached (${this.operation}).`
      : `Hangar answered ${this.operation} with status ${this.status}.`;
  }
}

export const isHangarRequestError = Schema.is(HangarRequestError);

const decodeErrorBody = Schema.decodeUnknownOption(HangarErrorResponse);

const failFromResponse = (
  operation: HangarOperation,
  response: HttpClientResponse.HttpClientResponse,
) =>
  response.json.pipe(
    Effect.option,
    Effect.flatMap((body) => {
      const decoded = body._tag === "Some" ? decodeErrorBody(body.value) : undefined;
      const error = decoded?._tag === "Some" ? decoded.value.error : undefined;
      const retryAfter = Number(response.headers["retry-after"]);
      return Effect.fail(
        new HangarRequestError({
          operation,
          status: response.status,
          ...(error ? { code: error.code, serverMessage: error.message } : {}),
          ...(Number.isFinite(retryAfter) && retryAfter > 0
            ? { retryAfterSeconds: retryAfter }
            : {}),
        }),
      );
    }),
  );

const apiUrl = (access: HangarServerAccess, path: string) =>
  `${access.apiBase.replace(/\/+$/, "")}${path}`;

const execute = Effect.fn("Hangar.execute")(function* <S extends Schema.Top>(
  operation: HangarOperation,
  request: HttpClientRequest.HttpClientRequest,
  schema: S,
) {
  const http = yield* HttpClient.HttpClient;
  const response = yield* http
    .execute(request)
    .pipe(Effect.mapError((cause) => new HangarRequestError({ operation, cause })));
  if (response.status >= 400) return yield* failFromResponse(operation, response);
  return yield* response.json.pipe(
    Effect.flatMap(Schema.decodeUnknownEffect(schema)),
    Effect.mapError(
      (cause) => new HangarRequestError({ operation, status: response.status, cause }),
    ),
  );
});

const authorized = (access: HangarServerAccess, request: HttpClientRequest.HttpClientRequest) =>
  request.pipe(HttpClientRequest.bearerToken(access.token), HttpClientRequest.acceptJson);

/** Reads `/.well-known/hangar` at the URL a person typed, which may be any path on the broker. */
export const discover = Effect.fn("Hangar.discover")(function* (url: string) {
  const origin = yield* Effect.try({
    try: () => new URL(url.includes("://") ? url : `https://${url}`).origin,
    catch: (cause) => new HangarRequestError({ operation: "discover", cause }),
  });
  return yield* execute(
    "discover",
    HttpClientRequest.get(`${origin}/.well-known/hangar`).pipe(HttpClientRequest.acceptJson),
    HangarWellKnown,
  );
});

/** Signs in with a username and password; the session it returns should only mint an API token. */
export const login = Effect.fn("Hangar.login")(function* (
  apiBase: string,
  credentials: { readonly username: string; readonly password: string },
) {
  return yield* execute(
    "login",
    HttpClientRequest.post(apiUrl({ apiBase, token: "" }, "/auth/login")).pipe(
      HttpClientRequest.acceptJson,
      HttpClientRequest.bodyJsonUnsafe(credentials),
    ),
    HangarLoginResponse,
  );
});

export const createApiToken = Effect.fn("Hangar.createApiToken")(function* (
  access: HangarServerAccess,
  name: string,
) {
  return yield* execute(
    "createApiToken",
    authorized(access, HttpClientRequest.post(apiUrl(access, "/me/tokens"))).pipe(
      HttpClientRequest.bodyJsonUnsafe({ name }),
    ),
    HangarCreatedApiToken,
  );
});

/** Ends the session `access` carries; an API token has nothing to end. */
export const logout = Effect.fn("Hangar.logout")(function* (access: HangarServerAccess) {
  yield* execute(
    "logout",
    authorized(access, HttpClientRequest.post(apiUrl(access, "/auth/logout"))),
    Schema.Unknown,
  );
});

export const hello = Effect.fn("Hangar.hello")(function* (access: HangarServerAccess) {
  return yield* execute(
    "hello",
    authorized(access, HttpClientRequest.post(apiUrl(access, "/hello"))).pipe(
      HttpClientRequest.bodyJsonUnsafe({
        client: { name: "t3code", version: "1" },
        protocols: [HANGAR_PROTOCOL],
        runtimes: [],
      }),
    ),
    HangarHelloResponse,
  );
});

const ListOf = <S extends Schema.Top>(item: S) => Schema.Struct({ items: Schema.Array(item) });

export const listTemplates = Effect.fn("Hangar.listTemplates")(function* (
  access: HangarServerAccess,
) {
  const result = yield* execute(
    "listTemplates",
    authorized(access, HttpClientRequest.get(apiUrl(access, "/templates"))),
    ListOf(HangarTemplate),
  );
  return result.items;
});

/** `labels` narrows the list on the broker; brokers that ignore the filter are narrowed here too. */
export const listEnvironments = Effect.fn("Hangar.listEnvironments")(function* (
  access: HangarServerAccess,
  filter?: { readonly labels?: Readonly<Record<string, string>> },
) {
  const labels = Object.entries(filter?.labels ?? {});
  const request = HttpClientRequest.get(apiUrl(access, "/environments")).pipe(
    HttpClientRequest.appendUrlParams(
      labels.map(([key, value]) => ["label", `${key}=${value}`] as const),
    ),
  );
  const result = yield* execute(
    "listEnvironments",
    authorized(access, request),
    ListOf(HangarEnvironment),
  );
  return result.items.filter((environment) =>
    labels.every(([key, value]) => environment.labels?.[key] === value),
  );
});

const environmentPath = (envId: string, suffix = "") =>
  `/environments/${encodeURIComponent(envId)}${suffix}`;

export const getEnvironment = Effect.fn("Hangar.getEnvironment")(function* (
  access: HangarServerAccess,
  envId: string,
) {
  return yield* execute(
    "getEnvironment",
    authorized(access, HttpClientRequest.get(apiUrl(access, environmentPath(envId)))),
    HangarEnvironment,
  );
});

export const createEnvironment = Effect.fn("Hangar.createEnvironment")(function* (
  access: HangarServerAccess,
  request: HangarCreateEnvironmentRequest,
) {
  return yield* execute(
    "createEnvironment",
    authorized(access, HttpClientRequest.post(apiUrl(access, "/environments"))).pipe(
      HttpClientRequest.bodyJsonUnsafe(request),
    ),
    HangarEnvironment,
  );
});

const lifecycle = (operation: "startEnvironment" | "stopEnvironment", verb: "start" | "stop") =>
  Effect.fn(`Hangar.${operation}`)(function* (access: HangarServerAccess, envId: string) {
    return yield* execute(
      operation,
      authorized(
        access,
        HttpClientRequest.post(apiUrl(access, environmentPath(envId, `:${verb}`))),
      ),
      HangarEnvironment,
    );
  });

export const startEnvironment = lifecycle("startEnvironment", "start");
export const stopEnvironment = lifecycle("stopEnvironment", "stop");

export const deleteEnvironment = Effect.fn("Hangar.deleteEnvironment")(function* (
  access: HangarServerAccess,
  envId: string,
) {
  return yield* execute(
    "deleteEnvironment",
    authorized(access, HttpClientRequest.delete(apiUrl(access, environmentPath(envId)))),
    Schema.Unknown,
  );
});

export const connectEnvironment = Effect.fn("Hangar.connectEnvironment")(function* (
  access: HangarServerAccess,
  envId: string,
) {
  return yield* execute(
    "connectEnvironment",
    authorized(access, HttpClientRequest.post(apiUrl(access, environmentPath(envId, ":connect")))),
    HangarConnectResponse,
  );
});

interface SseState {
  readonly buffer: string;
  readonly event: string;
  readonly data: ReadonlyArray<string>;
}

const SSE_START: SseState = { buffer: "", event: "", data: [] };

/** Feeds one chunk of a `text/event-stream` body; returns complete events' `data` for `status` events. */
export function feedServerSentEvents(
  state: SseState,
  chunk: string,
): readonly [SseState, ReadonlyArray<string>] {
  const lines = (state.buffer + chunk).split(/\r?\n/);
  const buffer = lines.pop() ?? "";
  let event = state.event;
  let data = state.data;
  const out: Array<string> = [];
  for (const line of lines) {
    if (line === "") {
      if (data.length > 0 && (event === "" || event === "status")) out.push(data.join("\n"));
      event = "";
      data = [];
    } else if (line.startsWith("event:")) {
      event = line.slice(6).trim();
    } else if (line.startsWith("data:")) {
      data = [...data, line.slice(5).replace(/^ /, "")];
    }
  }
  return [{ buffer, event, data }, out];
}

const decodeEnvironmentJson = Schema.decodeUnknownEffect(Schema.fromJsonString(HangarEnvironment));

/** Each change to the environment until it is deleted or the stream is interrupted. */
export const environmentEvents = (access: HangarServerAccess, envId: string) =>
  Stream.unwrap(
    Effect.gen(function* () {
      const http = yield* HttpClient.HttpClient;
      const response = yield* http
        .execute(
          HttpClientRequest.get(apiUrl(access, environmentPath(envId, "/events"))).pipe(
            HttpClientRequest.bearerToken(access.token),
            HttpClientRequest.setHeader("accept", "text/event-stream"),
          ),
        )
        .pipe(
          Effect.mapError(
            (cause) => new HangarRequestError({ operation: "environmentEvents", cause }),
          ),
        );
      if (response.status >= 400) return yield* failFromResponse("environmentEvents", response);
      return response.stream.pipe(
        Stream.decodeText(),
        Stream.mapAccum(() => SSE_START, feedServerSentEvents),
        Stream.mapEffect((json) => decodeEnvironmentJson(json)),
        Stream.mapError((cause) =>
          isHangarRequestError(cause)
            ? cause
            : new HangarRequestError({ operation: "environmentEvents", cause }),
        ),
      );
    }),
  );

/** The `t3-server` endpoint of a connect response, which must be a WebSocket with a token. */
export const t3Endpoint = (response: HangarConnectResponse) => {
  for (const endpoint of response.endpoints) {
    if (endpoint.kind === "ws" && endpoint.runtime === HANGAR_T3_RUNTIME && endpoint.token) {
      return endpoint;
    }
  }
  return undefined;
};
