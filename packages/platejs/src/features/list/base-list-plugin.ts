import {
  blockOf,
  blocksIn,
  contributionFacet,
  correctionFacet,
  defineInputRule,
  definePlugin,
  Delete,
  editorOf,
  getPluginStore,
  hasEdits,
  historyOf,
  type InputRule,
  InsertBreak,
  isCollapsed,
  isElementNode,
  keymap,
  lifecycleFacet,
  override,
  pluginStoreFacet,
  provide,
  rangeOf,
  schemaContribution,
  setProps,
  span,
  type Step,
  textOf,
  transferFacet,
} from '../../core';
import { LIST_MARKER } from '../../html/engine/list';
import { ParagraphPlugin as BaseParagraphPlugin } from '../basic/paragraph';
import { indentDecrease, registerListStoreGetter } from './api';
import { exitListOnBackwardDelete } from './commands';
import { indentSchemaTargets } from './indent-commands';
import { handleIndentKey, IndentPlugin } from './indent-plugin';
import {
  type DefaultListStyleScheme,
  isPlainListLevels,
  isSafeListOrdinal,
  normalizeElementListKind,
} from './markers';
import { advanceListIndex, readListMarker } from './numbering';

/** Configuration options for the list plugin. */
export interface ListPluginOptions {
  readonly defaultLevelStyles?: DefaultListStyleScheme;
  readonly inputRules?: readonly InputRule[];
  readonly targetPlugins?: ReadonlyArray<string | { readonly key: string }>;
}

/** Manage list indentation, numbering, and task state on blocks. */
export const ListPlugin =
  /*#__PURE__*/
  definePlugin<ListPluginOptions>({
    build: ({ options }) => [
      ...(options.inputRules ?? []).flatMap((rule) =>
        defineInputRule({ ...rule, pluginKey: rule.pluginKey ?? 'list' })
      ),
      provide(pluginStoreFacet, {
        initialState: () => ({
          ...(options.defaultLevelStyles !== undefined
            ? { defaultLevelStyles: options.defaultLevelStyles }
            : {}),
        }),
        key: 'list',
      }),
      provide(lifecycleFacet, {
        key: 'list',
        mount: ({ editor }) => {
          const store = getPluginStore(editor, 'list');
          return registerListStoreGetter(editor, () => store.get());
        },
        onCommit: ({ editor, receipt }) => {
          if (hasEdits(receipt)) {
            advanceListIndex(receipt);
            if (
              receipt.change.origin === 'user' &&
              receipt.change.steps.some(
                (step) => step.kind === 'props' && 'checked' in step.set
              )
            ) {
              historyOf(editor)?.boundary();
            }
          }
        },
      }),
      provide(contributionFacet, {
        id: LIST_MARKER,
        pluginKey: 'list',
        value: readListMarker,
      }),
      provide(correctionFacet, {
        check: (_old, next) => {
          const steps: Step[] = [];
          const scanRoot = (root?: string) => {
            const size = next.size(root);
            if (size <= 0) return;
            for (const [, at, node] of next.nodes(span(0, size, root))) {
              if (!isElementNode(node) || node.listLevels === undefined) {
                continue;
              }
              if (
                normalizeElementListKind(node) === 'task' ||
                !isPlainListLevels(node.listLevels)
              ) {
                steps.push({
                  at,
                  kind: 'props',
                  set: {},
                  unset: ['listLevels'],
                });
              }
            }
          };
          scanRoot(undefined);
          for (const name of next.roots()) {
            if (name !== 'main') scanRoot(name);
          }
          return steps;
        },
        id: 'list-levels-sanitize',
        type: '*',
      }),
      schemaContribution(
        {
          properties: {
            checked: { kind: 'boolean' },
            indent: {
              kind: 'number',
              targets: indentSchemaTargets(
                {},
                options as Record<string, unknown>
              ),
              validate: (v) =>
                typeof v === 'number' && Number.isSafeInteger(v) && v > 0,
            },
            listId: { kind: 'string' },
            listLevels: { kind: 'object' },
            listRestart: { kind: 'number', validate: isSafeListOrdinal },
            listStart: { kind: 'number', validate: isSafeListOrdinal },
            listStyle: { kind: 'string' },
            listStyleType: { kind: 'string' },
            listType: { kind: 'string' },
          },
        },
        'list'
      ),
      keymap('list', {
        Backspace: {
          handler: ({ editor }) => exitListOnBackwardDelete(editor),
          keys: 'backspace',
        },
        'Mod+Enter': {
          handler: ({ editor }) => {
            const taskBlocks = blocksIn(editor).filter(
              (b) => normalizeElementListKind(b.node) === 'task'
            );
            if (taskBlocks.length === 0) return false;
            const nextChecked = taskBlocks.some((b) => b.node.checked !== true);
            editor.update((tx) => {
              for (const b of taskBlocks) {
                setProps(tx, b.key, { checked: nextChecked });
              }
            });
            return true;
          },
          keys: 'mod+enter',
          priority: 100,
        },
        'Shift+Tab': {
          handler: ({ editor }) =>
            handleIndentKey(editor, true, { listOnly: true }),
          keys: 'shift+tab',
        },
        Tab: {
          handler: ({ editor }) =>
            handleIndentKey(editor, false, { listOnly: true }),
          keys: 'tab',
        },
      }),
      override(Delete, ({ input, next, tx }) => {
        if (!input.backward) return next();
        if (exitListOnBackwardDelete(editorOf(tx), tx)) return true;
        return next();
      }),
      override(InsertBreak, ({ input, next, tx }) => {
        if (input.soft) return next();
        const range = rangeOf(tx.state.selection);
        if (!range || !isCollapsed(range)) return next();
        const block = blockOf(tx, range.focus);
        if (
          block &&
          normalizeElementListKind(block.node) &&
          textOf(tx, block.key).length === 0
        ) {
          return indentDecrease(tx, { at: block.key });
        }
        return next();
      }),
      provide(transferFacet, {
        onPaste: (slice) => {
          // Give pasted list runs fresh listIds so they do not accidentally collide across documents.
          const remapped = new Map<string, string>();
          const children = slice.value.children.map((node) => {
            if (!isElementNode(node) || !normalizeElementListKind(node)) {
              return node;
            }
            const srcId =
              typeof node.listId === 'string' && node.listId
                ? node.listId
                : '__anon';
            let nextId = remapped.get(srcId);
            if (!nextId) {
              nextId = `list_${globalThis.crypto?.randomUUID?.().slice(0, 8) ?? Date.now().toString(36)}`;
              remapped.set(srcId, nextId);
            }
            return { ...node, listId: nextId };
          });
          return { ...slice, value: { ...slice.value, children } };
        },
        pluginKey: 'list',
      }),
    ],
    key: 'list',
    options: {},
    requires: [IndentPlugin, BaseParagraphPlugin],
  });
