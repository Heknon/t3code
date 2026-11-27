import { describe, expect, it } from "@effect/vitest";
import * as ConfigProvider from "effect/ConfigProvider";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Ref from "effect/Ref";
import * as SqlClient from "effect/sql/SqlClient";
import * as TestClock from "effect/testing/TestClock";

import * as SqlitePersistence from "../persistence/Sqlite.ts";
import * as HangarActivity from "./HangarActivity.ts";

const recordingFileSystem = (writes: Ref.Ref<ReadonlyArray<string>>) =>
  FileSystem.layerNoop({
    writeFileString: (path) => Ref.update(writes, (current) => [...current, path]),
  });

const insertRun = (runId: string, threadId: string, status: string) =>
  Effect.flatMap(
    SqlClient.SqlClient,
    (sql) => sql`
      INSERT INTO orchestration_v2_projection_runs
        (run_id, thread_id, ordinal, provider, status, requested_at, payload_json)
      VALUES (${runId}, ${threadId}, 1, 'codex', ${status}, '2026-11-27T00:00:00.000Z', '{}')
    `,
  );

const insertRequest = (threadId: string, kind: string, status: string) =>
  Effect.flatMap(
    SqlClient.SqlClient,
    (sql) => sql`
      INSERT INTO orchestration_v2_projection_runtime_requests
        (runtime_request_id, thread_id, node_id, kind, status, created_at, payload_json)
      VALUES (${`${threadId}-${kind}`}, ${threadId}, 'node', ${kind}, ${status}, '2026-11-27T00:00:00.000Z', '{}')
    `,
  );

describe("HangarActivity.hasUnblockedRun", () => {
  it.effect("counts a running turn, but not one waiting on the person or a settled one", () =>
    Effect.gen(function* () {
      expect(yield* HangarActivity.hasUnblockedRun).toBe(false);
      yield* insertRun("settled", "thread-0", "completed");
      expect(yield* HangarActivity.hasUnblockedRun).toBe(false);

      yield* insertRun("run-1", "thread-1", "running");
      expect(yield* HangarActivity.hasUnblockedRun).toBe(true);

      yield* insertRequest("thread-1", "dynamic_tool_call", "pending");
      expect(yield* HangarActivity.hasUnblockedRun).toBe(true);

      yield* insertRequest("thread-1", "command", "pending");
      expect(yield* HangarActivity.hasUnblockedRun).toBe(false);

      yield* insertRun("run-2", "thread-2", "running");
      expect(yield* HangarActivity.hasUnblockedRun).toBe(true);
    }).pipe(Effect.provide(SqlitePersistence.layerMemory)),
  );
});

describe("HangarActivity.reportWhileBusy", () => {
  it.effect("touches the file on each beat only while busy", () =>
    Effect.gen(function* () {
      const writes = yield* Ref.make<ReadonlyArray<string>>([]);
      const busy = yield* Ref.make(true);
      yield* HangarActivity.reportWhileBusy("/run/hangar/activity/t3-server", Ref.get(busy)).pipe(
        Effect.provide(recordingFileSystem(writes)),
        Effect.forkScoped,
      );
      yield* TestClock.adjust("1 second");
      expect(yield* Ref.get(writes)).toHaveLength(1);
      yield* TestClock.adjust("30 seconds");
      expect(yield* Ref.get(writes)).toHaveLength(2);

      yield* Ref.set(busy, false);
      yield* TestClock.adjust("120 seconds");
      expect(yield* Ref.get(writes)).toEqual([
        "/run/hangar/activity/t3-server",
        "/run/hangar/activity/t3-server",
      ]);
    }),
  );

  it.effect("does no file I/O outside Hangar", () =>
    Effect.gen(function* () {
      const writes = yield* Ref.make<ReadonlyArray<string>>([]);
      const build = (env: Record<string, string>) =>
        Layer.build(HangarActivity.layer).pipe(
          Effect.provide(
            Layer.mergeAll(
              recordingFileSystem(writes),
              ConfigProvider.layer(ConfigProvider.fromEnvRecord(env)),
            ),
          ),
        );
      yield* insertRun("run-1", "thread-1", "running");
      yield* build({});
      yield* TestClock.adjust("120 seconds");
      expect(yield* Ref.get(writes)).toEqual([]);

      yield* build({ HANGAR_ACTIVITY_FILE: "/run/hangar/activity/t3-server" });
      yield* TestClock.adjust("1 second");
      expect(yield* Ref.get(writes)).toEqual(["/run/hangar/activity/t3-server"]);
    }).pipe(Effect.provide(SqlitePersistence.layerMemory)),
  );
});
