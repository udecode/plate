import { type Descendant, type ElementNode, isElementNode } from '../core';
import {
  type Codec,
  elCodecOf,
  matchesRules,
  type ResolvedCodecs,
} from './browser-codec-registry.internal';
import {
  A,
  cssOf,
  ga,
  hasShadeBg,
  INLINE_TAGS,
  isEl,
  isTxt,
  isWs,
  leaf,
  MARK_TAG,
  mergeLeaves,
  NOOP,
  nonEmpty,
  normalizeInlineVoidSpacers,
  posNum,
  PX_UNIT,
  readAttrs,
  safeInt,
  tagOf,
  wrapEl,
} from './browser-codec-shared.internal';
import { htmlInlineMarks } from './html-inline-style';
import { parseStyleDeclarations as parseCss } from './html-parse';
import { decodeParagraphStyle } from './paragraph-style';
import type { HtmlDiagnostic } from './types';

export type DState = {
  inCode: boolean;
  inhM: Readonly<Record<string, unknown>>;
  inhW: number;
  ld: number;
  pid?: string;
  shaded: boolean;
  wsPre: boolean;
};

export interface DecodeBaseEnv {
  readonly codecs: ResolvedCodecs | null;
  readonly contTargets: ReadonlySet<string>;
  readonly diagnostics: HtmlDiagnostic[];
  readonly docs: boolean;
  readonly hasInd: boolean;
  readonly hasList: boolean;
  readonly indentMax: number;
  readonly isClip: boolean;
  readonly kind: 'document' | 'slice';
  readonly known: ReadonlySet<string>;
  readonly listTargets: ReadonlySet<string>;
  readonly offset: number;
  readonly policy: 'allow' | 'reject';
  readonly roots: Record<string, Descendant[]>;
  readonly source: string;
  readonly unit: string;
  droppedEl: boolean;
  sawBlock: boolean;
  nextId: () => string;
  nextSeq: () => number;
  resId: (raw: string | null | undefined, fb: string) => string;
}

export interface DecodeHelpers extends DecodeBaseEnv {
  readonly S0: DState;
  readonly checkUnknownHtmlAttrs: (el: Element, tag: string) => void;
  readonly decodeBlocks: (parent: Element, st: DState) => Descendant[];
  readonly decodeEl: (cur: Element, st: DState) => Descendant[];
  readonly decodeInline: (
    parent: Node | readonly Node[],
    st: DState,
    heading?: number
  ) => Descendant[];
  readonly decodeProps: (
    el: Element,
    tag: string,
    incInd?: boolean
  ) => Record<string, unknown>;
  readonly hasBlockDesc: (el: Element) => boolean;
  readonly inlineStyle: (
    base: Readonly<Record<string, unknown>>,
    el: Element,
    tag: string,
    inh: number,
    hd: number,
    shaded: boolean,
    sem?: boolean,
    inCode?: boolean
  ) => {
    computed: number;
    marks: Record<string, unknown>;
    shaded: boolean;
  };
  readonly isInlineDom: (n: Node) => boolean;
  readonly isOnlyBrOrWs: (ns: readonly Node[]) => boolean;
  readonly matchEl: (el: Element, tag: string) => Codec | undefined;
  readonly nextWsPre: (el: Element, prev: boolean) => boolean;
  readonly pushLoss: (
    owner: string,
    lKind: 'attribute' | 'element' | 'style',
    message: string,
    opts?: {
      action?: 'dropped' | 'replaced' | 'unwrapped';
      attribute?: string;
      tag?: string;
    }
  ) => void;
  readonly splitBlocks: (
    kids: Descendant[],
    type: string,
    extra?: Record<string, unknown>,
    keepEmpty?: boolean
  ) => ElementNode[];
}

export function createDecodePropHelpers(env: DecodeBaseEnv) {
  const {
    codecs,
    diagnostics,
    docs,
    hasInd,
    hasList,
    indentMax,
    isClip,
    kind,
    known,
    offset,
    policy,
    source,
    unit,
  } = env;

  const cssLen = (v?: string) => {
    const m = v?.trim().match(/^(-?\d*\.?\d+)(px|em|rem|pt|in|cm|mm)?$/i);
    const n = m
      ? (Number(m[1]) * (PX_UNIT[m[2]?.toLowerCase() ?? 'px'] ?? 1)) /
        (PX_UNIT[unit] ?? 1)
      : 0;
    return Number.isFinite(n) ? n : 0;
  };

  const pushLoss: DecodeHelpers['pushLoss'] = (owner, lKind, message, opts) => {
    diagnostics.push({
      action: opts?.action ?? 'dropped',
      code: 'html-unsupported-content',
      impact: 'lossy',
      kind: lKind,
      message,
      owner,
      phase: 'parse',
      severity:
        policy === 'reject' && lKind === 'element' ? 'error' : 'warning',
      ...(opts?.tag || opts?.attribute
        ? {
            source: {
              kind: 'tree' as const,
              path: [],
              ...(opts.attribute && { attribute: opts.attribute }),
              ...(opts.tag && { tag: opts.tag }),
            },
          }
        : {}),
    });
  };

  const matchEl = (el: Element, tag: string) => {
    if (!codecs) return undefined;
    const byTag = codecs.elByTag.get(tag);
    if (!byTag && !codecs.elWild.length) return undefined;
    const list =
      byTag && codecs.elWild.length
        ? [...byTag, ...codecs.elWild].sort(
            (a, b) => b.priority - a.priority || a.order - b.order
          )
        : (byTag ?? codecs.elWild);
    return list.find((c) => matchesRules(c.match, tag, el));
  };

  const isInlineDom = (n: Node): boolean => {
    if (isTxt(n)) return true;
    if (!isEl(n)) return false;
    const t = tagOf(n);
    const m = matchEl(n, t);
    return m ? Boolean(m.isInline) : INLINE_TAGS.has(t) || t.includes('-');
  };

  const hasBlockDesc = (el: Element): boolean => {
    for (let c = el.firstChild; c; c = c.nextSibling) {
      if (!isEl(c)) continue;
      const m = matchEl(c, tagOf(c));
      if (m) {
        if (!m.isInline) return true;
        if (m.isVoid) continue;
      } else if (!isInlineDom(c)) return true;
      if (hasBlockDesc(c)) return true;
    }
    return false;
  };

  const nextWsPre = (el: Element, prev: boolean) => {
    const ws = cssOf(el)['white-space']?.trim().toLowerCase();
    return ws ? ws.startsWith('pre') : prev;
  };

  const checkUnknownHtmlAttrs = (el: Element, tag: string) => {
    const okAttr = (a: string) =>
      (hasList && /^data-editor-html-(?:list-|checked$)/.test(a)) ||
      (hasInd && /^data-editor-html-indent(?:-start)?$/.test(a)) ||
      (known.has('paragraphBorder') &&
        /^data-editor-html-paragraph-border-(?:between|stroke)$/.test(a)) ||
      (known.has('lineHeight') &&
        /^data-editor-html-space-(?:before|after)$/.test(a)) ||
      (known.has('columnGroup') &&
        /^data-editor-html-column(?:-group|-width)?$/.test(a));
    for (const a of el.getAttributeNames()) {
      if (a.startsWith(A) && !okAttr(a)) {
        pushLoss(
          'core:html',
          'attribute',
          `No HTML mapping represents attribute "${a}" on <${tag}>; it was omitted.`,
          { attribute: a, tag }
        );
      }
    }
  };

  const isOnlyBrOrWs = (ns: readonly Node[]) =>
    ns.every((n) => (isEl(n) && tagOf(n) === 'br') || isWs(n));

  const forEachCodec = (
    k: 'm' | 'p',
    el: Element,
    tag: string,
    cb: (c: Codec, value: unknown) => void
  ) => {
    if (!codecs) return;
    let attrs: Record<string, string> | undefined;
    for (const c of codecs.all) {
      if (
        c.kind !== k ||
        (!c.decode && !c.deserialize) ||
        !matchesRules(c.match, tag, el, (attrs ??= readAttrs(el)))
      ) {
        continue;
      }
      try {
        const w = wrapEl(el);
        const v = c.decode
          ? c.decode({
              element: w,
              html: source,
              pluginState: c.pluginState,
              preserve: NOOP,
              tag,
            })
          : c.deserialize?.(w, { html: source, tag });
        cb(c, v);
      } catch {
        /* ignore */
      }
    }
  };

  const decodeProps = (el: Element, tag: string, incInd = true) => {
    const out: Record<string, unknown> = {};
    const rawS = ga(el, 'style');
    const css = rawS ? parseCss(rawS) : {};
    const bm = known.has('bookmark') ? ga(el, 'data-bookmark') : null;
    if (bm) out.bookmark = bm;
    const pb = ga(el, `${A}paragraph-border-between`) === 'true';
    if (tag === 'p' && (rawS || pb)) {
      Object.assign(
        out,
        decodeParagraphStyle(
          css,
          known,
          pb,
          ga(el, `${A}paragraph-border-stroke`) ?? undefined,
          isClip
        )
      );
    }
    if (known.has('lineHeight')) {
      const rawLh = css['line-height'];
      if (rawLh) {
        const m = /^([+]?(?:\d*\.\d+|\d+))(?:e([+-]?\d+))?(%|em)?$/i.exec(
          rawLh.trim()
        );
        const v = m
          ? Number(`${m[1]}e${Number(m[2] ?? 0) - (m[3] === '%' ? 2 : 0)}`)
          : 0;
        if (Number.isFinite(v) && v > 0) out.lineHeight = v;
        else {
          pushLoss(
            'lineHeight',
            'style',
            `HTML line height "${rawLh.trim()}" is not a positive number, percent or em value; it was omitted.`,
            { tag }
          );
        }
      }
      for (const [k, s, suf] of [
        ['spaceBefore', 'top', 'before'],
        ['spaceAfter', 'bottom', 'after'],
      ] as const) {
        const attrVal = ga(el, `${A}space-${suf}`);
        if (attrVal !== null) {
          const n = Number(attrVal);
          if (Number.isFinite(n) && n >= 0) out[k] = Math.min(1000, n);
          continue;
        }
        if (!docs && !hasList && rawS) {
          const m = css[`margin-${s}`]?.match(/^(\d+(?:\.\d+)?)(px|pt)$/i);
          if (m) {
            out[k] = Math.min(1000, Number(m[1]) * (m[2] === 'pt' ? 4 / 3 : 1));
          }
        }
      }
    }
    if ((known.has('textAlign') || known.has('align')) && css['text-align']) {
      const rawTa = css['text-align'].trim();
      const a = rawTa.toLowerCase().replace(/^-(webkit|moz)-/, '');
      if (/^(?:left|right|center|justify|start|end)$/.test(a)) {
        if (
          !(
            isClip &&
            (css['-webkit-text-stroke-width'] ||
              css['font-variant-ligatures']) &&
            a === 'start'
          )
        ) {
          out.textAlign = a;
        }
      } else if (!/^(?:initial|inherit|unset|revert(?:-layer)?)$/.test(a)) {
        pushLoss('textAlign', 'style', `Unsupported text-align "${rawTa}".`, {
          tag,
        });
      }
    }
    if (known.has('pageFlow')) {
      const k = ga(el, 'data-editor-keep-with-next');
      if (k === 'true' || k === 'false') out.keepWithNext = k === 'true';
      else if (css['break-after'] === 'avoid') out.keepWithNext = true;
    }
    if (incInd && hasInd) {
      const rtl =
        el.closest?.('[dir]')?.getAttribute('dir')?.toLowerCase() === 'rtl';
      const margin =
        cssLen(css['margin-inline-start']) ||
        cssLen(css[rtl ? 'margin-right' : 'margin-left']);
      const end =
        cssLen(css['margin-inline-end']) ||
        cssLen(css[rtl ? 'margin-left' : 'margin-right']);
      const line = cssLen(css['text-indent']);
      const start = posNum(ga(el, `${A}indent-start`));
      const lvl =
        safeInt(ga(el, `${A}indent`) ?? ga(el, 'data-indent')) ??
        Math.round(margin / offset);
      if (start) out.indentStart = start;
      else if (Number.isSafeInteger(lvl) && lvl > 0 && indentMax > 0) {
        out.indent = Math.min(lvl, indentMax);
      }
      if (end > 0) out.indentEnd = end;
      if (line) out.firstLineIndent = line;
    }
    forEachCodec('p', el, tag, (pc, v) => {
      if (v === undefined) return;
      if (pc.match.some((r) => r.style || r.styles) && hasBlockDesc(el)) {
        pushLoss(pc.propKey, 'style', `Dropped ${pc.propKey}.`, { tag });
      } else out[pc.propKey] = v;
    });
    return out;
  };

  const inlineStyle: DecodeHelpers['inlineStyle'] = (
    base,
    el,
    tag,
    inh,
    hd,
    shaded,
    sem = true,
    inCode = false
  ) => {
    const nm: Record<string, unknown> = { ...base };
    forEachCodec('m', el, tag, (mc, v) => {
      if (v != null && v !== false) nm[mc.propKey] = v;
    });
    const raw = ga(el, 'style');
    const mt =
      sem && !(inCode && tag === 'code')
        ? (MARK_TAG[tag] ??
          (tag === 'mark' && known.has('highlight') ? 'highlight' : undefined))
        : undefined;
    if (!raw && !mt && tag !== 'sub' && tag !== 'sup') {
      const marks = { ...nm };
      if (tag === 'p' && known.has('paragraphShading')) {
        delete marks.backgroundColor;
      }
      return { computed: inh, marks, shaded };
    }
    const css = raw ? parseCss(raw) : {};
    const nextShaded =
      shaded ||
      (tag === 'p' &&
        (known.has('paragraphShading') || known.has('backgroundColor')) &&
        hasShadeBg(css));
    const res = htmlInlineMarks(nm, tag, mt, css, known, {
      clipboard: isClip,
      docs,
      heading: hd,
      inherited: inh,
      shaded: nextShaded,
      tab: ga(el, 'class')?.split(/\s+/).includes('Apple-tab-span') ?? false,
    });
    if (
      isClip &&
      !docs &&
      base.backgroundColor &&
      css['background-color']?.trim().toLowerCase() === 'transparent'
    ) {
      res.marks.backgroundColor = base.backgroundColor;
    }
    if (tag === 'sub' || tag === 'sup') res.marks.script = tag;
    if (tag === 'p' && known.has('paragraphShading')) {
      delete res.marks.backgroundColor;
    }
    if (inCode) delete res.marks.code;
    return { ...res, shaded: nextShaded };
  };

  const isBlockOut = (n: Descendant): n is ElementNode =>
    isElementNode(n) &&
    n.type !== 'link' &&
    n.type !== 'a' &&
    !elCodecOf(codecs, n.type)?.isInline;

  const splitBlocks: DecodeHelpers['splitBlocks'] = (
    kids,
    type,
    extra,
    keepEmpty = false
  ) => {
    const out: ElementNode[] = [];
    let run: Descendant[] = [];
    const fl = () => {
      const m =
        kind === 'document' && !hasList
          ? normalizeInlineVoidSpacers(run)
          : mergeLeaves(run);
      if (run.length && m.length) {
        out.push({
          ...(out.length ? undefined : extra),
          children: nonEmpty(m),
          type: out.length ? 'paragraph' : type,
        });
      }
      run = [];
    };
    for (const c of kids) {
      if (isBlockOut(c)) {
        fl();
        out.push(c);
      } else run.push(c);
    }
    fl();
    if (!out.length && keepEmpty) {
      out.push({ ...extra, children: [leaf()], type });
    }
    return out;
  };

  return {
    checkUnknownHtmlAttrs,
    decodeProps,
    hasBlockDesc,
    inlineStyle,
    isInlineDom,
    isOnlyBrOrWs,
    matchEl,
    nextWsPre,
    pushLoss,
    splitBlocks,
  };
}
