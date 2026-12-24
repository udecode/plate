import {
  type Editor,
  type Descendant,
  type Path,
  type Transaction,
  type ElementNode,
  countWork,
  sameValue,
  type Selection as CoreSelection,
  isElementNode,
  nodesBlocks,
  nodesGet,
  nodesPath,
  nodesSet,
  selectionGet,
} from '../../core';
import {
  indentTargetTypes,
  num,
  resolveIndentOptions,
} from '../../html/list-shared';
import { normalizeParagraphTabStops } from '../basic-styles/paragraph';
import { getSelectionRoot } from '../basic-styles/selection';

export { indentTargetTypes };

export type BlockCorrection = {
  editor: Editor;
  node: Descendant;
  path: Path;
  tx: Transaction;
  root?: string;
};
/** Flat options for targeting blocks in `BaseIndentPlugin` updates. */
export type IndentChangeOptions = Readonly<{
  readonly at?: unknown;
  readonly match?: (node: ElementNode, path: Path) => boolean;
  readonly mode?: 'all' | 'highest' | 'lowest';
  readonly root?: string;
}>;

/** Continuous paragraph indent fields in CSS pixels (`px`). */
export type ParagraphIndentInput = Readonly<{
  readonly firstLineIndent?: number | null;
  readonly indentEnd?: number | null;
  readonly indentStart?: number | null;
}>;

export const isIndentListBlock = (block: ElementNode): boolean => {
  countWork('indent.listScan');
  return block.listType !== undefined || block.listStyleType !== undefined;
};

const resolveIndentRoot = (
  opts: IndentChangeOptions | undefined,
  sel: CoreSelection | null
): string | undefined => {
  if (opts?.root !== undefined) return opts.root;
  const at = opts?.at;
  if (at && typeof at === 'object' && !Array.isArray(at) && 'root' in at) {
    const atRoot = (at as { readonly root?: unknown }).root;
    if (typeof atRoot === 'string') return atRoot;
  }
  return getSelectionRoot(sel);
};

const isIndentTargetBlock = (
  tx: Transaction,
  block: ElementNode,
  rawOptions: unknown
): boolean => {
  if (tx.schema.property(block.type, 'indent')) return true;
  if (tx.schema.element(block.type)) return false;
  const optsObj =
    rawOptions && typeof rawOptions === 'object'
      ? (rawOptions as Record<string, unknown>)
      : {};
  return (
    indentTargetTypes(optsObj).includes(block.type) || isIndentListBlock(block)
  );
};

const resolveIndentTargets = (
  tx: Transaction,
  opts?: IndentChangeOptions
): Readonly<{
  root: string | undefined;
  targets: ReadonlyArray<readonly [ElementNode, Path]>;
}> => {
  const sel = selectionGet(tx);
  const root = resolveIndentRoot(opts, sel);
  let at = opts?.at ?? sel ?? undefined;
  if (typeof at === 'string' || typeof at === 'number') {
    const resolvedPath = nodesPath(tx, at as unknown as string, root);
    if (!resolvedPath) return { root, targets: [] };
    at = resolvedPath;
  }
  if (at !== undefined) {
    const rawTargets = nodesBlocks(tx, {
      at: at as any,
      mode: opts?.mode ?? 'lowest',
      ...(root !== undefined ? { root } : {}),
    });
    const targets = rawTargets.filter(
      (entry): entry is readonly [ElementNode, Path] => isElementNode(entry[0])
    );
    if (targets.length > 0 || opts?.at !== undefined) {
      const normalized = targets.map((entry) => {
        const [node, path] = entry;
        if (node.type === 'summary' && path.length > 1) {
          const parent = nodesGet(tx, path.slice(0, -1), root);
          if (
            parent &&
            isElementNode(parent[0]) &&
            parent[0].type === 'details'
          ) {
            return [parent[0], parent[1]] as const;
          }
        }
        return entry;
      });
      const match = opts?.match;
      return {
        root,
        targets: match
          ? normalized.filter(([node, path]) => match(node, path))
          : normalized,
      };
    }
  }
  return { root, targets: [] };
};

export const indentSiblings = (tx: Transaction, path: Path, root?: string) => {
  if (path.length === 1) return tx.children(root);
  const parent = nodesGet(tx, path.slice(0, -1), root)?.[0];
  return parent && isElementNode(parent) ? parent.children : [];
};
const listFamilyCache = new WeakMap<
  readonly Descendant[],
  readonly boolean[]
>();

const computeListFamilyFlags = (
  siblings: readonly Descendant[]
): readonly boolean[] => {
  const flags: boolean[] = new Array(siblings.length);
  const stack: Array<{ readonly depth: number; readonly isList: boolean }> = [];
  for (let i = 0; i < siblings.length; i += 1) {
    const sibling = siblings[i];
    if (!isElementNode(sibling)) {
      stack.length = 0;
      flags[i] = false;
      continue;
    }
    const depth = num(sibling.indent);
    while (stack.length > 0 && (stack.at(-1)?.depth ?? -1) >= depth) {
      stack.pop();
    }
    const isMember =
      isIndentListBlock(sibling) ||
      (depth > 1 && Boolean(stack.at(-1)?.isList));
    flags[i] = isMember;
    stack.push({ depth, isList: isMember });
  }
  return flags;
};

export const inListFamily = (
  tx: Transaction,
  node: ElementNode,
  path: Path,
  root?: string
) => {
  if (isIndentListBlock(node)) return true;
  if (num(node.indent) <= 1) return false;
  const siblings = indentSiblings(tx, path, root);
  let flags = listFamilyCache.get(siblings);
  if (!flags) {
    flags = computeListFamilyFlags(siblings);
    listFamilyCache.set(siblings, flags);
  }
  const index = path.at(-1) ?? 0;
  return Boolean(flags[index]);
};
export const lockedIndentTarget = (node: Descendant): boolean =>
  isElementNode(node) &&
  (node.locked === true || node.children.some(lockedIndentTarget));
export const indentSchemaTargets = (
  options: Record<string, unknown>,
  listOptions?: Record<string, unknown>
) => {
  if (options.targetPlugins || !listOptions) return indentTargetTypes(options);
  return listOptions.targetPlugins
    ? indentTargetTypes(listOptions)
    : ['paragraph', 'image'];
};
const listExitProps = {
  checked: undefined,
  indent: undefined,
  listId: undefined,
  listLevels: undefined,
  listRestart: undefined,
  listStart: undefined,
  listStyle: undefined,
  listStyleType: undefined,
  listType: undefined,
};
const siblingListStyle = (
  node: ElementNode,
  siblings: readonly Descendant[],
  at: number,
  depth: number
) => {
  for (let distance = 1; distance < siblings.length; distance++) {
    for (const i of [at - distance, at + distance]) {
      const sibling = siblings[i];
      if (
        sibling &&
        isElementNode(sibling) &&
        sibling.listType === node.listType &&
        sibling.listId === node.listId &&
        num(sibling.indent, 1) === depth
      ) {
        return sibling.listStyle;
      }
    }
  }
  return undefined;
};

export const createIndentTxActions = (tx: Transaction, options: unknown) => {
  const rawSettings = () =>
    typeof options === 'function' ? options() : options;
  const settings = () => resolveIndentOptions(rawSettings());
  const set = (level: number, opts?: IndentChangeOptions): boolean => {
    if (!Number.isSafeInteger(level)) return false;
    const { root, targets } = resolveIndentTargets(tx, opts);
    const rawOpts = rawSettings();
    const indent =
      Math.min(settings().indentMax, Math.max(0, level)) || undefined;
    const pathsToUpdate: Path[] = [];
    for (const [block, path] of targets) {
      if (
        !isIndentTargetBlock(tx, block, rawOpts) ||
        lockedIndentTarget(block) ||
        inListFamily(tx, block, path, root)
      ) {
        continue;
      }
      if (block.indent === indent && block.indentStart === undefined) continue;
      pathsToUpdate.push(path);
    }
    for (const path of pathsToUpdate) {
      nodesSet(tx, { indent, indentStart: undefined }, { at: path, root });
    }
    return pathsToUpdate.length > 0;
  };
  const clear = (opts?: IndentChangeOptions): boolean => {
    const { root, targets } = resolveIndentTargets(tx, opts);
    const updates: Array<readonly [Path, Record<string, undefined>]> = [];
    for (const [block, path] of targets) {
      if (lockedIndentTarget(block)) continue;
      const inList = inListFamily(tx, block, path, root);
      if (
        block.firstLineIndent === undefined &&
        (inList || block.indent === undefined) &&
        block.indentEnd === undefined &&
        block.indentStart === undefined
      ) {
        continue;
      }
      updates.push([
        path,
        {
          firstLineIndent: undefined,
          ...(inList ? {} : { indent: undefined }),
          indentEnd: undefined,
          indentStart: undefined,
        },
      ]);
    }
    for (const [path, patch] of updates) {
      nodesSet(tx, patch, { at: path, root });
    }
    return updates.length > 0;
  };
  const shift = (delta: 1 | -1, opts?: IndentChangeOptions): boolean => {
    const { root, targets } = resolveIndentTargets(tx, opts);
    const rawOpts = rawSettings();
    const { indentMax, offset } = settings();
    const seen = new Set<string>();
    let changed = false;
    for (const [block, path] of targets) {
      if (
        seen.has(path.join(',')) ||
        !isIndentTargetBlock(tx, block, rawOpts) ||
        lockedIndentTarget(block)
      ) {
        continue;
      }
      const listed = isIndentListBlock(block);
      if (
        !listed &&
        delta > 0 &&
        typeof block.indentStart === 'number' &&
        indentMax < Number.MAX_SAFE_INTEGER &&
        block.indentStart >= indentMax * offset
      ) {
        continue;
      }
      const current =
        typeof block.indentStart === 'number'
          ? (delta === 1 ? Math.floor : Math.ceil)(block.indentStart / offset)
          : Math.max(listed ? 1 : 0, num(block.indent));
      if (!listed && current === 0 && delta < 0) continue;
      if (
        !listed &&
        delta > 0 &&
        current >= indentMax &&
        inListFamily(tx, block, path, root)
      ) {
        continue;
      }
      const family: Array<readonly [ElementNode, Path, number]> = [
        [block, path, current],
      ];
      const siblings = indentSiblings(tx, path, root);
      if (listed) {
        for (let i = (path.at(-1) ?? 0) + 1; i < siblings.length; i++) {
          countWork('list.siblingWalk');
          const child = siblings[i];
          if (!isElementNode(child) || num(child.indent) <= current) break;
          family.push([child, [...path.slice(0, -1), i], num(child.indent)]);
        }
      }
      for (const [, p] of family) seen.add(p.join(','));
      if (
        listed &&
        family.some(
          ([member, , level]) =>
            lockedIndentTarget(member) || (delta > 0 && level >= indentMax)
        )
      ) {
        continue;
      }
      for (const [member, p, level] of family) {
        const next = Math.max(
          0,
          delta === 1 ? Math.min(indentMax, level + 1) : level - 1
        );
        if (next === level && member.indentStart === undefined) continue;
        const patch: Record<string, unknown> =
          next === 0 && isIndentListBlock(member)
            ? listExitProps
            : { indent: next || undefined, indentStart: undefined };
        if (next && isIndentListBlock(member) && !member.listLevels) {
          patch.listStyle = siblingListStyle(
            member,
            siblings,
            p.at(-1) ?? 0,
            next
          );
        }
        nodesSet(tx, patch, { at: p, root });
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
    const { root, targets } = resolveIndentTargets(tx, opts);
    if (targets.length === 0) return false;
    const rawOpts = rawSettings();
    const { indentMax, offset } = settings();
    const maxStartPx =
      indentMax < Number.MAX_SAFE_INTEGER ? indentMax * offset : Infinity;
    const updates: Array<readonly [Path, Record<string, unknown>]> = [];

    for (const [block, path] of targets) {
      if (
        !isIndentTargetBlock(tx, block, rawOpts) ||
        lockedIndentTarget(block)
      ) {
        continue;
      }
      const inList = inListFamily(tx, block, path, root);
      const nextPatch: Record<string, unknown> = {};

      if (patch.indentStart !== undefined) {
        const isClear =
          patch.indentStart === null ||
          (typeof patch.indentStart === 'number' &&
            Number.isFinite(patch.indentStart) &&
            patch.indentStart <= 0);
        if (isClear) {
          nextPatch.indentStart = undefined;
          if (!inList) nextPatch.indent = undefined;
        } else if (
          !inList &&
          typeof patch.indentStart === 'number' &&
          Number.isFinite(patch.indentStart) &&
          patch.indentStart > 0
        ) {
          const clamped = Math.min(patch.indentStart, maxStartPx);
          nextPatch.indentStart = clamped > 0 ? clamped : undefined;
          nextPatch.indent = undefined;
        }
      }

      if (patch.indentEnd !== undefined) {
        const isClear =
          patch.indentEnd === null ||
          (typeof patch.indentEnd === 'number' &&
            Number.isFinite(patch.indentEnd) &&
            patch.indentEnd <= 0);
        if (isClear) {
          nextPatch.indentEnd = undefined;
        } else if (
          typeof patch.indentEnd === 'number' &&
          Number.isFinite(patch.indentEnd) &&
          patch.indentEnd > 0
        ) {
          nextPatch.indentEnd = patch.indentEnd;
        }
      }

      if (patch.firstLineIndent !== undefined) {
        if (patch.firstLineIndent === null || patch.firstLineIndent === 0) {
          nextPatch.firstLineIndent = undefined;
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
          ([key, value]) => !sameValue(block[key], value)
        )
      ) {
        updates.push([path, nextPatch]);
      }
    }

    for (const [path, nextPatch] of updates) {
      nodesSet(tx, nextPatch, { at: path, root });
    }

    return updates.length > 0;
  };

  const setTabStops = (stops: unknown, opts?: IndentChangeOptions): boolean => {
    const { root, targets } = resolveIndentTargets(tx, opts);
    if (targets.length === 0) return false;
    const rawOpts = rawSettings();
    const normalized = normalizeParagraphTabStops(stops);
    let changed = false;

    for (const [block, path] of targets) {
      if (
        !isIndentTargetBlock(tx, block, rawOpts) ||
        lockedIndentTarget(block)
      ) {
        continue;
      }
      const existing = normalizeParagraphTabStops(block.tabStops);
      const unchanged =
        existing.length === normalized.length &&
        existing.every(
          (stop, index) =>
            stop.alignment === normalized[index]?.alignment &&
            stop.positionPx === normalized[index]?.positionPx
        );
      if (
        unchanged &&
        (normalized.length > 0 || block.tabStops === undefined)
      ) {
        continue;
      }
      nodesSet(
        tx,
        { tabStops: normalized.length > 0 ? normalized : undefined },
        { at: path, root }
      );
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
