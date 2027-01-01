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
        mount: ({ editor }) =>
          registerListStoreGetter(editor, () =>
            getPluginStore(editor, 'list').get()
          ),
        onCommit: ({ editor, receipt }) => {
          if (!hasEdits(receipt)) return;
          advanceListIndex(receipt);
          if (
            receipt.change.origin === 'user' &&
            receipt.change.steps.some(
              (s) => s.kind === 'props' && 'checked' in s.set
            )
          ) {
            historyOf(editor)?.boundary();
          }
        },
      }),
      provide(contributionFacet, {
        id: LIST_MARKER,
        pluginKey: 'list',
        value: readListMarker,
      }),
      provide(correctionFacet, {
        check: (_old, next, dirty) =>
          dirty.flatMap((key): Step[] => {
            const found = next.node(key);
            if (!found) return [];
            const { at, value: node } = found;
            return isElementNode(node) &&
              node.listLevels !== undefined &&
              (normalizeElementListKind(node) === 'task' ||
                !isPlainListLevels(node.listLevels))
              ? [{ at, kind: 'props', set: {}, unset: ['listLevels'] }]
              : [];
          }),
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
            const tasks = blocksIn(editor).filter(
              (b) => normalizeElementListKind(b.node) === 'task'
            );
            if (!tasks.length) return false;
            const checked = tasks.some((b) => b.node.checked !== true);
            editor.update((tx) =>
              tasks.forEach((b) => setProps(tx, b.key, { checked }))
            );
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
      override(Delete, ({ input, next, tx }) =>
        input.backward && exitListOnBackwardDelete(editorOf(tx), tx)
          ? true
          : next()
      ),
      override(InsertBreak, ({ input, next, tx }) => {
        const range = input.soft ? null : rangeOf(tx.state.selection);
        const block =
          range && isCollapsed(range) ? blockOf(tx, range.focus) : null;
        return block &&
          normalizeElementListKind(block.node) &&
          !textOf(tx, block.key).length
          ? indentDecrease(tx, { at: block.key })
          : next();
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
