// A small multipart/form-data reader for the two upload routes (CSV import
// and cover image). It works on the whole body, which the server has already
// capped in size, and returns one named part.
//
// It is strict on purpose. The whole body must be well formed, from the
// first delimiter to the closing one, before any bytes are returned, and
// part headers are parsed parameter by parameter, so text inside a quoted
// value can never be read as another parameter.
//
// This file has no imports so that a test can load it directly. The route
// helper turns a MultipartError into 400 `validation_error`.

export interface UploadedFile {
  /** The file name the client sent, or ''. Untrusted: never use it as a path or a type. */
  filename: string;
  /** The part's declared Content-Type. Untrusted: detect the type from `data`. */
  declaredType: string;
  data: Buffer;
}

/** The body is not a complete, well-formed multipart body with the wanted part. */
export class MultipartError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'MultipartError';
  }
}

const CR = 0x0d;
const LF = 0x0a;
const DASH = 0x2d;
const HEADER_END = Buffer.from('\r\n\r\n');
const MAX_PARTS = 50;
const MAX_HEADER_BYTES = 4096;

const MALFORMED = 'The multipart body is malformed';

function boundaryOf(contentType: string | undefined): string | null {
  if (!contentType) return null;
  const match = /^multipart\/form-data\s*;(?:.*;)?\s*boundary=(?:"([^"]{1,70})"|([^\s;"]{1,70}))\s*(?:;.*)?$/i.exec(contentType);
  return match ? (match[1] ?? match[2] ?? null) : null;
}

const PARAMETER = /^;[ \t]*([A-Za-z0-9!#$&+\-.^_`|~*]+)=(?:"((?:[^"\\]|\\.)*)"|([^;\s"]*))[ \t]*/;

/**
 * Parses `form-data; name="..."; filename="..."` from left to right, one
 * parameter at a time. Returns null when the value is not exactly that form.
 */
function parseDisposition(value: string): Map<string, string> | null {
  const kind = /^form-data[ \t]*/i.exec(value);
  if (!kind) return null;
  const parameters = new Map<string, string>();
  let rest = value.slice(kind[0].length);
  while (rest !== '') {
    const match = PARAMETER.exec(rest);
    if (!match) return null;
    const name = (match[1] as string).toLowerCase();
    const text = match[2] !== undefined ? match[2].replace(/\\(.)/g, '$1') : (match[3] ?? '');
    // The first occurrence wins; a repeated parameter cannot override it.
    if (!parameters.has(name)) parameters.set(name, text);
    rest = rest.slice(match[0].length);
  }
  return parameters;
}

interface Part {
  name: string | null;
  filename: string;
  declaredType: string;
  data: Buffer;
}

function readPartHeaders(text: string): { disposition: Map<string, string> | null; declaredType: string } {
  let disposition: Map<string, string> | null = null;
  let declaredType = '';
  for (const line of text.split('\r\n')) {
    if (line === '') continue;
    const colon = line.indexOf(':');
    if (colon === -1) throw new MultipartError(MALFORMED);
    const name = line.slice(0, colon).trim().toLowerCase();
    const value = line.slice(colon + 1).trim();
    if (name === 'content-disposition') {
      if (disposition) throw new MultipartError(MALFORMED);
      disposition = parseDisposition(value);
      if (!disposition) throw new MultipartError(MALFORMED);
    }
    if (name === 'content-type') declaredType = value;
  }
  return { disposition, declaredType };
}

/** Splits a complete body into its parts, or throws when anything is out of place. */
function readParts(body: Buffer, boundary: string): Part[] {
  const delimiter = Buffer.from(`--${boundary}`);
  const partEnd = Buffer.from(`\r\n--${boundary}`);
  const parts: Part[] = [];

  // The first delimiter starts the body or follows a preamble line.
  let position = body.indexOf(delimiter);
  if (position === -1 || (position !== 0 && !(body[position - 2] === CR && body[position - 1] === LF))) {
    throw new MultipartError(MALFORMED);
  }
  position += delimiter.length;

  for (;;) {
    // After a delimiter comes "--" (the end of the body) or a line break (a part).
    if (body[position] === DASH && body[position + 1] === DASH) return parts;
    if (body[position] !== CR || body[position + 1] !== LF) throw new MultipartError(MALFORMED);
    if (parts.length >= MAX_PARTS) throw new MultipartError('The multipart body has too many parts');

    const headersStart = position + 2;
    // A part with no headers has its blank line right after the delimiter line.
    const headersEnd = body.indexOf(HEADER_END, position);
    if (headersEnd === -1 || headersEnd - headersStart > MAX_HEADER_BYTES) throw new MultipartError(MALFORMED);
    const dataStart = headersEnd + HEADER_END.length;
    const dataEnd = body.indexOf(partEnd, dataStart - 2);
    if (dataEnd === -1) throw new MultipartError(MALFORMED);

    const headerText = headersEnd > headersStart ? body.toString('latin1', headersStart, headersEnd) : '';
    const { disposition, declaredType } = readPartHeaders(headerText);
    parts.push({
      name: disposition?.get('name') ?? null,
      filename: disposition?.get('filename') ?? '',
      declaredType,
      data: body.subarray(Math.min(dataStart, dataEnd), dataEnd),
    });
    position = dataEnd + partEnd.length;
  }
}

/**
 * Returns the first part named `field` from a complete multipart body.
 * Throws MultipartError when the body is not multipart, is malformed or cut
 * short anywhere, or has no such part.
 */
export function readUploadedFile(body: Buffer, contentType: string | undefined, field: string): UploadedFile {
  const boundary = boundaryOf(contentType);
  if (!boundary) throw new MultipartError('The body must be multipart/form-data');
  const part = readParts(body, boundary).find((candidate) => candidate.name === field);
  if (!part) throw new MultipartError(`A file part named "${field}" is required`);
  return { filename: part.filename, declaredType: part.declaredType, data: part.data };
}
