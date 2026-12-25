import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, describe, it } from "@effect/vitest";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as Queue from "effect/Queue";

import { claudeTaskOutputRoot, tailClaudeTaskOutput } from "./ClaudeTaskOutputTail.ts";

const SESSION_ID = "0c91bb28-9e89-4889-bd22-3de9880233d3";
const TASK_ID = "bk6xreeye";

const makeTaskFile = Effect.gen(function* () {
  const fileSystem = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const root = yield* fileSystem.makeTempDirectoryScoped({ prefix: "claude-task-output-" });
  const tasks = path.join(root, "-private-tmp-project", SESSION_ID, "tasks");
  return { root, tasks, file: path.join(tasks, `${TASK_ID}.output`) };
});

// TestClock cannot interleave with real filesystem I/O; tests that wait on a poll use the live clock.
describe("tailClaudeTaskOutput", () => {
  it.live("follows a file that appears after the task starts, across split characters", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const fileSystem = yield* FileSystem.FileSystem;
        const { root, tasks, file } = yield* makeTaskFile;
        const chunks = yield* Queue.unbounded<string>();
        yield* tailClaudeTaskOutput({
          root,
          cwd: null,
          sessionId: SESSION_ID,
          taskId: TASK_ID,
          stop: yield* Deferred.make<void>(),
          onChunk: (chunk) => Queue.offer(chunks, chunk),
        }).pipe(Effect.forkScoped);

        yield* fileSystem.makeDirectory(tasks, { recursive: true });
        // Split the two-byte é across writes.
        const encoded = new TextEncoder().encode("café 1\n");
        yield* fileSystem.writeFile(file, encoded.subarray(0, 4));
        assert.equal(yield* Queue.take(chunks), "caf");

        yield* fileSystem.writeFile(file, encoded);
        assert.equal(yield* Queue.take(chunks), "é 1\n");
      }),
    ).pipe(Effect.provide(NodeServices.layer)),
  );

  it.live("skips ahead when the command writes faster than it is read", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const fileSystem = yield* FileSystem.FileSystem;
        const { root, tasks, file } = yield* makeTaskFile;
        yield* fileSystem.makeDirectory(tasks, { recursive: true });
        yield* fileSystem.writeFileString(file, "start\n");
        const chunks = yield* Queue.unbounded<string>();
        yield* tailClaudeTaskOutput({
          root,
          cwd: null,
          sessionId: SESSION_ID,
          taskId: TASK_ID,
          stop: yield* Deferred.make<void>(),
          onChunk: (chunk) => Queue.offer(chunks, chunk),
        }).pipe(Effect.forkScoped);
        assert.equal(yield* Queue.take(chunks), "start\n");

        // The skip lands on the second byte of a two-byte é.
        yield* fileSystem.writeFileString(file, `start\n${"é\n".repeat(1_000_000)}end.\n`);
        const flooded = yield* Queue.take(chunks);
        assert.isAtMost(flooded.length, 256 * 1024 + 1);
        assert.equal(flooded.slice(0, 3), "\n\né");
        assert.isTrue(flooded.endsWith("é\nend.\n"));
      }),
    ).pipe(Effect.provide(NodeServices.layer)),
  );

  it.effect("finds the folder named after the cwd without listing the others", () =>
    Effect.gen(function* () {
      const fileSystem = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const { root } = yield* makeTaskFile;
      const tasks = path.join(root, "-private-tmp-my-caf--v1-2", SESSION_ID, "tasks");
      yield* fileSystem.makeDirectory(tasks, { recursive: true });
      yield* fileSystem.writeFileString(path.join(tasks, `${TASK_ID}.output`), "done\n");
      const stop = yield* Deferred.make<void>();
      yield* Deferred.succeed(stop, undefined);
      const chunks: Array<string> = [];
      yield* tailClaudeTaskOutput({
        root,
        // macOS can hand over é as two code points; Claude composes it first.
        cwd: "/private/tmp/my cafe\u0301/v1.2",
        sessionId: SESSION_ID,
        taskId: TASK_ID,
        stop,
        onChunk: (chunk) => Effect.sync(() => void chunks.push(chunk)),
      }).pipe(
        Effect.provideService(FileSystem.FileSystem, {
          ...fileSystem,
          readDirectoryEntries: () => Effect.die("listed the temp root"),
        }),
      );
      assert.deepEqual(chunks, ["done\n"]);
    }).pipe(Effect.provide(NodeServices.layer)),
  );

  it.effect("scans past a wrong cwd guess, and ends the scan when the command stops", () =>
    Effect.gen(function* () {
      const fileSystem = yield* FileSystem.FileSystem;
      const { root, tasks, file } = yield* makeTaskFile;
      yield* fileSystem.makeDirectory(tasks, { recursive: true });
      yield* fileSystem.writeFileString(file, "done\n");
      // Stops the command during the given check; null stops it before the tail starts.
      const run = Effect.fnUntraced(function* (stopAtCheck: number | null) {
        const stop = yield* Deferred.make<void>();
        if (stopAtCheck === null) yield* Deferred.succeed(stop, undefined);
        const chunks: Array<string> = [];
        let checks = 0;
        yield* tailClaudeTaskOutput({
          root,
          cwd: "/elsewhere",
          sessionId: SESSION_ID,
          taskId: TASK_ID,
          stop,
          onChunk: (chunk) => Effect.sync(() => void chunks.push(chunk)),
        }).pipe(
          Effect.provideService(FileSystem.FileSystem, {
            ...fileSystem,
            exists: (target) =>
              Effect.suspend(() => {
                checks += 1;
                return checks === stopAtCheck
                  ? Deferred.succeed(stop, undefined).pipe(Effect.as(false))
                  : fileSystem.exists(target);
              }),
          }),
        );
        return { chunks, checks };
      });
      assert.deepEqual(yield* run(null), { chunks: ["done\n"], checks: 2 });
      assert.deepEqual(yield* run(1), { chunks: [], checks: 1 });
    }).pipe(Effect.provide(NodeServices.layer)),
  );
});

describe("claudeTaskOutputRoot", () => {
  it.effect.skipIf(process.getuid === undefined)(
    "uses the temp dir Claude Code resolves from its environment on each platform",
    () =>
      Effect.gen(function* () {
        const path = yield* Path.Path;
        const user = `claude-${process.getuid?.()}`;
        const root = (
          environment: Record<string, string>,
          platform: NodeJS.Platform,
          cwd: string | null = null,
        ) => claudeTaskOutputRoot(environment, path, cwd, platform);
        assert.equal(root({ TMPDIR: "/var/folders/x/T/" }, "linux"), `/var/folders/x/T/${user}`);
        assert.equal(root({ TMP: "/tmp/user/1000" }, "linux"), `/tmp/user/1000/${user}`);
        assert.equal(root({}, "linux"), `/tmp/${user}`);
        assert.equal(root({ TMPDIR: "/var/folders/x/T/" }, "darwin"), `/tmp/${user}`);
        assert.equal(
          root({ CLAUDE_CODE_TMPDIR: "/srv/claude", TMPDIR: "/var/folders/x/T/" }, "linux"),
          `/srv/claude/${user}`,
        );
        assert.equal(
          root({ CLAUDE_CODE_TMPDIR: "/srv/claude", TMPDIR: "/var/folders/x/T/" }, "darwin"),
          `/srv/claude/${user}`,
        );
        assert.equal(
          root({ TMPDIR: "tmp" }, "linux", "/work/project"),
          `/work/project/tmp/${user}`,
        );
        assert.equal(
          root({ CLAUDE_CODE_TMPDIR: "../claude" }, "darwin", "/work/project"),
          `/work/claude/${user}`,
        );
      }).pipe(Effect.provide(NodeServices.layer)),
  );
});
