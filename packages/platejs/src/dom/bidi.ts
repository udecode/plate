// Ported from CodeMirror / Wordgard zero-dep UAX #9 BiDi resolver (MIT License).
// Provides isolates, reused scratch buffer, and 1-line LTR fast path.

const T_L = 1;
const T_R = 2;
const T_AL = 4;
const T_EN = 8;
const T_AN = 16;
const T_ET = 64;
const T_CS = 128;
const T_NI = 256;
const T_NSM = 512;

const dec = (s: string): number[] => {
  const o: number[] = [];
  for (let i = 0; i < s.length; i += 1) {
    const c = s.charCodeAt(i);
    if (c > 57) {
      const v = o.at(-1) ?? 0;
      for (let n = c - 57; n > 0; n -= 1) o.push(v);
    } else o.push(1 << (c - 48));
  }
  return o;
};

const LOW_RLE = '8Z:6;8>78783B78>0R8>0R8Z<786<8<08=6:3:808;308=0O80W8';
const ARABIC_RLE = '4>8:26:2728:9C2ZG9M4B64:2;82ZZZ:9?49?2:9:89<2:3B';

let lowTypes: number[] | undefined;
let arabicTypes: number[] | undefined;

const BRACKETS: Record<number, number> = {
  40: 41,
  41: -40,
  91: 93,
  93: -91,
  123: 125,
  125: -123,
};
const bracketStack: number[] = [];
const types: number[] = [];

function charType(ch: number): number {
  return ch <= 0xf7
    ? (lowTypes ??= dec(LOW_RLE))[ch]
    : ch >= 0x5_90 && ch <= 0x5_f4
      ? T_R
      : ch >= 0x6_00 && ch <= 0x6_f9
        ? (arabicTypes ??= dec(ARABIC_RLE))[ch - 0x6_00]
        : (ch >= 0x6_ee && ch <= 0x8_ac) || (ch >= 0xfb_50 && ch <= 0xfd_ff)
          ? T_AL
          : (ch >= 0x20_00 && ch <= 0x20_0c) || ch === 0xff_fc
            ? T_NI
            : T_L;
}

const BIDI_RE = /[\u0590-\u05F4\u0600-\u06FF\u0700-\u08AC\uFB50-\uFDFF]/;

type BidiSpan = readonly [from: number, to: number, level: number];

export type Isolate = {
  readonly from: number;
  readonly to: number;
  readonly ltr: boolean;
  readonly inner: readonly Isolate[];
};

function computeSectionOrder(
  line: string,
  level: number,
  baseLevel: number,
  isolates: readonly Isolate[],
  rFrom: number,
  rTo: number,
  order: BidiSpan[]
): void {
  const outer = level % 2 ? T_R : T_L;
  const opp = outer === T_L ? T_R : T_L;
  const isoLen = isolates.length;
  const segStart = (k: number) => (k ? isolates[k - 1].to : rFrom);
  const segEnd = (k: number) => (k < isoLen ? isolates[k].from : rTo);

  for (let k = 0; k <= isoLen; k += 1) {
    const from = segStart(k);
    const to = segEnd(k);
    const init = k ? T_NI : outer;
    for (let i = from, prev = init, strong = init; i < to; i += 1) {
      let t = charType(line.charCodeAt(i));
      if (t === T_NSM) t = prev;
      else if (t === T_EN && strong === T_AL) t = T_AN;
      types[i] = t === T_AL ? T_R : t;
      if (t & 7) strong = t;
      prev = t;
    }
    for (let i = from, prev = init, strong = init; i < to; i += 1) {
      let t = types[i];
      if (t === T_CS) {
        t = i < to - 1 && prev === types[i + 1] && prev & 24 ? prev : T_NI;
        types[i] = t;
      } else if (t === T_ET) {
        let end = i + 1;
        while (end < to && types[end] === T_ET) end += 1;
        const rep =
          (i && prev === T_EN) || (end < to && types[end] === T_EN)
            ? strong === T_L
              ? T_L
              : T_EN
            : T_NI;
        types.fill(rep, i, end);
        i = end - 1;
      } else if (t === T_EN && strong === T_L) {
        types[i] = T_L;
      }
      prev = t;
      if (t & 7) strong = t;
    }
  }

  for (let k = 0, sI = 0, ctx = 0; k <= isoLen; k += 1) {
    for (let i = segStart(k), to = segEnd(k); i < to; i += 1) {
      const ch = line.charCodeAt(i);
      const br = BRACKETS[ch];
      if (br) {
        if (br < 0) {
          for (let j = sI - 3; j >= 0; j -= 3) {
            if (bracketStack[j + 1] === -br) {
              const f = bracketStack[j + 2];
              const res = f & 2 ? outer : f & 4 ? (f & 1 ? opp : outer) : 0;
              if (res) {
                types[i] = res;
                types[bracketStack[j]] = res;
              }
              sI = j;
              break;
            }
          }
        } else if (sI === 189) break;
        else {
          bracketStack[sI] = i;
          bracketStack[sI + 1] = ch;
          bracketStack[sI + 2] = ctx;
          sI += 3;
        }
      } else {
        const t = types[i];
        if (t === T_R || t === T_L) {
          const flag = t === outer ? 2 : 4;
          ctx = flag === 2 ? 0 : 1;
          for (
            let j = sI - 3;
            j >= 0 && !(bracketStack[j + 2] & (2 | flag));
            j -= 3
          ) {
            bracketStack[j + 2] |= flag;
          }
        }
      }
    }
  }

  for (let k = 0, prev = outer; k <= isoLen; k += 1) {
    let to = segEnd(k);
    for (let i = segStart(k); i < to;) {
      const t = types[i];
      if (t === T_NI) {
        let end = i + 1;
        for (;;) {
          if (end === to) {
            if (k === isoLen) break;
            end = isolates[k].to;
            k += 1;
            to = segEnd(k);
          } else if (types[end] === T_NI) end += 1;
          else break;
        }
        const beforeL = prev === T_L;
        const rep =
          beforeL === ((end < rTo ? types[end] : outer) === T_L)
            ? beforeL
              ? T_L
              : T_R
            : outer;
        for (let j = end, jI = k, fromJ = segStart(jI); j > i;) {
          if (j === fromJ) {
            jI -= 1;
            j = isolates[jI].from;
            fromJ = segStart(jI);
          }
          j -= 1;
          types[j] = rep;
        }
        i = end;
      } else {
        prev = t;
        i += 1;
      }
    }
  }

  emitSpans(line, rFrom, rTo, level, baseLevel, isolates, order);
}

function emitSpans(
  line: string,
  from: number,
  to: number,
  level: number,
  baseLevel: number,
  isolates: readonly Isolate[],
  order: BidiSpan[]
): void {
  const our = level % 2 ? T_R : T_L;
  const fwd = level % 2 === baseLevel % 2;
  const dir = fwd ? 1 : -1;
  const off = fwd ? 0 : -1;
  const end = fwd ? to : from;
  const edge = (iso: Isolate, enter: boolean) =>
    fwd === enter ? iso.from : iso.to;
  const nextIso = (idx: number) =>
    fwd ? isolates[idx] : idx > 0 ? isolates[idx - 1] : undefined;
  const oppAfter = (iso: Isolate, idx: number) => {
    for (let upto = edge(iso, false), j = idx; ;) {
      if (upto === end) return false;
      const ahead = nextIso(j);
      if (ahead && edge(ahead, true) === upto) {
        upto = edge(ahead, false);
        j += dir;
      } else return types[upto + off] !== our;
    }
  };

  const pushSpan = (a: number, b: number, lvl: number) => {
    const lo = fwd ? a : b;
    const hi = fwd ? b : a;
    if (lo < hi) order.push([lo, hi, lvl]);
  };

  for (
    let iCh = fwd ? from : to, iI = fwd ? 0 : isolates.length;
    iCh !== end;
  ) {
    const curIso = nextIso(iI);
    const next = !curIso || iCh !== edge(curIso, true) ? types[iCh + off] : our;
    const sameDir = next === our;
    const isNum = !sameDir && next === T_AN;
    const recurse = !sameDir && our === T_L ? ([] as Isolate[]) : null;
    const localLevel = sameDir ? level : level + 1;
    let iScan = iCh;
    for (;;) {
      const iso = nextIso(iI);
      if (iso && iScan === edge(iso, true)) {
        if (isNum || (!sameDir && !oppAfter(iso, iI + dir))) break;
        iI += dir;
        const exit = edge(iso, false);
        if (recurse) recurse.push(iso);
        else {
          pushSpan(iCh, fwd ? iso.from : iso.to, localLevel);
          computeSectionOrder(
            line,
            iso.ltr !== !(localLevel % 2) ? level + 1 : level,
            baseLevel,
            iso.inner,
            iso.from,
            iso.to,
            order
          );
          iCh = exit;
        }
        iScan = exit;
      } else if (iScan === end || (types[iScan + off] === our) !== sameDir) {
        break;
      } else iScan += dir;
    }
    if (recurse) {
      if (!fwd) recurse.reverse();
      emitSpans(
        line,
        fwd ? iCh : iScan,
        fwd ? iScan : iCh,
        level + 1,
        baseLevel,
        recurse,
        order
      );
    } else pushSpan(iCh, iScan, localLevel);
    iCh = iScan;
  }
}

/** Resolves visual line-boundary offset using UAX #9 BiDi span ordering. */
export function bidiLineBoundaryOffset(
  line: string,
  ltr: boolean,
  forward: boolean,
  isolates: readonly Isolate[] = []
): { readonly assoc: -1 | 1; readonly offset: number } {
  if (!line || (ltr && !isolates.length && !BIDI_RE.test(line))) {
    return { assoc: forward ? -1 : 1, offset: forward ? line.length : 0 };
  }
  if (isolates.length && line.length > types.length) {
    types.length = line.length;
    types.fill(T_NI);
  }
  const order: BidiSpan[] = [];
  const level = ltr ? 0 : 1;
  computeSectionOrder(line, level, level, isolates, 0, line.length, order);
  const span = forward ? order.at(-1) : order[0];
  if (!span) {
    return { assoc: forward ? -1 : 1, offset: forward ? line.length : 0 };
  }
  const atSpanEnd = ((span[2] % 2 === 0) === ltr) === forward;
  return { assoc: atSpanEnd ? -1 : 1, offset: atSpanEnd ? span[1] : span[0] };
}
