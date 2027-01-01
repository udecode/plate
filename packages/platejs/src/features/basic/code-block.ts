import {
  blockOf,
  defineCommand,
  definePlugin,
  Delete,
  deleteRange,
  domElementSpecFacet,
  draw,
  type Editor,
  elementOf,
  type ElementNode,
  ends,
  findAbove,
  type InputRule,
  inputRuleVeto,
  InsertBreak,
  InsertSlice,
  insertText,
  type Json,
  keymap,
  type NodeJSON,
  type NodeKey,
  nodeSchema,
  override,
  pluginStoreFacet,
  point,
  provide,
  rangeOf,
  replace,
  select,
  setProps,
  type Shortcuts,
  sliceText,
  span,
  textOf,
  type Transaction,
} from '../../core';
import { configuredRules } from '../../core/input-rules';
import { blockStartingAtCaret } from '../../core/read';
import {
  type BlockUpsertOptions,
  runBlockUpdate,
  selectedBlocks,
  upsertBlockInTx,
} from './block-utils';

const isCodeBlockType = (type: string): boolean =>
  type === 'codeBlock' || type === 'code_block' || type === 'code-block';

/** The code block the selection starts in. */
const codeAround = (reader: Editor | Transaction) =>
  findAbove(reader, ({ type }) => isCodeBlockType(type));
const lineStartAt = (code: string, offset: number) =>
  offset && code.lastIndexOf('\n', offset - 1) + 1;

function indentCode(tx: Transaction, reverse = false): boolean {
  const range = rangeOf(tx.state.selection);
  const block = codeAround(tx);
  if (!range || !block) return false;
  const { from, to, root } = ends(range);
  if (to > block.end) return false;

  if (from === to && !reverse) {
    insertText(tx, '  ');
    return true;
  }

  const text = textOf(tx, block.key);
  const startOff = Math.max(0, from - block.start);
  const endOff = Math.max(startOff, to - block.start);
  const lineStarts: number[] = [];
  let line = lineStartAt(text, startOff);
  do {
    lineStarts.push(line);
    const next = text.indexOf('\n', line);
    line = next === -1 ? -1 : next + 1;
  } while (line > 0 && line < endOff);

  let changed = false;
  for (const offset of lineStarts.reverse()) {
    const pos = block.start + offset;
    if (reverse) {
      const match = /^(?: {1,2}|\t)/.exec(text.slice(offset));
      if (!match) continue;
      deleteRange(tx, span(pos, pos + match[0].length, root));
    } else {
      insertText(tx, '  ', span(pos, pos, root));
    }
    changed = true;
  }
  return changed;
}

function toggleCode(tx: Transaction): boolean {
  const blocks = selectedBlocks(tx).filter(
    (block) => !tx.state.schema.nodes[block.node.type]?.void
  );
  if (!blocks.length) return false;
  const reset = blocks.every((block) => isCodeBlockType(block.node.type));
  const type = reset ? 'paragraph' : 'codeBlock';
  const [{ at, end, key, root }] = blocks;
  const lines = reset && blocks.length === 1 ? textOf(tx, key).split('\n') : [];
  if (lines.length > 1) {
    replace(
      tx,
      at,
      end + 1,
      root,
      lines.map((text) => ({ children: [{ text }], type }))
    );
    select(tx, point(at + 1, root));
    return true;
  }
  for (const block of blocks) {
    setProps(tx, block.key, { lang: null, language: null, level: null, type });
  }
  return true;
}

/** Command toggling code block formatting on the current selection. */
export const CodeBlockToggle =
  /*#__PURE__*/
  defineCommand('codeBlock.toggle', (tx) => toggleCode(tx));

/** Inserts a fenced code block on `target`. */
export function codeBlockInsert(
  target: Editor | Transaction,
  props?: Readonly<Record<string, Json>>,
  opts?: BlockUpsertOptions
): boolean {
  return runBlockUpdate(target, (tx) => {
    const cur = blockOf(tx);
    return upsertBlockInTx(
      tx,
      {
        ...props,
        children: [{ text: '' }],
        type: 'codeBlock',
      },
      {
        replaceEmpty: cur?.node.type === 'paragraph' && !opts?.at,
        select: true,
        ...opts,
      }
    );
  });
}

/** Selects the full text contents of the enclosing code block on `target`. */
export function codeBlockSelectAll(target: Editor | Transaction): boolean {
  return runBlockUpdate(target, (tx) => {
    const range = rangeOf(tx.state.selection);
    const found = codeAround(tx);
    if (!range || !found) return false;
    const { from, to } = ends(range);
    if (from === found.start && to === found.end) return false;
    select(tx, span(found.start, found.end, found.root));
    return true;
  });
}

/** Sets node properties (such as language) on the targeted or active code block on `target`. */
export function codeBlockSet(
  target: Editor | Transaction,
  patch: Readonly<Record<string, Json>>,
  opts?: { readonly at?: NodeKey }
): boolean {
  return runBlockUpdate(target, (tx) => {
    if (!patch || typeof patch !== 'object') return false;
    const targetBlock = opts?.at ? elementOf(tx, opts.at) : codeAround(tx);
    if (!targetBlock || !isCodeBlockType(targetBlock.node.type)) return false;
    setProps(tx, targetBlock.key, patch);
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
  return runBlockUpdate(target, (tx) => tx.run(CodeBlockToggle, undefined));
}

/** Outdents the selected lines inside a code block on `target`. */
export function codeBlockUntab(target: Editor | Transaction): boolean {
  return runBlockUpdate(target, (tx) => indentCode(tx, true));
}

/** Inserts or upserts a code block on `target`. */
export function codeBlockUpsert(
  target: Editor | Transaction,
  props?: Readonly<Record<string, Json>>,
  opts?: BlockUpsertOptions
): boolean {
  return runBlockUpdate(target, (tx) => {
    const node: ElementNode = {
      ...props,
      children: Array.isArray(props?.children)
        ? (props.children as readonly NodeJSON[])
        : [{ text: '' }],
      type: 'codeBlock',
    };
    return upsertBlockInTx(tx, node, opts);
  });
}

/** Headless plugin providing code blocks with language metadata, LTR direction, and editing shortcuts. */
export const CodeBlockPlugin =
  /*#__PURE__*/
  definePlugin<{
    readonly inputRules?: readonly InputRule[];
    readonly shortcuts?: Shortcuts;
  }>({
    build: ({ options }) => [
      nodeSchema(
        {
          content: 'text*',
          marks: [],
          properties: {
            lang: { kind: 'string' },
            language: { kind: 'string' },
          },
          type: 'codeBlock',
        },
        'codeBlock'
      ),
      ...configuredRules('codeBlock', options.inputRules),
      provide(domElementSpecFacet, {
        reads: ['language', 'lang'],
        renderer: (el) => {
          const lang = [el.language, el.lang].find(
            (name): name is string => typeof name === 'string' && name !== ''
          );
          return draw({
            attrs: { dir: 'ltr', ...(lang && { 'data-lang': lang }) },
            tag: 'pre',
          });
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
            if (editor.readOnly || !codeAround(editor)) return false;
            codeBlockUntab(editor);
            return true;
          },
          keys: 'shift+tab',
        },
      }),
      ...(options.shortcuts ? [keymap('codeBlock', options.shortcuts)] : []),
      inputRuleVeto({ element: 'codeBlock' }),
      override(InsertSlice, ({ input, next, tx }) => {
        if (!codeAround(tx)) return next();
        const text = sliceText(tx.state, input).replaceAll(/\r\n?/g, '\n');
        if (!text) return false;
        insertText(tx, text);
        return true;
      }),
      override(Delete, ({ input, next, tx }) => {
        const block = input.backward && blockStartingAtCaret(tx);
        if (
          !block ||
          !isCodeBlockType(block.node.type) ||
          textOf(tx, block.key).length > 0
        ) {
          return next();
        }
        setProps(tx, block.key, {
          lang: null,
          language: null,
          type: 'paragraph',
        });
        return true;
      }),
      override(InsertBreak, ({ next, tx }) => {
        const range = rangeOf(tx.state.selection);
        const block = codeAround(tx);
        if (!range || !block) return next();
        const { from, to } = ends(range);
        if (to > block.end) return next();
        const code = textOf(tx, block.key);
        const startOffset = Math.max(0, from - block.start);
        const endOffset = Math.max(startOffset, to - block.start);
        const lineStart = lineStartAt(code, startOffset);
        const depthAt = (offset: number, blank: RegExp) =>
          code.slice(offset).search(blank);
        const indentDepth = depthAt(lineStart, /[\S\n]|$/);
        // What stands after the caret moves along, so it counts once.
        const moved =
          endOffset < lineStart + indentDepth
            ? depthAt(endOffset, /[^ \t]|$/)
            : 0;
        const indentEnd = lineStart + Math.max(0, indentDepth - moved);
        insertText(tx, `\n${code.slice(lineStart, indentEnd)}`);
        return true;
      }),
    ],
    key: 'codeBlock',
    options: {},
  });
