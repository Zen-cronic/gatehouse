import { Readable } from 'node:stream';
import { rateLimited } from '../../http/errors';

// Bounds on the memory that attendee exports can hold, whatever clients do
// (G19). Each export holds its whole CSV until it is sent, so:
//   - at most EXPORT_SLOTS exports are in progress in this process, and at
//     most EXPORT_SLOTS_PER_ORG for one org; one more is refused at once with
//     429 and Retry-After, never queued;
//   - a download whose client reads nothing for EXPORT_IDLE_MS is dropped and
//     its memory released;
//   - the CSV is handed to the response in slices of EXPORT_CHUNK_BYTES and
//     each slice is let go once handed over, so the response's own buffer
//     never holds more than about one slice.

export const EXPORT_SLOTS = 8;
export const EXPORT_SLOTS_PER_ORG = 2;
export const EXPORT_IDLE_MS = 60_000;
export const EXPORT_CHUNK_BYTES = 64 * 1024;
const RETRY_AFTER_SECONDS = 2;

let inProgress = 0;
const inProgressByOrg = new Map<string, number>();

/** Takes an export slot for this org or throws 429. Call `release` exactly once (the stream does it on close). */
export function takeExportSlot(orgId: string): () => void {
  const forOrg = inProgressByOrg.get(orgId) ?? 0;
  if (inProgress >= EXPORT_SLOTS || forOrg >= EXPORT_SLOTS_PER_ORG) {
    throw rateLimited(RETRY_AFTER_SECONDS, 'Too many exports are in progress, try again shortly');
  }
  inProgress += 1;
  inProgressByOrg.set(orgId, forOrg + 1);
  let released = false;
  return () => {
    if (released) return;
    released = true;
    inProgress -= 1;
    const left = (inProgressByOrg.get(orgId) ?? 1) - 1;
    if (left > 0) inProgressByOrg.set(orgId, left);
    else inProgressByOrg.delete(orgId);
  };
}

/**
 * Streams the pages of an export in slices. Each read from the consumer
 * restarts the idle timer; when it runs out the stream is destroyed, which
 * ends the response. `onClose` runs once, however the stream ends.
 */
export class ExportStream extends Readable {
  private pages: Buffer[];
  private offset = 0;
  private timer: NodeJS.Timeout | undefined;
  private readonly onClose: () => void;

  constructor(pages: Buffer[], onClose: () => void) {
    super({ highWaterMark: EXPORT_CHUNK_BYTES });
    this.pages = pages;
    this.onClose = onClose;
    this.armTimer();
  }

  private armTimer(): void {
    if (this.timer) clearTimeout(this.timer);
    this.timer = setTimeout(() => this.destroy(new Error('The export download made no progress')), EXPORT_IDLE_MS);
    this.timer.unref();
  }

  override _read(): void {
    this.armTimer();
    const page = this.pages[0];
    if (!page) {
      this.push(null);
      return;
    }
    const end = Math.min(this.offset + EXPORT_CHUNK_BYTES, page.length);
    // A copy, so the page itself can be let go once it is used up.
    const slice = Buffer.from(page.subarray(this.offset, end));
    this.offset = end;
    if (this.offset >= page.length) {
      this.pages.shift();
      this.offset = 0;
    }
    this.push(slice);
  }

  override _destroy(err: Error | null, callback: (error?: Error | null) => void): void {
    if (this.timer) clearTimeout(this.timer);
    this.timer = undefined;
    this.pages = [];
    this.onClose();
    callback(err);
  }
}
