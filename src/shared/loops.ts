// Registry for in-process background loops (the expiry sweeper, the webhook
// delivery worker). A module registers its loop inside `register(app)`;
// server.ts starts every loop once the server is listening and stops them
// on shutdown, waiting for a run in progress to finish.

import { describeError } from './safe-error';

export interface LoopSpec {
  name: string;
  /** Pause between the end of one run and the start of the next, in milliseconds. */
  intervalMs: number;
  /** One pass of the work. A throw is logged and the loop carries on. */
  run: () => Promise<void>;
}

export interface LoopHandle {
  /** Ends the current pause so the next run starts now. */
  wake(): void;
}

export interface LoopLog {
  info(details: object, message: string): void;
  error(details: object, message: string): void;
}

interface LoopState {
  spec: LoopSpec;
  running: Promise<void> | null;
  wake: (() => void) | null;
  pendingWake: boolean;
}

const loops: LoopState[] = [];
let started = false;
let stopping = false;
let log: LoopLog | undefined;

async function runLoop(state: LoopState): Promise<void> {
  while (!stopping) {
    state.pendingWake = false;
    try {
      await state.spec.run();
    } catch (err) {
      log?.error({ loop: state.spec.name, error: describeError(err) }, 'background loop run failed');
    }
    if (stopping) break;
    if (state.pendingWake) continue;
    await new Promise<void>((resolve) => {
      const timer = setTimeout(done, state.spec.intervalMs);
      function done(): void {
        clearTimeout(timer);
        state.wake = null;
        resolve();
      }
      state.wake = done;
    });
  }
}

/** Registers a loop. Call it from a module's `register(app)`, before the server starts. */
export function registerLoop(spec: LoopSpec): LoopHandle {
  if (loops.some((state) => state.spec.name === spec.name)) {
    throw new Error(`A background loop named ${spec.name} is already registered`);
  }
  const state: LoopState = { spec, running: null, wake: null, pendingWake: false };
  loops.push(state);
  if (started && !stopping) state.running = runLoop(state);
  return {
    wake() {
      state.pendingWake = true;
      state.wake?.();
    },
  };
}

/** Starts every registered loop. Called once by server.ts. */
export function startLoops(logger: LoopLog): void {
  if (started) return;
  started = true;
  stopping = false;
  log = logger;
  for (const state of loops) {
    state.running = runLoop(state);
    logger.info({ loop: state.spec.name, interval_ms: state.spec.intervalMs }, 'background loop started');
  }
}

/** Stops every loop and waits (up to `timeoutMs`) for runs in progress. */
export async function stopLoops(timeoutMs = 10_000): Promise<void> {
  if (!started) return;
  stopping = true;
  for (const state of loops) state.wake?.();
  const all = Promise.all(loops.map((state) => state.running ?? Promise.resolve()));
  let timer: NodeJS.Timeout | undefined;
  const timeout = new Promise<void>((resolve) => {
    timer = setTimeout(resolve, timeoutMs);
  });
  await Promise.race([all, timeout]);
  if (timer) clearTimeout(timer);
  started = false;
}
