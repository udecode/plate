import {
  type Editor,
  type Point,
  isTextNode,
  isElementNode,
  type Range,
  type TextNode,
  type ElementNode,
  type Path,
  AuthoredPolicyPort,
} from '../core';
import { hasInputRuleVeto } from '../core/input-rules';
import type {
  BaseInputRule,
  InsertDataInputRuleReadContext,
} from './editor-types';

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
      ctx: {
        readonly editor: Editor;
        readonly tx: import('../core').Transaction;
      },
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
  const raw =
    typeof ruleOrName === 'string'
      ? { ...maybeRule, name: ruleOrName }
      : maybeRule !== undefined
        ? { ...maybeRule, plugin: ruleOrName }
        : { ...ruleOrName };
  if (
    !raw.target &&
    typeof raw.run !== 'function' &&
    typeof raw.resolve === 'function' &&
    typeof raw.apply === 'function'
  ) {
    const on = typeof raw.on === 'string' ? raw.on : 'insert';
    const { match: rawMatch, trigger } = raw;
    let match: RegExp;
    if (rawMatch instanceof RegExp) {
      match = rawMatch;
    } else if (trigger instanceof RegExp) {
      match = trigger;
    } else if (typeof trigger === 'string' && trigger.length > 0) {
      match = new RegExp(`${escapeRegExpLiteral(trigger)}$`);
    } else if (Array.isArray(trigger)) {
      const triggers = trigger.filter(
        (t: unknown): t is string => typeof t === 'string' && t.length > 0
      );
      match =
        triggers.length > 0
          ? new RegExp(`(?:${triggers.map(escapeRegExpLiteral).join('|')})$`)
          : /[\s\S]/;
    } else {
      match = /[\s\S]/;
    }
    const resolveFn = raw.resolve as (ctx: any) => TMatch | undefined;
    const applyFn = raw.apply as (
      ctx: {
        readonly editor: Editor;
        readonly tx: import('../core').Transaction;
      },
      matched: TMatch
    ) => unknown;
    return Object.freeze({
      ...raw,
      match,
      on,
      run: (editor: Editor, _match: RegExpMatchArray, point: Point) => {
        if (isInsideCodeBlock(editor, point)) return false;
        const leaf = editor.read.node(point.path, point.root);
        if (!leaf || !isTextNode(leaf) || hasVetoedInlineMark(leaf)) {
          return false;
        }
        const textBefore = leaf.text.slice(0, point.offset);
        const charAfter = leaf.text.slice(point.offset, point.offset + 1);
        const context = {
          editor,
          getBlockStartRange: () => ({
            anchor: { offset: 0, path: point.path },
            focus: point,
          }),
          getBlockStartText: () => textBefore,
          getCharAfter: () => charAfter,
          isCollapsed: true,
          point,
          selection: {
            anchor: point,
            focus: point,
            kind: 'text' as const,
          },
          text: textBefore,
        };
        const resolved = resolveFn(context);
        if (resolved === undefined || resolved === null || resolved === false) {
          return false;
        }
        editor.tx((tx) => {
          applyFn({ editor, tx }, resolved);
        });
        return true;
      },
    });
  }
  return Object.freeze(raw);
}

const escapeRegExpLiteral = (s: string): string =>
  s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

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
    matchOrOptions.patterns.length > 0
  ) {
    const triggerMap = new Map<string, string | readonly [string, string]>();
    for (const entry of matchOrOptions.patterns) {
      const triggers = Array.isArray(entry.match) ? entry.match : [entry.match];
      for (const trigger of triggers) {
        if (typeof trigger === 'string' && trigger.length > 0) {
          triggerMap.set(trigger + (entry.trigger ?? ''), entry.format);
        }
      }
    }
    const sortedTriggers = [...triggerMap.keys()].sort(
      (a, b) => b.length - a.length
    );
    const match =
      sortedTriggers.length > 0
        ? new RegExp(
            `(?:${sortedTriggers.map(escapeRegExpLiteral).join('|')})$`
          )
        : /$^/;
    return {
      match,
      target: 'insertText',
      resolve: ({ editor, getBlockStartText, isCollapsed, point, text }) => {
        // Suggestions split off the trigger character before a post-insert match can see it.
        if (
          !isCollapsed ||
          !editor.kit.pluginsByKey.has('authored') ||
          isInsideCodeBlock(editor, point)
        ) {
          return undefined;
        }
        const found = (getBlockStartText() + text).match(match)?.[0];
        if (!found || found.length <= text.length) return undefined;
        const replacement = triggerMap.get(found);
        const offset = point.offset - found.length + text.length;
        if (typeof replacement !== 'string' || offset < 0) return undefined;
        return {
          range: { anchor: { ...point, offset }, focus: point },
          replacement,
        };
      },
      apply: ({ tx, next }, { range, replacement }) => {
        tx.selection.set(range);
        next(replacement);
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
        if (typeof fmt === 'string') {
          replacement = fmt;
        } else {
          const beforeText = m.input ?? '';
          const prevChar = start > 0 ? beforeText[start - 1] : '';
          const isOpening =
            start === 0 || /[\s([{\u2014\u2013-]/.test(prevChar);
          replacement = isOpening ? fmt[0] : fmt[1];
          if (!isOpening) {
            const parent = editor.read.node(
              point.path.slice(0, -1),
              point.root
            );
            if (parent && isElementNode(parent)) {
              for (let i = point.path.at(-1) ?? 0; i >= 0; i--) {
                const leaf = parent.children[i];
                if (!isTextNode(leaf)) break;
                const prefix =
                  i === point.path.at(-1)
                    ? leaf.text.slice(0, start)
                    : leaf.text;
                if (prefix.includes(fmt[0])) break;
                const offset = prefix.lastIndexOf(matched);
                if (offset === -1) continue;
                if (hasVetoedInlineMark(leaf)) return false;
                opener = { offset, path: [...point.path.slice(0, -1), i] };
                break;
              }
            }
          }
        }
        const nextOffset = start + replacement.length;
        editor.tx((tx) => {
          tx.deleteText(point.path, start, len, point.root);
          tx.insertText(point.path, start, replacement, point.root);
          if (opener) {
            tx.deleteText(opener.path, opener.offset, len, point.root);
            tx.insertText(opener.path, opener.offset, fmt[0], point.root);
          }
          tx.setSelection({
            anchor: { offset: nextOffset, path: point.path },
            focus: { offset: nextOffset, path: point.path },
            kind: 'text',
          });
        });
        return true;
      },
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
      const nextOffset = start + replacement.length;
      editor.tx((tx) => {
        tx.deleteText(point.path, start, len);
        tx.insertText(point.path, start, replacement);
        tx.setSelection({
          anchor: { offset: nextOffset, path: point.path },
          focus: { offset: nextOffset, path: point.path },
          kind: 'text',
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
  const isCtx = typeof textOrContext !== 'string';
  const text = isCtx
    ? (textOrContext.getBlockStartText?.() ?? textOrContext.text)
    : textOrContext;
  if (typeof text !== 'string' || text.length === 0) return null;
  const opts =
    typeof delimiterOrOptions === 'string' ? null : delimiterOrOptions;
  const open =
    typeof delimiterOrOptions === 'string'
      ? delimiterOrOptions
      : typeof opts?.open === 'string'
        ? opts.open
        : typeof opts?.delimiter === 'string'
          ? opts.delimiter
          : typeof opts?.trigger === 'string'
            ? opts.trigger
            : ':';
  const close =
    typeof delimiterOrOptions === 'string'
      ? delimiterOrOptions
      : typeof opts?.close === 'string'
        ? opts.close
        : open;
  const requireClosingDelimiter = opts?.requireClosingDelimiter !== false;
  const rejectRepeatedOpen = opts?.rejectRepeatedOpen !== false;
  const trim = opts?.trim ?? 'reject';
  const boundaryRe =
    opts?.boundaryRe instanceof RegExp ? opts.boundaryRe : undefined;
  const followRe = opts?.followRe instanceof RegExp ? opts.followRe : undefined;

  let beforeClose: string;
  const endOffset = text.length;
  if (requireClosingDelimiter) {
    if (text.length < close.length || !text.endsWith(close)) return null;
    beforeClose = text.slice(0, -close.length);
  } else {
    beforeClose = text;
  }
  const startIdx = beforeClose.lastIndexOf(open);
  if (startIdx === -1) return null;
  const prefix = beforeClose.slice(0, startIdx);
  const content = beforeClose.slice(startIdx + open.length);
  if (!content) return null;
  if (trim === 'reject' && content.trim() !== content) return null;
  if (rejectRepeatedOpen && open === close && prefix.endsWith(open)) {
    return null;
  }
  const previousChar = prefix.at(-1);
  if (previousChar && boundaryRe && !boundaryRe.test(previousChar)) {
    return null;
  }
  const getCharAfter = isCtx
    ? (textOrContext as { readonly getCharAfter?: () => string | undefined })
        .getCharAfter
    : undefined;
  const nextChar =
    typeof getCharAfter === 'function' ? getCharAfter() : undefined;
  if (nextChar && followRe && !followRe.test(nextChar)) {
    return null;
  }
  const path = isCtx ? textOrContext.point.path : [0, 0];
  const anchor = isCtx
    ? textOrContext.pointAt(startIdx)
    : { offset: startIdx, path };
  const focus = isCtx ? textOrContext.point : { offset: endOffset, path };
  if (isCtx) {
    const block = textOrContext.getBlockEntry?.()?.[0];
    if (block) {
      const first = anchor.path.at(-1) ?? 0;
      const last = focus.path.at(-1) ?? 0;
      for (let i = first; i <= last; i += 1) {
        const leaf = block.children[i];
        if (!leaf || !isTextNode(leaf)) return null;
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
    deleteRange: {
      anchor,
      focus,
    },
    end: endOffset,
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
  if (typeof pattern === 'string' || pattern instanceof RegExp) {
    return Object.freeze({ kind: 'block-start' as const, pattern });
  }
  const text = pattern.getBlockStartText();
  if (
    options?.match instanceof RegExp
      ? options.match.test(text)
      : options?.match === text
  ) {
    return { range: pattern.getBlockStartRange() };
  }
  return undefined;
}

/** Extension point allowing plugins to veto input rule execution. */
export const inputRuleVeto =
  /*#__PURE__*/
  Object.assign(
    (reason?: string): Readonly<{ kind: 'veto'; reason?: string }> =>
      Object.freeze({
        kind: 'veto' as const,
        ...(reason ? { reason } : {}),
      }),
    {
      id: 'input-rules.veto',
      of: <T = any>(handler: T) =>
        Object.freeze({ point: inputRuleVeto, value: handler }),
    }
  );

/** Creates a descriptor for an inline mark input rule. */
export function createMarkInputRule(spec: {
  mark?: string | { readonly key: string };
  trim?: 'allow' | 'reject';
  marks?: readonly string[];
  start?: string;
  end?: string;
  trigger?: string;
  pattern?: RegExp;
  priority?: number;
}): BaseInputRule {
  const marker = spec.start ?? '';
  const trigger = spec.trigger ?? marker.at(-1) ?? '';
  const end = spec.end ?? marker.slice(0, -trigger.length);
  const mark = typeof spec.mark === 'string' ? spec.mark : spec.mark?.key;
  const markNames = spec.marks ?? (mark ? [mark] : []);
  if (spec.pattern) {
    return makeInlineMarkRule(
      spec.pattern,
      Object.fromEntries(markNames.map((key) => [key, true]))
    );
  }
  return defineInputRule({
    ...spec,
    target: 'insertText',
    trigger,
    resolve: (ctx) => {
      const names = markNames.length
        ? markNames
        : spec.marks
          ? []
          : [ctx.plugin.name];
      if (
        !names.length ||
        names.some((name) => !ctx.editor.kit.pluginsByKey.has(name))
      ) {
        return undefined;
      }
      const text = ctx.getBlockStartText();
      if (!text.endsWith(end)) return undefined;
      const block = ctx.getBlockEntry()?.[0];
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
      if (start === -1) return undefined;
      const inner = text.slice(start + marker.length, text.length - end.length);
      if (!inner.trim()) return undefined;
      return {
        names,
        inner,
        range: { anchor: ctx.pointAt(start), focus: ctx.point },
      };
    },
    apply: ({ tx }, match) => {
      tx.text.delete({ at: match.range });
      for (const name of match.names) tx.marks.add(name, true);
      tx.text.insert(match.inner);
      for (const name of match.names) tx.marks.remove(name);
    },
  });
}

/** Creates a descriptor for a fenced block input rule. */
export function createBlockFenceInputRule(spec: {
  readonly pattern?: RegExp;
  readonly type?: string;
  readonly apply?: BaseInputRule['apply'];
  readonly block?: { readonly key: string };
  readonly on?: string;
  readonly fence?: string;
}): BaseInputRule {
  if (!spec.fence) return { kind: 'block-fence', ...spec };
  const { fence } = spec;
  return defineInputRule({
    ...spec,
    target: 'insertText',
    trigger: fence.at(-1),
    resolve: (ctx) =>
      ctx.getBlockEntry()?.[0].type === spec.block?.key &&
      ctx.getBlockStartText() + ctx.text === fence
        ? true
        : undefined,
  });
}

export function isInsideCodeBlock(editor: Editor, point: Point): boolean {
  for (let len = point.path.length - 1; len >= 1; len -= 1) {
    const ancestor = editor.read.node(point.path.slice(0, len), point.root);
    if (
      ancestor &&
      isElementNode(ancestor) &&
      (ancestor.type === 'codeBlock' || ancestor.type === 'code_block')
    ) {
      return true;
    }
  }
  return false;
}

export function isInsideLink(editor: Editor, point: Point): boolean {
  for (let len = point.path.length - 1; len >= 1; len -= 1) {
    const ancestor = editor.read.node(point.path.slice(0, len), point.root);
    if (
      ancestor &&
      isElementNode(ancestor) &&
      (ancestor.type === 'link' || ancestor.type === 'a')
    ) {
      return true;
    }
  }
  return false;
}

const INTRAWORD_CHAR_RE = /[\p{L}\p{N}_]/u;

export function hasVetoedInlineMark(leaf: TextNode): boolean {
  return leaf.code === true || leaf.kbd === true;
}

function insideCodeOpener(
  editor: Editor,
  block: ElementNode,
  point: Point,
  context?: ReturnType<typeof import('../core/input-rules').inputContext>
) {
  const end = point.path.at(-1) ?? 0;
  let open = false;
  const text = block.children
    .slice(0, end + 1)
    .map((leaf, i) => {
      if (!isTextNode(leaf) || leaf.code) return ' ';
      const prev = block.children[i - 1];
      const boundary =
        i > 0 &&
        leaf.text.startsWith('`') &&
        (!isTextNode(prev) || !prev.text.endsWith('`'))
          ? ' '
          : '';
      return (
        boundary + (i === end ? leaf.text.slice(0, point.offset) : leaf.text)
      );
    })
    .join('');
  for (const match of text.matchAll(/`+/g)) {
    if (open) open = false;
    else if (!match.index || /\s/.test(text[match.index - 1])) open = true;
  }
  return (
    open &&
    editor.kit.inputRules.some(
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
    match,
    inline: true,
    run: (editor, m, point, ctx) => {
      if (isInsideCodeBlock(editor, point)) return false;
      const full = m[0];
      const inner = m[1];
      if (!full || inner === undefined) return false;
      if (full.startsWith('*') && m.input?.[(m.index ?? 0) - 1] === '*') {
        return false;
      }
      const start = point.offset - full.length;
      const parent = ctx?.getBlockEntry()?.[0];
      if (
        parent &&
        !marks.code &&
        insideCodeOpener(editor, parent, point, ctx)
      ) {
        return false;
      }
      if (
        Object.keys(marks).length > 1 &&
        Object.keys(marks).some((key) => !editor.kit.pluginsByKey.has(key))
      ) {
        return false;
      }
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
        const prefix = point.path.slice(0, -1);
        const authored = editor.getPort(AuthoredPolicyPort);
        if (authored?.getMode() === 'suggesting') {
          const deleted = (leaf: TextNode) =>
            authored
              .reviewOf?.(leaf)
              ?.marks?.some((mark) => mark.kind === 'delete');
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
            // A proposed closing delimiter can span the original text and the newly inserted leaf.
            for (let i = last; i >= stop; i--) {
              const leaf = parent.children[i];
              if (!isTextNode(leaf)) continue;
              const from = i === stop ? end.offset : 0;
              const to = i === last ? point.offset : leaf.text.length;
              if (to > from) {
                tx.deleteText([...prefix, i], from, to - from, point.root);
              }
            }
            tx.deleteText(open.path, open.offset, width, point.root);
            const block = tx.nodes.get(prefix, point.root)?.[0];
            if (!block || !isElementNode(block)) return;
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
              const startOffset = i === first ? open.offset : 0;
              const count = Math.min(remaining, leaf.text.length - startOffset);
              if (count <= 0) continue;
              if (startOffset) {
                tx.splitLeaf([...prefix, i], startOffset, point.root);
                shift += 1;
              }
              const path = [...prefix, i + shift];
              if (startOffset + count < leaf.text.length) {
                tx.splitLeaf(path, count, point.root);
              }
              tx.setLeafMarks(path, marks, point.root);
              caret = { ...point, path, offset: count };
              remaining -= count;
            }
            tx.setSelection({
              kind: 'text',
              anchor: caret,
              focus: caret,
              root: point.root,
            });
            tx.setStoredMarks({});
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
          const caret = {
            ...point,
            path: [...prefix, last + shift],
            offset: point.offset - width,
          };
          tx.setSelection({
            kind: 'text',
            anchor: caret,
            focus: caret,
            root: point.root,
          });
          tx.setStoredMarks({});
        });
        return true;
      }
      if (start < 0) return false;
      const leaf =
        parent?.children[point.path.at(-1) ?? 0] ??
        editor.read.node(point.path, point.root);
      if (
        !leaf ||
        !isTextNode(leaf) ||
        hasVetoedInlineMark(leaf) ||
        start + full.length > leaf.text.length
      ) {
        return false;
      }
      if (
        opts?.noIntrawordOpener &&
        start > 0 &&
        INTRAWORD_CHAR_RE.test(leaf.text[start - 1] ?? '')
      ) {
        return false;
      }
      const parentPath = point.path.slice(0, -1);
      const leafIdx = point.path.at(-1) ?? 0;
      const afterLen = leaf.text.length - full.length + inner.length;
      const committed = editor.tx((tx) => {
        tx.deleteText(point.path, start, full.length, point.root);
        tx.insertText(point.path, start, inner, point.root);
        const endOffset = start + inner.length;
        if (endOffset < afterLen) {
          tx.splitLeaf(point.path, endOffset, point.root);
        }
        if (start > 0) {
          tx.splitLeaf(point.path, start, point.root);
        }
        const markedPath: Path = [...parentPath, leafIdx + (start > 0 ? 1 : 0)];
        tx.setLeafMarks(markedPath, marks, point.root);
        const nextPoint: Point = {
          offset: inner.length,
          path: markedPath,
          ...(point.root !== undefined ? { root: point.root } : {}),
        };
        tx.setSelection({
          anchor: nextPoint,
          focus: nextPoint,
          kind: 'text',
          ...(point.root !== undefined ? { root: point.root } : {}),
        });
        const nextStoredMarks: Record<string, unknown> = {};
        for (const [k, v] of Object.entries(leaf)) {
          if (
            k === 'text' ||
            v === undefined ||
            v === false ||
            Object.hasOwn(marks, k)
          ) {
            continue;
          }
          nextStoredMarks[k] = v;
        }
        tx.setStoredMarks(nextStoredMarks);
      });
      return committed !== null;
    },
  };
}
