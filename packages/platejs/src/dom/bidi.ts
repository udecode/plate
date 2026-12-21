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
const T_STRONG = T_L | T_R | T_AL;
const T_NUM = T_EN | T_AN;

const dec = (str: string): readonly number[] =>
  Array.from(str, (ch) => 1 << +ch);

const LOW_TYPES_STR =
  '88888888888888888888888888888888888666888888787833333333337888888000000000000000000000000008888880000000000000000000000000088888888888888888888888888888888888887866668888088888663380888308888800000000000000000000000800000000000000000000000000000008';

const ARABIC_TYPES_STR =
  '4444448826627288999999999992222222222222222222222222222222222222222222222229999999999999999999994444444444644222822222222222222222222222222222222222222222222222222222222222222222222222222222222222222222222222222222999999949999999229989999223333333333';

let lowTypesCache: readonly number[] | undefined;
let arabicTypesCache: readonly number[] | undefined;

const getLowTypes = (): readonly number[] =>
  (lowTypesCache ??= dec(LOW_TYPES_STR));
const getArabicTypes = (): readonly number[] =>
  (arabicTypesCache ??= dec(ARABIC_TYPES_STR));

const Brackets: Record<number, number> = {
  40: 41,
  41: -40,
  91: 93,
  93: -91,
  123: 125,
  125: -123,
};

const BracketStack: number[] = [];

const BR_OPP_BEFORE = 1;
const BR_EMBED_IN = 2;
const BR_OPP_IN = 4;
const BR_MAX_DEPTH = 3 * 63;

function charType(ch: number): number {
  return ch <= 0xf7
    ? getLowTypes()[ch]
    : ch >= 0x5_90 && ch <= 0x5_f4
      ? T_R
      : ch >= 0x6_00 && ch <= 0x6_f9
        ? getArabicTypes()[ch - 0x6_00]
        : (ch >= 0x6_ee && ch <= 0x8_ac) || (ch >= 0xfb_50 && ch <= 0xfd_ff)
          ? T_AL
          : (ch >= 0x20_00 && ch <= 0x20_0c) || ch === 0xff_fc
            ? T_NI
            : T_L;
}

const BidiRE = /[\u0590-\u05F4\u0600-\u06FF\u0700-\u08AC\uFB50-\uFDFF]/;

type BidiSpan = readonly [from: number, to: number, level: number];

export type Isolate = {
  readonly from: number;
  readonly to: number;
  readonly ltr: boolean;
  readonly inner: readonly Isolate[];
};

const types: number[] = [];

function computeSectionOrder(
  line: string,
  level: number,
  baseLevel: number,
  isolates: readonly Isolate[],
  rFrom: number,
  rTo: number,
  order: BidiSpan[]
): void {
  const outerType = level % 2 ? T_R : T_L;
  const oppositeType = outerType === T_L ? T_R : T_L;
  const segStart = (iI: number) => (iI ? isolates[iI - 1].to : rFrom);
  const segEnd = (iI: number) =>
    iI < isolates.length ? isolates[iI].from : rTo;

  for (let iI = 0; iI <= isolates.length; iI += 1) {
    const from = segStart(iI);
    const to = segEnd(iI);
    const prevType = iI ? T_NI : outerType;

    for (let i = from, prev = prevType, prevStrong = prevType; i < to; i += 1) {
      let type = charType(line.charCodeAt(i));
      if (type === T_NSM) type = prev;
      else if (type === T_EN && prevStrong === T_AL) type = T_AN;
      types[i] = type === T_AL ? T_R : type;
      if (type & T_STRONG) prevStrong = type;
      prev = type;
    }

    for (let i = from, prev = prevType, prevStrong = prevType; i < to; i += 1) {
      let type = types[i];
      if (type === T_CS) {
        type =
          i < to - 1 && prev === types[i + 1] && prev & T_NUM ? prev : T_NI;
        types[i] = type;
      } else if (type === T_ET) {
        let end = i + 1;
        while (end < to && types[end] === T_ET) end += 1;
        const replace =
          (i && prev === T_EN) || (end < to && types[end] === T_EN)
            ? prevStrong === T_L
              ? T_L
              : T_EN
            : T_NI;
        for (let j = i; j < end; j += 1) types[j] = replace;
        i = end - 1;
      } else if (type === T_EN && prevStrong === T_L) {
        types[i] = T_L;
      }
      prev = type;
      if (type & T_STRONG) prevStrong = type;
    }
  }

  for (let iI = 0, sI = 0, context = 0; iI <= isolates.length; iI += 1) {
    for (let i = segStart(iI), to = segEnd(iI); i < to; i += 1) {
      const ch = line.charCodeAt(i);
      const br = Brackets[ch];
      if (br) {
        if (br < 0) {
          for (let sJ = sI - 3; sJ >= 0; sJ -= 3) {
            if (BracketStack[sJ + 1] === -br) {
              const flags = BracketStack[sJ + 2];
              const resolved =
                flags & BR_EMBED_IN
                  ? outerType
                  : flags & BR_OPP_IN
                    ? flags & BR_OPP_BEFORE
                      ? oppositeType
                      : outerType
                    : 0;
              if (resolved) {
                types[i] = resolved;
                types[BracketStack[sJ]] = resolved;
              }
              sI = sJ;
              break;
            }
          }
        } else if (sI === BR_MAX_DEPTH) {
          break;
        } else {
          BracketStack[sI] = i;
          BracketStack[sI + 1] = ch;
          BracketStack[sI + 2] = context;
          sI += 3;
        }
      } else {
        const type = types[i];
        if (type === T_R || type === T_L) {
          const flag = type === outerType ? BR_EMBED_IN : BR_OPP_IN;
          context = flag === BR_EMBED_IN ? 0 : BR_OPP_BEFORE;
          for (let sJ = sI - 3; sJ >= 0; sJ -= 3) {
            if (BracketStack[sJ + 2] & (BR_EMBED_IN | flag)) break;
            BracketStack[sJ + 2] |= flag;
          }
        }
      }
    }
  }

  for (let iI = 0, prev = outerType; iI <= isolates.length; iI += 1) {
    let to = segEnd(iI);
    for (let i = segStart(iI); i < to;) {
      const type = types[i];
      if (type === T_NI) {
        let end = i + 1;
        for (;;) {
          if (end === to) {
            if (iI === isolates.length) break;
            end = isolates[iI].to;
            iI += 1;
            to = segEnd(iI);
          } else if (types[end] === T_NI) {
            end += 1;
          } else {
            break;
          }
        }
        const beforeL = prev === T_L;
        const afterL = (end < rTo ? types[end] : outerType) === T_L;
        const replace = beforeL === afterL ? (beforeL ? T_L : T_R) : outerType;
        for (let j = end, jI = iI, fromJ = segStart(jI); j > i;) {
          if (j === fromJ) {
            jI -= 1;
            j = isolates[jI].from;
            fromJ = segStart(jI);
          }
          j -= 1;
          types[j] = replace;
        }
        i = end;
      } else {
        prev = type;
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
  const ourType = level % 2 ? T_R : T_L;
  const fwd = level % 2 === baseLevel % 2;
  const dir = fwd ? 1 : -1;
  const off = fwd ? 0 : -1;
  const end = fwd ? to : from;
  const isoEdge = (iso: Isolate, enter: boolean) =>
    fwd === enter ? iso.from : iso.to;
  const nextIso = (idx: number) =>
    fwd
      ? idx < isolates.length
        ? isolates[idx]
        : null
      : idx > 0
        ? isolates[idx - 1]
        : null;
  const hasOppositeAfter = (iso: Isolate, startIdx: number) => {
    for (let upto = isoEdge(iso, false), jI = startIdx; ;) {
      if (upto === end) return false;
      const ahead = nextIso(jI);
      if (ahead && isoEdge(ahead, true) === upto) {
        upto = isoEdge(ahead, false);
        jI += dir;
      } else {
        return types[upto + off] !== ourType;
      }
    }
  };

  for (
    let iCh = fwd ? from : to, iI = fwd ? 0 : isolates.length;
    iCh !== end;
  ) {
    const curIso = nextIso(iI);
    const next =
      !curIso || iCh !== isoEdge(curIso, true) ? types[iCh + off] : ourType;
    const sameDir = next === ourType;
    const isNum = !sameDir && next === T_AN;
    const recurse: Isolate[] | null = !sameDir && ourType === T_L ? [] : null;
    const localLevel = sameDir ? level : level + 1;
    let iScan = iCh;
    for (;;) {
      const iso = nextIso(iI);
      if (iso && iScan === isoEdge(iso, true)) {
        if (isNum || (!sameDir && !hasOppositeAfter(iso, iI + dir))) break;
        iI += dir;
        const exit = isoEdge(iso, false);
        if (recurse) {
          recurse.push(iso);
        } else {
          const sLo = fwd ? iCh : iso.to;
          const sHi = fwd ? iso.from : iCh;
          if (sLo < sHi) order.push([sLo, sHi, localLevel]);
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
      } else if (
        iScan === end ||
        (types[iScan + off] === ourType) !== sameDir
      ) {
        break;
      } else {
        iScan += dir;
      }
    }
    const lo = fwd ? iCh : iScan;
    const hi = fwd ? iScan : iCh;
    if (recurse) {
      if (!fwd) recurse.reverse();
      emitSpans(line, lo, hi, level + 1, baseLevel, recurse, order);
    } else if (lo < hi) {
      order.push([lo, hi, localLevel]);
    }
    iCh = iScan;
  }
}

function computeOrder(
  line: string,
  ltr: boolean,
  isolates: readonly Isolate[] = []
): BidiSpan[] {
  if (!line) return [[0, 0, ltr ? 0 : 1]];
  if (ltr && !isolates.length && !BidiRE.test(line)) {
    return [[0, line.length, 0]];
  }
  if (isolates.length) {
    while (line.length > types.length) types.push(T_NI);
  }
  const order: BidiSpan[] = [];
  const level = ltr ? 0 : 1;
  computeSectionOrder(line, level, level, isolates, 0, line.length, order);
  return order;
}

/** Resolves visual line-boundary offset using UAX #9 BiDi span ordering. */
export function bidiLineBoundaryOffset(
  line: string,
  ltr: boolean,
  forward: boolean,
  isolates: readonly Isolate[] = []
): { readonly assoc: -1 | 1; readonly offset: number } {
  const order = computeOrder(line, ltr, isolates);
  const span = forward ? order.at(-1) : order[0];
  if (!span) {
    return { assoc: forward ? -1 : 1, offset: forward ? line.length : 0 };
  }
  const atSpanEnd = ((span[2] % 2 === 0) === ltr) === forward;
  return {
    assoc: atSpanEnd ? -1 : 1,
    offset: atSpanEnd ? span[1] : span[0],
  };
}
