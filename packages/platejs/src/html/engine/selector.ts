import { real } from '../html-dom.internal';

type Compound = Readonly<{
  attributes: ReadonlyArray<
    Readonly<{ accepts: (value: string) => boolean; name: string }>
  >;
  classes: readonly string[];
  ids: readonly string[];
  tag: string | undefined;
}>;

/** A selector without pseudo-classes. `joints[i]` stands after `compounds[i]`. */
export type Selector = Readonly<{
  compounds: readonly Compound[];
  joints: readonly string[];
  /** The compound that the matched element itself has to meet. */
  last: Compound;
  specificity: number;
}>;

/** One bit of a number stands for each compound of a selector. */
const MAX_COMPOUNDS = 16;
const SPACE = String.raw`[ \t\r\n\f]`;
const HEX = String.raw`\\[\dA-Fa-f]{1,6}(?:\r\n|${SPACE})?`;
const NAME = String.raw`(?:[\w-]|[^\0-\x7F]|${HEX}|\\[^\dA-Fa-f\r\n\f])+`;
const QUOTED = String.raw`"(?:[^"\\]|\\[^])*"|'(?:[^'\\]|\\[^])*'`;
const BARE = String.raw`(?:[^\]\\ \t\r\n\f]|\\[^\r\n\f])+`;
const TAG = new RegExp(String.raw`\*|${NAME}`, 'y');
const PART = new RegExp(
  String.raw`([#.])(${NAME})|\[${SPACE}*(${NAME})${SPACE}*(?:([~|^$*]?=)${SPACE}*(${QUOTED}|${BARE})${SPACE}*([is])?${SPACE}*)?\]`,
  'iy'
);
const JOINT = new RegExp(String.raw`${SPACE}*([>+~])${SPACE}*|${SPACE}+`, 'y');

const decode = (text: string): string =>
  text.replaceAll(
    /\\(?:([\dA-Fa-f]{1,6})(?:\r\n|[ \t\r\n\f])?|\r\n|([^]))/g,
    (_, hex?: string, char = '') => {
      if (hex === undefined) return /[\r\n\f]/.test(char) ? '' : char;
      const code = Number.parseInt(hex, 16);
      const isReal =
        code > 0 && code <= 0x10_ff_ff && (code < 0xd8_00 || code > 0xdf_ff);
      return isReal ? String.fromCodePoint(code) : '\uFFFD';
    }
  );

const meets = (operator: string, have: string, want: string): boolean => {
  if (operator === '=') return have === want;
  if (operator === '|=') return have === want || have.startsWith(`${want}-`);
  if (!want) return false;
  if (operator === '^=') return have.startsWith(want);
  if (operator === '$=') return have.endsWith(want);
  if (operator === '*=') return have.includes(want);
  return have.split(/\s+/).includes(want);
};

/** Reads one selector, or null when it has something this file does not know. */
export function parseSelector(source: string): Selector | null {
  const text = source.trim();
  let at = 0;
  const read = (pattern: RegExp) => {
    pattern.lastIndex = at;
    const found = pattern.exec(text);
    if (found) at = pattern.lastIndex;
    return found;
  };
  const compounds: Compound[] = [];
  const joints: string[] = [];
  const count = { ids: 0, parts: 0, tags: 0 };
  while (compounds.length < MAX_COMPOUNDS) {
    const start = at;
    const tag = read(TAG)?.[0];
    const compound = {
      attributes: [] as Array<Compound['attributes'][number]>,
      classes: [] as string[],
      ids: [] as string[],
      tag: tag && tag !== '*' ? decode(tag).toLowerCase() : undefined,
    };
    if (compound.tag) count.tags += 1;
    for (let part = read(PART); part; part = read(PART)) {
      const [, kind, name, attribute, operator, raw, flag] = part;
      if (kind === '#') {
        compound.ids.push(decode(name));
        count.ids += 1;
        continue;
      }
      count.parts += 1;
      if (kind) {
        compound.classes.push(decode(name));
        continue;
      }
      const isQuoted = /^["']/.test(raw ?? '');
      const value = decode(isQuoted ? raw.slice(1, -1) : (raw ?? ''));
      const fold = (given: string) =>
        flag?.toLowerCase() === 'i' ? given.toLowerCase() : given;
      compound.attributes.push({
        accepts: (have) =>
          !operator || meets(operator, fold(have), fold(value)),
        name: decode(attribute).toLowerCase(),
      });
    }
    if (at === start) return null;
    compounds.push(compound);
    if (at === text.length) {
      const [ids, parts, tags] = [count.ids, count.parts, count.tags].map(
        (many) => Math.min(many, 999)
      );
      return {
        compounds,
        joints,
        last: compound,
        specificity: ids * 1_000_000 + parts * 1000 + tags,
      };
    }
    const joint = read(JOINT);
    if (!joint) return null;
    joints.push(joint[1] ?? ' ');
  }
  return null;
}

const matchesCompound = (element: Element, wanted: Compound): boolean => {
  const { localName } = element;
  if (
    wanted.tag &&
    (localName.length !== wanted.tag.length ||
      localName.toLowerCase() !== wanted.tag)
  ) {
    return false;
  }
  if (wanted.ids.some((id) => element.getAttribute('id') !== id)) return false;
  if (wanted.classes.length) {
    const own = element.getAttribute('class')?.split(/\s+/) ?? [];
    if (!wanted.classes.every((name) => own.includes(name))) return false;
  }
  return wanted.attributes.every(({ accepts, name }) => {
    const value = element.getAttribute(name);
    return value !== null && accepts(value);
  });
};

/**
 * Matches elements from the last compound to the first. It remembers where each other
 * part failed, so ancestors that many elements share are tried once.
 */
export function createMatcher(
  { compounds, joints }: Selector,
  budget = { left: Number.POSITIVE_INFINITY }
): (element: Element) => boolean {
  const failed = new Map<Element, number>();
  const last = compounds.length - 1;
  const matches = (raw: Element, index: number): boolean => {
    const known = index === last ? 0 : (failed.get(raw) ?? 0);
    if (budget.left <= 0 || known & (1 << index)) return false;
    budget.left -= 1;
    if (matchesCompound(real(raw), compounds[index])) {
      if (index === 0) return true;
      const joint = joints[index - 1];
      const step = (from: Element): Element | null =>
        joint === '>' || joint === ' '
          ? real(from).parentElement
          : real(from).previousElementSibling;
      const isFar = joint === ' ' || joint === '~';
      for (let next = step(raw); next; next = isFar ? step(next) : null) {
        if (matches(next, index - 1)) return true;
      }
    }
    if (index !== last) failed.set(raw, known | (1 << index));
    return false;
  };
  return (element) => matches(element, last);
}
