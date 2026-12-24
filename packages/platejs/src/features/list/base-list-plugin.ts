import {
  type Commit,
  definePlugin as _defineCorePlugin,
  type Editor,
  type ElementNode,
  getPlainText,
  HOOK_NONE,
  isElementNode,
  ListCommandPort,
  type NodeKey,
  type Path,
  pathEquals,
  nodeGet,
  nodeKey,
  nodesBlocks,
  nodesChildren,
  nodesPath,
  nodesSet,
  selectionGet,
} from '../../core';
import { ParagraphPlugin as BaseParagraphPlugin } from '../basic/paragraph';
import {
  indentDecrease,
  listIsActive,
  listMarker,
  listSet,
  type ListSetProps,
  registerListStoreGetter,
} from './api';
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
  type ListMarker,
  type ListStyle,
  type ListType,
  normalizeElementListKind,
} from './markers';
import { advanceListIndex, readListMarker } from './numbering';

/** Manage list indentation, numbering, and task state on blocks. */
export const BaseListPlugin =
  /*#__PURE__*/
  _defineCorePlugin({
    capabilities: [
      {
        createSessionState: (host) => {
          host.registerPort(ListCommandPort, {
            set: (tx, props) => listSet(tx, props as ListSetProps | undefined),
          });
          return { state: null };
        },
        hookMask: HOOK_NONE,
        id: Symbol.for('platejs.vnext.list.command-port'),
      },
    ],
    activate: ({ editor, state, store }) => {
      const ed = editor as Editor;
      const resolvedStore = (store ?? state) as
        | {
            readonly get: () => { defaultLevelStyles?: DefaultListStyleScheme };
          }
        | undefined;
      const unregStore = resolvedStore
        ? registerListStoreGetter(ed, () => resolvedStore.get())
        : undefined;
      const htmlCleanup = activateListHtmlIfPresent(ed, readListMarker);
      if (!unregStore) return htmlCleanup;
      return () => {
        unregStore();
        htmlCleanup?.();
      };
    },
    afterPublish: ({ commit }) => {
      const change = commit as Commit;
      if (change?.docChanged) advanceListIndex(change);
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
            nodesSet(tx, patch, {
              at: path,
              root: typeof root === 'string' ? root : undefined,
            });
          }
        },
      },
    ],
    dependencies: [BaseIndentPlugin, BaseParagraphPlugin],
    key: 'list',
    read: ({ editor, state, store }) => {
      const readDefaultStyles = () =>
        (
          (store ?? state) as
            | {
                get: () => { defaultLevelStyles?: DefaultListStyleScheme };
              }
            | undefined
        )?.get()?.defaultLevelStyles;
      const computeMarkerForTarget = (
        at: unknown,
        root?: string
      ): ListMarker | undefined =>
        listMarker(editor, at, root, readDefaultStyles());
      return {
        isActive: (opts?: {
          readonly style?: ListStyle;
          readonly type?: ListType | (string & {});
        }) => listIsActive(editor, opts, readDefaultStyles()),
        marker: computeMarkerForTarget,
        ordinal: (at: unknown) => computeMarkerForTarget(at)?.ordinal,
      };
    },
    schema: {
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
          const sel = selectionGet(editor);
          if (!sel || sel.kind !== 'text') return false;
          const { root } = sel;
          const blocks = nodesBlocks(editor, {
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
              nodesSet(tx, { checked: nextChecked }, { at: path, root });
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
      around('delete', ({ editor: cmdEditor, input, next, tx }) => {
        if (input?.at !== undefined || input?.direction === 'forward') {
          return next();
        }
        if (exitListOnBackwardDelete(cmdEditor, tx)) {
          return true;
        }
        return next();
      }),
      around('insertBreak', ({ editor: cmdEditor, next, tx }) => {
        const selBefore = tx ? tx.selection() : selectionGet(cmdEditor);
        if (
          selBefore?.kind === 'text' &&
          selBefore.anchor.offset === 0 &&
          selBefore.focus.offset === 0 &&
          pathEquals(selBefore.anchor.path, selBefore.focus.path)
        ) {
          const node = nodeGet(
            cmdEditor,
            selBefore.anchor.path.slice(0, -1),
            selBefore.root
          );
          if (
            node &&
            isElementNode(node) &&
            normalizeElementListKind(node) &&
            getPlainText([node]) === ''
          ) {
            return indentDecrease(tx ?? cmdEditor);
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
          input?.root ?? editor.state.root ?? selectionGet(editor)?.root;
        for (const key of keys) {
          result.add(String(key));
          const path = nodesPath(editor, key, root);
          if (!path) continue;
          const node = nodeGet(editor, path, root);
          if (!node || !isElementNode(node) || !node.listType) continue;
          const siblings = nodesChildren(editor, path.slice(0, -1), root);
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
            const childKey = nodeKey(editor, child, root);
            if (childKey) result.add(String(childKey));
          }
        }
        return [...result];
      }),
    ],
  }));
