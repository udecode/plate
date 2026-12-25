import {
  type CompiledSchema,
  contributionFacet,
  correctionFacet,
  Delete,
  type Editor,
  type ElementNode,
  facet,
  getPluginStore,
  hasPlugin,
  injectFacet,
  isElementNode,
  keymap,
  lifecycleFacet,
  nodesBlocks,
  nodesGet,
  nodesSet,
  nodesUnwrap,
  override,
  type Path,
  pathEquals,
  pluginOptions,
  pluginStoreFacet,
  pointsStart,
  provide,
  schemaContribution,
  selectionGet,
} from '../../core';
import { defineBuiltinPlugin } from '../../core/plugin';
import { resolveEditorFromTarget } from '../../core/tx-internal';
import { normalizeParagraphTabStops } from '../basic-styles/paragraph';
import { getSelectionRoot } from '../basic-styles/selection';
import { getIndentStoreOptions, registerIndentStoreGetter } from './api';
import {
  createIndentTxActions,
  indentSchemaTargets,
  type BlockCorrection,
  lockedIndentTarget,
  indentTargetTypes,
  inListFamily,
  isIndentListBlock,
  indentSiblings,
} from './indent-commands';
import {
  activateListHtmlIfPresent,
  num,
  resolveIndentOptions,
} from './indent-options';
import { readListMarker } from './numbering';

/** Configuration options for the indent plugin. */
export interface BaseIndentPluginOptions {
  readonly indentMax?: number | null;
  readonly initialState?: Readonly<Record<string, unknown>>;
  readonly offset?: number;
  readonly targetPlugins?: readonly unknown[];
  readonly unit?: string;
  readonly [key: string]: unknown;
}

/** Core plugin for block indentation and first-line indent properties. */
export const BaseIndentPlugin =
  /*#__PURE__*/
  defineBuiltinPlugin<BaseIndentPluginOptions>({
    build: ({ options }) => [
      provide(pluginStoreFacet, {
        initialState: () => ({
          indentMax: options.indentMax ?? null,
          offset: options.offset ?? 24,
          unit: options.unit ?? 'px',
          ...options.initialState,
        }),
        key: 'indent',
      }),
      provide(injectFacet, {
        inject: {
          nodeProps: {
            nodeKey: 'indent',
            styleKey: 'marginInlineStart',
            transformNodeValue: ({
              nodeValue,
              store,
            }: {
              nodeValue: number;
              store: { get: () => unknown };
            }) => {
              const { offset, unit } = resolveIndentOptions(store.get());
              return String(nodeValue * offset) + unit;
            },
            transformProps: () => undefined,
          },
        },
        options,
        pluginKey: 'indent',
        targetPlugins: options.targetPlugins
          ? indentTargetTypes(options)
          : ['paragraph'],
      }),
      provide(injectFacet, {
        inject: {
          nodeProps: {
            transformProps: ({
              editor,
              element,
              options: injectOptions,
              schema,
            }: {
              readonly editor?: Editor;
              readonly element?: ElementNode;
              readonly options?: Record<string, unknown>;
              readonly schema?: CompiledSchema;
            }) => {
              if (!element) return undefined;
              const liveState = editor
                ? getPluginStore<Record<string, unknown>>(
                    editor,
                    'indent'
                  ).get()
                : undefined;
              const { offset, unit } = resolveIndentOptions({
                ...injectOptions,
                ...liveState,
              });
              const indentLevel =
                typeof element.indent === 'number' && element.indent > 0
                  ? element.indent
                  : 0;
              const indentStart =
                typeof element.indentStart === 'number' &&
                Number.isFinite(element.indentStart)
                  ? element.indentStart
                  : undefined;
              const indentEnd =
                typeof element.indentEnd === 'number' &&
                Number.isFinite(element.indentEnd)
                  ? element.indentEnd
                  : undefined;
              const firstLineIndent =
                typeof element.firstLineIndent === 'number' &&
                Number.isFinite(element.firstLineIndent) &&
                element.firstLineIndent !== 0
                  ? element.firstLineIndent
                  : undefined;
              if (
                indentLevel === 0 &&
                indentStart === undefined &&
                indentEnd === undefined &&
                firstLineIndent === undefined
              ) {
                return undefined;
              }
              const activeSchema = editor?.state?.schema ?? schema;
              const hasBlockChild = element.children.some(
                (child) =>
                  isElementNode(child) && !activeSchema?.isInline(child.type)
              );
              const startPx =
                indentStart !== undefined
                  ? `${indentStart}${unit}`
                  : indentLevel > 0
                    ? `${indentLevel * offset}${unit}`
                    : undefined;
              return {
                ...(indentLevel > 0
                  ? { 'data-indent': String(indentLevel) }
                  : {}),
                style: {
                  ...(startPx
                    ? {
                        marginInlineStart: startPx,
                      }
                    : {}),
                  ...(indentEnd !== undefined
                    ? { marginInlineEnd: `${indentEnd}${unit}` }
                    : {}),
                  ...(firstLineIndent !== undefined &&
                  !activeSchema?.isInline(element.type) &&
                  !hasBlockChild
                    ? { textIndent: `${firstLineIndent}${unit}` }
                    : {}),
                },
              };
            },
          },
        },
        options,
        pluginKey: 'indent',
      }),
      provide(lifecycleFacet, {
        key: 'indent',
        mount: ({ editor }) => {
          const store = getPluginStore(editor, 'indent');
          const unregStore = registerIndentStoreGetter(editor, () =>
            store.get()
          );
          const htmlCleanup = hasPlugin(editor, 'list')
            ? undefined
            : activateListHtmlIfPresent(editor, readListMarker);
          return () => {
            unregStore();
            htmlCleanup?.();
          };
        },
      }),
      schemaContribution(
        ({
          options: schemaOptions,
          plugins,
        }: {
          options: Record<string, unknown>;
          plugins: {
            options: (key: string) => Record<string, unknown> | undefined;
          };
        }) => ({
          properties: {
            firstLineIndent: { kind: 'number' },
            indent: {
              placement: 'element',
              target: {
                kind: 'types',
                types: indentSchemaTargets(
                  schemaOptions,
                  plugins.options('list')
                ),
              },
              value: {
                kind: 'number',
                validate: (v: number) => Number.isSafeInteger(v) && v > 0,
              },
            },
            indentEnd: { kind: 'number' },
            indentStart: { kind: 'number' },
            tabStops: {
              kind: 'array',
              validate: (v: unknown[]) =>
                normalizeParagraphTabStops(v).length === v.length,
            },
          },
        }),
        'indent'
      ),
      provide(correctionFacet, {
        correct: ({ editor, node, path, root, tx }: BlockCorrection) => {
          if (
            !isElementNode(node) ||
            typeof node.indent !== 'number' ||
            lockedIndentTarget(node)
          ) {
            return;
          }
          const indentOpts = pluginOptions<Record<string, unknown>>(
            editor,
            'indent'
          );
          const { indentMax } = resolveIndentOptions(indentOpts);
          if (
            node.indent <= indentMax ||
            !indentTargetTypes(indentOpts ?? {}).includes(node.type)
          ) {
            return;
          }
          const name = typeof root === 'string' ? root : undefined;
          if (!inListFamily(tx, node, path, name)) {
            nodesSet(
              tx,
              { indent: indentMax || undefined },
              { at: path, root: name }
            );
          }
        },
        pluginKey: 'indent',
      }),
      keymap('indent', {
        'Shift+Tab': ({ editor }: { editor: Editor }) =>
          handleIndentKey(editor, true),
        Tab: ({ editor }: { editor: Editor }) => handleIndentKey(editor, false),
      }),
      override(Delete, ({ input, next, tx }) => {
        const editor = resolveEditorFromTarget(tx);
        const sel = tx.selection() ?? selectionGet(editor);
        if (
          input?.at !== undefined ||
          input?.direction === 'forward' ||
          sel?.kind !== 'text' ||
          sel.anchor.offset ||
          sel.focus.offset ||
          !pathEquals(sel.anchor.path, sel.focus.path)
        ) {
          return next();
        }
        const path = sel.anchor.path.slice(0, -1);
        const block = nodesGet(tx, path, sel.root)?.[0];
        if (
          !block ||
          !isElementNode(block) ||
          isIndentListBlock(block) ||
          (!block.indent && !block.indentStart) ||
          !pathEquals(
            pointsStart(tx, path, sel.root)?.path ?? [],
            sel.anchor.path
          )
        ) {
          return next();
        }
        return createIndentTxActions(
          tx,
          pluginOptions(editor, 'indent')
        ).decrease();
      }),
    ],
    key: 'indent',
    options: {
      indentMax: null,
      offset: 24,
      targetPlugins: undefined,
      unit: 'px',
    },
  });

export const handleIndentKey = (
  editor: Editor,
  backwards: boolean,
  options?: { readonly listOnly?: boolean }
) => {
  const sel = selectionGet(editor);
  if (!sel || sel.kind !== 'text') return false;
  const root = getSelectionRoot(sel);
  const blocks = nodesBlocks(editor, { at: sel, mode: 'lowest', root });
  if (
    blocks.some(([node]) => isElementNode(node) && node.type === 'codeBlock')
  ) {
    return false;
  }
  if (
    options?.listOnly &&
    !blocks.some(([node]) => isElementNode(node) && isIndentListBlock(node))
  ) {
    return false;
  }
  const targets = indentTargetTypes(
    pluginOptions<Record<string, unknown>>(editor, 'indent') ?? {}
  );
  const canLift = facet(editor, contributionFacet).some(
    (c) => c.id === 'indent.blockquote-lift'
  );
  const selected = blocks.filter(
    ([node]) =>
      isElementNode(node) &&
      (options?.listOnly
        ? isIndentListBlock(node)
        : targets.includes(node.type) ||
          node.type === 'summary' ||
          isIndentListBlock(node))
  );
  if (!selected.length) return false;
  editor.tx((tx) => {
    const actions = createIndentTxActions(tx, getIndentStoreOptions(editor));
    const lifted = new Map<string, Path>();
    const visited = new Set<string>();
    for (const [block, path] of selected) {
      if (!isElementNode(block) || visited.has(path.join(','))) continue;
      const listed = isIndentListBlock(block);
      const depth = Math.max(1, num(block.indent));
      const parentPath = path.slice(0, -1);
      const parent = parentPath.length
        ? nodesGet(tx, parentPath, root)?.[0]
        : undefined;
      const lift =
        backwards &&
        canLift &&
        parent &&
        isElementNode(parent) &&
        parent.type === 'blockquote' &&
        depth === 1;
      if (lift) lifted.set(parentPath.join(','), parentPath);
      if (backwards && listed && depth === 1 && !lift) continue;
      if (listed) {
        const siblings = indentSiblings(tx, path, root);
        for (let i = (path.at(-1) ?? 0) + 1; i < siblings.length; i++) {
          const child = siblings[i];
          if (!isElementNode(child) || num(child.indent) <= depth) break;
          visited.add([...parentPath, i].join(','));
        }
      }
      if (backwards) actions.decrease({ at: path, root });
      else actions.increase({ at: path, root });
    }
    for (const at of [...lifted.values()].reverse()) {
      nodesUnwrap(tx, { at, root });
    }
  });
  return true;
};
