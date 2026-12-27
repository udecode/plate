// Ported from CodeMirror (@codemirror/view) and Wordgard (MIT). See THIRD_PARTY_NOTICES.md.
import { RTL_RE } from '../core/text-direction';

/** Resolves visual line-boundary offset using UAX #9 BiDi boundary rules. */
export function bidiLineBoundaryOffset(
  line: string,
  ltr: boolean,
  forward: boolean
): { readonly assoc: -1 | 1; readonly offset: number } {
  const to = line.length;
  const edge = {
    assoc: forward ? -1 : 1,
    offset: forward ? to : 0,
  } as const;
  if (!to || (ltr && !RTL_RE.test(line))) return edge;
  const base = ltr ? 0 : 1;
  const outer = ltr ? 1 : 2;
  const t = new Uint8Array(to);
  for (let i = 0, strong = outer; i < to; i += 1) {
    const ch = line[i];
    const k = /\p{Nd}/u.test(ch)
      ? strong === 1 && !/[\u0660-\u0669]/.test(ch)
        ? 1
        : 3
      : RTL_RE.test(ch)
        ? 2
        : /\p{L}/u.test(ch)
          ? 1
          : 0;
    t[i] = k;
    if (k === 1 || k === 2) strong = k;
  }
  for (let i = 0, p = outer; i < to;) {
    if (!t[i]) {
      let e = i + 1;
      while (e < to && !t[e]) e += 1;
      const n = e < to ? t[e] : outer;
      const bL = p === 1;
      t.fill(
        e === i + 1 && p === 3 && n === 3 && /[.,:]/.test(line[i])
          ? 3
          : bL === (n === 1)
            ? bL
              ? 1
              : 2
            : outer,
        i,
        e
      );
      i = e;
    } else {
      p = t[i];
      i += 1;
    }
  }
  const lv = (i: number) =>
    ltr ? (t[i] === 1 ? 0 : t[i] === 2 ? 1 : 2) : t[i] === 2 ? 1 : 2;
  const d = forward ? -1 : 1;
  let p = forward ? to - 1 : 0;
  if (lv(p) === base) return edge;
  while (p + d >= 0 && p + d < to && lv(p + d) > base) p += d;
  if (!ltr || lv(p) === 1) {
    return { assoc: forward ? 1 : -1, offset: forward ? p : p + 1 };
  }
  while (p - d >= 0 && p - d < to && lv(p - d) === 2) p -= d;
  return { assoc: forward ? -1 : 1, offset: forward ? p + 1 : p };
}
