import * as Config from "effect/Config";
import * as DateTime from "effect/DateTime";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schedule from "effect/Schedule";
import * as SqlClient from "effect/sql/SqlClient";

import { forkParked } from "../serverActivation.ts";

// Hangar stops an environment after its idle timeout unless this file changed within the last minute.
const BEAT = Duration.seconds(30);

/** Set by Hangar inside its environments; T3 Code touches it while an agent works for the user. */
const ActivityFileConfig = Config.String("HANGAR_ACTIVITY_FILE").pipe(Config.option);

/**
 * Whether an agent is working with nobody holding it up: a live run whose thread asks the person
 * nothing (approval, question, secret). A prompt nobody answers must not keep paid compute alive,
 * and a session idle between turns has no live run.
 */
export const hasUnblockedRun = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const rows = yield* sql<{ readonly busy: number }>`
    SELECT EXISTS (
      SELECT 1 FROM orchestration_v2_projection_runs run
      WHERE run.status IN ('preparing', 'starting', 'running', 'waiting')
        AND NOT EXISTS (
          SELECT 1 FROM orchestration_v2_projection_runtime_requests request
          WHERE request.thread_id = run.thread_id
            AND request.status = 'pending'
            AND request.kind <> 'dynamic_tool_call'
        )
        AND NOT EXISTS (
          SELECT 1 FROM orchestration_v2_projection_turn_items item
          WHERE item.run_id = run.run_id
            AND item.type = 'secret_request'
            AND item.status = 'waiting'
        )
    ) AS busy
  `;
  return rows[0]?.busy === 1;
});

/** Writes the time to `path` on every beat that finds work; a failed beat is logged and the next one tries again. */
export const reportWhileBusy = Effect.fn("HangarActivity.reportWhileBusy")(function* <E, R>(
  path: string,
  busy: Effect.Effect<boolean, E, R>,
) {
  const fileSystem = yield* FileSystem.FileSystem;
  const beat = Effect.gen(function* () {
    if (!(yield* busy)) return;
    const now = yield* DateTime.now;
    yield* fileSystem.writeFileString(path, `${DateTime.formatIso(now)}\n`);
  }).pipe(
    Effect.catchCause((cause) => Effect.logWarning("Hangar activity report failed", { cause })),
  );
  yield* beat.pipe(Effect.repeat(Schedule.spaced(BEAT)));
});

export const layer = Layer.effectDiscard(
  Effect.gen(function* () {
    const path = yield* ActivityFileConfig.pipe(Effect.orElseSucceed(() => Option.none<string>()));
    if (Option.isNone(path) || path.value.trim() === "") return;
    yield* forkParked(reportWhileBusy(path.value, hasUnblockedRun));
  }),
);
