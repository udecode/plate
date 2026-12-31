import {
  blockOf,
  blocksIn,
  chainAt,
  contributionFacet,
  correctionFacet,
  definePlugin,
  Delete,
  type Doc,
  type Editor,
  editorOf,
  facet,
  getPluginStore,
  inject,
  isCollapsed,
  isElementNode,
  keymap,
  lifecycleFacet,
  type NodeJSON,
  type NodeKey,
  override,
  pluginOptions,
  pluginStoreFacet,
  type Point,
  point,
  provide,
  rangeOf,
  schemaContribution,
  selectionOf,
  span,
  type Step,
  unwrap,
} from '../../core';
import { siblingBlocks } from '../../core/read';
import { LIST_MARKER, num, resolveIndentOptions } from '../../html/engine/list';
import { normalizeParagraphTabStops } from '../basic-styles/paragraph';
import { getIndentStoreOptions, registerIndentStoreGetter } from './api';
import {
  createIndentTxActions,
  indentSchemaTargets,
  indentTargetTypes,
  isIndentListBlock,
  lockedIndentTarget,
} from './indent-commands';
import { readListMarker } from './numbering';

/** Configuration options for the indent plugin. */
export interface IndentPluginOptions {
  readonly indentMax?: number | null;
  readonly offset?: number;
  readonly targetPlugins?: readonly unknown[];
  readonly unit?: string;
}

/** Brings blocks above the deepest level back to it. A block that belongs to a list above it may go deeper. */
function clampIndent(
  old: Doc,
  next: Doc,
  dirty: readonly NodeKey[],
  max: number
): readonly Step[] {
  const steps: Step[] = [];
  const depthOf = (node: NodeJSON | undefined) =>
    node && isElementNode(node) ? num(node.indent) : Infinity;
  /** A block at depth 1 or less takes nothing from the ones before it, so a change reaches from one such block to the next. */
  const clamp = (
    nodeAt: (index: number) => NodeJSON | undefined,
    placeOf: (index: number) => Point | null,
    runs: ReturnType<Doc['splices']>
  ) => {
    let done = 0;
    for (const { 2: from, 3: to } of runs) {
      let i = Math.max(from, done);
      while (i > done && depthOf(nodeAt(i)) > 1) i -= 1;
      const stack: Array<{ depth: number; isList: boolean }> = [];
      for (let node = nodeAt(i); node; node = nodeAt(i)) {
        const index = i;
        i += 1;
        if (!isElementNode(node)) continue;
        const depth = depthOf(node);
        if (index >= to && depth <= 1) {
          i = index;
          break;
        }
        while ((stack.at(-1)?.depth ?? -1) >= depth) stack.pop();
        const isList =
          isIndentListBlock(node) || (depth > 1 && !!stack.at(-1)?.isList);
        stack.push({ depth, isList });
        const at =
          depth > max && !isList && !lockedIndentTarget(node)
            ? placeOf(index)
            : null;
        if (!at) continue;
        steps.push({
          at,
          kind: 'props',
          set: max > 0 ? { indent: max } : {},
          unset: max > 0 ? [] : ['indent'],
        });
      }
      done = i;
    }
  };
  for (const root of [undefined, ...next.roots()]) {
    const placeOf = (index: number) => next.point([index], 0, root);
    clamp(
      (index) => {
        const at = placeOf(index);
        if (!at) return undefined;
        const [found] = next.nodes(span(at.pos, at.pos + 1, root));
        return found?.[2];
      },
      placeOf,
      next.splices(old, root)
    );
  }
  for (const key of dirty) {
    const found = next.node(key);
    if (!found || !isElementNode(found.value)) continue;
    const { children } = found.value;
    if (!children.some(isElementNode)) continue;
    const was = old.node(key)?.value;
    const before = was && isElementNode(was) ? was.children : [];
    let start = 0;
    let end = children.length;
    while (start < end && children[start] === before[start]) start += 1;
    const shift = before.length - end;
    while (
      end > start &&
      end + shift > start &&
      children[end - 1] === before[end - 1 + shift]
    ) {
      end -= 1;
    }
    const path = next.path(found.at)?.path ?? [];
    clamp(
      (index) => children[index],
      (index) => next.point([...path, index], 0, found.at.root),
      [[start, end + shift, start, end]]
    );
  }
  return steps;
}

/** Core plugin for block indentation and first-line indent properties. */
export const IndentPlugin =
  /*#__PURE__*/
  definePlugin<IndentPluginOptions>({
    build: ({ options }) => {
      const { initialState } = options as Readonly<{
        initialState?: Partial<IndentPluginOptions>;
      }>;
      const configuredIndentMax =
        initialState?.indentMax ?? options.indentMax ?? null;
      const { offset, unit } = resolveIndentOptions({
        ...options,
        ...initialState,
      });
      const targets = options.targetPlugins
        ? indentTargetTypes(options as Record<string, unknown>)
        : undefined;
      return [
        provide(pluginStoreFacet, {
          initialState: () => ({
            indentMax: configuredIndentMax,
            offset: initialState?.offset ?? options.offset ?? 24,
            unit: initialState?.unit ?? options.unit ?? 'px',
          }),
          key: 'indent',
        }),
        inject((element) => {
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
            return null;
          }
          const startPx =
            indentStart !== undefined
              ? `${indentStart}${unit}`
              : indentLevel > 0
                ? `${indentLevel * offset}${unit}`
                : undefined;
          const style: Record<string, string> = {};
          if (startPx) style.marginInlineStart = startPx;
          if (indentEnd !== undefined) {
            style.marginInlineEnd = `${indentEnd}${unit}`;
          }
          if (firstLineIndent !== undefined) {
            style.textIndent = `${firstLineIndent}${unit}`;
          }
          return {
            ...(indentLevel > 0
              ? { attrs: { 'data-indent': String(indentLevel) } }
              : {}),
            ...(Object.keys(style).length > 0 ? { style } : {}),
          };
        }, targets),
        provide(lifecycleFacet, {
          key: 'indent',
          mount: ({ editor }) => {
            const store = getPluginStore(editor, 'indent');
            return registerIndentStoreGetter(editor, () => store.get());
          },
        }),
        provide(contributionFacet, {
          id: LIST_MARKER,
          pluginKey: 'indent',
          value: readListMarker,
        }),
        ...(typeof configuredIndentMax === 'number' &&
        Number.isFinite(configuredIndentMax) &&
        configuredIndentMax >= 0
          ? [
              provide(correctionFacet, {
                check: (old, next, dirty) =>
                  clampIndent(old, next, dirty, configuredIndentMax),
                id: 'indent-max-clamp',
                // A block that goes can leave the ones below it too deep.
                scope: 'document',
                type: '*',
              }),
            ]
          : []),
        schemaContribution(
          {
            properties: {
              firstLineIndent: { kind: 'number' },
              indent: {
                kind: 'number',
                targets: indentSchemaTargets(
                  options as Record<string, unknown>
                ),
                validate: (v) =>
                  typeof v === 'number' && Number.isSafeInteger(v) && v > 0,
              },
              indentEnd: { kind: 'number' },
              indentStart: { kind: 'number' },
              tabStops: {
                kind: 'array',
                validate: (v) =>
                  Array.isArray(v) &&
                  normalizeParagraphTabStops(v).length === v.length,
              },
            },
          },
          'indent'
        ),
        keymap('indent', {
          'Shift+Tab': {
            handler: ({ editor }) => handleIndentKey(editor, true),
            keys: 'shift+tab',
          },
          Tab: {
            handler: ({ editor }) => handleIndentKey(editor, false),
            keys: 'tab',
          },
        }),
        override(Delete, ({ input, next, tx }) => {
          if (!input.backward) return next();
          const range = rangeOf(tx.state.selection);
          if (!range || !isCollapsed(range)) return next();
          const block = blockOf(tx);
          if (
            !block ||
            range.focus.pos !== block.start ||
            isIndentListBlock(block.node) ||
            (!block.node.indent && !block.node.indentStart)
          ) {
            return next();
          }
          const editor = editorOf(tx);
          return createIndentTxActions(
            tx,
            getIndentStoreOptions(editor)
          ).decrease({ at: block.key });
        }),
      ];
    },
    key: 'indent',
    options: {
      indentMax: null,
      offset: 24,
      unit: 'px',
    },
  });

export const handleIndentKey = (
  editor: Editor,
  backwards: boolean,
  options?: { readonly listOnly?: boolean }
): boolean => {
  const range = rangeOf(selectionOf(editor));
  if (!range) return false;
  const blocks = blocksIn(editor, range);
  if (blocks.some((b) => b.node.type === 'codeBlock')) return false;
  if (options?.listOnly && !blocks.some((b) => isIndentListBlock(b.node))) {
    return false;
  }
  const targets = indentTargetTypes(pluginOptions(editor, 'indent') ?? {});
  const canLift = facet(editor, contributionFacet).some(
    (c) => c.id === 'indent.blockquote-lift'
  );
  const selected = blocks.filter((b) =>
    options?.listOnly
      ? isIndentListBlock(b.node)
      : targets.includes(b.node.type) ||
        b.node.type === 'summary' ||
        isIndentListBlock(b.node)
  );
  if (!selected.length) return false;

  editor.update((tx) => {
    const actions = createIndentTxActions(tx, getIndentStoreOptions(editor));
    const lifted = new Set<NodeKey>();
    const visited = new Set<NodeKey>();
    for (const block of selected) {
      if (visited.has(block.key)) continue;
      const listed = isIndentListBlock(block.node);
      const depth = Math.max(1, num(block.node.indent));
      const parent = chainAt(tx, point(block.at, block.root)).at(-1);
      const shouldLift =
        backwards &&
        canLift &&
        parent?.node.type === 'blockquote' &&
        depth === 1;
      if (shouldLift && parent) lifted.add(parent.key);
      if (backwards && listed && depth === 1 && !shouldLift) continue;
      if (listed) {
        for (const child of siblingBlocks(tx.state, block, 1)) {
          if (num(child.node.indent) <= depth) break;
          visited.add(child.key);
        }
      }
      if (backwards) actions.decrease({ at: block.key });
      else actions.increase({ at: block.key });
    }
    for (const key of [...lifted].reverse()) {
      unwrap(tx, key);
    }
  });
  return true;
};
