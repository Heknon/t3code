import { p256 } from "@noble/curves/nist";
import { sha256 } from "@noble/hashes/sha2";
import { describe, expect, it } from "@effect/vitest";
import * as Base64Url from "effect/encoding/Base64Url";

import { hangarAssertionKeyId, type HangarJwk, verifyHangarAssertion } from "./assertion.ts";

const makeKey = (kid: string) => {
  const secret = p256.utils.randomPrivateKey();
  const publicKey = p256.getPublicKey(secret, false);
  const jwk: HangarJwk = {
    kty: "EC",
    crv: "P-256",
    x: Base64Url.encode(publicKey.slice(1, 33)),
    y: Base64Url.encode(publicKey.slice(33)),
    kid,
  };
  const sign = (claims: Record<string, unknown>, header: Record<string, unknown> = {}) => {
    const input = `${Base64Url.encode(JSON.stringify({ alg: "ES256", kid, typ: "JWT", ...header }))}.${Base64Url.encode(JSON.stringify(claims))}`;
    const signature = p256.sign(sha256(new TextEncoder().encode(input)), secret, {
      prehash: false,
    });
    return `${input}.${Base64Url.encode(signature.toCompactRawBytes())}`;
  };
  return { jwk, sign };
};

const NOW = 1_800_000_000;
const expected = {
  issuer: "https://hangar.test",
  audience: "env-abc",
  subject: "alice",
  nowEpochSeconds: NOW,
};
const claims = { iss: "https://hangar.test", aud: "env-abc", sub: "alice", exp: NOW + 900 };

describe("verifyHangarAssertion", () => {
  const key = makeKey("k1");
  const other = makeKey("k2");

  it("accepts the broker's token for this environment and its owner", () => {
    expect(verifyHangarAssertion(key.sign(claims), [other.jwk, key.jwk], expected)).toEqual({
      ok: true,
      subject: "alice",
      expiresAtEpochSeconds: NOW + 900,
    });
    expect(hangarAssertionKeyId(key.sign(claims))).toBe("k1");
  });

  it.each([
    ["a key the broker does not publish", other.sign(claims), "unknown_key"],
    ["a forged signature", `${key.sign(claims).slice(0, -6)}AAAAAA`, "invalid_signature"],
    ["another issuer", key.sign({ ...claims, iss: "https://evil.test" }), "issuer_mismatch"],
    ["another environment", key.sign({ ...claims, aud: "env-other" }), "audience_mismatch"],
    ["another user", key.sign({ ...claims, sub: "mallory" }), "subject_mismatch"],
    ["an expired token", key.sign({ ...claims, exp: NOW - 120 }), "expired"],
    ["a token with no expiry", key.sign({ ...claims, exp: undefined }), "expired"],
    ["alg none", key.sign(claims, { alg: "none" }), "unsupported_algorithm"],
    ["garbage", "not-a-jwt", "malformed"],
  ])("refuses %s", (_name, token, reason) => {
    expect(verifyHangarAssertion(token, [key.jwk], expected)).toEqual({ ok: false, reason });
  });
});
