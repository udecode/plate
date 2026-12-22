import {
  type Commit,
  definePlugin as _defineCorePlugin,
  type Editor,
  type ElementNode,
  getPlainText,
  isElementNode,
  type NodeKey,
  type Path,
  pathEquals,
  type Selection as CoreSelection,
} from '../../core';
import { getSelectionRoot, setBlockProps } from '../basic-styles/selection';
import { ParagraphPlugin as BaseParagraphPlugin } from '../basic/paragraph';
import { exitListOnBackwardDelete } from './commands';
import type { BlockCorrection } from './indent-commands';
import { activateListHtmlIfPresent, num } from './indent-options';
import { BaseIndentPlugin, handleIndentKey } from './indent-plugin';
import { transferList } from './lib/listTransfer';
import { createListUpdateActions } from './list-update';
import {
  type DefaultListStyleScheme,
  isPlainListLevels,
  isSafeListOrdinal,
  type ListType,
  normalizeElementListKind,
  type ResolvedListMarker,
} from './markers';
import { advanceListIndex, listMarkerCache, readListMarker } from './numbering';

/** Manage list indentation, numbering, and task state on blocks. */
export const BaseListPlugin =
  /*#__PURE__*/
  _defineCorePlugin({
    activate: ({ editor }) =>
      activateListHtmlIfPresent(editor as Editor, readListMarker),
    afterPublish: ({ commit }) => {
      const change = commit as Commit;
      if (change?.docChanged) advanceListIndex(change);
    },
    commands: ({ editor }) => {
      const normalizeListTypeArg = (
        rawType?: string
      ): 'bulleted' | 'numbered' | 'task' =>
        rawType === 'task' || rawType === 'todo'
          ? 'task'
          : rawType === 'numbered' || rawType === 'decimal'
            ? 'numbered'
            : 'bulleted';
      return {
        clear: () =>
          setBlockProps(editor, (block) =>
            block.listStyleType !== undefined ||
            block.listType !== undefined ||
            block.type === 'list'
              ? {
                  checked: undefined,
                  indent: undefined,
                  listId: undefined,
                  listLevels: undefined,
                  listRestart: undefined,
                  listStart: undefined,
                  listStyle: undefined,
                  listStyleType: undefined,
                  listType: undefined,
                  ...(block.type === 'list' ? { type: 'paragraph' } : {}),
                }
              : {}
          ),
        toggle: (opts?: {
          readonly at?: Path | CoreSelection;
          readonly type?: string;
        }) => {
          const listType = normalizeListTypeArg(opts?.type);
          let batchListId: string | undefined;
          const getBatchListId = (): string => {
            if (!batchListId) {
              const raw = globalThis.crypto?.randomUUID?.().replace(/-/g, '');
              batchListId = raw
                ? raw.slice(0, 10)
                : `l${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
            }
            return batchListId;
          };
          return setBlockProps(editor, (block) => {
            const curKind = normalizeElementListKind(block);
            if (curKind === listType) {
              return {
                checked: undefined,
                indent: undefined,
                listId: undefined,
                listLevels: undefined,
                listRestart: undefined,
                listStart: undefined,
                listStyle: undefined,
                listStyleType: undefined,
                listType: undefined,
                ...(block.type === 'list' ? { type: 'paragraph' } : {}),
              };
            }
            const existingListId =
              typeof block.listId === 'string' && block.listId.length > 0
                ? block.listId
                : getBatchListId();
            return {
              ...(listType === 'task'
                ? { checked: Boolean(block.checked) }
                : { checked: undefined }),
              indent:
                typeof block.indent === 'number' && block.indent > 0
                  ? block.indent
                  : 1,
              listId: existingListId,
              listType,
            };
          });
        },
        toggleList: (listType: ListType = 'disc') =>
          setBlockProps(editor, (block) =>
            block.type === 'list' && block.listType === listType
              ? {
                  checked: undefined,
                  listStyleType: undefined,
                  listType: undefined,
                  type: 'paragraph',
                }
              : {
                  indent: num(block.indent, 1),
                  listStyleType: listType,
                  listType,
                  type: 'list',
                }
          ),
        toggleTodo: () =>
          setBlockProps(editor, (block) => ({
            checked: !block.checked,
            listStyleType: 'todo',
            listType: 'todo',
            type: 'list',
          })),
      };
    },
    corrections: [
      {
        correct: ({ node, path, root, tx }: BlockCorrection) => {
          if (!isElementNode(node)) return;
          const kind = normalizeElementListKind(node);
          const patch: Record<string, unknown> = {};
          if (
            node.checked !== undefined &&
            kind !== 'task' &&
            !tx.tags.has?.('list:preserve-props')
          ) {
            patch.checked = undefined;
          }
          if (
            node.listStyle !== undefined &&
            (!kind ||
              (kind === 'task' && node.listStyle !== 'no-strikethrough'))
          ) {
            patch.listStyle = undefined;
          }
          if (
            node.listLevels !== undefined &&
            (!kind || kind === 'task' || !isPlainListLevels(node.listLevels))
          ) {
            patch.listLevels = undefined;
          }
          if (Object.keys(patch).length) {
            tx.setNodeProps(
              path,
              patch,
              typeof root === 'string' ? root : undefined
            );
          }
        },
      },
    ],
    dependencies: [BaseIndentPlugin, BaseParagraphPlugin],
    dom: {
      element: (el: ElementNode) => ({
        attrs: {
          ...(el.checked !== undefined
            ? { 'data-checked': String(Boolean(el.checked)) }
            : {}),
          'data-list-type':
            typeof el.listType === 'string' ? el.listType : 'disc',
        },
        tag: 'li',
      }),
    },
    key: 'list',
    read: ({ editor, state, store }) => {
      const computeMarkerForTarget = (
        at: unknown,
        root?: string
      ): ResolvedListMarker | undefined => {
        let targetEl: ElementNode | null = null;
        if (Array.isArray(at)) {
          const n = editor.read.node(at as Path, root);
          if (n && isElementNode(n)) targetEl = n;
        } else if (at && typeof at === 'object' && isElementNode(at)) {
          targetEl = at;
        }
        if (!targetEl) return undefined;
        const kind = normalizeElementListKind(targetEl);
        if (!kind) return undefined;

        const children = editor.read.children(root);
        if (!listMarkerCache.has(children)) {
          const commit = editor.read.lastCommit?.();
          if (commit?.after.children === children) advanceListIndex(commit);
        }
        const defaultLevelStyles = (
          (store ?? state) as
            | {
                get: () => { defaultLevelStyles?: DefaultListStyleScheme };
              }
            | undefined
        )?.get()?.defaultLevelStyles;
        return readListMarker(children, targetEl, defaultLevelStyles);
      };
      return {
        isActive: (opts?: { readonly type?: string }) => {
          const sel = editor.read.selection();
          const root = getSelectionRoot(sel);
          const blockPath =
            sel?.kind === 'text' && sel.anchor.path.length > 0
              ? sel.anchor.path.length > 1
                ? sel.anchor.path.slice(0, -1)
                : [sel.anchor.path[0]]
              : sel?.kind === 'node' && sel.paths.length > 0
                ? sel.paths[0]
                : [0];
          const block = editor.read.node(blockPath, root);
          if (!block || !isElementNode(block)) return false;
          const kind = normalizeElementListKind(block);
          if (!opts?.type) return Boolean(kind);
          const t = opts.type;
          if (t === 'task' || t === 'todo') return kind === 'task';
          if (t === 'bulleted' || t === 'disc') return kind === 'bulleted';
          if (t === 'numbered' || t === 'decimal') return kind === 'numbered';
          return (block.listStyleType ?? block.listType) === t;
        },
        marker: computeMarkerForTarget,
        ordinal: (at: unknown) => computeMarkerForTarget(at)?.ordinal,
      };
    },
    schema: {
      elements: { list: {} },
      properties: {
        listStart: { kind: 'number', validate: isSafeListOrdinal },
        listRestart: { kind: 'number', validate: isSafeListOrdinal },
      },
    },
    shortcuts: {
      Backspace: ({ editor }: { readonly editor: Editor }) =>
        exitListOnBackwardDelete(editor),
      'Mod+Enter': {
        handler: ({ editor }: { readonly editor: Editor }) => {
          const sel = editor.read.selection();
          if (!sel || sel.kind !== 'text') return false;
          const { root } = sel;
          const blocks = editor.read.nodes.blocks({
            at: sel,
            mode: 'lowest',
            root,
          });
          const taskEntries = blocks.filter(
            (entry): entry is readonly [ElementNode, Path] =>
              isElementNode(entry[0]) &&
              normalizeElementListKind(entry[0]) === 'task'
          );
          if (taskEntries.length === 0) return false;
          const nextChecked = taskEntries.some(
            ([node]) => node.checked !== true
          );
          editor.tx((tx) => {
            for (const [, path] of taskEntries) {
              tx.setNodeProps(path, { checked: nextChecked }, root);
            }
          });
          return true;
        },
        keys: 'mod+enter',
        priority: 100,
      },
      'Shift+Tab': ({ editor }: { editor: Editor }) =>
        handleIndentKey(editor, true),
      Tab: ({ editor }: { editor: Editor }) => handleIndentKey(editor, false),
    },
    update: (ctx) => createListUpdateActions(ctx),
  }).extend(() => ({
    commands: ({ around }) => [
      around(
        'transfer.copy',
        ({ editor, input, next }) =>
          transferList(editor, input, 'copy', next) ?? next()
      ),
      around(
        'transfer.move',
        ({ editor, input, next }) =>
          transferList(editor, input, 'move', next) ?? next()
      ),
      around('delete', ({ editor: cmdEditor, input, next }) => {
        if (input?.direction === 'forward') return next();
        if (exitListOnBackwardDelete(cmdEditor)) {
          return true;
        }
        return next();
      }),
      around('insertBreak', ({ editor: cmdEditor, next }) => {
        const selBefore = cmdEditor.read.selection();
        if (
          selBefore?.kind === 'text' &&
          selBefore.anchor.offset === 0 &&
          selBefore.focus.offset === 0 &&
          pathEquals(selBefore.anchor.path, selBefore.focus.path)
        ) {
          const node = cmdEditor.read.node(
            selBefore.anchor.path.slice(0, -1),
            selBefore.root
          );
          if (
            node &&
            isElementNode(node) &&
            normalizeElementListKind(node) &&
            getPlainText([node]) === ''
          ) {
            return cmdEditor.plugin(BaseIndentPlugin).update.decrease();
          }
        }
        return next();
      }),
    ],
    readMiddleware: ({ around }) => [
      around('transfer.nodes', ({ editor, input, next }) => {
        const keys = next() as NodeKey[];
        const result = new Set<NodeKey>();
        const root =
          input?.root ??
          editor.read.view.root() ??
          editor.read.selection()?.root;
        for (const key of keys) {
          result.add(String(key));
          const path = editor.read.nodes.path(key, root);
          if (!path) continue;
          const node = editor.read.node(path, root);
          if (!node || !isElementNode(node) || !node.listType) continue;
          const siblings = editor.read.nodes.children(path.slice(0, -1), root);
          for (
            let index = (path.at(-1) ?? 0) + 1;
            index < siblings.length;
            index++
          ) {
            const child = siblings[index];
            if (
              !isElementNode(child) ||
              num(child.indent) <= num(node.indent, 1)
            ) {
              break;
            }
            const childKey = editor.read.key(child, root);
            if (childKey) result.add(String(childKey));
          }
        }
        return [...result];
      }),
    ],
  }));
