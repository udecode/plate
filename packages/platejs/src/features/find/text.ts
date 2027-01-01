const isCasedChar = (ch: string) => ch.toUpperCase() !== ch.toLowerCase();

const transformFirstCased = (text: string, mode: 'lower' | 'upper'): string => {
  const chars = Array.from(text);
  for (let i = 0; i < chars.length; i += 1) {
    if (isCasedChar(chars[i])) {
      chars[i] =
        mode === 'upper' ? chars[i].toUpperCase() : chars[i].toLowerCase();
      return chars.join('');
    }
  }
  return text;
};

/**
 * Applies locale-insensitive capitalization matching from `matchedText` onto
 * `replacement` (`ALL CAPS`, `lowercase`, `Title Case`, `Capitalized`, or
 * lower-leading mixed case).
 */
export function applyPreserveCase(
  matchedText: string,
  replacement: string
): string {
  if (!matchedText || !replacement) return replacement;
  let casedCount = 0;
  let upperCount = 0;
  let lowerCount = 0;
  let firstCasedUpper = false;

  for (const ch of matchedText) {
    if (!isCasedChar(ch)) continue;
    if (casedCount === 0) firstCasedUpper = ch !== ch.toLowerCase();
    casedCount += 1;
    if (ch === ch.toUpperCase()) upperCount += 1;
    if (ch === ch.toLowerCase()) lowerCount += 1;
  }

  if (casedCount === 0) return replacement;
  if (casedCount >= 2 && upperCount === casedCount) {
    return replacement.toUpperCase();
  }
  if (lowerCount === casedCount) {
    return replacement.toLowerCase();
  }
  const words = matchedText.split(/\s+/).filter(Boolean);
  if (
    words.length >= 2 &&
    words.every((w) => {
      let seen = false;
      for (const ch of w) {
        if (!isCasedChar(ch)) continue;
        if (!seen) {
          seen = true;
          if (ch !== ch.toUpperCase()) return false;
        } else if (ch !== ch.toLowerCase()) {
          return false;
        }
      }
      return seen;
    })
  ) {
    return replacement.replace(/\S+/g, (word) =>
      transformFirstCased(word.toLowerCase(), 'upper')
    );
  }
  if (firstCasedUpper && upperCount === 1) {
    return transformFirstCased(replacement.toLowerCase(), 'upper');
  }
  if (firstCasedUpper) {
    return transformFirstCased(replacement, 'upper');
  }
  return transformFirstCased(replacement, 'lower');
}

function expandCaptureTemplate(
  template: string,
  matchedText: string,
  groups?: ReadonlyArray<string | undefined>,
  namedGroups?: Readonly<Record<string, string | undefined>>
): { readonly hasDynamicCapture: boolean; readonly text: string } {
  let hasDynamicCapture = false;
  let out = '';
  let i = 0;
  while (i < template.length) {
    const ch = template[i];
    if (ch !== '$' || i + 1 >= template.length) {
      out += ch;
      i += 1;
      continue;
    }
    const next = template[i + 1];
    if (next === '$') {
      out += '$';
      i += 2;
      continue;
    }
    if (next === '&') {
      hasDynamicCapture = true;
      out += matchedText;
      i += 2;
      continue;
    }
    if (next === '<') {
      const close = template.indexOf('>', i + 2);
      if (close !== -1) {
        const name = template.slice(i + 2, close);
        if (namedGroups) {
          hasDynamicCapture = true;
          out += namedGroups[name] ?? '';
          i = close + 1;
          continue;
        }
      }
    }
    if (next >= '0' && next <= '9') {
      const digits = next;
      if (
        i + 2 < template.length &&
        template[i + 2] >= '0' &&
        template[i + 2] <= '9'
      ) {
        const twoDigit = Number.parseInt(template.slice(i + 1, i + 3), 10);
        if (groups && twoDigit >= 1 && twoDigit <= groups.length) {
          hasDynamicCapture = true;
          out += groups[twoDigit - 1] ?? '';
          i += 3;
          continue;
        }
      }
      const oneDigit = Number.parseInt(digits, 10);
      if (groups && oneDigit >= 1 && oneDigit <= groups.length) {
        hasDynamicCapture = true;
        out += groups[oneDigit - 1] ?? '';
        i += 2;
        continue;
      }
    }
    out += ch;
    i += 1;
  }
  return { hasDynamicCapture, text: out };
}

/** Expands regex capture references and/or preserves match casing on a replacement string. */
export function expandSearchReplacement(
  match: Readonly<{
    groups?: ReadonlyArray<string | undefined>;
    namedGroups?: Readonly<Record<string, string | undefined>>;
    text: string;
  }>,
  replacement: string,
  options?: Readonly<{
    expandCaptures?: boolean;
    preserveCase?: boolean;
    regexp?: boolean;
  }>
): string {
  const preserveCase = Boolean(options?.preserveCase);
  if (options?.expandCaptures && options.regexp) {
    const expanded = expandCaptureTemplate(
      replacement,
      match.text,
      match.groups,
      match.namedGroups
    );
    return preserveCase && !expanded.hasDynamicCapture
      ? applyPreserveCase(match.text, expanded.text)
      : expanded.text;
  }
  return preserveCase
    ? applyPreserveCase(match.text, replacement)
    : replacement;
}

const MAX_REGEX_PATTERN_LENGTH = 256;
const MAX_REGEX_GROUP_DEPTH = 10;
const MAX_REGEX_QUANTIFIER_BOUND = 100;

interface RegexQuantifierInfo {
  readonly endIndex: number;
  readonly repeating: boolean;
  readonly unbounded: boolean;
}

function parseRegexQuantifierAt(
  pattern: string,
  index: number
): RegexQuantifierInfo | null {
  const ch = pattern[index];
  if (ch === '+' || ch === '*') {
    const endIndex = pattern[index + 1] === '?' ? index + 2 : index + 1;
    return { endIndex, repeating: true, unbounded: true };
  }
  if (ch === '?') {
    const endIndex = pattern[index + 1] === '?' ? index + 2 : index + 1;
    return { endIndex, repeating: false, unbounded: false };
  }
  if (ch === '{') {
    const close = pattern.indexOf('}', index + 1);
    if (close === -1) return null;
    const body = pattern.slice(index + 1, close);
    const m = /^(\d+)(?:,(\d*))?$/.exec(body);
    if (!m) return null;
    const min = Number.parseInt(m[1], 10);
    const hasComma = m[2] !== undefined;
    const unbounded = hasComma && m[2].length === 0;
    const max = unbounded
      ? Number.POSITIVE_INFINITY
      : hasComma
        ? Number.parseInt(m[2], 10)
        : min;
    if (
      min > MAX_REGEX_QUANTIFIER_BOUND ||
      (!unbounded && max > MAX_REGEX_QUANTIFIER_BOUND)
    ) {
      throw new RangeError(
        `Unsafe search regex pattern: quantifier bound exceeds ${MAX_REGEX_QUANTIFIER_BOUND}.`
      );
    }
    const endIndex = pattern[close + 1] === '?' ? close + 2 : close + 1;
    return {
      endIndex,
      repeating: unbounded || max >= 2,
      unbounded,
    };
  }
  return null;
}

/**
 * Static ReDoS guard rejecting overly long patterns, backreferences, nested quantifiers
 * (`(a+)+`, `(.*)*`), quantified alternations (`(a|aa)+`), quantified lookarounds, and
 * adjacent unbounded wildcard quantifiers (`.*.*`).
 */
/** Checks a search expression before compiling it for an editor text run. */
export function assertSafeSearchRegex(pattern: string): void {
  if (pattern.length > MAX_REGEX_PATTERN_LENGTH) {
    throw new RangeError(
      `Unsafe search regex pattern: length (${pattern.length}) exceeds ${MAX_REGEX_PATTERN_LENGTH}.`
    );
  }

  interface GroupFrame {
    hasAlternation: boolean;
    hasLookaround: boolean;
    hasRepeatingQuantifier: boolean;
    isLookaround: boolean;
  }

  const stack: GroupFrame[] = [
    {
      hasAlternation: false,
      hasLookaround: false,
      hasRepeatingQuantifier: false,
      isLookaround: false,
    },
  ];
  let inCharClass = false;
  let prevWasUnboundedWildcard = false;
  const n = pattern.length;
  let i = 0;

  while (i < n) {
    const ch = pattern[i];

    if (ch === '\\') {
      if (i + 1 >= n) break;
      const next = pattern[i + 1];
      if (!inCharClass && next >= '1' && next <= '9') {
        throw new Error(
          'Unsafe search regex pattern: backreferences are not permitted.'
        );
      }
      if (!inCharClass && next === 'k' && pattern[i + 2] === '<') {
        throw new Error(
          'Unsafe search regex pattern: named backreferences are not permitted.'
        );
      }
      i += 2;
      if (!inCharClass) {
        const q = parseRegexQuantifierAt(pattern, i);
        if (q) {
          const topFrame = stack.at(-1);
          if (q.repeating && topFrame) {
            topFrame.hasRepeatingQuantifier = true;
          }
          const isWildcardEscape =
            next === 's' ||
            next === 'S' ||
            next === 'w' ||
            next === 'W' ||
            next === 'd' ||
            next === 'D';
          if (isWildcardEscape && q.unbounded) {
            if (prevWasUnboundedWildcard) {
              throw new Error(
                'Unsafe search regex pattern: adjacent unbounded wildcard quantifiers.'
              );
            }
            prevWasUnboundedWildcard = true;
          } else {
            prevWasUnboundedWildcard = false;
          }
          i = q.endIndex;
        } else {
          prevWasUnboundedWildcard = false;
        }
      }
      continue;
    }

    if (inCharClass) {
      if (ch === ']') {
        inCharClass = false;
        i += 1;
        const q = parseRegexQuantifierAt(pattern, i);
        if (q) {
          const topFrame = stack.at(-1);
          if (q.repeating && topFrame) {
            topFrame.hasRepeatingQuantifier = true;
          }
          prevWasUnboundedWildcard = false;
          i = q.endIndex;
        } else {
          prevWasUnboundedWildcard = false;
        }
        continue;
      }
      i += 1;
      continue;
    }

    if (ch === '[') {
      inCharClass = true;
      prevWasUnboundedWildcard = false;
      i += 1;
      continue;
    }

    if (ch === '(') {
      if (stack.length > MAX_REGEX_GROUP_DEPTH) {
        throw new RangeError(
          `Unsafe search regex pattern: group nesting exceeds ${MAX_REGEX_GROUP_DEPTH}.`
        );
      }
      const isLookaround =
        pattern.startsWith('(?=', i) ||
        pattern.startsWith('(?!', i) ||
        pattern.startsWith('(?<=', i) ||
        pattern.startsWith('(?<!', i);
      stack.push({
        hasAlternation: false,
        hasLookaround: isLookaround,
        hasRepeatingQuantifier: false,
        isLookaround,
      });
      prevWasUnboundedWildcard = false;
      if (pattern.startsWith('(?<=', i) || pattern.startsWith('(?<!', i)) {
        i += 4;
      } else if (
        pattern.startsWith('(?:', i) ||
        pattern.startsWith('(?=', i) ||
        pattern.startsWith('(?!', i)
      ) {
        i += 3;
      } else {
        i += 1;
      }
      continue;
    }

    if (ch === ')') {
      if (stack.length <= 1) {
        i += 1;
        continue;
      }
      const closed = stack.pop();
      const parent = stack.at(-1);
      if (!closed || !parent) {
        i += 1;
        continue;
      }
      i += 1;
      const q = parseRegexQuantifierAt(pattern, i);
      if (q) {
        if (q.repeating) {
          if (closed.hasRepeatingQuantifier) {
            throw new Error(
              'Unsafe search regex pattern: nested quantifiers are not permitted.'
            );
          }
          if (closed.hasAlternation) {
            throw new Error(
              'Unsafe search regex pattern: quantified alternation is not permitted.'
            );
          }
          if (closed.hasLookaround || closed.isLookaround) {
            throw new Error(
              'Unsafe search regex pattern: quantified lookaround is not permitted.'
            );
          }
          parent.hasRepeatingQuantifier = true;
        }
        i = q.endIndex;
      }
      if (closed.hasRepeatingQuantifier) parent.hasRepeatingQuantifier = true;
      if (closed.hasLookaround) parent.hasLookaround = true;
      prevWasUnboundedWildcard = false;
      continue;
    }

    if (ch === '|') {
      const topFrame = stack.at(-1);
      if (topFrame) topFrame.hasAlternation = true;
      prevWasUnboundedWildcard = false;
      i += 1;
      continue;
    }

    if (ch === '.') {
      i += 1;
      const q = parseRegexQuantifierAt(pattern, i);
      if (q) {
        const topFrame = stack.at(-1);
        if (q.repeating && topFrame) {
          topFrame.hasRepeatingQuantifier = true;
        }
        if (q.unbounded) {
          if (prevWasUnboundedWildcard) {
            throw new Error(
              'Unsafe search regex pattern: adjacent unbounded wildcard quantifiers.'
            );
          }
          prevWasUnboundedWildcard = true;
        } else {
          prevWasUnboundedWildcard = false;
        }
        i = q.endIndex;
      } else {
        prevWasUnboundedWildcard = false;
      }
      continue;
    }

    i += 1;
    const q = parseRegexQuantifierAt(pattern, i);
    if (q) {
      const topFrame = stack.at(-1);
      if (q.repeating && topFrame) {
        topFrame.hasRepeatingQuantifier = true;
      }
      i = q.endIndex;
    }
    prevWasUnboundedWildcard = false;
  }
}
