import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Effect from "effect/Effect";

import { LIB_SYSTEM, NativeBinding } from "./macProcessEnvironment.ts";

const SCHED_OTHER = 1;
const USER_INTERACTIVE_PRIORITY = 47;
/**
 * macOS stops lowering a busy thread's priority once it is above the default, so a stuck event
 * loop keeps a whole core. Require enough cores that the rest of the machine can spare one.
 */
const MIN_CORES = 12;

/** Gives the macOS server event loop priority over the agents it hosts; `nice` on them does not. */
export const raiseMacServerPriority = Effect.gen(function* () {
  if ((yield* HostProcess.Platform) !== "darwin") return;
  if ((yield* HostProcess.AvailableParallelism) < MIN_CORES) return;
  const binding = yield* NativeBinding;
  const raised = yield* Effect.sync(() => {
    try {
      const { DataType, load } = binding;
      // pthread_t is a 64-bit opaque pointer on both supported macOS architectures.
      const thread = load({
        library: LIB_SYSTEM,
        funcName: "pthread_self",
        retType: DataType.BigInt,
        paramsType: [],
        paramsValue: [],
      });
      // Darwin sched_param contains a 32-bit priority and four opaque bytes.
      const param = Buffer.alloc(8);
      param.writeInt32LE(USER_INTERACTIVE_PRIORITY);
      return (
        load({
          library: LIB_SYSTEM,
          funcName: "pthread_setschedparam",
          retType: DataType.I32,
          paramsType: [DataType.BigInt, DataType.I32, DataType.U8Array],
          paramsValue: [thread, SCHED_OTHER, param],
        }) === 0
      );
    } catch {
      // ffi-rs did not load or could not resolve a symbol.
      return false;
    }
  });
  if (!raised) yield* Effect.logDebug("Could not raise the server's scheduling priority");
}).pipe(Effect.withSpan("raiseMacServerPriority"));
