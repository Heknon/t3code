import { isHangarRequestError } from "@t3tools/hangar/client";
import { mFallback, msg } from "gt-i18n";
import type { MFunctionType } from "gt-i18n/types";

/**
 * Adding a Hangar server, without the service: forms import this on its own, so a sign-in screen
 * does not load the connection runtime.
 */
export { HangarRequestError } from "@t3tools/hangar/client";

/**
 * A pasted API token, or a username and password: those sign in, mint a personal API token named
 * `tokenName` for this device and sign the session out again, so only the token is kept.
 */
export type AddHangarServerInput =
  | { readonly url: string; readonly token: string }
  | {
      readonly url: string;
      readonly username: string;
      readonly password: string;
      readonly tokenName: string;
    };

export type HangarSignInMethod = "password" | "token";

/** The method a form uses: the person's pick, password by default, a token where that is all. */
export const hangarSignInMethod = (
  offersPassword: boolean | null,
  picked: HangarSignInMethod | null,
): HangarSignInMethod => (offersPassword === false ? "token" : (picked ?? "password"));

/** What a filled-in form adds, or null while a field it needs is empty. */
export function hangarAddServerInput(
  form: {
    readonly url: string;
    readonly method: HangarSignInMethod;
    readonly username: string;
    readonly password: string;
    readonly token: string;
  },
  tokenName: string,
): AddHangarServerInput | null {
  if (form.url.trim() === "") return null;
  if (form.method === "token") {
    return form.token.trim() === "" ? null : { url: form.url, token: form.token };
  }
  return form.username.trim() === "" || form.password === ""
    ? null
    : { url: form.url, username: form.username, password: form.password, tokenName };
}

/** The name of the API token a password sign-in creates, as Hangar lists it to the person. */
export const hangarDeviceTokenName = (device: {
  readonly deviceModel?: string;
  readonly browser?: string;
  readonly os?: string;
}): string => {
  const known = (value: string | undefined) =>
    value !== undefined && value !== "unknown" && value !== "other" ? value : undefined;
  const os = known(device.os);
  const browser = known(device.browser);
  const name =
    known(device.deviceModel) ??
    (browser !== undefined && os !== undefined ? `${browser} on ${os}` : (os ?? browser));
  // Stored in Hangar as a label; Hangar caps token names at 80 characters.
  return `T3 Code on ${name ?? "this device"}`.slice(0, 80);
};

/** Why adding a Hangar server failed, for the form that asked. */
export function hangarAddServerErrorText(
  error: unknown,
  resolve: MFunctionType = mFallback,
): string {
  if (!isHangarRequestError(error)) {
    return error instanceof Error && error.message !== ""
      ? error.message
      : resolve(msg("Could not add the Hangar server"));
  }
  if (error.operation === "discover") {
    return resolve(msg("No Hangar server answered at that address."));
  }
  if (error.operation === "login") {
    if (error.status === 401) return resolve(msg("Wrong username or password."));
    if (error.status === 404) {
      return resolve(
        msg("This Hangar server does not offer password sign-in. Paste an API token instead."),
      );
    }
    if (error.status === 429) {
      return error.retryAfterSeconds === undefined
        ? resolve(msg("Too many sign-in attempts. Try again later."))
        : resolve(
            msg(
              "{seconds, plural, one {Too many sign-in attempts. Try again in {seconds} second.} other {Too many sign-in attempts. Try again in {seconds} seconds.}}",
              { seconds: Math.ceil(error.retryAfterSeconds) },
            ),
          );
    }
    if (error.status === 503 || error.code === "backend_unavailable") {
      return resolve(
        msg("Hangar cannot reach its user directory right now. Try again in a moment."),
      );
    }
  }
  if (error.operation === "hello" && (error.status === 401 || error.status === 403)) {
    return resolve(msg("Hangar did not accept that API token."));
  }
  return error.message;
}
