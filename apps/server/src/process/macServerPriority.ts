import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Effect from "effect/Effect";

import { LIB_SYSTEM, NativeBinding } from "./macProcessEnvironment.ts";

// pthread.h
const SCHED_OTHER = 1;
/** The base priority of a user-interactive thread, which the desktop app's windows run at. */
const USER_INTERACTIVE_PRIORITY = 47;

/**
 * Raises the event loop's thread above the agents it hosts, which macOS otherwise runs at the same
 * priority (31). Threads and processes it starts keep the default. Lowering the agents with `nice`
 * has no effect: macOS does not apply it to a thread's priority. Best effort, never fails.
 */
export const raiseMacServerPriority = Effect.gen(function* () {
  if ((yield* HostProcess.Platform) !== "darwin") return;
  const binding = yield* NativeBinding;
  if (binding === null) return;
  const { DataType, load } = binding;
  const raised = yield* Effect.sync(() => {
    try {
      const thread = load({
        library: LIB_SYSTEM,
        funcName: "pthread_self",
        retType: DataType.BigInt,
        paramsType: [],
        paramsValue: [],
      });
      // struct sched_param: the priority, then four reserved bytes.
      const param = Buffer.alloc(8);
      param.writeInt32LE(USER_INTERACTIVE_PRIORITY);
      return load({
        library: LIB_SYSTEM,
        funcName: "pthread_setschedparam",
        retType: DataType.I32,
        paramsType: [DataType.BigInt, DataType.I32, DataType.U8Array],
        paramsValue: [thread, SCHED_OTHER, param],
      });
    } catch {
      return undefined;
    }
  });
  if (raised !== 0) yield* Effect.logDebug("Could not raise the server's scheduling priority");
}).pipe(Effect.withSpan("raiseMacServerPriority"));
