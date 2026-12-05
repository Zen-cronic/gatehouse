import { validationError } from './errors';

// A small multipart/form-data reader for the two upload routes (CSV import
// and cover image). It works on the whole body, which the server has already
// capped in size, and only looks for one named file part.

export interface UploadedFile {
  /** The file name the client sent, or ''. Untrusted: never use it as a path or a type. */
  filename: string;
  /** The part's declared Content-Type. Untrusted: detect the type from `data`. */
  declaredType: string;
  data: Buffer;
}

const CRLF = Buffer.from('\r\n');
const HEADER_END = Buffer.from('\r\n\r\n');
const MAX_PARTS = 20;

function boundaryOf(contentType: string | undefined): string | null {
  if (!contentType) return null;
  const match = /^multipart\/form-data\s*;(?:.*;)?\s*boundary=(?:"([^"]{1,70})"|([^\s;"]{1,70}))/i.exec(contentType);
  return match ? (match[1] ?? match[2] ?? null) : null;
}

function parameter(header: string, name: string): string | null {
  const match = new RegExp(`;\\s*${name}=(?:"((?:[^"\\\\]|\\\\.)*)"|([^;\\s]*))`, 'i').exec(header);
  if (!match) return null;
  return match[1] !== undefined ? match[1].replace(/\\(.)/g, '$1') : (match[2] ?? null);
}

/**
 * Returns the first part named `field`. Throws 400
 * `validation_error` when the body is not multipart, is malformed, or has no
 * such part.
 */
export function readUploadedFile(body: Buffer, contentType: string | undefined, field: string): UploadedFile {
  const boundary = boundaryOf(contentType);
  if (!boundary) throw validationError('The body must be multipart/form-data');
  const delimiter = Buffer.from(`--${boundary}`);
  let position = body.indexOf(delimiter);
  if (position === -1) throw validationError('The multipart body is malformed');
  for (let part = 0; part < MAX_PARTS; part += 1) {
    position += delimiter.length;
    // "--" after a delimiter marks the end of the body.
    if (body[position] === 0x2d && body[position + 1] === 0x2d) break;
    const lineEnd = body.indexOf(CRLF, position);
    if (lineEnd === -1) throw validationError('The multipart body is malformed');
    const headersStart = lineEnd + CRLF.length;
    const headersEnd = body.indexOf(HEADER_END, headersStart - CRLF.length);
    if (headersEnd === -1) throw validationError('The multipart body is malformed');
    const dataStart = headersEnd + HEADER_END.length;
    const next = body.indexOf(Buffer.concat([CRLF, delimiter]), headersEnd);
    if (next === -1) throw validationError('The multipart body is malformed');
    if (headersEnd - headersStart > 4096) throw validationError('The multipart body is malformed');
    const headerText = headersEnd > headersStart ? body.toString('latin1', headersStart, headersEnd) : '';
    let disposition = '';
    let declaredType = '';
    for (const line of headerText.split('\r\n')) {
      const colon = line.indexOf(':');
      if (colon === -1) continue;
      const name = line.slice(0, colon).trim().toLowerCase();
      const value = line.slice(colon + 1).trim();
      if (name === 'content-disposition') disposition = value;
      if (name === 'content-type') declaredType = value;
    }
    if (/^form-data/i.test(disposition) && parameter(disposition, 'name') === field) {
      return {
        filename: parameter(disposition, 'filename') ?? '',
        declaredType,
        data: body.subarray(Math.min(dataStart, next), next),
      };
    }
    position = next + CRLF.length;
  }
  throw validationError(`A file part named "${field}" is required`);
}
