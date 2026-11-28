/**
 * Hangar's gateway admits a request that carries the environment's short-lived token. Browsers
 * cannot put a header on a WebSocket upgrade or a CORS preflight, so the token rides in the
 * `hangar_token` query parameter on every request to a gateway origin; the gateway strips it before
 * the request reaches T3 Code, and T3 Code's own `Authorization` passes through untouched.
 */
export const GATEWAY_TOKEN_PARAM = "hangar_token";

/**
 * The gateway marks the responses it writes itself, so a client never mistakes them for T3 Code's:
 * `token-rejected` (401: the gateway token is missing, expired or invalid) and
 * `upstream-unavailable` (502: the environment is not running).
 */
export const GATEWAY_MARKER_HEADER = "x-hangar-gateway";

export type HangarGatewayRejection = "token-rejected" | "upstream-unavailable";

export const gatewayRejection = (response: Response): HangarGatewayRejection | undefined => {
  const marker = response.headers.get(GATEWAY_MARKER_HEADER);
  return marker === "token-rejected" || marker === "upstream-unavailable" ? marker : undefined;
};

/**
 * What a gateway request rejects with when the gateway refused it. It surfaces as a transport
 * failure, never as T3 Code's own 401, so it cannot sign anyone out.
 */
// @effect-diagnostics-next-line extendsNativeError:off - `fetch` rejects with it; Effect wraps it as a transport cause
export class HangarGatewayRejectedError extends Error {
  readonly rejection: HangarGatewayRejection;
  readonly status: number;

  constructor(rejection: HangarGatewayRejection, status: number) {
    super(
      rejection === "token-rejected"
        ? "Hangar's gateway refused this device's gateway token."
        : "Hangar's gateway could not reach the environment.",
    );
    this.name = "HangarGatewayRejectedError";
    this.rejection = rejection;
    this.status = status;
  }
}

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
  readonly #renewers = new Map<string, () => Promise<boolean>>();
  readonly #renewals = new Map<string, Promise<boolean>>();
  readonly #unavailable = new Set<string>();

  set(gatewayUrl: string, token: string, expiresAtEpochMs: number): void {
    const key = originKey(gatewayUrl);
    if (key !== undefined) this.#tokens.set(key, { token, expiresAtEpochMs });
  }

  delete(gatewayUrl: string): void {
    const key = originKey(gatewayUrl);
    if (key === undefined) return;
    this.#tokens.delete(key);
    this.#renewers.delete(key);
  }

  /** How to mint a fresh token for the origin (Hangar's `:connect`); resolves whether it did. */
  setRenewer(gatewayUrl: string, renew: () => Promise<boolean>): void {
    const key = originKey(gatewayUrl);
    if (key !== undefined) this.#renewers.set(key, renew);
  }

  /** One renewal per origin at a time; requests rejected together share it. */
  renew(url: string | URL): Promise<boolean> {
    const key = originKey(url);
    const renewer = key === undefined ? undefined : this.#renewers.get(key);
    if (key === undefined || renewer === undefined) return Promise.resolve(false);
    const running = this.#renewals.get(key);
    if (running !== undefined) return running;
    const renewal = renewer()
      .catch(() => false)
      .finally(() => this.#renewals.delete(key));
    this.#renewals.set(key, renewal);
    return renewal;
  }

  /** Whether the gateway said the environment was unreachable since the last call. */
  takeUpstreamUnavailable(url: string | URL): boolean {
    const key = originKey(url);
    return key !== undefined && this.#unavailable.delete(key);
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

  /**
   * Adds the token to gateway requests. A `token-rejected` answer renews the token and retries the
   * request once; any answer the gateway marks as its own rejects with `HangarGatewayRejectedError`.
   */
  fetch(fetchFn: typeof globalThis.fetch): typeof globalThis.fetch {
    const send = (input: RequestInfo | URL, init: RequestInit | undefined) => {
      if (input instanceof Request) {
        const decorated = this.decorate(input.url);
        return fetchFn(decorated === input.url ? input : new Request(decorated, input), init);
      }
      return fetchFn(this.decorate(input instanceof URL ? input.toString() : input), init);
    };
    return async (input, init) => {
      const url = input instanceof Request ? input.url : input.toString();
      if (this.get(url) === undefined) return send(input, init);
      // A streamed body is gone once sent, so such a request is not retried.
      const replay =
        init?.body instanceof ReadableStream
          ? undefined
          : input instanceof Request
            ? input.clone()
            : input;
      const sentWith = this.get(url)?.token;
      let response = await send(input, init);
      let rejection = gatewayRejection(response);
      // A token renewed while this request was out is already the fix; only a stale one renews.
      if (
        rejection === "token-rejected" &&
        replay !== undefined &&
        (this.get(url)?.token !== sentWith || (await this.renew(url)))
      ) {
        response = await send(replay, init);
        rejection = gatewayRejection(response);
      }
      if (rejection === undefined) return response;
      if (rejection === "upstream-unavailable") {
        const key = originKey(url);
        if (key !== undefined) this.#unavailable.add(key);
      }
      throw new HangarGatewayRejectedError(rejection, response.status);
    };
  }
}
