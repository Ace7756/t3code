import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import { DataType, type load } from "ffi-rs";

import { NativeBinding } from "./process/macProcessEnvironment.ts";
import * as ProcessRunner from "./processRunner.ts";
import { claimServer } from "./serverStartup.ts";

const nativeCallsDuringClaim = Effect.fnUntraced(function* (
  platform: NodeJS.Platform,
  setPriority: () => number,
) {
  const directory = yield* (yield* FileSystem.FileSystem).makeTempDirectoryScoped();
  const calls: Array<string> = [];
  const fakeLoad = ({ funcName }: { readonly funcName: string }) => {
    calls.push(funcName);
    return funcName === "pthread_self" ? 1n : setPriority();
  };
  yield* claimServer(`${directory}/server-runtime.json`).pipe(
    Effect.provideService(NativeBinding, { DataType, load: fakeLoad as unknown as typeof load }),
    Effect.provideService(HostProcess.Platform, platform),
    // Without a user, the claim does not look for this machine's background service.
    Effect.provideService(HostProcess.UserId, undefined),
  );
  return calls;
}, Effect.scoped);

it.layer(
  Layer.mergeAll(
    NodeCrypto.layer,
    ProcessRunner.layer.pipe(Layer.provideMerge(NodeServices.layer)),
  ),
)("claimServer", (it) => {
  it.effect("raises the event loop's priority on macOS and starts even if that fails", () =>
    Effect.gen(function* () {
      const attempted = ["pthread_self", "pthread_setschedparam"];
      assert.deepEqual(yield* nativeCallsDuringClaim("darwin", () => 0), attempted);
      assert.deepEqual(yield* nativeCallsDuringClaim("darwin", () => 1), attempted);
      const missingSymbol = () => {
        throw new Error("symbol not found");
      };
      assert.deepEqual(yield* nativeCallsDuringClaim("darwin", missingSymbol), attempted);
      assert.deepEqual(yield* nativeCallsDuringClaim("win32", () => 0), []);
    }),
  );
});
