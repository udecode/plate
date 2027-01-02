import { real } from './dom';

type Compound = Readonly<{
  attributes: ReadonlyArray<
    Readonly<{ accepts: (v: string) => boolean; name: string }>
  >;
  classes: readonly string[];
  ids: readonly string[];
  tag: string | undefined;
}>;
export type Selector = Readonly<{
  compounds: readonly Compound[];
  joints: readonly string[];
  last: Compound;
  specificity: number;
}>;

const SPACE = String.raw`[ \t\r\n\f]`;
const NAME = String.raw`(?:[\w-]|[^\0-\x7F]|\\[\dA-Fa-f]{1,6}(?:\r\n|${SPACE})?|\\[^\dA-Fa-f\r\n\f])+`;
const QUOTED = String.raw`"(?:[^"\\]|\\[^])*"|'(?:[^'\\]|\\[^])*'`;
const BARE = String.raw`(?:[^\]\\ \t\r\n\f]|\\[^\r\n\f])+`;
const TAG = new RegExp(String.raw`\*|${NAME}`, 'y');
const PART = new RegExp(
  String.raw`([#.])(${NAME})|\[${SPACE}*(${NAME})${SPACE}*(?:([~|^$*]?=)${SPACE}*(${QUOTED}|${BARE})${SPACE}*([is])?${SPACE}*)?\]`,
  'iy'
);
const JOINT = new RegExp(String.raw`${SPACE}*([>+~])${SPACE}*|${SPACE}+`, 'y');

const decode = (text: string) =>
  text.replaceAll(
    /\\(?:([\dA-Fa-f]{1,6})(?:\r\n|[ \t\r\n\f])?|\r\n|([^]))/g,
    (_, hex?: string, ch = '') => {
      if (hex === undefined) return /[\r\n\f]/.test(ch) ? '' : ch;
      const code = Number.parseInt(hex, 16);
      return code > 0 &&
        code <= 0x10_ff_ff &&
        (code < 0xd8_00 || code > 0xdf_ff)
        ? String.fromCodePoint(code)
        : '\uFFFD';
    }
  );

const meets = (op: string, have: string, want: string) =>
  op === '='
    ? have === want
    : op === '|='
      ? have === want || have.startsWith(`${want}-`)
      : !want
        ? false
        : op === '^='
          ? have.startsWith(want)
          : op === '$='
            ? have.endsWith(want)
            : op === '*='
              ? have.includes(want)
              : have.split(/\s+/).includes(want);

export function parseSelector(source: string): Selector | null {
  const text = source.trim();
  let at = 0;
  const read = (re: RegExp) => {
    re.lastIndex = at;
    const m = re.exec(text);
    if (m) at = re.lastIndex;
    return m;
  };
  const [compounds, joints]: [Compound[], string[]] = [[], []];
  let [ids, parts, tags] = [0, 0, 0];
  while (compounds.length < 16) {
    const start = at;
    const tag = read(TAG)?.[0];
    const compound = {
      attributes: [] as Array<Compound['attributes'][number]>,
      classes: [] as string[],
      ids: [] as string[],
      tag: tag && tag !== '*' ? decode(tag).toLowerCase() : undefined,
    };
    if (compound.tag) tags += 1;
    for (let p = read(PART); p; p = read(PART)) {
      const [, kind, name, attr, op, raw, flag] = p;
      if (kind === '#') {
        compound.ids.push(decode(name));
        ids += 1;
        continue;
      }
      parts += 1;
      if (kind) {
        compound.classes.push(decode(name));
        continue;
      }
      const val = decode(
        /^["']/.test(raw ?? '') ? raw.slice(1, -1) : (raw ?? '')
      );
      const fold = (s: string) =>
        flag?.toLowerCase() === 'i' ? s.toLowerCase() : s;
      compound.attributes.push({
        accepts: (have) => !op || meets(op, fold(have), fold(val)),
        name: decode(attr).toLowerCase(),
      });
    }
    if (at === start) return null;
    compounds.push(compound);
    if (at === text.length) {
      return {
        compounds,
        joints,
        last: compound,
        specificity:
          Math.min(ids, 999) * 1_000_000 +
          Math.min(parts, 999) * 1000 +
          Math.min(tags, 999),
      };
    }
    const joint = read(JOINT);
    if (!joint) return null;
    joints.push(joint[1] ?? ' ');
  }
  return null;
}

const matchesCompound = (el: Element, want: Compound) => {
  if (
    want.tag &&
    (el.localName.length !== want.tag.length ||
      el.localName.toLowerCase() !== want.tag)
  ) {
    return false;
  }
  if (want.ids.some((id) => el.getAttribute('id') !== id)) return false;
  if (want.classes.length) {
    const own = el.getAttribute('class')?.split(/\s+/) ?? [];
    if (!want.classes.every((n) => own.includes(n))) return false;
  }
  return want.attributes.every(({ accepts, name }) => {
    const v = el.getAttribute(name);
    return v !== null && accepts(v);
  });
};

export function createMatcher(
  { compounds, joints }: Selector,
  budget = { left: Number.POSITIVE_INFINITY }
): (el: Element) => boolean {
  const failed = new Map<Element, number>();
  const last = compounds.length - 1;
  const matches = (raw: Element, idx: number): boolean => {
    const known = idx === last ? 0 : (failed.get(raw) ?? 0);
    if (budget.left <= 0 || known & (1 << idx)) return false;
    budget.left -= 1;
    if (matchesCompound(real(raw), compounds[idx])) {
      if (idx === 0) return true;
      const joint = joints[idx - 1];
      const step = (from: Element) =>
        joint === '>' || joint === ' '
          ? real(from).parentElement
          : real(from).previousElementSibling;
      const isFar = joint === ' ' || joint === '~';
      for (let next = step(raw); next; next = isFar ? step(next) : null) {
        if (matches(next, idx - 1)) return true;
      }
    }
    if (idx !== last) failed.set(raw, known | (1 << idx));
    return false;
  };
  return (el) => matches(el, last);
}
