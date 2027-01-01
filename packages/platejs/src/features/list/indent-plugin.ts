import {
  blocksIn,
  chainAt,
  contributionFacet,
  correctionFacet,
  definePlugin,
  Delete,
  type Doc,
  type Editor,
  facet,
  inject,
  isElementNode,
  keymap,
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
import { blockStartingAtCaret, siblingBlocks } from '../../core/read';
import {
  isDepth,
  LIST_MARKER,
  num,
  resolveIndentOptions,
} from '../../html/engine/list';
import { normalizeParagraphTabStops } from '../basic-styles/paragraph';
import {
  indentTargetTypes,
  isIndentListBlock,
  lockedIndentTarget,
  shiftIndent,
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
      const { offset, unit } = resolveIndentOptions(options);
      const targets = options.targetPlugins
        ? indentTargetTypes(options)
        : undefined;
      return [
        provide(pluginStoreFacet, {
          initialState: () => ({
            indentMax: configuredIndentMax,
            offset,
            unit,
          }),
          key: 'indent',
        }),
        inject(
          (element) => {
            const finite = (v: unknown) =>
              Number.isFinite(v) ? num(v) : undefined;
            const level = Math.max(0, num(element.indent));
            const start = finite(element.indentStart);
            const end = finite(element.indentEnd);
            const first = finite(element.firstLineIndent) || undefined;
            if (!level && start === undefined && end === undefined && !first) {
              return null;
            }
            const style: Record<string, string> = {};
            if (start !== undefined || level > 0) {
              style.marginInlineStart = `${start ?? level * offset}${unit}`;
            }
            if (end !== undefined) style.marginInlineEnd = `${end}${unit}`;
            if (first !== undefined) style.textIndent = `${first}${unit}`;
            return {
              ...(level > 0 && { attrs: { 'data-indent': String(level) } }),
              ...(Object.keys(style).length > 0 && { style }),
            };
          },
          targets,
          ['indent', 'indentStart', 'indentEnd', 'firstLineIndent']
        ),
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
                targets: indentTargetTypes(options),
                validate: isDepth,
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
          const block = input.backward && blockStartingAtCaret(tx);
          if (
            !block ||
            isIndentListBlock(block.node) ||
            (!block.node.indent && !block.node.indentStart)
          ) {
            return next();
          }
          return shiftIndent(tx, -1, { at: block.key });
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
      shiftIndent(tx, backwards ? -1 : 1, { at: block.key });
    }
    for (const key of [...lifted].reverse()) unwrap(tx, key);
  });
  return true;
};
