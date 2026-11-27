import { p256 } from "@noble/curves/nist";
import { sha256 } from "@noble/hashes/sha2";
import * as Base64Url from "effect/encoding/Base64Url";
import * as Option from "effect/Option";
import * as Result from "effect/Result";
import * as Schema from "effect/Schema";

/**
 * Hangar's gateway forwards the token it verified as `X-Hangar-Assertion`: an ES256 JWT from the
 * broker with `iss` the broker, `aud` the environment id and `sub` the user. An app inside the
 * environment checks it itself against the broker's JWKS, so a request that did not come through
 * the gateway (or forged the header) is refused without trusting the network.
 */
export const HANGAR_ASSERTION_HEADER = "x-hangar-assertion";

export const HangarJwk = Schema.Struct({
  kty: Schema.Literal("EC"),
  crv: Schema.Literal("P-256"),
  x: Schema.String,
  y: Schema.String,
  kid: Schema.optionalKey(Schema.String),
});
export type HangarJwk = typeof HangarJwk.Type;

export const HangarJwks = Schema.Struct({ keys: Schema.Array(Schema.Unknown) });

const isHangarJwk = Schema.is(HangarJwk);

/** The keys in a JWKS document that can verify ES256; other keys are ignored. */
export const hangarSigningKeys = (jwks: typeof HangarJwks.Type): ReadonlyArray<HangarJwk> =>
  jwks.keys.filter(isHangarJwk);

const Header = Schema.Struct({ alg: Schema.String, kid: Schema.optionalKey(Schema.String) });
const Claims = Schema.Struct({
  iss: Schema.optionalKey(Schema.String),
  sub: Schema.optionalKey(Schema.String),
  aud: Schema.optionalKey(Schema.Union([Schema.String, Schema.Array(Schema.String)])),
  exp: Schema.optionalKey(Schema.Number),
  nbf: Schema.optionalKey(Schema.Number),
});
const decodeHeader = Schema.decodeUnknownOption(Schema.fromJsonString(Header));
const decodeClaims = Schema.decodeUnknownOption(Schema.fromJsonString(Claims));

export type HangarAssertionFailure =
  | "malformed"
  | "unsupported_algorithm"
  | "unknown_key"
  | "invalid_signature"
  | "issuer_mismatch"
  | "audience_mismatch"
  | "subject_mismatch"
  | "expired"
  | "not_yet_valid";

export interface HangarAssertionExpectation {
  readonly issuer: string;
  /** The environment id: Hangar mints each token for one environment. */
  readonly audience: string;
  /** The environment's owner: only they may sign in through the gateway. */
  readonly subject: string;
  readonly nowEpochSeconds: number;
}

export type HangarAssertionResult =
  | { readonly ok: true; readonly subject: string; readonly expiresAtEpochSeconds: number }
  | { readonly ok: false; readonly reason: HangarAssertionFailure };

const CLOCK_SKEW_SECONDS = 60;

const decodeSegment = (segment: string) => Result.getOrUndefined(Base64Url.decodeString(segment));

/** The key id the assertion names, so a verifier can refetch the JWKS when it has rotated. */
export const hangarAssertionKeyId = (token: string): string | undefined => {
  const header = decodeSegment(token.split(".")[0] ?? "");
  return header === undefined ? undefined : Option.getOrUndefined(decodeHeader(header))?.kid;
};

export function verifyHangarAssertion(
  token: string,
  keys: ReadonlyArray<HangarJwk>,
  expected: HangarAssertionExpectation,
): HangarAssertionResult {
  const fail = (reason: HangarAssertionFailure) => ({ ok: false, reason }) as const;
  const parts = token.trim().split(".");
  if (parts.length !== 3 || !parts[0] || !parts[1] || !parts[2]) return fail("malformed");
  const headerJson = decodeSegment(parts[0]);
  const claimsJson = decodeSegment(parts[1]);
  const signature = Result.getOrUndefined(Base64Url.decode(parts[2]));
  if (headerJson === undefined || claimsJson === undefined || signature === undefined) {
    return fail("malformed");
  }
  const header = Option.getOrUndefined(decodeHeader(headerJson));
  const claims = Option.getOrUndefined(decodeClaims(claimsJson));
  if (header === undefined || claims === undefined) return fail("malformed");
  if (header.alg !== "ES256") return fail("unsupported_algorithm");

  const candidates =
    header.kid === undefined
      ? keys
      : keys.filter((key) => key.kid === undefined || key.kid === header.kid);
  if (candidates.length === 0) return fail("unknown_key");
  const signed = sha256(new TextEncoder().encode(`${parts[0]}.${parts[1]}`));
  const verified = candidates.some((key) => {
    const x = Result.getOrUndefined(Base64Url.decode(key.x));
    const y = Result.getOrUndefined(Base64Url.decode(key.y));
    if (x === undefined || y === undefined || x.length !== 32 || y.length !== 32) return false;
    const publicKey = new Uint8Array(65);
    publicKey[0] = 0x04;
    publicKey.set(x, 1);
    publicKey.set(y, 33);
    try {
      return p256.verify(signature, signed, publicKey, { prehash: false, format: "compact" });
    } catch {
      return false;
    }
  });
  if (!verified) return fail("invalid_signature");

  if (claims.iss !== expected.issuer) return fail("issuer_mismatch");
  const audiences = typeof claims.aud === "string" ? [claims.aud] : (claims.aud ?? []);
  if (!audiences.includes(expected.audience)) return fail("audience_mismatch");
  if (claims.sub === undefined || claims.sub !== expected.subject) return fail("subject_mismatch");
  if (claims.exp === undefined || claims.exp + CLOCK_SKEW_SECONDS <= expected.nowEpochSeconds) {
    return fail("expired");
  }
  if (claims.nbf !== undefined && claims.nbf - CLOCK_SKEW_SECONDS > expected.nowEpochSeconds) {
    return fail("not_yet_valid");
  }
  return { ok: true, subject: claims.sub, expiresAtEpochSeconds: claims.exp };
}
