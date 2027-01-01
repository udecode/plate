import {
  type Block,
  chainAt,
  editorOf,
  type EditorState,
  type ElementNode,
  facet,
  getPluginStore,
  isElementNode,
  type Json,
  type NodeJSON,
  type NodeKey,
  pluginOptions,
  point,
  type Props,
  schemaFacet,
  setProps,
  type Span,
  type Transaction,
} from '../../core';
import { sameJson } from '../../core/json';
import { siblingBlocks } from '../../core/read';
import {
  indentTargetTypes,
  num,
  resolveIndentOptions,
} from '../../html/engine/list';
import { normalizeParagraphTabStops } from '../basic-styles/paragraph';
import { selectedBlocks } from '../basic/block-utils';

export { indentTargetTypes };

/** Flat options for targeting blocks in `IndentPlugin` updates. */
export type IndentChangeOptions = Readonly<{
  readonly at?: NodeKey | Span;
  readonly match?: (node: ElementNode, key: NodeKey) => boolean;
  readonly mode?: 'all' | 'highest' | 'lowest';
  readonly root?: string;
}>;

/** Continuous paragraph indent fields in CSS pixels (`px`). */
export type ParagraphIndentInput = Readonly<{
  readonly firstLineIndent?: number | null;
  readonly indentEnd?: number | null;
  readonly indentStart?: number | null;
}>;

export const isIndentListBlock = (block: ElementNode): boolean =>
  block.listType !== undefined || block.listStyleType !== undefined;

export const lockedIndentTarget = (node: NodeJSON): boolean =>
  isElementNode(node) &&
  (node.locked === true || node.children.some(lockedIndentTarget));

const listExitProps: Props = {
  checked: null,
  indent: null,
  listId: null,
  listLevels: null,
  listRestart: null,
  listStart: null,
  listStyle: null,
  listStyleType: null,
  listType: null,
};

function inListFamily(tx: Transaction, block: Block): boolean {
  if (isIndentListBlock(block.node)) return true;
  const depth = num(block.node.indent);
  if (depth <= 1) return false;
  for (const { node } of siblingBlocks(tx.state, block, -1)) {
    if (num(node.indent) < depth) return isIndentListBlock(node);
  }
  return false;
}

type SiblingAt = (distance: number) => Block | undefined;
/** Reads the siblings of a block by their distance from it, which is negative for those before it. */
function siblingsAround(state: EditorState, block: Block): SiblingAt {
  const side = (to: -1 | 1) => ({
    found: [] as Block[],
    rest: siblingBlocks(state, block, to),
  });
  const [before, after] = [side(-1), side(1)];
  return (distance) => {
    if (distance === 0) return block;
    const { found, rest } = distance < 0 ? before : after;
    while (found.length < Math.abs(distance)) {
      const { value } = rest.next();
      if (!value) return undefined;
      found.push(value);
    }
    return found[Math.abs(distance) - 1];
  };
}

const siblingListStyle = (
  node: ElementNode,
  siblingAt: SiblingAt,
  at: number,
  depth: number
): Json | undefined => {
  for (let distance = 1; ; distance += 1) {
    const near = [at - distance, at + distance].flatMap(
      (each) => siblingAt(each)?.node ?? []
    );
    if (!near.length) return undefined;
    const match = near.find(
      ({ indent, listId, listType }) =>
        listType === node.listType &&
        listId === node.listId &&
        num(indent, 1) === depth
    );
    if (match) return match.listStyle;
  }
};

/** The blocks that an update is for, without the locked ones. A summary stands for the details around it. */
const unlockedBlocks = (tx: Transaction, opts?: IndentChangeOptions) =>
  selectedBlocks(tx, opts?.at)
    .map((block) => {
      if (block.node.type !== 'summary') return block;
      const parent = chainAt(tx, point(block.at, block.root)).at(-1);
      return parent?.node.type === 'details' ? parent : block;
    })
    .filter(
      ({ key, node }) =>
        (opts?.match?.(node, key) ?? true) && !lockedIndentTarget(node)
    );
/** Those of them that can have an indent. */
function indentedBlocks(tx: Transaction, opts?: IndentChangeOptions) {
  const own = indentTargetTypes(pluginOptions(editorOf(tx), 'indent') ?? {});
  const specs = facet(tx, schemaFacet).properties.get('indent') ?? [];
  return unlockedBlocks(tx, opts).filter(
    ({ node }) =>
      specs.some(({ targets }) => targets?.includes(node.type) ?? true) ||
      own.includes(node.type) ||
      isIndentListBlock(node)
  );
}
const limitsOf = (tx: Transaction) =>
  resolveIndentOptions(getPluginStore(editorOf(tx), 'indent').get());

/** Writes the properties that differ. Returns whether there were any. */
function patchEach(
  tx: Transaction,
  blocks: readonly Block[],
  patchOf: (block: Block) => Props | null
): boolean {
  let changed = false;
  for (const block of blocks) {
    const patch = patchOf(block);
    if (
      patch &&
      Object.entries(patch).some(
        ([name, value]) => (block.node[name] ?? null) !== value
      )
    ) {
      setProps(tx, block.key, patch);
      changed = true;
    }
  }
  return changed;
}

export function setIndent(
  tx: Transaction,
  level: number,
  opts?: IndentChangeOptions
): boolean {
  if (!Number.isSafeInteger(level)) return false;
  const indent = Math.min(limitsOf(tx).indentMax, Math.max(0, level)) || null;
  return patchEach(tx, indentedBlocks(tx, opts), (block) =>
    inListFamily(tx, block) ? null : { indent, indentStart: null }
  );
}

export const clearIndent = (
  tx: Transaction,
  opts?: IndentChangeOptions
): boolean =>
  patchEach(tx, unlockedBlocks(tx, opts), (block) => ({
    firstLineIndent: null,
    ...(!inListFamily(tx, block) && { indent: null }),
    indentEnd: null,
    indentStart: null,
  }));

export function shiftIndent(
  tx: Transaction,
  delta: 1 | -1,
  opts?: IndentChangeOptions
): boolean {
  const { indentMax, offset } = limitsOf(tx);
  const most = delta > 0 ? indentMax : Infinity;
  const seen = new Set<NodeKey>();
  let changed = false;
  for (const block of indentedBlocks(tx, opts)) {
    if (seen.has(block.key)) continue;
    const { indent, indentStart } = block.node;
    const listed = isIndentListBlock(block.node);
    const isMeasured = typeof indentStart === 'number';
    const current = isMeasured
      ? (delta > 0 ? Math.floor : Math.ceil)(indentStart / offset)
      : Math.max(listed ? 1 : 0, num(indent));
    if (
      !listed &&
      (delta < 0
        ? current === 0
        : current >= most && (isMeasured || inListFamily(tx, block)))
    ) {
      continue;
    }
    const siblingAt = siblingsAround(tx.state, block);
    const family = [{ at: 0, level: current, member: block }];
    if (listed) {
      for (let at = 1; ; at += 1) {
        const member = siblingAt(at);
        const level = num(member?.node.indent);
        if (!member || level <= current) break;
        family.push({ at, level, member });
      }
    }
    for (const { member } of family) seen.add(member.key);
    if (
      listed &&
      family.some(
        ({ level, member }) => level >= most || lockedIndentTarget(member.node)
      )
    ) {
      continue;
    }
    for (const { at, level, member } of family) {
      const { node } = member;
      const next = Math.max(0, Math.min(most, level + delta));
      if (next === level && node.indentStart === undefined) continue;
      const isItem = isIndentListBlock(node);
      setProps(
        tx,
        member.key,
        isItem && !next
          ? listExitProps
          : {
              indent: next || null,
              indentStart: null,
              ...(isItem &&
                !node.listLevels && {
                  listStyle:
                    siblingListStyle(node, siblingAt, at, next) ?? null,
                }),
            }
      );
      changed = true;
    }
  }
  return changed;
}

/** Whether a length says something. Null takes the one that is there away, as 0 does. */
const isSize = (size: number | null | undefined) =>
  size === null || Number.isFinite(size);
export function setParagraphIndent(
  tx: Transaction,
  { firstLineIndent, indentEnd, indentStart }: ParagraphIndentInput,
  opts?: IndentChangeOptions
): boolean {
  const { indentMax, offset } = limitsOf(tx);
  const start = Math.max(0, indentStart ?? 0);
  return patchEach(tx, indentedBlocks(tx, opts), (block) => {
    const inList = inListFamily(tx, block);
    return {
      ...(isSize(indentStart) &&
        !(inList && start) && {
          indentStart: Math.min(start, indentMax * offset) || null,
          ...(!inList && { indent: null }),
        }),
      ...(isSize(indentEnd) && {
        indentEnd: Math.max(0, indentEnd ?? 0) || null,
      }),
      ...(isSize(firstLineIndent) &&
        !(inList && firstLineIndent) && {
          firstLineIndent: firstLineIndent || null,
        }),
    };
  });
}

export function setTabStops(
  tx: Transaction,
  given: unknown,
  opts?: IndentChangeOptions
): boolean {
  const stops = normalizeParagraphTabStops(given) as unknown as Json[];
  return patchEach(tx, indentedBlocks(tx, opts), ({ node: { tabStops } }) =>
    stops.length && sameJson(normalizeParagraphTabStops(tabStops), stops)
      ? null
      : { tabStops: stops.length ? stops : null }
  );
}
