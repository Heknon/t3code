/**
 * Hangar's gateway admits a request that carries the environment's short-lived token. Browsers
 * cannot put a header on a WebSocket upgrade or a CORS preflight, so the token rides in the
 * `hangar_token` query parameter on every request to a gateway origin; the gateway strips it before
 * the request reaches T3 Code, and T3 Code's own `Authorization` passes through untouched.
 */
export const GATEWAY_TOKEN_PARAM = "hangar_token";

interface GatewayToken {
  readonly token: string;
  readonly expiresAtEpochMs: number;
}

const originKey = (url: string | URL): string | undefined => {
  try {
    const parsed = new URL(url);
    if (parsed.protocol === "ws:") parsed.protocol = "http:";
    else if (parsed.protocol === "wss:") parsed.protocol = "https:";
    return parsed.origin;
  } catch {
    return undefined;
  }
};

/** The current token for each gateway origin, read at request time so renewals apply to the next request. */
export class HangarGatewayTokens {
  readonly #tokens = new Map<string, GatewayToken>();

  set(gatewayUrl: string, token: string, expiresAtEpochMs: number): void {
    const key = originKey(gatewayUrl);
    if (key !== undefined) this.#tokens.set(key, { token, expiresAtEpochMs });
  }

  delete(gatewayUrl: string): void {
    const key = originKey(gatewayUrl);
    if (key !== undefined) this.#tokens.delete(key);
  }

  get(url: string | URL): GatewayToken | undefined {
    const key = originKey(url);
    return key === undefined ? undefined : this.#tokens.get(key);
  }

  /** `url` with the gateway token added when it names a gateway origin, otherwise unchanged. */
  decorate(url: string): string {
    const entry = this.get(url);
    if (entry === undefined) return url;
    const parsed = new URL(url);
    parsed.searchParams.set(GATEWAY_TOKEN_PARAM, entry.token);
    return parsed.toString();
  }

  fetch(fetchFn: typeof globalThis.fetch): typeof globalThis.fetch {
    return (input, init) => {
      if (input instanceof Request) {
        const decorated = this.decorate(input.url);
        return fetchFn(decorated === input.url ? input : new Request(decorated, input), init);
      }
      return fetchFn(this.decorate(input instanceof URL ? input.toString() : input), init);
    };
  }
}
