import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as NetService from "@t3tools/shared/Net";
import * as Cause from "effect/Cause";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import { DataType, type load } from "ffi-rs";

import * as ServerConfig from "./config.ts";
import { NativeBinding } from "./process/macProcessEnvironment.ts";
import { runServer } from "./serverStartup.ts";

/** Starts the real server, stops it at the launcher lookup, and returns its native calls so far. */
const nativeCallsDuringStartup = Effect.fnUntraced(function* (
  platform: NodeJS.Platform,
  setPriority: () => number,
) {
  const calls: Array<string> = [];
  const fakeLoad = ({ funcName }: { readonly funcName: string }) => {
    calls.push(funcName);
    return funcName === "pthread_self" ? 1n : setPriority();
  };
  const reachedLauncherLookup = new Error("reached the launcher lookup");
  const cause = yield* runServer.pipe(
    Effect.provideService(NativeBinding, { DataType, load: fakeLoad as unknown as typeof load }),
    Effect.provideService(HostProcess.Platform, platform),
    Effect.provideService(HostProcess.AvailableParallelism, 32),
    // Without a user, ownership does not look for this machine's background service.
    Effect.provideService(HostProcess.UserId, undefined),
    Effect.provideService(HostProcess.InvokedAs, "t3"),
    Effect.provideService(HostProcess.Environment, {
      get PATH(): string {
        throw reachedLauncherLookup;
      },
    }),
    Effect.provide(ServerConfig.ServerConfig.layerTest("/", { prefix: "t3-server-startup-" })),
    Effect.sandbox,
    Effect.flip,
  );
  assert.strictEqual(Cause.squash(cause), reachedLauncherLookup);
  return calls;
});

it.layer(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer, NetService.layer))(
  "runServer",
  (it) => {
    it.effect("raises the event loop's priority on macOS and starts even if that fails", () =>
      Effect.gen(function* () {
        const attempted = ["pthread_self", "pthread_setschedparam"];
        assert.deepEqual(yield* nativeCallsDuringStartup("darwin", () => 0), attempted);
        assert.deepEqual(yield* nativeCallsDuringStartup("darwin", () => 1), attempted);
        const missingSymbol = () => {
          throw new Error("symbol not found");
        };
        assert.deepEqual(yield* nativeCallsDuringStartup("darwin", missingSymbol), attempted);
        assert.deepEqual(yield* nativeCallsDuringStartup("win32", () => 0), []);
      }),
    );
  },
);
