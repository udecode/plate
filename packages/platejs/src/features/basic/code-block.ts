import {
  compileHtmlToNodes,
  type Descendant,
  definePlugin,
  type Editor,
  type ElementNode,
  getPlainText,
  isElementNode,
  isTextNode,
  type Path,
  pathEquals,
  type Point,
  type Transaction,
} from '../../core';
import { comparePoints } from '../../core/clone';
import { inputStages } from '../../core/input-stages';
import type { FeatureStage } from '../../dom/input/features';
import {
  blockRuns,
  type BlockUpsertOptions,
  canRetype,
  nextSiblingPath,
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
  const above = editor.read.nodes.above({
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
  const block = tx.nodes.get(path, root)?.[0];
  if (!block || !isCodeBlockElement(block)) return false;
  const a = pointToCodeBlockOffset(block, anchor);
  const b = pointToCodeBlockOffset(block, focus);
  if (a === b && !reverse) {
    tx.text.insert('  ', { root });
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
        tx.deleteText(target, remaining, count, root);
      } else tx.insertText(target, remaining, '  ', root);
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
      tx.setNodeProps(
        path,
        { lang: undefined, language: undefined, level: undefined, type },
        root
      );
    } else {
      tx.removeNodes(parent, index, run.length, root);
      tx.insertNodes(
        parent,
        index,
        lines.map((line) => ({ children: [{ text: line }], type })),
        root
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

const BaseCodeBlockPlugin =
  /*#__PURE__*/
  definePlugin({
    dependencies: [],
    dom: {
      element: (el) => {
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
    },
    initialState: () => ({
      lowlight: null as unknown,
    }),
    key: 'codeBlock',
    node: {
      content: 'text*',
      marks: [],
      slice: { plainText: true, preserveContext: true },
      type: 'codeBlock',
    },
    shortcuts: {
      selectAll: {
        handler: ({ editor }) =>
          editor.plugin({ key: 'codeBlock' }).update.selectAll(),
        keys: 'mod+a',
      },
      tab: {
        handler: ({ editor }) =>
          editor.plugin({ key: 'codeBlock' }).update.tab(),
        keys: 'tab',
      },
      untab: {
        handler: ({ editor }) =>
          editor.plugin({ key: 'codeBlock' }).update.untab(),
        keys: 'shift+tab',
      },
    },
    slots:
      /*#__PURE__*/
      inputStages<FeatureStage>(
        {
          feature: 'handleCodeBlockPointerDown',
          intent: handleCodeBlockPointerDown,
        },
        {
          feature: 'resolveCodeBlockLineClickPoint',
          intent: resolveCodeBlockLineClickPoint,
        }
      ),
    update: (ctx) => {
      const tx = ctx.tx as Transaction;
      return {
        insert: (
          props?: Readonly<Record<string, unknown>>,
          opts?: BlockUpsertOptions
        ) => {
          const sel = tx.selection();
          const last =
            sel?.kind === 'text' &&
            comparePoints(sel.anchor, sel.focus) !== 0 &&
            !opts?.at &&
            !opts?.before &&
            !opts?.after
              ? selectedBlocks(tx).at(-1)?.[1]
              : undefined;
          const block = tx.nodes.block();
          return (
            tx.blocks.insert(
              { ...props, children: [{ text: '' }], type: 'codeBlock' },
              {
                replaceEmpty:
                  block?.[0].type === 'paragraph' && !last && !opts?.at,
                select: true,
                ...(last ? { after: last } : {}),
                ...opts,
              }
            ) !== false
          );
        },
        selectAll: () => {
          const sel = tx.selection();
          if (sel?.kind !== 'text') return false;
          const found = tx.nodes.above({
            at: sel.anchor.path,
            root: sel.root,
            type: 'codeBlock',
          });
          if (!found) return false;
          const anchor = tx.points.start(found[1], sel.root);
          const focus = tx.points.end(found[1], sel.root);
          if (
            !anchor ||
            !focus ||
            (!comparePoints(anchor, sel.anchor) &&
              !comparePoints(focus, sel.focus))
          ) {
            return false;
          }
          tx.setSelection({ ...sel, anchor, focus });
          return true;
        },
        set: (
          patch: Readonly<Record<string, unknown>>,
          opts?: { readonly at?: Path; readonly root?: string }
        ): boolean => {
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
                const node = tx.nodes.get(candidate, root)?.[0];
                if (
                  node &&
                  isElementNode(node) &&
                  (node.type === 'codeBlock' ||
                    node.type === 'code_block' ||
                    node.type === 'code-block')
                ) {
                  targetPath = candidate;
                  break;
                }
              }
            }
          }
          if (!targetPath) return false;
          tx.setNodeProps(targetPath, patch, root);
          return true;
        },
        tab: (opts?: { reverse?: boolean }) => indentCode(tx, opts?.reverse),
        toggle: () => toggleCode(tx),
        untab: () => indentCode(tx, true),
        upsert: (
          props?: Readonly<Record<string, unknown>>,
          opts?: BlockUpsertOptions
        ): boolean => {
          const node: ElementNode = {
            ...props,
            children: Array.isArray(props?.children)
              ? (props.children as readonly Descendant[])
              : [{ text: '' }],
            type: 'codeBlock',
          };
          return upsertBlockInTx(tx, node, opts);
        },
      };
    },
  });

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
  const selection = editor.read.selection();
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
  const node = editor.read.node(path, root);
  if (node && isElementNode(node)) return { node, path, root };
  return undefined;
}

/** Headless plugin providing code blocks with language metadata and codecs. */
export const CodeBlockPlugin =
  /*#__PURE__*/
  BaseCodeBlockPlugin.extend((context) => ({
    commands: ({ around }) => [
      around('insertData', ({ editor, input, next }) => {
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
            !editor.kit.schema.canInsert('root', 'codeBlock', root)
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
            (language === 'markdown' && editor.kit.pluginsByKey.has('markdown'))
          ) {
            return next();
          }
        }
        const parsed = editor.api.dom.clipboard.readSlice(input);
        let text = plain;
        if (parsed.kind === 'slice') text = codeSliceText(parsed.slice.content);
        else if (parsed.kind === 'html' && (!plain || plain === parsed.html)) {
          text = codeSliceText(compileHtmlToNodes(parsed.html));
        }
        if (!text) return parsed.kind === 'slice' ? false : next();
        editor.tx((tx) => {
          tx.tags.add('paste');
          if (language) {
            tx.setNodeProps(path, { language, type: 'codeBlock' }, root);
          }
          tx.text.insert(text.replaceAll(/\r\n?/g, '\n'));
        });
        return true;
      }),
      around('replaceSlice', ({ editor, input, next, tx }) => {
        if (input?.at && !Array.isArray(input.at.path)) return next();
        const target = codeTarget(editor, input?.at);
        if (
          !target ||
          !isCodeBlockElement(target.node) ||
          !input?.slice?.content
        ) {
          return next();
        }
        const text = codeSliceText(input.slice.content);
        if (!text) return false;
        const selection = tx.selection();
        if (input.at) tx.selection.set(input.at);
        tx.text.insert(text);
        if (input.select === false) tx.setSelection(selection);
        return true;
      }),
      around('delete', ({ input, next, tx }) => {
        if (input?.direction === 'forward') return next();
        const block = tx.nodes.block();
        if (
          !block ||
          !isCodeBlockElement(block[0]) ||
          getPlainText(block[0].children)
        ) {
          return next();
        }
        tx.setNodeProps(
          block[1],
          { lang: undefined, language: undefined, type: 'paragraph' },
          tx.selection()?.root
        );
        return true;
      }),
      around('delete', ({ input, next, tx }) => {
        if (input?.direction !== 'forward') return next();
        const sel = tx.selection();
        if (
          sel?.kind !== 'text' ||
          comparePoints(sel.anchor, sel.focus) !== 0
        ) {
          return next();
        }
        const block = tx.nodes.block();
        if (
          !block ||
          comparePoints(tx.points.end(block[1], sel.root), sel.focus) !== 0
        ) {
          return next();
        }
        const nextPath = nextSiblingPath(block[1]);
        const sibling = tx.nodes.get(nextPath, sel.root)?.[0];
        if (!sibling || !isCodeBlockElement(sibling)) return next();
        const first = sibling.children[0];
        if (!first || !isTextNode(first)) return next();
        const split = first.text.indexOf('\n');
        if (split === -1) return next();
        tx.deleteText([...nextPath, 0], 0, split + 1, sel.root);
        tx.insertText(
          sel.focus.path,
          sel.focus.offset,
          first.text.slice(0, split),
          sel.root
        );
        tx.setSelection(sel);
        return true;
      }),
      around('insertBreak', ({ editor: cmdEditor, next }) => {
        const sel = cmdEditor.read.selection();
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
          code.slice(endOffset).match(/^[ \t]*/)?.[0].length ?? 0;
        const indent = ' '.repeat(Math.max(0, indentDepth - suffixIndent));
        const committed = cmdEditor.tx((tx) => {
          tx.text.insert(
            `\n${indent}`,
            sel.root !== undefined ? { root: sel.root } : undefined
          );
        });
        return committed !== null;
      }),
    ],
    contributions: [
      {
        point: { id: 'input-rules.veto' },
        value: { element: context.schema.type },
      },
    ],
  }));
