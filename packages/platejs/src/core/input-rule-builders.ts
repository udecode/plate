import type { Editor } from './editor-types';
import { facet, provide } from './facet';
import { contributionFacet, inputRuleFacet } from './facets';
import {
  dispatchInput,
  hasInputRuleVeto,
  type inputContext,
} from './input-rules';
import { asString, isFunction, isString } from './plugin-utils';
import { AuthoredPolicyPort } from './ports';
import type {
  BaseInputRule,
  InsertDataInputRuleReadContext,
} from './public-types';
import { nodeGet, nodesGet } from './queries/nodes';
import type { Range } from './tree';
import type { Transaction } from './tx';
import { optRoot, parentAndIndex } from './tx-utils';
import type * as T from './types';
import { isElementNode, isTextNode } from './types';
import { textDelete } from './verbs/delete';
import { marksAdd, marksRemove } from './verbs/marks';
import { selectionSet } from './verbs/selection';
import { textInsert } from './verbs/text';

/** Creates or registers an input rule from a spec or plugin binding. */
export function defineInputRule<TMatch = any>(
  ruleOrName: string | BaseInputRule<TMatch>,
  maybeRule?: BaseInputRule<TMatch>
): BaseInputRule<TMatch>;
export function defineInputRule<TMatch = any>(
  plugin: { readonly key: string },
  rule: {
    readonly apply?: (
      ctx: Parameters<NonNullable<BaseInputRule['apply']>>[0],
      match: TMatch
    ) => any;
    readonly followUp?: (
      ctx: { readonly editor: Editor; readonly tx: Transaction },
      match: TMatch
    ) => any;
    readonly resolve?: (
      context: InsertDataInputRuleReadContext
    ) => TMatch | undefined;
    readonly [key: string]: unknown;
  }
): BaseInputRule<TMatch>;
export function defineInputRule<TMatch = any>(
  ruleOrName: any,
  maybeRule?: any
): BaseInputRule<TMatch> {
  const raw = isString(ruleOrName)
    ? { ...maybeRule, name: ruleOrName }
    : maybeRule !== undefined
      ? { ...maybeRule, plugin: ruleOrName }
      : { ...ruleOrName };
  if (
    raw.target ||
    isFunction(raw.run) ||
    !isFunction(raw.resolve) ||
    !isFunction(raw.apply)
  ) {
    return Object.freeze(
      raw.target ? { ...raw, dispatch: dispatchInput } : raw
    );
  }
  const { match: rm, trigger: tr } = raw;
  const trs = Array.isArray(tr)
    ? tr.filter((t: unknown): t is string => isString(t) && t.length > 0)
    : [];
  const match =
    rm instanceof RegExp
      ? rm
      : tr instanceof RegExp
        ? tr
        : isString(tr) && tr
          ? new RegExp(`${escapeRegExpLiteral(tr)}$`)
          : trs.length
            ? new RegExp(`(?:${trs.map(escapeRegExpLiteral).join('|')})$`)
            : /[\s\S]/;
  const resolveFn = raw.resolve as (ctx: any) => TMatch | undefined;
  const applyFn = raw.apply as (
    ctx: { readonly editor: Editor; readonly tx: Transaction },
    m: TMatch
  ) => unknown;
  return Object.freeze({
    ...raw,
    match,
    on: isString(raw.on) ? raw.on : 'insert',
    run: (editor: Editor, _m: RegExpMatchArray, pt: T.Point) => {
      if (isInsideCodeBlock(editor, pt)) return false;
      const leaf = nodeGet(editor, pt.path, pt.root);
      if (!isTextNode(leaf) || hasVetoedInlineMark(leaf)) return false;
      const text = leaf.text.slice(0, pt.offset);
      const res = resolveFn({
        editor,
        getBlockStartRange: () => ({
          anchor: { offset: 0, path: pt.path },
          focus: pt,
        }),
        getBlockStartText: () => text,
        getCharAfter: () => leaf.text.slice(pt.offset, pt.offset + 1),
        isCollapsed: true,
        point: pt,
        selection: { anchor: pt, focus: pt, kind: 'text' as const },
        text,
      });
      if (res == null || res === false) return false;
      editor.tx((tx) => applyFn({ editor, tx }, res));
      return true;
    },
  });
}
export function selectCaret(
  tx: Transaction,
  point: T.Point,
  root = point.root
) {
  tx.setSelection({
    anchor: point,
    focus: point,
    kind: 'text',
    ...optRoot(root),
  });
}
export const escapeRegExpLiteral = (s: string): string =>
  s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const repRange = (
  tx: Transaction,
  p: T.Path,
  start: number,
  len: number,
  rep: string,
  r?: string
) => {
  tx.deleteText(p, start, len, r);
  tx.insertText(p, start, rep, r);
};
function applySub(
  editor: Editor,
  pt: T.Point,
  len: number,
  rep: string,
  extra?: readonly [T.Point, string],
  r?: string
) {
  const start = Math.max(0, pt.offset - len);
  editor.tx((tx) => {
    repRange(tx, pt.path, start, len, rep, r);
    if (extra) repRange(tx, extra[0].path, extra[0].offset, len, extra[1], r);
    selectCaret(tx, { offset: start + rep.length, path: pt.path });
  });
  return true;
}
function findQuoteOpener(
  editor: Editor,
  pt: T.Point,
  start: number,
  matched: string,
  openFmt: string
) {
  const parent = nodeGet(editor, pt.path.slice(0, -1), pt.root);
  if (!isElementNode(parent)) return undefined;
  for (let i = pt.path.at(-1) ?? 0; i >= 0; i -= 1) {
    const leaf = parent.children[i];
    if (!isTextNode(leaf)) break;
    const pre = i === pt.path.at(-1) ? leaf.text.slice(0, start) : leaf.text;
    if (pre.includes(openFmt)) break;
    const offset = pre.lastIndexOf(matched);
    if (offset === -1) continue;
    return hasVetoedInlineMark(leaf)
      ? null
      : { offset, path: [...pt.path.slice(0, -1), i] };
  }
  return undefined;
}
/** Builds an input rule that replaces matched text sequences with formatted output. */
export function createTextSubstitutionInputRule(
  opts:
    | RegExp
    | {
        readonly from?: string;
        readonly match?: RegExp;
        readonly patterns?: ReadonlyArray<{
          readonly format: string | readonly [string, string];
          readonly match: string | readonly string[];
          readonly trigger?: string;
        }>;
        readonly replace?: string;
        readonly to?: string;
        readonly [key: string]: unknown;
      },
  repArg?: string
): BaseInputRule {
  if (
    opts instanceof RegExp ||
    !Array.isArray(opts.patterns) ||
    !opts.patterns.length
  ) {
    const match =
      opts instanceof RegExp
        ? opts
        : (opts.match ?? new RegExp(opts.from ?? '$^'));
    const rep =
      repArg ?? (opts instanceof RegExp ? '' : (opts.replace ?? opts.to ?? ''));
    return {
      match,
      run: (e, m, pt) =>
        !isInsideCodeBlock(e, pt) && applySub(e, pt, m[0].length, rep),
    };
  }
  const map = new Map<string, string | readonly [string, string]>();
  for (const e of opts.patterns) {
    for (const t of Array.isArray(e.match) ? e.match : [e.match]) {
      if (isString(t) && t) map.set(t + (e.trigger ?? ''), e.format);
    }
  }
  const sorted = [...map.keys()].sort((a, b) => b.length - a.length);
  const match = sorted.length
    ? new RegExp(`(?:${sorted.map(escapeRegExpLiteral).join('|')})$`)
    : /$^/;
  return {
    apply: ({ next, tx }, { range, replacement }) => {
      selectionSet(tx, range);
      next(replacement);
    },
    dispatch: dispatchInput,
    match,
    resolve: ({ editor, getBlockStartText, isCollapsed, point, text }) => {
      if (!isCollapsed || !editor.state.plugins.pluginKeys.has('authored')) {
        return undefined;
      }
      if (isInsideCodeBlock(editor, point)) return undefined;
      const found = (getBlockStartText() + text).match(match)?.[0];
      if (!found || found.length <= text.length) return undefined;
      const replacement = map.get(found);
      const offset = point.offset - found.length + text.length;
      return isString(replacement) && offset >= 0
        ? { range: { anchor: { ...point, offset }, focus: point }, replacement }
        : undefined;
    },
    run: (e, m, pt) => {
      if (isInsideCodeBlock(e, pt)) return false;
      const fmt = map.get(m[0]);
      if (fmt === undefined) return false;
      const len = m[0].length;
      if (isString(fmt)) return applySub(e, pt, len, fmt, undefined, pt.root);
      const start = Math.max(0, pt.offset - len);
      const isOpen =
        start === 0 ||
        /[\s([{\u2014\u2013-]/.test((m.input ?? '')[start - 1] ?? '');
      const opener = isOpen
        ? undefined
        : findQuoteOpener(e, pt, start, m[0], fmt[0]);
      if (opener === null) return false;
      return applySub(
        e,
        pt,
        len,
        fmt[isOpen ? 0 : 1],
        opener ? [opener, fmt[0]] : undefined,
        pt.root
      );
    },
    target: 'insertText',
  };
}
const badRe = (ch: string | undefined, re: unknown) =>
  Boolean(ch && re instanceof RegExp && !re.test(ch));
/** Matches an inline delimited span such as markdown emphasis at an insertion point. */
export function matchDelimitedInline(
  src: string | InsertDataInputRuleReadContext,
  delimOrOpts: string | Record<string, unknown>
): {
  readonly content: string;
  readonly deleteRange: Range;
  readonly end: number;
  readonly start: number;
  readonly [key: string]: unknown;
} | null {
  const isCtx = !isString(src);
  const text = isCtx ? (src.getBlockStartText?.() ?? src.text) : src;
  if (!isString(text) || !text) return null;
  const o = isString(delimOrOpts) ? null : delimOrOpts;
  const open =
    asString(delimOrOpts) ??
    asString(o?.open) ??
    asString(o?.delimiter) ??
    asString(o?.trigger) ??
    ':';
  const close = asString(o?.close) ?? open;
  const reqClose = o?.requireClosingDelimiter !== false;
  if (reqClose && !text.endsWith(close)) return null;
  const before = reqClose ? text.slice(0, -close.length) : text;
  const start = before.lastIndexOf(open);
  if (start === -1) return null;
  const pre = before.slice(0, start);
  const content = before.slice(start + open.length);
  if (
    !content ||
    ((o?.trim ?? 'reject') === 'reject' && content.trim() !== content)
  ) {
    return null;
  }
  if (o?.rejectRepeatedOpen !== false && open === close && pre.endsWith(open)) {
    return null;
  }
  if (badRe(pre.at(-1), o?.boundaryRe)) return null;
  if (
    badRe(
      isCtx && isFunction(src.getCharAfter) ? src.getCharAfter() : undefined,
      o?.followRe
    )
  ) {
    return null;
  }
  const path = isCtx ? src.point.path : [0, 0];
  const anchor = isCtx ? src.pointAt(start) : { offset: start, path };
  const focus = isCtx ? src.point : { offset: text.length, path };
  const block = isCtx ? src.getBlockEntry?.()?.[0] : undefined;
  if (isCtx && block) {
    const first = anchor.path.at(-1) ?? 0;
    const last = focus.path.at(-1) ?? 0;
    for (let i = first; i <= last; i += 1) {
      const leaf = block.children[i];
      if (!isTextNode(leaf)) return null;
      const from = i === first ? anchor.offset : 0;
      const to = i === last ? focus.offset : leaf.text.length;
      if (to > from && hasInputRuleVeto(src.editor, leaf)) return null;
    }
  }
  return { content, deleteRange: { anchor, focus }, end: text.length, start };
}
/** Editor and inserted text context provided to text-insertion input rules. */
export interface InsertTextInputRuleReadContext {
  readonly editor: Editor;
  readonly text: string;
}
/** Creates a matcher descriptor targeting patterns at the start of a block. */
export function matchBlockStart(
  pattern: RegExp | string
): Readonly<{ kind: 'block-start'; pattern: RegExp | string }>;
export function matchBlockStart(
  context: InsertDataInputRuleReadContext,
  options: { match: RegExp | string }
): { range: Range } | undefined;
export function matchBlockStart(
  pattern: RegExp | string | InsertDataInputRuleReadContext,
  options?: { match: RegExp | string }
) {
  if (isString(pattern) || pattern instanceof RegExp) {
    return Object.freeze({ kind: 'block-start' as const, pattern });
  }
  const text = pattern.getBlockStartText();
  const hit =
    options?.match instanceof RegExp
      ? options.match.test(text)
      : options?.match === text;
  return hit ? { range: pattern.getBlockStartRange() } : undefined;
}
/** Plugin point allowing plugins to veto input rule execution. */
export const inputRuleVeto =
  /*#__PURE__*/
  Object.assign(
    (reason?: string): Readonly<{ kind: 'veto'; reason?: string }> =>
      Object.freeze({ kind: 'veto' as const, ...(reason && { reason }) }),
    {
      id: 'input-rules.veto',
      of: <X = any>(handler: X) =>
        provide(contributionFacet, { id: 'input-rules.veto', value: handler }),
    }
  );
/** Creates a descriptor for an inline mark input rule. */
export function createMarkInputRule(spec: {
  end?: string;
  mark?: string | { readonly key: string };
  marks?: readonly string[];
  pattern?: RegExp;
  priority?: number;
  start?: string;
  trigger?: string;
  trim?: 'allow' | 'reject';
}): BaseInputRule {
  const marker = spec.start ?? '';
  const trigger = spec.trigger ?? marker.at(-1) ?? '';
  const end = spec.end ?? marker.slice(0, -trigger.length);
  const mark = isString(spec.mark) ? spec.mark : spec.mark?.key;
  const markNames = spec.marks ?? (mark ? [mark] : []);
  if (spec.pattern) {
    return makeInlineMarkRule(
      spec.pattern,
      Object.fromEntries(markNames.map((k) => [k, true]))
    );
  }
  return defineInputRule({
    ...spec,
    apply: ({ tx }, m) => {
      textDelete(tx, { at: m.range });
      for (const n of m.names) marksAdd(tx, n, true);
      textInsert(tx, m.inner);
      for (const n of m.names) marksRemove(tx, n);
    },
    resolve: (ctx) => {
      const names = markNames.length
        ? markNames
        : spec.marks
          ? []
          : [ctx.plugin.name];
      const text = ctx.getBlockStartText();
      const block = ctx.getBlockEntry()?.[0];
      if (!names.length || !text.endsWith(end)) return undefined;
      if (names.some((n) => !ctx.editor.state.plugins.pluginKeys.has(n))) {
        return undefined;
      }
      if (
        block &&
        !names.includes('code') &&
        insideCodeOpener(ctx.editor, block, ctx.point)
      ) {
        return undefined;
      }
      const start = text.lastIndexOf(
        marker,
        text.length - end.length - marker.length
      );
      const inner =
        start === -1
          ? ''
          : text.slice(start + marker.length, text.length - end.length);
      return inner.trim()
        ? {
            inner,
            names,
            range: { anchor: ctx.pointAt(start), focus: ctx.point },
          }
        : undefined;
    },
    target: 'insertText',
    trigger,
  });
}
/** Creates a descriptor for a fenced block input rule. */
export function createBlockFenceInputRule(spec: {
  readonly apply?: BaseInputRule['apply'];
  readonly block?: { readonly key: string };
  readonly fence?: string;
  readonly on?: string;
  readonly pattern?: RegExp;
  readonly type?: string;
}): BaseInputRule {
  if (!spec.fence) return { kind: 'block-fence', ...spec };
  const { fence } = spec;
  return defineInputRule({
    ...spec,
    resolve: (ctx) =>
      ctx.getBlockEntry()?.[0].type === spec.block?.key &&
      ctx.getBlockStartText() + ctx.text === fence
        ? true
        : undefined,
    target: 'insertText',
    trigger: fence.at(-1),
  });
}
function hasAncestorType(e: Editor, pt: T.Point, type: string, alias: string) {
  for (let len = pt.path.length - 1; len >= 1; len -= 1) {
    const anc = nodeGet(e, pt.path.slice(0, len), pt.root);
    if (isElementNode(anc) && (anc.type === type || anc.type === alias)) {
      return true;
    }
  }
  return false;
}
export const isInsideCodeBlock = (e: Editor, p: T.Point) =>
  hasAncestorType(e, p, 'codeBlock', 'code_block');
export const isInsideLink = (e: Editor, p: T.Point) =>
  hasAncestorType(e, p, 'link', 'a');
const INTRAWORD_RE = /[\p{L}\p{N}_]/u;
export const hasVetoedInlineMark = (l: T.TextNode): boolean =>
  l.code === true || l.kbd === true;
function insideCodeOpener(
  e: Editor,
  blk: T.ElementNode,
  pt: T.Point,
  ctx?: ReturnType<typeof inputContext>
) {
  const end = pt.path.at(-1) ?? 0;
  let open = false;
  const text = blk.children
    .slice(0, end + 1)
    .map((leaf, i) => {
      if (!isTextNode(leaf) || leaf.code) return ' ';
      const prev = blk.children[i - 1];
      const needPad =
        i > 0 &&
        leaf.text.startsWith('`') &&
        (!isTextNode(prev) || !prev.text.endsWith('`'));
      return (
        (needPad ? ' ' : '') +
        (i === end ? leaf.text.slice(0, pt.offset) : leaf.text)
      );
    })
    .join('');
  for (const m of text.matchAll(/`+/g)) {
    if (open) open = false;
    else if (!m.index || /\s/.test(text[m.index - 1])) open = true;
  }
  return (
    open &&
    facet(e, inputRuleFacet).some(
      (r) => r.plugin?.key === 'code' && (!r.enabled || (ctx && r.enabled(ctx)))
    )
  );
}
function applyCrossLeafMark(
  e: Editor,
  parent: T.ElementNode,
  m: RegExpMatchArray,
  pt: T.Point,
  ctx: ReturnType<typeof inputContext>,
  marks: Readonly<Record<string, unknown>>
): boolean {
  const [full, inner] = m;
  const r = pt.root;
  const open = ctx.pointAt(m.index ?? 0);
  const first = open.path.at(-1) ?? 0;
  const last = pt.path.at(-1) ?? 0;
  const opening = parent.children[first];
  const closing = parent.children[last];
  const w = (full.length - inner.length) / 2;
  if (
    !isTextNode(opening) ||
    !isTextNode(closing) ||
    opening.text.length - open.offset < w
  ) {
    return false;
  }
  if (hasVetoedInlineMark(opening) || hasVetoedInlineMark(closing)) {
    return false;
  }
  const slice = parent.children.slice(first, last + 1);
  if (
    slice.some(
      (n) => !isTextNode(n) || (marks.script && hasVetoedInlineMark(n))
    )
  ) {
    return false;
  }
  const finish = (tx: Transaction, caret: T.Point) => {
    selectCaret(tx, caret);
    tx.setStoredMarks({});
  };
  const pre = pt.path.slice(0, -1);
  const auth = e.getPort(AuthoredPolicyPort);
  if (auth?.getView().intent === 'propose') {
    const isDel = (l: T.TextNode) =>
      auth.reviewOf?.(l)?.marks?.some((mk) => mk.kind === 'delete');
    const end = ctx.pointAt((m.index ?? 0) + full.length - w);
    const stop = end.path.at(-1) ?? 0;
    const hidden = slice.reduce(
      (s, l) => s + (isTextNode(l) && isDel(l) ? l.text.length : 0),
      0
    );
    const length = inner.length - hidden;
    if (length <= 0) return false;
    e.tx((tx) => {
      for (let i = last; i >= stop; i -= 1) {
        const l = parent.children[i];
        if (!isTextNode(l)) continue;
        const from = i === stop ? end.offset : 0;
        const len = (i === last ? pt.offset : l.text.length) - from;
        if (len > 0) tx.deleteText([...pre, i], from, len, r);
      }
      tx.deleteText(open.path, open.offset, w, r);
      const blk = nodesGet(tx, pre, r)?.[0];
      if (!isElementNode(blk)) return;
      let rem = length;
      let shift = 0;
      let caret = pt;
      for (let i = first; i < blk.children.length && rem > 0; i += 1) {
        const l = blk.children[i];
        if (!isTextNode(l)) break;
        if (isDel(l)) continue;
        const off = i === first ? open.offset : 0;
        const cnt = Math.min(rem, l.text.length - off);
        if (cnt <= 0) continue;
        if (off) {
          tx.splitLeaf([...pre, i], off, r);
          shift += 1;
        }
        const path = [...pre, i + shift];
        if (off + cnt < l.text.length) tx.splitLeaf(path, cnt, r);
        tx.setLeafMarks(path, marks, r);
        caret = { ...pt, offset: cnt, path };
        rem -= cnt;
      }
      finish(tx, caret);
    });
    return true;
  }
  if (pt.offset < w) return false;
  e.tx((tx) => {
    tx.deleteText(pt.path, pt.offset - w, w, r);
    tx.deleteText(open.path, open.offset, w, r);
    if (pt.offset < closing.text.length) {
      tx.splitLeaf(pt.path, pt.offset - w, r);
    }
    if (open.offset) tx.splitLeaf(open.path, open.offset, r);
    const shift = open.offset ? 1 : 0;
    for (let i = first; i <= last; i += 1) {
      tx.setLeafMarks([...pre, i + shift], marks, r);
    }
    finish(tx, { ...pt, offset: pt.offset - w, path: [...pre, last + shift] });
  });
  return true;
}
export function makeInlineMarkRule(
  match: RegExp,
  marks: Readonly<Record<string, unknown>>,
  opts?: { readonly noIntrawordOpener?: boolean }
): BaseInputRule {
  const mks = Object.keys(marks);
  return {
    inline: true,
    match,
    run: (e, m, pt, ctx) => {
      const [full, inner] = m;
      const parent = ctx?.getBlockEntry()?.[0];
      if (!full || inner === undefined || isInsideCodeBlock(e, pt)) {
        return false;
      }
      if (full.startsWith('*') && m.input?.[(m.index ?? 0) - 1] === '*') {
        return false;
      }
      if (parent && !marks.code && insideCodeOpener(e, parent, pt, ctx)) {
        return false;
      }
      if (
        mks.length > 1 &&
        mks.some((k) => !e.state.plugins.pluginKeys.has(k))
      ) {
        return false;
      }
      const start = pt.offset - full.length;
      if (start < 0) {
        return Boolean(
          ctx && parent && applyCrossLeafMark(e, parent, m, pt, ctx, marks)
        );
      }
      const leaf =
        parent?.children[pt.path.at(-1) ?? 0] ?? nodeGet(e, pt.path, pt.root);
      if (
        !isTextNode(leaf) ||
        hasVetoedInlineMark(leaf) ||
        start + full.length > leaf.text.length
      ) {
        return false;
      }
      if (
        opts?.noIntrawordOpener &&
        start > 0 &&
        INTRAWORD_RE.test(leaf.text[start - 1] ?? '')
      ) {
        return false;
      }
      const [pPath, idx] = parentAndIndex(pt.path);
      const afterLen = leaf.text.length - full.length + inner.length;
      const r = pt.root;
      return (
        e.tx((tx) => {
          repRange(tx, pt.path, start, full.length, inner, r);
          if (start + inner.length < afterLen) {
            tx.splitLeaf(pt.path, start + inner.length, r);
          }
          if (start > 0) tx.splitLeaf(pt.path, start, r);
          const mp: T.Path = [...pPath, idx + (start > 0 ? 1 : 0)];
          tx.setLeafMarks(mp, marks, r);
          selectCaret(tx, { offset: inner.length, path: mp, ...optRoot(r) });
          const kept = Object.entries(leaf).filter(
            ([k, v]) =>
              k !== 'text' &&
              v !== undefined &&
              v !== false &&
              !Object.hasOwn(marks, k)
          );
          tx.setStoredMarks(Object.fromEntries(kept));
        }) !== null
      );
    },
  };
}
