// CSV reading (attendee import) and writing (attendee export), RFC 4180.
// Pure functions: no database, no request objects.

/** One record of a CSV file. */
export interface CsvRecord {
  cells: string[];
  /** True for a line with nothing on it: no characters and no quotes. */
  blank: boolean;
}

export class CsvSyntaxError extends Error {}

/**
 * Splits CSV text into records. Cells may be quoted with double quotes, a
 * doubled quote inside a quoted cell is one quote, and quoted cells may hold
 * commas and line breaks. Records end with CRLF, LF or a lone CR. A quote in
 * the middle of an unquoted cell is kept as a character. A quoted cell that
 * never closes is a syntax error.
 */
export function parseCsv(text: string): CsvRecord[] {
  const records: CsvRecord[] = [];
  let cells: string[] = [];
  let cell = '';
  let touched = false; // the current record has a character, a comma or a quote
  let i = 0;
  const n = text.length;

  const endRecord = (): void => {
    cells.push(cell);
    records.push({ cells, blank: !touched });
    cells = [];
    cell = '';
    touched = false;
  };

  while (i < n) {
    const c = text.charCodeAt(i);
    if (c === 0x22 /* " */ && cell === '') {
      // A quoted cell: read up to the closing quote.
      touched = true;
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
      if (!closed) throw new CsvSyntaxError('A quoted cell is not closed');
      continue;
    }
    if (c === 0x2c /* , */) {
      touched = true;
      cells.push(cell);
      cell = '';
      i += 1;
      continue;
    }
    if (c === 0x0d /* CR */ || c === 0x0a /* LF */) {
      endRecord();
      i += c === 0x0d && text.charCodeAt(i + 1) === 0x0a ? 2 : 1;
      continue;
    }
    touched = true;
    cell += text[i];
    i += 1;
  }
  // The last record, when the file does not end with a line break.
  if (touched || cell !== '' || cells.length > 0) endRecord();
  return records;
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
