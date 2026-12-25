import * as NodeModule from "node:module";

import { assert, it } from "@effect/vitest";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Effect from "effect/Effect";
import { DataType } from "ffi-rs";
import { vi } from "vite-plus/test";

import { LIB_SYSTEM, NativeBinding } from "./macProcessEnvironment.ts";
import { raiseMacServerPriority } from "./macServerPriority.ts";

const currentThread = Effect.map(NativeBinding, ({ load }) => {
  const thread = load({
    library: LIB_SYSTEM,
    funcName: "pthread_self",
    retType: DataType.BigInt,
    paramsType: [],
    paramsValue: [],
  });
  const policy = Buffer.alloc(4);
  const param = Buffer.alloc(8);
  const readPriority = () => {
    load({
      library: LIB_SYSTEM,
      funcName: "pthread_getschedparam",
      retType: DataType.I32,
      paramsType: [DataType.BigInt, DataType.U8Array, DataType.U8Array],
      paramsValue: [thread, policy, param],
    });
    return param.readInt32LE();
  };
  const setPriority = (priority: number) => {
    param.writeInt32LE(priority);
    load({
      library: LIB_SYSTEM,
      funcName: "pthread_setschedparam",
      retType: DataType.I32,
      paramsType: [DataType.BigInt, DataType.I32, DataType.U8Array],
      paramsValue: [thread, policy.readInt32LE(), param],
    });
  };
  return { readPriority, setPriority };
});

it.effect.skipIf(HostProcess.Platform.defaultValue() !== "darwin")(
  "raises the calling thread given enough cores, also after a failed ffi-rs load",
  () =>
    Effect.gen(function* () {
      const loader = NodeModule.Module as unknown as { _load: (request: string) => unknown };
      const failedLoad = vi.spyOn(loader, "_load").mockImplementationOnce(() => {
        throw new Error("dlopen failed");
      });
      const raise = (cores: number) =>
        raiseMacServerPriority.pipe(Effect.provideService(HostProcess.AvailableParallelism, cores));
      yield* raise(12);
      assert.strictEqual(failedLoad.mock.results[0]?.type, "throw");
      failedLoad.mockRestore();

      const { readPriority, setPriority } = yield* currentThread;
      const original = readPriority();
      // The worker thread outlives this test.
      yield* Effect.addFinalizer(() => Effect.sync(() => setPriority(original)));
      assert.strictEqual(original, 31);
      yield* raise(11);
      assert.strictEqual(readPriority(), 31);
      yield* raise(12);
      assert.strictEqual(readPriority(), 47);
    }),
);
