import { assert, describe, it } from "@effect/vitest";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Effect from "effect/Effect";
import { DataType, type load } from "ffi-rs";

import { LIB_SYSTEM, NativeBinding } from "./macProcessEnvironment.ts";
import { raiseMacServerPriority } from "./macServerPriority.ts";

const raise = (platform: NodeJS.Platform, setPriority: () => number) => {
  const calls: Array<string> = [];
  const fake = ({ funcName }: { readonly funcName: string }) => {
    calls.push(funcName);
    return funcName === "pthread_self" ? 1n : setPriority();
  };
  return raiseMacServerPriority.pipe(
    Effect.provideService(HostProcess.Platform, platform),
    Effect.provideService(NativeBinding, { DataType, load: fake as unknown as typeof load }),
    Effect.as(calls),
  );
};

describe("raiseMacServerPriority", () => {
  it.effect("never fails server startup", () =>
    Effect.gen(function* () {
      const attempted = ["pthread_self", "pthread_setschedparam"];
      assert.deepEqual(yield* raise("darwin", () => 1), attempted);
      assert.deepEqual(
        yield* raise("darwin", () => {
          throw new Error("symbol not found");
        }),
        attempted,
      );
      yield* raiseMacServerPriority.pipe(
        Effect.provideService(HostProcess.Platform, "darwin"),
        Effect.provideService(NativeBinding, null),
      );
      assert.deepEqual(yield* raise("linux", () => 0), []);
      assert.deepEqual(yield* raise("win32", () => 0), []);
    }),
  );

  it.effect.skipIf(HostProcess.Platform.defaultValue() !== "darwin")(
    "raises the calling thread to the priority of a user-interactive thread",
    () =>
      Effect.gen(function* () {
        yield* raiseMacServerPriority;
        const binding = yield* NativeBinding;
        assert.isNotNull(binding);
        const { load } = binding;
        const library = LIB_SYSTEM;
        const thread = load({
          library,
          funcName: "pthread_self",
          retType: DataType.BigInt,
          paramsType: [],
          paramsValue: [],
        });
        const policy = Buffer.alloc(4);
        const param = Buffer.alloc(8);
        load({
          library,
          funcName: "pthread_getschedparam",
          retType: DataType.I32,
          paramsType: [DataType.BigInt, DataType.U8Array, DataType.U8Array],
          paramsValue: [thread, policy, param],
        });
        assert.strictEqual(param.readInt32LE(), 47);
      }),
  );
});
