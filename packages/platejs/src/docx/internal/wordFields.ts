const DYNAMIC_WORD_FIELDS: ReadonlySet<string> = new Set([
  'AUTHOR',
  'CREATEDATE',
  'DATE',
  'DOCPROPERTY',
  'FILENAME',
  'MERGEFIELD',
  'NUMPAGES',
  'PAGE',
  'PAGEREF',
  'PRINTDATE',
  'REF',
  'SAVEDATE',
  'SECTION',
  'SECTIONPAGES',
  'SEQ',
  'STYLEREF',
  'SUBJECT',
  'TIME',
  'TITLE',
]);

/**
 * Validate a passive Word dynamic field instruction (such as `PAGE`, `NUMPAGES`,
 * `REF Clause1`, `MERGEFIELD CustomerName`, `DATE \@ "yyyy-MM-dd"`, or
 * `SEQ Figure`) against the safe allowlist.
 */
export const isAllowedDynamicWordFieldInstruction = (
  raw: string | undefined
): boolean => {
  if (!raw) return false;
  const trimmed = raw.trim();

  if (trimmed.length === 0 || trimmed.length > 512) return false;
  for (let i = 0; i < trimmed.length; i += 1) {
    const code = trimmed.charCodeAt(i);

    if (code <= 0x1f || code === 0x7f) return false;
  }

  const firstToken = trimmed.split(/\s+/, 1)[0]?.toUpperCase();

  return firstToken !== undefined && DYNAMIC_WORD_FIELDS.has(firstToken);
};
