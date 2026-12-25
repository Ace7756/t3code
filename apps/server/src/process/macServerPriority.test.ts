import * as NodeModule from "node:module";

import { assert, it } from "@effect/vitest";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Effect from "effect/Effect";
import { DataType } from "ffi-rs";
import { vi } from "vite-plus/test";

import { LIB_SYSTEM, NativeBinding } from "./macProcessEnvironment.ts";
import { raiseMacServerPriority } from "./macServerPriority.ts";

const threadPriority = Effect.map(NativeBinding, ({ load }) => {
  const thread = load({
    library: LIB_SYSTEM,
    funcName: "pthread_self",
    retType: DataType.BigInt,
    paramsType: [],
    paramsValue: [],
  });
  const param = Buffer.alloc(8);
  load({
    library: LIB_SYSTEM,
    funcName: "pthread_getschedparam",
    retType: DataType.I32,
    paramsType: [DataType.BigInt, DataType.U8Array, DataType.U8Array],
    paramsValue: [thread, Buffer.alloc(4), param],
  });
  return param.readInt32LE();
});

it.effect.skipIf(HostProcess.Platform.defaultValue() !== "darwin")(
  "raises the calling thread, also after a failed ffi-rs load",
  () =>
    Effect.gen(function* () {
      const loader = NodeModule.Module as unknown as { _load: (request: string) => unknown };
      const failedLoad = vi.spyOn(loader, "_load").mockImplementationOnce(() => {
        throw new Error("dlopen failed");
      });
      yield* raiseMacServerPriority;
      assert.strictEqual(failedLoad.mock.results[0]?.type, "throw");
      failedLoad.mockRestore();
      assert.strictEqual(yield* threadPriority, 31);
      yield* raiseMacServerPriority;
      assert.strictEqual(yield* threadPriority, 47);
    }),
);
