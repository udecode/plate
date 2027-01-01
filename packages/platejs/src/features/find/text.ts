const isCased = (ch: string) => ch.toUpperCase() !== ch.toLowerCase();
const isUpper = (ch: string) => ch === ch.toUpperCase();
const isLower = (ch: string) => ch === ch.toLowerCase();
const casedIn = (text: string) => Array.from(text).filter(isCased);
function withFirst(text: string, change: (ch: string) => string): string {
  const all = Array.from(text);
  const at = all.findIndex(isCased);
  return all.map((ch, i) => (i === at ? change(ch) : ch)).join('');
}
const capitalize = (text: string) => withFirst(text, (ch) => ch.toUpperCase());
function isCapitalized(word: string): boolean {
  const [first, ...rest] = casedIn(word);
  return !!first && isUpper(first) && rest.every(isLower);
}

/**
 * Applies locale-insensitive capitalization matching from `matchedText` onto
 * `replacement` (`ALL CAPS`, `lowercase`, `Title Case`, `Capitalized`, or
 * lower-leading mixed case).
 */
export function applyPreserveCase(
  matchedText: string,
  replacement: string
): string {
  const cased = casedIn(matchedText);
  if (!cased.length) return replacement;
  const upper = cased.filter(isUpper).length;
  if (upper > 1 && upper === cased.length) return replacement.toUpperCase();
  const lower = replacement.toLowerCase();
  if (cased.every(isLower)) return lower;
  const words = matchedText.split(/\s+/).filter(Boolean);
  if (words.length > 1 && words.every(isCapitalized)) {
    return lower.replaceAll(/\S+/g, capitalize);
  }
  if (isLower(cased[0])) {
    return withFirst(replacement, (ch) => ch.toLowerCase());
  }
  return capitalize(upper === 1 ? lower : replacement);
}

type Match = Readonly<{
  groups?: ReadonlyArray<string | undefined>;
  namedGroups?: Readonly<Record<string, string | undefined>>;
  text: string;
}>;
/** Expands regex capture references and/or preserves match casing on a replacement string. */
export function expandSearchReplacement(
  { groups = [], namedGroups, text }: Match,
  replacement: string,
  options: Readonly<{
    expandCaptures?: boolean;
    preserveCase?: boolean;
    regexp?: boolean;
  }> = {}
): string {
  let hasCapture = false;
  const use = (value: string | undefined) => {
    hasCapture = true;
    return value ?? '';
  };
  const has = (digits: string) => +digits > 0 && +digits <= groups.length;
  const expand = (template: string): string =>
    template.replaceAll(
      /\$(?:([$&])|<([^>]*)>|(\d)(\d?))/g,
      (all, sign?: string, name?: string, one = '', two = '') => {
        if (sign) return sign === '$' ? sign : use(text);
        if (name !== undefined && namedGroups) return use(namedGroups[name]);
        if (has(one + two)) return use(groups[+(one + two) - 1]);
        if (has(one)) return use(groups[+one - 1]) + two;
        // It names no group, and what comes after the sign still can.
        return `$${expand(all.slice(1))}`;
      }
    );
  const result =
    options.expandCaptures && options.regexp
      ? expand(replacement)
      : replacement;
  return options.preserveCase && !hasCapture
    ? applyPreserveCase(text, result)
    : result;
}

const MAX_REGEX_PATTERN_LENGTH = 256;
const MAX_REGEX_GROUP_DEPTH = 10;
const MAX_REGEX_QUANTIFIER_BOUND = 100;
/** An escape, a class, the start of a group, or one letter. */
const ATOM = /\\[^]|\[(?:\\[^]|[^\]\\])*\]?|\((?:\?(?::|<?[=!]))?|[^\\]/y;
const QUANTIFIER = /(?:[*+?]|\{(\d+)(?:,(\d*))?\})\??/y;
const unsafe = (why: string, Kind = Error) =>
  new Kind(`Unsafe search regex pattern: ${why}`);
interface Group {
  readonly depth: number;
  readonly up?: Group;
  hasAlternation?: boolean;
  hasLookaround?: boolean;
  hasRepeat?: boolean;
}

/**
 * Checks a search expression before compiling it for an editor text run. It rejects overly long patterns, backreferences,
 * nested quantifiers (`(a+)+`, `(.*)*`), quantified alternations (`(a|aa)+`), quantified lookarounds, and adjacent
 * unbounded wildcard quantifiers (`.*.*`).
 */
export function assertSafeSearchRegex(pattern: string): void {
  const { length } = pattern;
  if (length > MAX_REGEX_PATTERN_LENGTH) {
    throw unsafe(
      `length (${length}) exceeds ${MAX_REGEX_PATTERN_LENGTH}.`,
      RangeError
    );
  }
  let group: Group = { depth: 0 };
  let wasWild = false;
  let at = 0;
  const read = (part: RegExp) => {
    part.lastIndex = at;
    const found = part.exec(pattern);
    at += found?.[0].length ?? 0;
    return found ?? [];
  };
  for (let [atom] = read(ATOM); atom; [atom] = read(ATOM)) {
    const { depth, up } = group;
    const isStart = atom.startsWith('(');
    if (isStart && depth === MAX_REGEX_GROUP_DEPTH) {
      throw unsafe(
        `group nesting exceeds ${MAX_REGEX_GROUP_DEPTH}.`,
        RangeError
      );
    }
    if (isStart || atom === '|') {
      if (!isStart) group.hasAlternation = true;
      else {
        const hasLookaround = /[!=]/.test(atom);
        group = { depth: depth + 1, hasLookaround, up: group };
      }
      wasWild = false;
      continue;
    }
    if (/^\\[1-9]/.test(atom)) {
      throw unsafe('backreferences are not permitted.');
    }
    if (atom === String.raw`\k` && pattern[at] === '<') {
      throw unsafe('named backreferences are not permitted.');
    }
    const closed = atom === ')' ? group : undefined;
    if (closed && !up) continue;
    const [sign = '', min = '1', max = min] = read(QUANTIFIER);
    const isOpen = /^[*+]/.test(sign) || !max;
    if (Math.max(+min, +max) > MAX_REGEX_QUANTIFIER_BOUND) {
      throw unsafe(
        `quantifier bound exceeds ${MAX_REGEX_QUANTIFIER_BOUND}.`,
        RangeError
      );
    }
    const isWild = isOpen && /^(?:\.|\\[dsw])$/i.test(atom);
    if (isWild && wasWild) {
      throw unsafe('adjacent unbounded wildcard quantifiers.');
    }
    wasWild = isWild;
    const isRepeat = isOpen || +max > 1;
    if (closed && up) {
      const why =
        (closed.hasRepeat && 'nested quantifiers are') ||
        (closed.hasAlternation && 'quantified alternation is') ||
        (closed.hasLookaround && 'quantified lookaround is');
      if (isRepeat && why) throw unsafe(`${why} not permitted.`);
      group = up;
      group.hasRepeat ||= closed.hasRepeat;
      group.hasLookaround ||= closed.hasLookaround;
    }
    group.hasRepeat ||= isRepeat;
  }
}
