import {
  type Block,
  blocksIn,
  chainAt,
  type EditorState,
  type ElementNode,
  elementOf,
  facet,
  isElementNode,
  type Json,
  type NodeJSON,
  type NodeKey,
  point,
  type Props,
  schemaFacet,
  setProps,
  type Span,
  type Transaction,
} from '../../core';
import { siblingBlocks } from '../../core/read';
import {
  indentTargetTypes,
  num,
  resolveIndentOptions,
} from '../../html/engine/list';
import { normalizeParagraphTabStops } from '../basic-styles/paragraph';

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

const isIndentTargetBlock = (
  tx: Transaction,
  block: ElementNode,
  rawOptions: unknown
): boolean => {
  const schema = facet(tx, schemaFacet);
  const propSpecs = schema.properties.get('indent');
  if (propSpecs?.some((s) => !s.targets || s.targets.includes(block.type))) {
    return true;
  }
  const optsObj =
    rawOptions && typeof rawOptions === 'object'
      ? (rawOptions as Record<string, unknown>)
      : {};
  return (
    indentTargetTypes(optsObj).includes(block.type) || isIndentListBlock(block)
  );
};

export const lockedIndentTarget = (node: NodeJSON): boolean =>
  isElementNode(node) &&
  (node.locked === true || node.children.some(lockedIndentTarget));

export const indentSchemaTargets = (
  options: Record<string, unknown>,
  listOptions?: Record<string, unknown>
): string[] => {
  if (options.targetPlugins || !listOptions) return indentTargetTypes(options);
  return listOptions.targetPlugins
    ? indentTargetTypes(listOptions)
    : ['paragraph', 'image'];
};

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

function resolveIndentTargets(
  tx: Transaction,
  opts?: IndentChangeOptions
): readonly Block[] {
  let raw: readonly Block[];
  if (typeof opts?.at === 'string') {
    const b = elementOf(tx, opts.at);
    raw = b ? [b] : [];
  } else {
    raw = blocksIn(tx, opts?.at);
  }
  const normalized = raw.map((block) => {
    if (block.node.type === 'summary') {
      const parent = chainAt(tx, point(block.at, block.root)).at(-1);
      if (parent && parent.node.type === 'details') return parent;
    }
    return block;
  });
  const matchFn = opts?.match;
  return matchFn
    ? normalized.filter((b) => matchFn(b.node, b.key))
    : normalized;
}

export const createIndentTxActions = (tx: Transaction, options: unknown) => {
  const rawSettings = () =>
    typeof options === 'function' ? options() : options;
  const settings = () => resolveIndentOptions(rawSettings());

  const set = (level: number, opts?: IndentChangeOptions): boolean => {
    if (!Number.isSafeInteger(level)) return false;
    const targets = resolveIndentTargets(tx, opts);
    const rawOpts = rawSettings();
    const indent = Math.min(settings().indentMax, Math.max(0, level)) || null;
    let changed = false;
    for (const block of targets) {
      if (
        !isIndentTargetBlock(tx, block.node, rawOpts) ||
        lockedIndentTarget(block.node) ||
        inListFamily(tx, block)
      ) {
        continue;
      }
      if (
        (block.node.indent ?? null) === indent &&
        block.node.indentStart === undefined
      ) {
        continue;
      }
      setProps(tx, block.key, { indent, indentStart: null });
      changed = true;
    }
    return changed;
  };

  const clear = (opts?: IndentChangeOptions): boolean => {
    const targets = resolveIndentTargets(tx, opts);
    let changed = false;
    for (const block of targets) {
      if (lockedIndentTarget(block.node)) continue;
      const inList = inListFamily(tx, block);
      if (
        block.node.firstLineIndent === undefined &&
        (inList || block.node.indent === undefined) &&
        block.node.indentEnd === undefined &&
        block.node.indentStart === undefined
      ) {
        continue;
      }
      setProps(tx, block.key, {
        firstLineIndent: null,
        ...(inList ? {} : { indent: null }),
        indentEnd: null,
        indentStart: null,
      });
      changed = true;
    }
    return changed;
  };

  const shift = (delta: 1 | -1, opts?: IndentChangeOptions): boolean => {
    const targets = resolveIndentTargets(tx, opts);
    const rawOpts = rawSettings();
    const { indentMax, offset } = settings();
    const seen = new Set<NodeKey>();
    let changed = false;

    for (const block of targets) {
      if (
        seen.has(block.key) ||
        !isIndentTargetBlock(tx, block.node, rawOpts) ||
        lockedIndentTarget(block.node)
      ) {
        continue;
      }
      const listed = isIndentListBlock(block.node);
      if (
        !listed &&
        delta > 0 &&
        typeof block.node.indentStart === 'number' &&
        indentMax < Number.MAX_SAFE_INTEGER &&
        block.node.indentStart >= indentMax * offset
      ) {
        continue;
      }
      const current =
        typeof block.node.indentStart === 'number'
          ? (delta === 1 ? Math.floor : Math.ceil)(
              block.node.indentStart / offset
            )
          : Math.max(listed ? 1 : 0, num(block.node.indent));
      if (!listed && current === 0 && delta < 0) continue;
      if (
        !listed &&
        delta > 0 &&
        current >= indentMax &&
        inListFamily(tx, block)
      ) {
        continue;
      }

      const siblingAt = siblingsAround(tx.state, block);
      const family: Array<readonly [Block, number, number]> = [
        [block, 0, current],
      ];
      if (listed) {
        for (let i = 1; ; i += 1) {
          const child = siblingAt(i);
          if (!child || num(child.node.indent) <= current) break;
          family.push([child, i, num(child.node.indent)]);
        }
      }
      for (const [member] of family) seen.add(member.key);
      if (
        listed &&
        family.some(
          ([member, , level]) =>
            lockedIndentTarget(member.node) || (delta > 0 && level >= indentMax)
        )
      ) {
        continue;
      }
      for (const [member, at, level] of family) {
        const next = Math.max(
          0,
          delta === 1 ? Math.min(indentMax, level + 1) : level - 1
        );
        if (next === level && member.node.indentStart === undefined) continue;
        const patch: Record<string, Json> =
          next === 0 && isIndentListBlock(member.node)
            ? { ...listExitProps }
            : { indent: next || null, indentStart: null };
        if (next && isIndentListBlock(member.node) && !member.node.listLevels) {
          const style = siblingListStyle(member.node, siblingAt, at, next);
          patch.listStyle = style ?? null;
        }
        setProps(tx, member.key, patch);
        changed = true;
      }
    }
    return changed;
  };

  const increase = (opts?: IndentChangeOptions) => shift(1, opts);
  const decrease = (opts?: IndentChangeOptions) => shift(-1, opts);

  const setParagraphIndent = (
    patch: ParagraphIndentInput,
    opts?: IndentChangeOptions
  ): boolean => {
    const targets = resolveIndentTargets(tx, opts);
    if (!targets.length) return false;
    const rawOpts = rawSettings();
    const { indentMax, offset } = settings();
    const maxStartPx =
      indentMax < Number.MAX_SAFE_INTEGER ? indentMax * offset : Infinity;
    let changed = false;

    for (const block of targets) {
      if (
        !isIndentTargetBlock(tx, block.node, rawOpts) ||
        lockedIndentTarget(block.node)
      ) {
        continue;
      }
      const inList = inListFamily(tx, block);
      const nextPatch: Record<string, Json> = {};

      if (patch.indentStart !== undefined) {
        const isClear =
          patch.indentStart === null ||
          (typeof patch.indentStart === 'number' &&
            Number.isFinite(patch.indentStart) &&
            patch.indentStart <= 0);
        if (isClear) {
          nextPatch.indentStart = null;
          if (!inList) nextPatch.indent = null;
        } else if (
          !inList &&
          typeof patch.indentStart === 'number' &&
          Number.isFinite(patch.indentStart) &&
          patch.indentStart > 0
        ) {
          const clamped = Math.min(patch.indentStart, maxStartPx);
          nextPatch.indentStart = clamped > 0 ? clamped : null;
          nextPatch.indent = null;
        }
      }

      if (patch.indentEnd !== undefined) {
        const isClear =
          patch.indentEnd === null ||
          (typeof patch.indentEnd === 'number' &&
            Number.isFinite(patch.indentEnd) &&
            patch.indentEnd <= 0);
        if (isClear) nextPatch.indentEnd = null;
        else if (
          typeof patch.indentEnd === 'number' &&
          Number.isFinite(patch.indentEnd) &&
          patch.indentEnd > 0
        ) {
          nextPatch.indentEnd = patch.indentEnd;
        }
      }

      if (patch.firstLineIndent !== undefined) {
        if (patch.firstLineIndent === null || patch.firstLineIndent === 0) {
          nextPatch.firstLineIndent = null;
        } else if (
          !inList &&
          typeof patch.firstLineIndent === 'number' &&
          Number.isFinite(patch.firstLineIndent) &&
          patch.firstLineIndent !== 0
        ) {
          nextPatch.firstLineIndent = patch.firstLineIndent;
        }
      }

      if (
        Object.entries(nextPatch).some(
          ([key, value]) => (block.node[key] ?? null) !== value
        )
      ) {
        setProps(tx, block.key, nextPatch);
        changed = true;
      }
    }
    return changed;
  };

  const setTabStops = (stops: unknown, opts?: IndentChangeOptions): boolean => {
    const targets = resolveIndentTargets(tx, opts);
    if (!targets.length) return false;
    const rawOpts = rawSettings();
    const normalized = normalizeParagraphTabStops(stops);
    let changed = false;

    for (const block of targets) {
      if (
        !isIndentTargetBlock(tx, block.node, rawOpts) ||
        lockedIndentTarget(block.node)
      ) {
        continue;
      }
      const existing = normalizeParagraphTabStops(block.node.tabStops);
      const unchanged =
        existing.length === normalized.length &&
        existing.every(
          (stop, index) =>
            stop.alignment === normalized[index]?.alignment &&
            stop.positionPx === normalized[index]?.positionPx
        );
      if (
        unchanged &&
        (normalized.length > 0 || block.node.tabStops === undefined)
      ) {
        continue;
      }
      setProps(tx, block.key, {
        tabStops:
          normalized.length > 0 ? (normalized as unknown as Json) : null,
      });
      changed = true;
    }
    return changed;
  };

  return {
    clear,
    decrease,
    increase,
    set,
    setParagraphIndent,
    setTabStops,
  };
};
