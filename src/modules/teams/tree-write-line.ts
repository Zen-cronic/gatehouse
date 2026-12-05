// The line in which the tree writes (create, move, delete) of one org wait,
// in this process. They take their turn in arrival order and at most two of
// them are in the database at a time: the one that holds the org's tree lock
// and the one that gets it next. The lock already makes them run one after
// another; letting all of them wait for it inside the database had two
// costs. Each waiting write held a connection of the pool, so enough of them
// left none for the rest of the API. And the lock is granted in arrival
// order, so a write of another module (which takes it shared) waited behind
// every tree write in line.
//
// The line has no length limit and no timeout (T21): what waits here is
// bounded by the open connections, and a refusal under load would cost more
// than the wait. A request whose client has gone leaves the line without
// running, and one whose client had already gone when it arrived does not
// run either.

/** How many writes of one org may be in the database at once. */
export const PLACES_IN_DATABASE = 2;

interface Waiter {
  enter: () => void;
}

interface Line {
  inDatabase: number;
  waiting: Waiter[];
}

const lines = new Map<string, Line>();

/** How many orgs have a write running or waiting right now. An org whose line is empty has no entry. */
export function linesInUse(): number {
  return lines.size;
}

/**
 * Runs `run` once the earlier entries of `key` leave it a place, and gives
 * the place to the next in line when `run` ends, whether it returns or
 * throws. An entry whose `gone` is already aborted when it arrives, or that
 * is still waiting when `gone` aborts, rejects with `goneError()`; its `run`
 * is never called. An entry that already has its place runs to the end.
 */
export async function inTurn<T>(key: string, gone: AbortSignal, goneError: () => Error, run: () => Promise<T>): Promise<T> {
  // Gone before it arrived (while the token, the path or the body was read): nothing to do.
  if (gone.aborted) throw goneError();
  let line = lines.get(key);
  if (!line) {
    line = { inDatabase: 0, waiting: [] };
    lines.set(key, line);
  }
  const mine = line;
  if (mine.inDatabase < PLACES_IN_DATABASE) {
    mine.inDatabase += 1;
  } else {
    // The entry that finishes hands its place over, so `inDatabase` stays as it is.
    await new Promise<void>((resolve, reject) => {
      const leave = (): void => {
        const at = mine.waiting.indexOf(waiter);
        if (at >= 0) mine.waiting.splice(at, 1);
        reject(goneError());
      };
      const waiter: Waiter = {
        enter: () => {
          gone.removeEventListener('abort', leave);
          resolve();
        },
      };
      gone.addEventListener('abort', leave, { once: true });
      mine.waiting.push(waiter);
    });
  }
  try {
    return await run();
  } finally {
    const next = mine.waiting.shift();
    if (next) {
      next.enter();
    } else {
      mine.inDatabase -= 1;
      // The last one out removes the entry: the map holds only orgs with a write in progress.
      if (mine.inDatabase === 0) lines.delete(key);
    }
  }
}
