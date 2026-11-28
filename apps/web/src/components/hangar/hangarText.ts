import * as Cause from "effect/Cause";
import { AsyncResult } from "effect/reactivity";

/** The failure's own message, without the error's class name. */
export const hangarFailureText = (
  result: AsyncResult.AsyncResult<unknown, unknown>,
): string | null => {
  if (!AsyncResult.isFailure(result)) return null;
  const error = Cause.squash(result.cause);
  return error instanceof Error ? error.message : String(error);
};
