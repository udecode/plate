import type { Editor } from './editor-types';
import { facet, provide } from './facet';
import { contributionFacet, inputRuleFacet } from './facets';
import { dispatchInput, hasInputRuleVeto } from './input-rules';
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
import {
  type ElementNode,
  isElementNode,
  isTextNode,
  type Path,
  type Point,
  type TextNode,
} from './types';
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
  const { match: rawMatch, trigger } = raw;
  const triggers = Array.isArray(trigger)
    ? trigger.filter((t: unknown): t is string => isString(t) && t.length > 0)
    : [];
  const match =
    rawMatch instanceof RegExp
      ? rawMatch
      : trigger instanceof RegExp
        ? trigger
        : isString(trigger) && trigger
          ? new RegExp(`${escapeRegExpLiteral(trigger)}$`)
          : triggers.length
            ? new RegExp(`(?:${triggers.map(escapeRegExpLiteral).join('|')})$`)
            : /[\s\S]/;
  const resolveFn = raw.resolve as (ctx: any) => TMatch | undefined;
  const applyFn = raw.apply as (
    ctx: { readonly editor: Editor; readonly tx: Transaction },
    matched: TMatch
  ) => unknown;
  return Object.freeze({
    ...raw,
    match,
    on: isString(raw.on) ? raw.on : 'insert',
    run: (editor: Editor, _match: RegExpMatchArray, point: Point) => {
      if (isInsideCodeBlock(editor, point)) return false;
      const leaf = nodeGet(editor, point.path, point.root);
      if (!isTextNode(leaf) || hasVetoedInlineMark(leaf)) return false;
      const textBefore = leaf.text.slice(0, point.offset);
      const resolved = resolveFn({
        editor,
        getBlockStartRange: () => ({
          anchor: { offset: 0, path: point.path },
          focus: point,
        }),
        getBlockStartText: () => textBefore,
        getCharAfter: () => leaf.text.slice(point.offset, point.offset + 1),
        isCollapsed: true,
        point,
        selection: { anchor: point, focus: point, kind: 'text' as const },
        text: textBefore,
      });
      if (resolved === undefined || resolved === null || resolved === false) {
        return false;
      }
      editor.tx((tx) => applyFn({ editor, tx }, resolved));
      return true;
    },
  });
}

export function selectCaret(tx: Transaction, point: Point, root = point.root) {
  tx.setSelection({
    anchor: point,
    focus: point,
    kind: 'text',
    ...optRoot(root),
  });
}

export const escapeRegExpLiteral = (s: string): string =>
  s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

const replaceTextRange = (
  tx: Transaction,
  path: Path,
  start: number,
  len: number,
  replacement: string,
  root?: string
) => {
  tx.deleteText(path, start, len, root);
  tx.insertText(path, start, replacement, root);
};

/** Builds an input rule that replaces matched text sequences with formatted output. */
export function createTextSubstitutionInputRule(
  matchOrOptions:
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
  replacementArg?: string
): BaseInputRule {
  if (
    !(matchOrOptions instanceof RegExp) &&
    Array.isArray(matchOrOptions.patterns) &&
    matchOrOptions.patterns.length
  ) {
    const triggerMap = new Map<string, string | readonly [string, string]>();
    for (const entry of matchOrOptions.patterns) {
      for (const t of Array.isArray(entry.match)
        ? entry.match
        : [entry.match]) {
        if (isString(t) && t) {
          triggerMap.set(t + (entry.trigger ?? ''), entry.format);
        }
      }
    }
    const sorted = [...triggerMap.keys()].sort((a, b) => b.length - a.length);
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
        if (
          !isCollapsed ||
          !editor.state.plugins.pluginKeys.has('authored') ||
          isInsideCodeBlock(editor, point)
        ) {
          return undefined;
        }
        const found = (getBlockStartText() + text).match(match)?.[0];
        if (!found || found.length <= text.length) return undefined;
        const replacement = triggerMap.get(found);
        const offset = point.offset - found.length + text.length;
        return isString(replacement) && offset >= 0
          ? {
              range: { anchor: { ...point, offset }, focus: point },
              replacement,
            }
          : undefined;
      },
      run: (editor, m, point) => {
        if (isInsideCodeBlock(editor, point)) return false;
        const matched = m[0];
        const fmt = triggerMap.get(matched);
        if (fmt === undefined) return false;
        const len = matched.length;
        const start = Math.max(0, point.offset - len);
        let replacement: string;
        let opener: Point | undefined;
        if (isString(fmt)) {
          replacement = fmt;
        } else {
          const isOpen =
            start === 0 ||
            /[\s([{\u2014\u2013-]/.test((m.input ?? '')[start - 1] ?? '');
          replacement = fmt[isOpen ? 0 : 1];
          const parent = !isOpen
            ? nodeGet(editor, point.path.slice(0, -1), point.root)
            : null;
          if (isElementNode(parent)) {
            for (let i = point.path.at(-1) ?? 0; i >= 0; i--) {
              const leaf = parent.children[i];
              if (!isTextNode(leaf)) break;
              const prefix =
                i === point.path.at(-1) ? leaf.text.slice(0, start) : leaf.text;
              if (prefix.includes(fmt[0])) break;
              const offset = prefix.lastIndexOf(matched);
              if (offset === -1) continue;
              if (hasVetoedInlineMark(leaf)) return false;
              opener = { offset, path: [...point.path.slice(0, -1), i] };
              break;
            }
          }
        }
        editor.tx((tx) => {
          replaceTextRange(tx, point.path, start, len, replacement, point.root);
          if (opener) {
            replaceTextRange(
              tx,
              opener.path,
              opener.offset,
              len,
              fmt[0],
              point.root
            );
          }
          selectCaret(tx, {
            offset: start + replacement.length,
            path: point.path,
          });
        });
        return true;
      },
      target: 'insertText',
    };
  }
  const match =
    matchOrOptions instanceof RegExp
      ? matchOrOptions
      : (matchOrOptions.match ?? new RegExp(matchOrOptions.from ?? '$^'));
  const replacement =
    replacementArg ??
    (matchOrOptions instanceof RegExp
      ? ''
      : (matchOrOptions.replace ?? matchOrOptions.to ?? ''));
  return {
    match,
    run: (editor, m, point) => {
      if (isInsideCodeBlock(editor, point)) return false;
      const len = m[0].length;
      const start = Math.max(0, point.offset - len);
      editor.tx((tx) => {
        replaceTextRange(tx, point.path, start, len, replacement);
        selectCaret(tx, {
          offset: start + replacement.length,
          path: point.path,
        });
      });
      return true;
    },
  };
}

/** Matches an inline delimited span such as markdown emphasis at an insertion point. */
export function matchDelimitedInline(
  textOrContext: string | InsertDataInputRuleReadContext,
  delimiterOrOptions: string | Record<string, unknown>
): {
  readonly content: string;
  readonly deleteRange: Range;
  readonly end: number;
  readonly start: number;
  readonly [key: string]: unknown;
} | null {
  const isCtx = !isString(textOrContext);
  const text = isCtx
    ? (textOrContext.getBlockStartText?.() ?? textOrContext.text)
    : textOrContext;
  if (!isString(text) || !text) return null;
  const opts = isString(delimiterOrOptions) ? null : delimiterOrOptions;
  const open =
    asString(delimiterOrOptions) ??
    asString(opts?.open) ??
    asString(opts?.delimiter) ??
    asString(opts?.trigger) ??
    ':';
  const close = asString(opts?.close) ?? open;
  const requireClose = opts?.requireClosingDelimiter !== false;
  if (requireClose && !text.endsWith(close)) return null;
  const beforeClose = requireClose ? text.slice(0, -close.length) : text;
  const startIdx = beforeClose.lastIndexOf(open);
  if (startIdx === -1) return null;
  const prefix = beforeClose.slice(0, startIdx);
  const content = beforeClose.slice(startIdx + open.length);
  if (
    !content ||
    ((opts?.trim ?? 'reject') === 'reject' && content.trim() !== content) ||
    (opts?.rejectRepeatedOpen !== false &&
      open === close &&
      prefix.endsWith(open))
  ) {
    return null;
  }
  const prevChar = prefix.at(-1);
  if (
    prevChar &&
    opts?.boundaryRe instanceof RegExp &&
    !opts.boundaryRe.test(prevChar)
  ) {
    return null;
  }
  const nextChar =
    isCtx && isFunction(textOrContext.getCharAfter)
      ? textOrContext.getCharAfter()
      : undefined;
  if (
    nextChar &&
    opts?.followRe instanceof RegExp &&
    !opts.followRe.test(nextChar)
  ) {
    return null;
  }
  const path = isCtx ? textOrContext.point.path : [0, 0];
  const anchor = isCtx
    ? textOrContext.pointAt(startIdx)
    : { offset: startIdx, path };
  const focus = isCtx ? textOrContext.point : { offset: text.length, path };
  if (isCtx) {
    const block = textOrContext.getBlockEntry?.()?.[0];
    if (block) {
      const first = anchor.path.at(-1) ?? 0;
      const last = focus.path.at(-1) ?? 0;
      for (let i = first; i <= last; i += 1) {
        const leaf = block.children[i];
        if (!isTextNode(leaf)) return null;
        const from = i === first ? anchor.offset : 0;
        const to = i === last ? focus.offset : leaf.text.length;
        if (to > from && hasInputRuleVeto(textOrContext.editor, leaf)) {
          return null;
        }
      }
    }
  }
  return {
    content,
    deleteRange: { anchor, focus },
    end: text.length,
    start: startIdx,
  };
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
  return (
    options?.match instanceof RegExp
      ? options.match.test(text)
      : options?.match === text
  )
    ? { range: pattern.getBlockStartRange() }
    : undefined;
}

/** Plugin point allowing plugins to veto input rule execution. */
export const inputRuleVeto =
  /*#__PURE__*/
  Object.assign(
    (reason?: string): Readonly<{ kind: 'veto'; reason?: string }> =>
      Object.freeze({ kind: 'veto' as const, ...(reason ? { reason } : {}) }),
    {
      id: 'input-rules.veto',
      of: <T = any>(handler: T) =>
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
      Object.fromEntries(markNames.map((key) => [key, true]))
    );
  }
  return defineInputRule({
    ...spec,
    apply: ({ tx }, match) => {
      textDelete(tx, { at: match.range });
      for (const name of match.names) marksAdd(tx, name, true);
      textInsert(tx, match.inner);
      for (const name of match.names) marksRemove(tx, name);
    },
    resolve: (ctx) => {
      const names = markNames.length
        ? markNames
        : spec.marks
          ? []
          : [ctx.plugin.name];
      const text = ctx.getBlockStartText();
      const block = ctx.getBlockEntry()?.[0];
      if (
        !names.length ||
        names.some((name) => !ctx.editor.state.plugins.pluginKeys.has(name)) ||
        !text.endsWith(end) ||
        (block &&
          !names.includes('code') &&
          insideCodeOpener(ctx.editor, block, ctx.point))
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

function hasAncestorType(
  editor: Editor,
  point: Point,
  type: string,
  alias: string
) {
  for (let len = point.path.length - 1; len >= 1; len -= 1) {
    const anc = nodeGet(editor, point.path.slice(0, len), point.root);
    if (isElementNode(anc) && (anc.type === type || anc.type === alias)) {
      return true;
    }
  }
  return false;
}

export const isInsideCodeBlock = (editor: Editor, point: Point) =>
  hasAncestorType(editor, point, 'codeBlock', 'code_block');
export const isInsideLink = (editor: Editor, point: Point) =>
  hasAncestorType(editor, point, 'link', 'a');

const INTRAWORD_CHAR_RE = /[\p{L}\p{N}_]/u;

export const hasVetoedInlineMark = (leaf: TextNode): boolean =>
  leaf.code === true || leaf.kbd === true;

function insideCodeOpener(
  editor: Editor,
  block: ElementNode,
  point: Point,
  context?: ReturnType<typeof import('./input-rules').inputContext>
) {
  const end = point.path.at(-1) ?? 0;
  let open = false;
  const text = block.children
    .slice(0, end + 1)
    .map((leaf, i) => {
      if (!isTextNode(leaf) || leaf.code) return ' ';
      const prev = block.children[i - 1];
      const pad =
        i > 0 &&
        leaf.text.startsWith('`') &&
        (!isTextNode(prev) || !prev.text.endsWith('`'))
          ? ' '
          : '';
      return pad + (i === end ? leaf.text.slice(0, point.offset) : leaf.text);
    })
    .join('');
  for (const match of text.matchAll(/`+/g)) {
    if (open) open = false;
    else if (!match.index || /\s/.test(text[match.index - 1])) open = true;
  }
  return (
    open &&
    facet(editor, inputRuleFacet).some(
      (rule) =>
        rule.plugin?.key === 'code' &&
        (!rule.enabled || (context && rule.enabled(context)))
    )
  );
}

export function makeInlineMarkRule(
  match: RegExp,
  marks: Readonly<Record<string, unknown>>,
  opts?: { readonly noIntrawordOpener?: boolean }
): BaseInputRule {
  return {
    inline: true,
    match,
    run: (editor, m, point, ctx) => {
      const [full, inner] = m;
      const parent = ctx?.getBlockEntry()?.[0];
      if (
        !full ||
        inner === undefined ||
        isInsideCodeBlock(editor, point) ||
        (full.startsWith('*') && m.input?.[(m.index ?? 0) - 1] === '*') ||
        (parent &&
          !marks.code &&
          insideCodeOpener(editor, parent, point, ctx)) ||
        (Object.keys(marks).length > 1 &&
          Object.keys(marks).some(
            (k) => !editor.state.plugins.pluginKeys.has(k)
          ))
      ) {
        return false;
      }
      const start = point.offset - full.length;
      if (start < 0 && ctx && parent) {
        const open = ctx.pointAt(m.index ?? 0);
        const first = open.path.at(-1) ?? 0;
        const last = point.path.at(-1) ?? 0;
        const opening = parent.children[first];
        const closing = parent.children[last];
        const width = (full.length - inner.length) / 2;
        if (
          !isTextNode(opening) ||
          !isTextNode(closing) ||
          hasVetoedInlineMark(opening) ||
          hasVetoedInlineMark(closing) ||
          parent.children
            .slice(first, last + 1)
            .some(
              (n) => !isTextNode(n) || (marks.script && hasVetoedInlineMark(n))
            ) ||
          opening.text.length - open.offset < width
        ) {
          return false;
        }
        const dropLeaf = (
          tx: Transaction,
          path: Path,
          from: number,
          len: number,
          root?: string
        ) => {
          if (len > 0) tx.deleteText(path, from, len, root);
        };
        const finishMark = (tx: Transaction, caret: Point) => {
          selectCaret(tx, caret);
          tx.setStoredMarks({});
        };
        const prefix = point.path.slice(0, -1);
        const authored = editor.getPort(AuthoredPolicyPort);
        if (authored?.getMode() === 'suggesting') {
          const deleted = (leaf: TextNode) =>
            authored
              .reviewOf?.(leaf)
              ?.marks?.some((mk) => mk.kind === 'delete');
          const end = ctx.pointAt((m.index ?? 0) + full.length - width);
          const stop = end.path.at(-1) ?? 0;
          const hidden = parent.children
            .slice(first, last + 1)
            .reduce(
              (sum, leaf) =>
                sum +
                (isTextNode(leaf) && deleted(leaf) ? leaf.text.length : 0),
              0
            );
          const length = inner.length - hidden;
          if (length <= 0) return false;
          editor.tx((tx) => {
            for (let i = last; i >= stop; i--) {
              const leaf = parent.children[i];
              if (!isTextNode(leaf)) continue;
              const from = i === stop ? end.offset : 0;
              const to = i === last ? point.offset : leaf.text.length;
              dropLeaf(tx, [...prefix, i], from, to - from, point.root);
            }
            tx.deleteText(open.path, open.offset, width, point.root);
            const block = nodesGet(tx, prefix, point.root)?.[0];
            if (!isElementNode(block)) return;
            let remaining = length;
            let shift = 0;
            let caret = point;
            for (
              let i = first;
              i < block.children.length && remaining > 0;
              i++
            ) {
              const leaf = block.children[i];
              if (!isTextNode(leaf)) break;
              if (deleted(leaf)) continue;
              const startOff = i === first ? open.offset : 0;
              const count = Math.min(remaining, leaf.text.length - startOff);
              if (count <= 0) continue;
              if (startOff) {
                tx.splitLeaf([...prefix, i], startOff, point.root);
                shift += 1;
              }
              const path = [...prefix, i + shift];
              if (startOff + count < leaf.text.length) {
                tx.splitLeaf(path, count, point.root);
              }
              tx.setLeafMarks(path, marks, point.root);
              caret = { ...point, offset: count, path };
              remaining -= count;
            }
            finishMark(tx, caret);
          });
          return true;
        }
        if (point.offset < width) return false;
        editor.tx((tx) => {
          tx.deleteText(point.path, point.offset - width, width, point.root);
          tx.deleteText(open.path, open.offset, width, point.root);
          if (point.offset < closing.text.length) {
            tx.splitLeaf(point.path, point.offset - width, point.root);
          }
          if (open.offset) tx.splitLeaf(open.path, open.offset, point.root);
          const shift = open.offset ? 1 : 0;
          for (let i = first; i <= last; i++) {
            tx.setLeafMarks([...prefix, i + shift], marks, point.root);
          }
          finishMark(tx, {
            ...point,
            offset: point.offset - width,
            path: [...prefix, last + shift],
          });
        });
        return true;
      }
      if (start < 0) return false;
      const leaf =
        parent?.children[point.path.at(-1) ?? 0] ??
        nodeGet(editor, point.path, point.root);
      if (
        !isTextNode(leaf) ||
        hasVetoedInlineMark(leaf) ||
        start + full.length > leaf.text.length ||
        (opts?.noIntrawordOpener &&
          start > 0 &&
          INTRAWORD_CHAR_RE.test(leaf.text[start - 1] ?? ''))
      ) {
        return false;
      }
      const [parentPath, leafIdx] = parentAndIndex(point.path);
      const afterLen = leaf.text.length - full.length + inner.length;
      return (
        editor.tx((tx) => {
          replaceTextRange(
            tx,
            point.path,
            start,
            full.length,
            inner,
            point.root
          );
          if (start + inner.length < afterLen) {
            tx.splitLeaf(point.path, start + inner.length, point.root);
          }
          if (start > 0) tx.splitLeaf(point.path, start, point.root);
          const markedPath: Path = [
            ...parentPath,
            leafIdx + (start > 0 ? 1 : 0),
          ];
          tx.setLeafMarks(markedPath, marks, point.root);
          selectCaret(tx, {
            offset: inner.length,
            path: markedPath,
            ...optRoot(point.root),
          });
          const nextStored: Record<string, unknown> = {};
          for (const [k, v] of Object.entries(leaf)) {
            if (
              k !== 'text' &&
              v !== undefined &&
              v !== false &&
              !Object.hasOwn(marks, k)
            ) {
              nextStored[k] = v;
            }
          }
          tx.setStoredMarks(nextStored);
        }) !== null
      );
    },
  };
}
