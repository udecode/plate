import {
  blocksInsert,
  CodeBlockToggle,
  Delete,
  type Descendant,
  domElementSpecFacet,
  type Editor,
  type ElementNode,
  getPlainText,
  hasPlugin,
  inputRuleFacet,
  inputRuleVeto,
  InsertBreak,
  InsertData,
  isElementNode,
  isTextNode,
  keymap,
  nodeGet,
  nodeSchema,
  nodesAbove,
  nodesBlock,
  nodesGet,
  nodesInsert,
  nodesReplaceChildren,
  nodesSet,
  override,
  type Path,
  pathEquals,
  type PluginInputRule,
  type PluginShortcutBinding,
  pluginStoreFacet,
  type Point,
  pointsEnd,
  pointsStart,
  provide,
  readClipboardSlice,
  ReplaceSlice,
  selectionGet,
  selectionSet,
  slotFacet,
  textDeleteAt,
  textInsert,
  textInsertAt,
  type Transaction,
} from '../../core';
import { comparePoints } from '../../core/clone';
import { runCommandWithBase } from '../../core/command';
import { inputStages } from '../../core/input-stages';
import { defineBuiltinPlugin } from '../../core/plugin';
import type { BaseInputRule } from '../../core/public-types';
import { getTxDraft } from '../../core/tx-internal';
import type { FeatureStage } from '../../dom/input/features';
import { compileHtmlToNodes } from '../../html/html-parse';
import {
  blockRuns,
  type BlockUpsertOptions,
  canRetype,
  nextSiblingPath,
  resolveEditorFromTarget,
  runBlockUpdate,
  selectedBlocks,
  upsertBlockInTx,
} from './block-utils';
import {
  handleCodeBlockPointerDown,
  resolveCodeBlockLineClickPoint,
} from './code-block-input';

const isCodeBlockElement = (node: Descendant): node is ElementNode =>
  isElementNode(node) &&
  (node.type === 'codeBlock' ||
    node.type === 'code_block' ||
    node.type === 'code-block');

const findEnclosingCodeBlockForTextSelection = (
  editor: Editor,
  sel: {
    readonly anchor: Point;
    readonly focus: Point;
    readonly root?: string;
  }
): readonly [ElementNode, Path] | null => {
  const above = nodesAbove(editor, {
    at: sel.anchor.path,
    match: (node) => isCodeBlockElement(node),
    root: sel.root,
  });
  if (!above) return null;
  const [codeBlock, codeBlockPath] = above;
  if (
    sel.focus.path.length < codeBlockPath.length ||
    !codeBlockPath.every((v, i) => sel.focus.path[i] === v)
  ) {
    return null;
  }
  return [codeBlock, codeBlockPath];
};

const pointToCodeBlockOffset = (codeBlock: ElementNode, pt: Point): number => {
  const leafIdx = pt.path.at(-1) ?? 0;
  let offset = 0;
  for (let i = 0; i < leafIdx && i < codeBlock.children.length; i += 1) {
    const child = codeBlock.children[i];
    if (child) offset += getPlainText([child]).length;
  }
  return offset + pt.offset;
};

function indentCode(tx: Transaction, reverse = false) {
  const sel = tx.selection();
  if (sel?.kind !== 'text') return false;
  const { anchor, focus, root } = sel;
  const path = anchor.path.slice(0, -1);
  if (!pathEquals(path, focus.path.slice(0, -1))) return false;
  const block = nodesGet(tx, path, root)?.[0];
  if (!block || !isCodeBlockElement(block)) return false;
  const a = pointToCodeBlockOffset(block, anchor);
  const b = pointToCodeBlockOffset(block, focus);
  if (a === b && !reverse) {
    textInsert(tx, '  ', { root });
    return true;
  }
  const text = getPlainText(block.children);
  const start = Math.min(a, b);
  const end = Math.max(a, b);
  const edits: number[] = [];
  let line = start ? text.lastIndexOf('\n', start - 1) + 1 : 0;
  do {
    edits.push(line);
    line = text.indexOf('\n', line) + 1;
  } while (line > 0 && line < end);
  let changed = false;
  for (const offset of edits.reverse()) {
    let remaining = offset;
    for (const [i, leaf] of block.children.entries()) {
      if (!isTextNode(leaf)) continue;
      if (
        remaining > leaf.text.length ||
        (remaining === leaf.text.length && i < block.children.length - 1)
      ) {
        remaining -= leaf.text.length;
        continue;
      }
      const target = [...path, i];
      if (reverse) {
        const count = leaf.text
          .slice(remaining)
          .match(/^(?: {1,2}|\t)/)?.[0].length;
        if (!count) break;
        textDeleteAt(tx, { offset: remaining, path: target }, count, root);
      } else textInsertAt(tx, { offset: remaining, path: target }, '  ', root);
      changed = true;
      break;
    }
  }
  return changed;
}

function toggleCode(tx: Transaction) {
  const sel = tx.selection();
  if (!sel) return false;
  const { root } = sel;
  const blocks = selectedBlocks(tx).filter(
    ([block]) => !tx.schema.isVoid(block.type)
  );
  if (!blocks.length) return false;
  const reset = blocks.every(([block]) => isCodeBlockElement(block));
  const type = reset ? 'paragraph' : 'codeBlock';
  if (
    blocks.some(
      ([node, path]) =>
        !canRetype(
          tx,
          node.type === 'summary' ? path.slice(0, -1) : path,
          type,
          root
        )
    )
  ) {
    return false;
  }
  const runs = blockRuns(blocks);
  const selected: Path[] = [];
  for (const run of runs.reverse()) {
    const [, path] = run[0];
    const parent = path.slice(0, -1);
    const index = path.at(-1) ?? 0;
    const text = run.map(([node]) => getPlainText(node.children)).join('\n');
    const lines = reset ? text.split('\n') : [text];
    if (run.length === 1 && lines.length === 1) {
      nodesSet(
        tx,
        { lang: undefined, language: undefined, level: undefined, type },
        { at: path, root }
      );
    } else {
      nodesReplaceChildren(tx, [], {
        at: parent,
        count: run.length,
        index,
        root,
      });
      nodesInsert(
        tx,
        lines.map((line) => ({ children: [{ text: line }], type })),
        { at: [...parent, index], root }
      );
      const delta = lines.length - run.length;
      for (let j = 0; j < selected.length; j++) {
        const other = selected[j];
        if (pathEquals(parent, other.slice(0, -1))) {
          selected[j] = nextSiblingPath(other, delta);
        }
      }
      if (sel.kind === 'text') {
        const mapPoint = (point: Point) => {
          const at = run.findIndex(([, p]) =>
            pathEquals(p, point.path.slice(0, -1))
          );
          if (at === -1) return point;
          const offset =
            pointToCodeBlockOffset(run[at][0], point) +
            run
              .slice(0, at)
              .reduce(
                (n, [node]) => n + getPlainText(node.children).length + 1,
                0
              );
          const parts = reset
            ? text.slice(0, offset).split('\n')
            : [text.slice(0, offset)];
          return {
            ...point,
            offset: parts.at(-1)?.length ?? 0,
            path: [...parent, index + parts.length - 1, 0],
          };
        };
        tx.setSelection({
          ...sel,
          anchor: mapPoint(sel.anchor),
          focus: mapPoint(sel.focus),
        });
      }
    }
    selected.unshift(...lines.map((_, i) => [...parent, index + i]));
  }
  if (sel.kind === 'node') tx.setSelection({ ...sel, paths: selected });
  return true;
}

/** Inserts a fenced code block on `target`. */
export function codeBlockInsert(
  target: Editor | Transaction,
  props?: Readonly<Record<string, unknown>>,
  opts?: BlockUpsertOptions
): boolean {
  return runBlockUpdate(target, (tx) => {
    const sel = tx.selection();
    const last =
      sel?.kind === 'text' &&
      comparePoints(sel.anchor, sel.focus) !== 0 &&
      !opts?.at &&
      !opts?.before &&
      !opts?.after
        ? selectedBlocks(tx).at(-1)?.[1]
        : undefined;
    const block = nodesBlock(tx);
    return (
      blocksInsert(
        tx,
        { ...props, children: [{ text: '' }], type: 'codeBlock' },
        {
          replaceEmpty: block?.[0].type === 'paragraph' && !last && !opts?.at,
          select: true,
          ...(last ? { after: last } : {}),
          ...opts,
        }
      ) !== false
    );
  });
}

/** Selects the full text contents of the enclosing code block on `target`. */
export function codeBlockSelectAll(target: Editor | Transaction): boolean {
  return runBlockUpdate(target, (tx) => {
    const sel = tx.selection();
    if (sel?.kind !== 'text') return false;
    const found = nodesAbove(tx, {
      at: sel.anchor.path,
      root: sel.root,
      type: 'codeBlock',
    });
    if (!found) return false;
    const anchor = pointsStart(tx, found[1], sel.root);
    const focus = pointsEnd(tx, found[1], sel.root);
    if (
      !anchor ||
      !focus ||
      (!comparePoints(anchor, sel.anchor) && !comparePoints(focus, sel.focus))
    ) {
      return false;
    }
    tx.setSelection({ ...sel, anchor, focus });
    return true;
  });
}

/** Sets node properties (such as language) on the targeted or active code block on `target`. */
export function codeBlockSet(
  target: Editor | Transaction,
  patch: Readonly<Record<string, unknown>>,
  opts?: { readonly at?: Path; readonly root?: string }
): boolean {
  return runBlockUpdate(target, (tx) => {
    if (!patch || typeof patch !== 'object') return false;
    const sel = tx.selection();
    const root = opts?.root ?? sel?.root;
    let targetPath: Path | null =
      Array.isArray(opts?.at) && opts.at.length > 0 ? opts.at : null;
    if (!targetPath) {
      const probe =
        sel?.kind === 'text'
          ? sel.anchor.path
          : sel?.kind === 'node' && sel.paths.length > 0
            ? sel.paths[0]
            : null;
      if (probe) {
        for (let len = probe.length; len >= 1; len -= 1) {
          const candidate = probe.slice(0, len);
          const node = nodesGet(tx, candidate, root)?.[0];
          if (node && isCodeBlockElement(node)) {
            targetPath = candidate;
            break;
          }
        }
      }
    }
    if (!targetPath) return false;
    nodesSet(tx, patch, { at: targetPath, root });
    return true;
  });
}

/** Indents or outdents the selected lines inside a code block on `target`. */
export function codeBlockTab(
  target: Editor | Transaction,
  opts?: { readonly reverse?: boolean }
): boolean {
  return runBlockUpdate(target, (tx) => indentCode(tx, opts?.reverse));
}

/** Toggles selected blocks between code blocks and paragraphs on `target`. */
export function codeBlockToggle(target: Editor | Transaction): boolean {
  return runBlockUpdate(target, (tx) =>
    runCommandWithBase(
      tx,
      CodeBlockToggle,
      undefined,
      getTxDraft(tx)?.params.plugins?.commandOverrides,
      () => toggleCode(tx)
    )
  );
}

/** Outdents the selected lines inside a code block on `target`. */
export function codeBlockUntab(target: Editor | Transaction): boolean {
  return runBlockUpdate(target, (tx) => indentCode(tx, true));
}

/** Inserts or upserts a code block on `target`. */
export function codeBlockUpsert(
  target: Editor | Transaction,
  props?: Readonly<Record<string, unknown>>,
  opts?: BlockUpsertOptions
): boolean {
  return runBlockUpdate(target, (tx) => {
    const node: ElementNode = {
      ...props,
      children: Array.isArray(props?.children)
        ? (props.children as readonly Descendant[])
        : [{ text: '' }],
      type: 'codeBlock',
    };
    return upsertBlockInTx(tx, node, opts);
  });
}

function codeSliceText(nodes: readonly Descendant[]): string {
  return nodes
    .map((node) =>
      isTextNode(node)
        ? node.text
        : node.children.some(
              (child) =>
                isElementNode(child) &&
                ['paragraph', 'tableCell', 'tableRow'].includes(child.type)
            )
          ? codeSliceText(node.children)
          : getPlainText(node.children)
    )
    .join(nodes.some(isElementNode) ? '\n' : '');
}

function codeTarget(editor: Editor, at?: Point) {
  const selection = selectionGet(editor);
  const point =
    at ?? (selection?.kind === 'text' ? selection.anchor : undefined);
  if (!point) return undefined;
  const path = point.path.slice(0, -1);
  if (
    !at &&
    selection?.kind === 'text' &&
    !pathEquals(path, selection.focus.path.slice(0, -1))
  ) {
    return undefined;
  }
  const root = point.root ?? selection?.root;
  const node = nodeGet(editor, path, root);
  if (node && isElementNode(node)) return { node, path, root };
  return undefined;
}

/** Headless plugin providing code blocks with language metadata and codecs. */
export const CodeBlockPlugin =
  /*#__PURE__*/
  defineBuiltinPlugin<{
    readonly inputRules?: ReadonlyArray<PluginInputRule | BaseInputRule>;
    readonly shortcuts?: Readonly<Record<string, PluginShortcutBinding>>;
  }>({
    build: ({ options }) => [
      nodeSchema(
        {
          content: 'text*',
          marks: [],
          slice: { plainText: true, preserveContext: true },
          type: 'codeBlock',
        },
        'codeBlock'
      ),
      ...(options.inputRules ?? []).map((rule) =>
        provide(inputRuleFacet, {
          ...(rule as PluginInputRule),
          plugin: { key: 'codeBlock' },
        })
      ),
      provide(domElementSpecFacet, {
        renderer: (el) => {
          const lang =
            typeof el.language === 'string' && el.language
              ? el.language
              : typeof el.lang === 'string' && el.lang
                ? el.lang
                : undefined;
          return {
            ...(lang ? { attrs: { 'data-lang': lang } } : {}),
            tag: 'pre',
          };
        },
        type: 'codeBlock',
      }),
      provide(pluginStoreFacet, {
        initialState: () => ({ lowlight: null as unknown }),
        key: 'codeBlock',
      }),
      keymap('codeBlock', {
        selectAll: {
          handler: ({ editor }) => codeBlockSelectAll(editor),
          keys: 'mod+a',
        },
        tab: {
          handler: ({ editor }) => codeBlockTab(editor),
          keys: 'tab',
        },
        toggle: {
          handler: ({ editor }) => codeBlockToggle(editor),
          keys: undefined,
        },
        untab: {
          handler: ({ editor }) => {
            if (editor.state.readOnly) return false;
            const sel = selectionGet(editor);
            if (
              !sel ||
              sel.kind !== 'text' ||
              !findEnclosingCodeBlockForTextSelection(editor, sel)
            ) {
              return false;
            }
            codeBlockUntab(editor);
            return true;
          },
          keys: 'shift+tab',
        },
      }),
      ...(options.shortcuts ? [keymap('codeBlock', options.shortcuts)] : []),
      provide(slotFacet, {
        component: inputStages<FeatureStage>(
          {
            feature: 'handleCodeBlockPointerDown',
            intent: handleCodeBlockPointerDown,
          },
          {
            feature: 'resolveCodeBlockLineClickPoint',
            intent: resolveCodeBlockLineClickPoint,
          }
        ).inputStages,
        name: 'inputStages',
        pluginKey: 'codeBlock',
      }),
      inputRuleVeto.of({ element: 'codeBlock' }),
      override(InsertData, ({ input, next, tx }) => {
        const editor = resolveEditorFromTarget(tx);
        const target = codeTarget(editor);
        if (!target || !input?.getData) return next();
        const { node, path, root } = target;
        const plain = input.getData('text/plain');
        const vscode = input.getData('vscode-editor-data');
        let language: string | undefined;
        if (node.type !== 'codeBlock') {
          if (
            !plain ||
            !vscode ||
            node.type !== 'paragraph' ||
            getPlainText(node.children) ||
            !editor.state.schema.canInsert('root', 'codeBlock', root)
          ) {
            return next();
          }
          try {
            const data = JSON.parse(vscode);
            if (typeof data?.mode === 'string') language = data.mode;
          } catch {
            return next();
          }
          if (
            !language ||
            (language === 'markdown' && hasPlugin(editor, 'markdown'))
          ) {
            return next();
          }
        }
        const parsed = readClipboardSlice(editor, input);
        let text = plain;
        if (parsed.kind === 'slice') text = codeSliceText(parsed.slice.content);
        else if (parsed.kind === 'html' && (!plain || plain === parsed.html)) {
          text = codeSliceText(compileHtmlToNodes(parsed.html));
        }
        if (!text) return parsed.kind === 'slice' ? false : next();
        tx.tags.add('paste');
        if (language) {
          nodesSet(tx, { language, type: 'codeBlock' }, { at: path, root });
        }
        textInsert(tx, text.replaceAll(/\r\n?/g, '\n'));
        return true;
      }),
      override(ReplaceSlice, ({ input, next, tx }) => {
        const editor = resolveEditorFromTarget(tx);
        const rawAt = input?.at as Point | undefined;
        if (rawAt && !Array.isArray(rawAt.path)) return next();
        const target = codeTarget(editor, rawAt);
        const sliceObj = input?.slice as
          | { readonly content?: readonly Descendant[] }
          | undefined;
        if (!target || !isCodeBlockElement(target.node) || !sliceObj?.content) {
          return next();
        }
        const text = codeSliceText(sliceObj.content);
        if (!text) return false;
        const selection = tx.selection();
        if (rawAt) selectionSet(tx, rawAt);
        textInsert(tx, text);
        if ((input as { readonly select?: boolean }).select === false) {
          tx.setSelection(selection);
        }
        return true;
      }),
      override(Delete, ({ input, next, tx }) => {
        if (input?.at !== undefined || input?.direction === 'forward') {
          return next();
        }
        const block = nodesBlock(tx);
        if (
          !block ||
          !isCodeBlockElement(block[0]) ||
          getPlainText(block[0].children)
        ) {
          return next();
        }
        nodesSet(
          tx,
          { lang: undefined, language: undefined, type: 'paragraph' },
          { at: block[1], root: tx.selection()?.root }
        );
        return true;
      }),
      override(Delete, ({ input, next, tx }) => {
        if (input?.at !== undefined || input?.direction !== 'forward') {
          return next();
        }
        const sel = tx.selection();
        if (
          sel?.kind !== 'text' ||
          comparePoints(sel.anchor, sel.focus) !== 0
        ) {
          return next();
        }
        const block = nodesBlock(tx);
        const blockEnd = block ? pointsEnd(tx, block[1], sel.root) : null;
        if (!block || !blockEnd || comparePoints(blockEnd, sel.focus) !== 0) {
          return next();
        }
        const nextPath = nextSiblingPath(block[1]);
        const sibling = nodesGet(tx, nextPath, sel.root)?.[0];
        if (!sibling || !isCodeBlockElement(sibling)) return next();
        const first = sibling.children[0];
        if (!first || !isTextNode(first)) return next();
        const split = first.text.indexOf('\n');
        if (split === -1) return next();
        textDeleteAt(
          tx,
          { offset: 0, path: [...nextPath, 0] },
          split + 1,
          sel.root
        );
        textInsertAt(
          tx,
          { offset: sel.focus.offset, path: sel.focus.path },
          first.text.slice(0, split),
          sel.root
        );
        tx.setSelection(sel);
        return true;
      }),
      override(InsertBreak, ({ next, tx }) => {
        const cmdEditor = resolveEditorFromTarget(tx);
        const sel = tx.selection() ?? selectionGet(cmdEditor);
        if (!sel || sel.kind !== 'text') return next();
        const found = findEnclosingCodeBlockForTextSelection(cmdEditor, sel);
        if (!found) return next();
        const [codeBlock] = found;
        const code = getPlainText([codeBlock]);
        const cmp = comparePoints(sel.anchor, sel.focus);
        const start = cmp <= 0 ? sel.anchor : sel.focus;
        const end = cmp <= 0 ? sel.focus : sel.anchor;
        const startOffset = pointToCodeBlockOffset(codeBlock, start);
        const endOffset = pointToCodeBlockOffset(codeBlock, end);
        const lineStart =
          startOffset === 0 ? 0 : code.lastIndexOf('\n', startOffset - 1) + 1;
        const nextBreak = code.indexOf('\n', startOffset);
        const lineEnd = nextBreak === -1 ? code.length : nextBreak;
        const indentDepth = code.slice(lineStart, lineEnd).search(/\S|$/);
        const suffixIndent =
          endOffset < lineStart + indentDepth
            ? (code.slice(endOffset).match(/^[ \t]*/)?.[0].length ?? 0)
            : 0;
        const indent = code.slice(
          lineStart,
          lineStart + Math.max(0, indentDepth - suffixIndent)
        );
        textInsert(
          tx,
          `\n${indent}`,
          sel.root !== undefined ? { root: sel.root } : undefined
        );
        return true;
      }),
    ],
    key: 'codeBlock',
    options: { inputRules: undefined, shortcuts: undefined },
  });
