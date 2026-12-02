const fieldEnd = /[\t\n\r]/;

// Spreadsheets write a bare field such as `"quoted"` or `6"` unquoted, so a
// quote only opens a quoted field when the field also needed quoting.
const needsQuotes = (field: string) =>
  fieldEnd.test(field) || field.startsWith('"');

export const serializeTabSeparated = (
  rows: ReadonlyArray<readonly string[]>
) =>
  rows.length === 0
    ? ''
    : `${rows
        .map((row) =>
          row
            .map((field) =>
              needsQuotes(field) ? `"${field.replaceAll('"', '""')}"` : field
            )
            .join('\t')
        )
        .join('\n')}\n`;

export const serializePlainTable = (rows: ReadonlyArray<readonly string[]>) =>
  rows
    .map((row) => row.map((field) => field.replaceAll('\n', ' ')).join('\t'))
    .join('\n');

const readQuotedField = (text: string, start: number) => {
  let value = '';
  let hasEscapedQuote = false;
  let index = start + 1;

  while (index < text.length) {
    const char = text[index];

    if (char !== '"') {
      value += char;
      index += 1;
      continue;
    }
    if (text[index + 1] === '"') {
      value += '"';
      hasEscapedQuote = true;
      index += 2;
      continue;
    }

    const next = text[index + 1];
    const atBoundary =
      next === undefined || next === '\t' || next === '\n' || next === '\r';

    return atBoundary && (hasEscapedQuote || needsQuotes(value))
      ? { end: index + 1, value }
      : null;
  }

  return null;
};

export const parseTabSeparated = (text: string) => {
  const rows: string[][] = [];
  let row: string[] = [];
  let index = 0;

  while (index < text.length) {
    const quoted = text[index] === '"' ? readQuotedField(text, index) : null;
    let end = quoted?.end ?? index;

    if (!quoted) {
      while (end < text.length && !fieldEnd.test(text[end])) end += 1;
    }

    row.push(quoted ? quoted.value : text.slice(index, end));

    const separator = text[end];

    if (separator === '\t') {
      index = end + 1;
      if (index === text.length) rows.push([...row, '']);
      continue;
    }

    rows.push(row);
    row = [];
    index = end + (separator === '\r' && text[end + 1] === '\n' ? 2 : 1);
  }

  return rows;
};

const MAX_IMPLICIT_TSV_LENGTH = 512_000;
const MAX_IMPLICIT_TSV_COLUMNS = 100;
const MAX_IMPLICIT_TSV_CELLS = 1000;
const markdownBlockPrefix =
  /^(?: {4}|\s*(?:[-*+•]|(?:\d+[.)])|#{1,6})(?: |$)|\s*>|\s*(?:```|~~~|\|))/;

export const parseImplicitTabSeparatedTable = (text: string) => {
  if (text.length > MAX_IMPLICIT_TSV_LENGTH || !text.includes('\t')) {
    return null;
  }

  const rows = parseTabSeparated(text);
  let start = 0;
  let end = rows.length;

  while (
    start < end &&
    rows[start].length === 1 &&
    rows[start][0].trim() === ''
  ) {
    start += 1;
  }
  while (
    end > start &&
    rows[end - 1].length === 1 &&
    rows[end - 1][0].trim() === ''
  ) {
    end -= 1;
  }

  const trimmed =
    start === 0 && end === rows.length ? rows : rows.slice(start, end);

  if (trimmed.length < 2) return null;

  const width = trimmed[0].length;

  if (
    width < 2 ||
    width > MAX_IMPLICIT_TSV_COLUMNS ||
    trimmed.length * width > MAX_IMPLICIT_TSV_CELLS
  ) {
    return null;
  }

  let hasCol0Content = false;
  let hasOtherColContent = false;

  for (const row of trimmed) {
    if (row.length !== width) return null;
    if (markdownBlockPrefix.test(row[0])) return null;
    if (row[0].trim() !== '') hasCol0Content = true;

    for (let col = 1; col < width; col += 1) {
      if (row[col].trim() !== '') {
        hasOtherColContent = true;
        break;
      }
    }
  }

  return hasCol0Content && hasOtherColContent ? trimmed : null;
};
