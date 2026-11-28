import { AuthStandardClientScopes, type AuthPairingCredentialResult } from "@t3tools/contracts";
import {
  type HangarAssertionFailure,
  HangarJwks,
  type HangarJwk,
  hangarSigningKeys,
  verifyHangarAssertion,
} from "@t3tools/hangar/assertion";
import * as Clock from "effect/Clock";
import * as Config from "effect/Config";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Ref from "effect/Ref";
import * as Schema from "effect/Schema";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientRequest from "effect/http/HttpClientRequest";

import type * as ManagedLimits from "../policy/managedLimits.ts";
import * as EnvironmentAuth from "./EnvironmentAuth.ts";

export class HangarSignInNotConfiguredError extends Schema.TaggedError<HangarSignInNotConfiguredError>()(
  "HangarSignInNotConfiguredError",
  {},
) {
  override get message(): string {
    return "This server was not started by Hangar.";
  }
}

export class HangarSignInRejectedError extends Schema.TaggedError<HangarSignInRejectedError>()(
  "HangarSignInRejectedError",
  {
    reason: Schema.Literals([
      "missing_assertion",
      "malformed",
      "unsupported_algorithm",
      "unknown_key",
      "invalid_signature",
      "issuer_mismatch",
      "audience_mismatch",
      "subject_mismatch",
      "expired",
      "not_yet_valid",
    ]),
  },
) {
  override get message(): string {
    return `The Hangar assertion was refused (${this.reason}).`;
  }
}

export class HangarSignInKeysError extends Schema.TaggedError<HangarSignInKeysError>()(
  "HangarSignInKeysError",
  { jwksHost: Schema.String, cause: Schema.Defect() },
) {
  override get message(): string {
    return `Hangar's signing keys could not be read from ${this.jwksHost}.`;
  }
}

/** Who Hangar says owns this environment, and where to check its assertions. Set by Hangar's bundle. */
const HangarEnvironmentConfig = Config.all({
  envId: Config.String("HANGAR_ENV_ID"),
  owner: Config.String("HANGAR_OWNER"),
  issuer: Config.String("HANGAR_ASSERTION_ISSUER"),
  jwksUrl: Config.String("HANGAR_ASSERTION_JWKS_URL"),
}).pipe(Config.option);

export class HangarSignIn extends Context.Service<
  HangarSignIn,
  {
    /**
     * Signs the environment's owner in from the gateway's `X-Hangar-Assertion`, returning the
     * one-time pairing credential a new client exchanges as usual.
     */
    readonly signIn: (
      assertion: string | undefined,
    ) => Effect.Effect<
      AuthPairingCredentialResult,
      | HangarSignInNotConfiguredError
      | HangarSignInRejectedError
      | HangarSignInKeysError
      | EnvironmentAuth.ServerAuthInternalError
      | ManagedLimits.ManagedPolicyRefusedError
    >;
  }
>()("t3/auth/HangarSignIn") {}

const decodeJwks = Schema.decodeUnknownEffect(HangarJwks);

// A rotated key is picked up on the next refused assertion, at most this often.
const JWKS_REFRESH_INTERVAL = Duration.seconds(30);
const PAIRING_TTL = Duration.minutes(2);

const make = Effect.gen(function* () {
  const config = yield* HangarEnvironmentConfig;
  const environmentAuth = yield* EnvironmentAuth.EnvironmentAuth;
  const http = yield* HttpClient.HttpClient;
  const cached = yield* Ref.make<{ keys: ReadonlyArray<HangarJwk>; fetchedAtMs: number } | null>(
    null,
  );

  if (Option.isNone(config)) {
    return HangarSignIn.of({
      signIn: Effect.fn("HangarSignIn.signIn")(function* () {
        return yield* new HangarSignInNotConfiguredError();
      }),
    });
  }
  const hangar = config.value;
  const jwksHost = URL.canParse(hangar.jwksUrl) ? new URL(hangar.jwksUrl).host : "invalid-url";

  const fetchKeys = Effect.fn("HangarSignIn.fetchKeys")(
    function* () {
      const response = yield* http.execute(
        HttpClientRequest.get(hangar.jwksUrl).pipe(HttpClientRequest.acceptJson),
      );
      const body = yield* response.json;
      const keys = hangarSigningKeys(yield* decodeJwks(body));
      yield* Ref.set(cached, { keys, fetchedAtMs: yield* Clock.currentTimeMillis });
      return keys;
    },
    Effect.mapError((cause) => new HangarSignInKeysError({ jwksHost, cause })),
  );

  const verify = Effect.fn("HangarSignIn.verify")(function* (assertion: string) {
    const nowMs = yield* Clock.currentTimeMillis;
    const current = yield* Ref.get(cached);
    const check = (keys: ReadonlyArray<HangarJwk>) =>
      verifyHangarAssertion(assertion, keys, {
        issuer: hangar.issuer,
        audience: hangar.envId,
        subject: hangar.owner,
        nowEpochSeconds: Math.floor(nowMs / 1000),
      });
    let result = check(current?.keys ?? (yield* fetchKeys()));
    const mayRefresh =
      current !== null && nowMs - current.fetchedAtMs >= Duration.toMillis(JWKS_REFRESH_INTERVAL);
    const keyMayHaveRotated = (reason: HangarAssertionFailure) =>
      reason === "unknown_key" || reason === "invalid_signature";
    if (!result.ok && mayRefresh && keyMayHaveRotated(result.reason)) {
      result = check(yield* fetchKeys());
    }
    if (!result.ok) return yield* new HangarSignInRejectedError({ reason: result.reason });
  });

  const signIn: HangarSignIn["Service"]["signIn"] = Effect.fn("HangarSignIn.signIn")(
    function* (assertion) {
      if (assertion === undefined || assertion.trim() === "") {
        return yield* new HangarSignInRejectedError({ reason: "missing_assertion" });
      }
      yield* verify(assertion);
      // The same default grant and one-time link a person's pairing link gives a new device.
      const issued = yield* environmentAuth.createPairingLink({
        scopes: AuthStandardClientScopes,
        ttl: PAIRING_TTL,
        label: "Hangar",
      });
      yield* Effect.logInfo("Hangar sign-in issued a pairing credential.", {
        hangarEnvironmentId: hangar.envId,
        pairingLinkId: issued.id,
      });
      return {
        id: issued.id,
        credential: issued.credential,
        ...(issued.label ? { label: issued.label } : {}),
        expiresAt: DateTime.toUtc(issued.expiresAt),
      } satisfies AuthPairingCredentialResult;
    },
  );

  return HangarSignIn.of({ signIn });
});

export const layer = Layer.effect(HangarSignIn, make);
