import {
  allocateElementId,
  capabilityFacet,
  correctionFacet,
  Delete,
  type Descendant,
  type Editor,
  type ElementNode,
  getPlainText,
  getPluginStore,
  HOOK_NONE,
  inputRuleFacet,
  InsertBreak,
  isElementNode,
  keymap,
  lifecycleFacet,
  ListCommandPort,
  nodeGet,
  type NodeKey,
  nodeKey,
  nodesBlocks,
  nodesChildren,
  nodesGet,
  nodesPath,
  nodesSet,
  override,
  type Path,
  pathEquals,
  type PluginInputRule,
  pluginStoreFacet,
  provide,
  schemaContribution,
  selectionGet,
  sliceRebaseFacet,
  transferAccept,
} from '../../core';
import { defineBuiltinPlugin } from '../../core/plugin';
import { isNumber, isObj, nonEmptyString } from '../../core/plugin-utils';
import type { BaseInputRule } from '../../core/public-types';
import { draftNode, resolveEditorFromTarget } from '../../core/tx-internal';
import type { TxDraft } from '../../core/tx-types';
import { ParagraphPlugin as BaseParagraphPlugin } from '../basic/paragraph';
import {
  indentDecrease,
  listSet,
  type ListSetProps,
  registerListStoreGetter,
} from './api';
import { exitListOnBackwardDelete } from './commands';
import type { BlockCorrection } from './indent-commands';
import { activateListHtmlIfPresent, num } from './indent-options';
import { BaseIndentPlugin, handleIndentKey } from './indent-plugin';
import { transferList } from './lib/listTransfer';
import {
  type DefaultListStyleScheme,
  isPlainListLevels,
  isSafeListOrdinal,
  normalizeElementListKind,
} from './markers';
import { advanceListIndex, readListMarker } from './numbering';

/** Configuration options for the list plugin. */
export interface BaseListPluginOptions {
  readonly defaultLevelStyles?: DefaultListStyleScheme;
  readonly initialState?: Readonly<{
    readonly defaultLevelStyles?: DefaultListStyleScheme;
  }>;
  readonly inputRules?: ReadonlyArray<PluginInputRule | BaseInputRule>;
  readonly targetPlugins?: readonly unknown[];
  readonly [key: string]: unknown;
}

const getListKind = (
  el: ElementNode
): 'bulleted' | 'numbered' | 'task' | null => {
  if (/^(?:bulleted|numbered|task)$/.test(String(el.listType))) {
    return el.listType as 'bulleted' | 'numbered' | 'task';
  }
  const s = nonEmptyString(el.listStyleType)?.toLowerCase();
  return !s
    ? null
    : s === 'todo' || s === 'task'
      ? 'task'
      : /^(?:disc|circle|square|bulleted)$/.test(s)
        ? 'bulleted'
        : 'numbered';
};

const getListDepth = (el: Descendant): number =>
  isNumber(el.indent) && el.indent >= 1 ? Math.floor(el.indent) : 1;

const syncProp = (
  dst: Record<string, unknown>,
  src: Record<string, unknown>,
  key: string
) => {
  if (src[key] !== undefined) dst[key] = src[key];
  else delete dst[key];
};

/** Rebases pasted/replaced list slice items to match the destination list depth, listId, and level scheme. */
function rebaseListSlice(
  draft: TxDraft,
  target: ElementNode,
  targetPath: Path,
  sliceNodes: readonly Descendant[],
  isEmptyBlock: boolean,
  root?: string
): readonly Descendant[] {
  if (!sliceNodes.some((n) => isElementNode(n) && getListKind(n))) {
    return sliceNodes;
  }
  const head = sliceNodes[0];
  const blockIdx = targetPath.at(-1) ?? 0;
  const parentPath = targetPath.slice(0, -1);
  const rootPrefixLen =
    !parentPath.length && (!root || root === 'main')
      ? (draft.activeSchema.rootConstraint?.prefix.length ?? 0)
      : 0;
  const inPrefix = rootPrefixLen > 0 && blockIdx < rootPrefixLen;
  const prev =
    blockIdx > 0 && isEmptyBlock && !inPrefix
      ? draftNode(draft, [...parentPath, blockIdx - 1], root)
      : null;
  const cand = isElementNode(target) && getListKind(target) ? target : prev;
  const headKind = isElementNode(head) ? getListKind(head) : null;
  const targetEl =
    isElementNode(cand) &&
    isElementNode(head) &&
    headKind &&
    getListKind(cand) === headKind &&
    (cand.type !== 'heading' || head.type === 'heading') &&
    !inPrefix
      ? cand
      : null;
  const landDepth = targetEl ? getListDepth(targetEl) : 1;
  const ancs: Array<readonly [number, number]> = [];
  let firstId: string | null | undefined;
  const remapped = new Map<string, string>();
  return sliceNodes.map((n) => {
    const kind = isElementNode(n) ? getListKind(n) : null;
    if (!kind) {
      ancs.length = 0;
      return n;
    }
    const src = getListDepth(n);
    while ((ancs.at(-1)?.[1] ?? -1) >= src) ancs.pop();
    const anc = ancs.at(-1);
    const landed = anc ? anc[0] + src - anc[1] : landDepth;
    ancs.push([landed, src]);
    const srcId = nonEmptyString(n.listId) ?? null;
    const joinedHead = firstId === undefined;
    if (joinedHead) firstId = srcId;
    const next: Record<string, unknown> = { ...n, indent: landed };
    if (targetEl && srcId === firstId) {
      syncProp(next, { listId: nonEmptyString(targetEl.listId) }, 'listId');
      syncProp(next, targetEl, 'listLevels');
      if (landed === landDepth && kind === headKind) {
        syncProp(next, targetEl, 'listStyle');
      }
      if (joinedHead && targetEl === target && isEmptyBlock) {
        if (targetEl.listRestart !== undefined) {
          next.listRestart = targetEl.listRestart;
        }
        if (targetEl.listStart !== undefined) {
          next.listStart = targetEl.listStart;
        }
      }
    } else {
      const sk = srcId ?? `__anon_${kind}`;
      const minted = remapped.get(sk) ?? `list_${allocateElementId()}`;
      remapped.set(sk, minted);
      next.listId = minted;
      const delta = landed - src;
      if (delta && isObj(n.listLevels)) {
        const levels: Record<string, unknown> = {};
        for (const [k, rule] of Object.entries(n.listLevels)) {
          const d = Number(k) + delta;
          if (d > 0) {
            levels[d] =
              isObj(rule) && isNumber(rule.restartAfter)
                ? {
                    ...rule,
                    restartAfter: rule.restartAfter
                      ? Math.max(0, rule.restartAfter + delta)
                      : 0,
                  }
                : rule;
          }
        }
        next.listLevels = levels;
      }
    }
    return next as unknown as ElementNode;
  });
}

/** Manage list indentation, numbering, and task state on blocks. */
export const BaseListPlugin =
  /*#__PURE__*/
  defineBuiltinPlugin<BaseListPluginOptions>({
    build: ({ options }) => [
      provide(capabilityFacet, {
        createSessionState: (host) => {
          host.registerPort(ListCommandPort, {
            set: (tx, props) => listSet(tx, props as ListSetProps | undefined),
          });
          return { state: null };
        },
        hookMask: HOOK_NONE,
        id: Symbol.for('platejs.vnext.list.command-port'),
      }),
      provide(sliceRebaseFacet, rebaseListSlice),
      ...(options.inputRules ?? []).map((rule) =>
        provide(inputRuleFacet, {
          ...(rule as PluginInputRule),
          plugin: { key: 'list' },
        })
      ),
      provide(pluginStoreFacet, {
        initialState: () => ({
          ...(options.defaultLevelStyles !== undefined
            ? { defaultLevelStyles: options.defaultLevelStyles }
            : {}),
          ...options.initialState,
        }),
        key: 'list',
      }),
      provide(lifecycleFacet, {
        afterPublish: ({ commit }) => {
          const change = commit;
          if (change?.docChanged) advanceListIndex(change);
        },
        key: 'list',
        mount: ({ editor }) => {
          const store = getPluginStore<{
            defaultLevelStyles?: DefaultListStyleScheme;
          }>(editor, 'list');
          const unregStore = registerListStoreGetter(editor, () => store.get());
          const htmlCleanup = activateListHtmlIfPresent(editor, readListMarker);
          return () => {
            unregStore();
            htmlCleanup?.();
          };
        },
      }),
      provide(correctionFacet, {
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
        pluginKey: 'list',
      }),
      schemaContribution(
        {
          properties: {
            listRestart: { kind: 'number', validate: isSafeListOrdinal },
            listStart: { kind: 'number', validate: isSafeListOrdinal },
          },
        },
        'list'
      ),
      keymap('list', {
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
          handleIndentKey(editor, true, { listOnly: true }),
        Tab: ({ editor }: { editor: Editor }) =>
          handleIndentKey(editor, false, { listOnly: true }),
      }),
      override(Delete, ({ input, next, tx }) => {
        if (input?.at !== undefined || input?.direction === 'forward') {
          return next();
        }
        if (exitListOnBackwardDelete(resolveEditorFromTarget(tx), tx)) {
          return true;
        }
        return next();
      }),
      override(InsertBreak, ({ next, tx }) => {
        const selBefore = tx.selection();
        if (
          selBefore?.kind === 'text' &&
          selBefore.anchor.offset === 0 &&
          selBefore.focus.offset === 0 &&
          pathEquals(selBefore.anchor.path, selBefore.focus.path)
        ) {
          const node = nodesGet(
            tx,
            selBefore.anchor.path.slice(0, -1),
            selBefore.root
          )?.[0];
          if (
            node &&
            isElementNode(node) &&
            normalizeElementListKind(node) &&
            getPlainText([node]) === ''
          ) {
            return indentDecrease(tx);
          }
        }
        return next();
      }),
      transferAccept.of({
        copy: (editor: Editor, input: unknown, next: () => unknown) =>
          transferList(editor, input as any, 'copy', next) ?? next(),
        move: (editor: Editor, input: unknown, next: () => unknown) =>
          transferList(editor, input as any, 'move', next) ?? next(),
        nodes: (
          editor: Editor,
          input: { readonly root?: string } | undefined,
          keys: readonly NodeKey[]
        ) => {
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
        },
      }),
    ],
    key: 'list',
    options: {
      defaultLevelStyles: undefined,
      inputRules: undefined,
      targetPlugins: undefined,
    },
    requires: [BaseIndentPlugin, BaseParagraphPlugin],
  });
