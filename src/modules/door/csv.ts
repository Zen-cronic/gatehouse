// CSV reading (attendee import) and writing (attendee export), RFC 4180.
// Pure functions: no database, no request objects.

/** One record of a CSV file. Blank lines are never records. */
export interface CsvRecord {
  cells: string[];
  /** True when text follows a closing quote inside a cell: the record is not valid CSV. */
  malformed: boolean;
}

export interface CsvParseResult {
  records: CsvRecord[];
  /** True when the text holds more than `maxRecords` records; reading stopped there. */
  truncated: boolean;
}

/**
 * Splits CSV text into records. Cells may be quoted with double quotes, a
 * doubled quote inside a quoted cell is one quote, and quoted cells may hold
 * commas and line breaks. Records end with CRLF, LF or a lone CR.
 *
 * - A line with nothing on it is skipped and never becomes a record.
 * - A quote in the middle of an unquoted cell is kept as a character.
 * - Text between a closing quote and the next comma or line end marks the
 *   record `malformed`; its cells are not to be used.
 * - A quoted cell that never closes runs to the end of the text and marks
 *   that last record `malformed`; the records before it stand.
 * - Reading stops once `maxRecords` records are held and another one starts,
 *   so the result never holds more than `maxRecords` records.
 */
export function parseCsv(text: string, options: { maxRecords: number }): CsvParseResult {
  const records: CsvRecord[] = [];
  let cells: string[] = [];
  let cell = '';
  let touched = false; // the current record has a character, a comma or a quote
  let afterQuote = false; // the current cell's closing quote has been read
  let malformed = false;
  let i = 0;
  const n = text.length;

  const endCell = (): void => {
    cells.push(cell);
    cell = '';
    afterQuote = false;
  };
  const endRecord = (): void => {
    if (touched) {
      endCell();
      records.push({ cells, malformed });
    }
    cells = [];
    cell = '';
    afterQuote = false;
    touched = false;
    malformed = false;
  };

  while (i < n) {
    const c = text.charCodeAt(i);
    if (!touched && records.length >= options.maxRecords && c !== 0x0d && c !== 0x0a) {
      return { records, truncated: true };
    }
    if (c === 0x2c /* , */) {
      touched = true;
      endCell();
      i += 1;
      continue;
    }
    if (c === 0x0d /* CR */ || c === 0x0a /* LF */) {
      endRecord();
      i += c === 0x0d && text.charCodeAt(i + 1) === 0x0a ? 2 : 1;
      continue;
    }
    touched = true;
    if (afterQuote) {
      // Text after a closing quote: the record is not valid CSV.
      malformed = true;
      cell += text[i];
      i += 1;
      continue;
    }
    if (c === 0x22 /* " */ && cell === '') {
      // A quoted cell: read up to the closing quote.
      i += 1;
      let closed = false;
      while (i < n) {
        const q = text.indexOf('"', i);
        if (q === -1) break;
        cell += text.slice(i, q);
        if (text.charCodeAt(q + 1) === 0x22) {
          cell += '"';
          i = q + 2;
        } else {
          i = q + 1;
          closed = true;
          break;
        }
      }
      if (!closed) {
        // The quote runs to the end of the text: this last record is not
        // valid CSV, but the records before it stand.
        cell += text.slice(i);
        malformed = true;
        i = n;
        break;
      }
      afterQuote = true;
      continue;
    }
    cell += text[i];
    i += 1;
  }
  // The last record, when the text does not end with a line break.
  endRecord();
  return { records, truncated: false };
}

/** Characters that make a spreadsheet read a cell as a formula (D37). */
const FORMULA_START = /^[=+\-@\t\r]/;
const NEEDS_QUOTES = /[",\r\n]/;

/** One cell for the export: formula-safe, then quoted when it must be. */
export function csvCell(value: string | null | undefined): string {
  let text = value ?? '';
  if (FORMULA_START.test(text)) text = `'${text}`;
  return NEEDS_QUOTES.test(text) ? `"${text.replaceAll('"', '""')}"` : text;
}

/** One export line, ended with CRLF. */
export function csvLine(values: Array<string | null | undefined>): string {
  return `${values.map(csvCell).join(',')}\r\n`;
}
