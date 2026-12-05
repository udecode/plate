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

const USER_BOOKMARK_SLUG_RE = /^[A-Za-z][A-Za-z0-9_]{0,39}$/;
const INTERNAL_BOOKMARK_NAME_RE = /^bookmark_\d+$/i;
const CAPTION_CATEGORY_RE = /^[A-Za-z][A-Za-z0-9 _-]{0,39}$/;

/**
 * Validate a user-authored Word `CT_Bookmark` slug (`/^[A-Za-z][A-Za-z0-9_]{0,39}$/`),
 * excluding `_`-prefixed Word internal bookmarks and synthetic `bookmark_<id>` names.
 */
export const isValidUserBookmarkSlug = (
  raw: string | undefined
): raw is string =>
  typeof raw === 'string' &&
  USER_BOOKMARK_SLUG_RE.test(raw) &&
  !INTERNAL_BOOKMARK_NAME_RE.test(raw);

/**
 * Validate a Word `TOC \c "<Category>"` caption sequence label
 * (`/^[A-Za-z][A-Za-z0-9 _-]{0,39}$/`, trimmed).
 */
export const isValidCaptionCategory = (
  raw: string | undefined
): raw is string =>
  typeof raw === 'string' &&
  raw === raw.trim() &&
  CAPTION_CATEGORY_RE.test(raw);
