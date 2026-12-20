import {
  type Editor,
  type Descendant,
  type Path,
  type Transaction,
  type ElementNode,
  countWork,
  type Selection as CoreSelection,
  isElementNode,
} from '../../core';
import { normalizeParagraphTabStops } from '../basic-styles/paragraph';
import { getSelectionRoot } from '../basic-styles/selection';
import { num, resolveIndentOptions } from './indent-options';

export type BlockCorrection = {
  editor: Editor;
  node: Descendant;
  path: Path;
  tx: Transaction;
  root?: string;
};
type IndentCommandOptions = Readonly<{
  readonly at?: unknown;
  readonly mode?: 'all' | 'highest' | 'lowest';
  readonly root?: string;
}>;

type ParagraphIndentPatch = Readonly<{
  readonly firstLineIndent?: number | null;
  readonly indentEnd?: number | null;
  readonly indentStart?: number | null;
}>;

export const isIndentListBlock = (block: ElementNode): boolean => {
  countWork('indent.listScan');
  return block.listType !== undefined || block.listStyleType !== undefined;
};

const resolveIndentRoot = (
  opts: IndentCommandOptions | undefined,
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

const resolveIndentTargets = (
  tx: Transaction,
  opts?: IndentCommandOptions
): Readonly<{
  root: string | undefined;
  targets: ReadonlyArray<readonly [ElementNode, Path]>;
}> => {
  const sel = tx.selection();
  const root = resolveIndentRoot(opts, sel);
  const at = opts?.at ?? sel ?? undefined;
  if (at !== undefined) {
    const rawTargets = tx.nodes.blocks({
      at: at as any,
      mode: opts?.mode ?? 'lowest',
      ...(root !== undefined ? { root } : {}),
    });
    const targets = rawTargets.filter(
      (entry): entry is readonly [ElementNode, Path] => isElementNode(entry[0])
    );
    if (targets.length > 0 || opts?.at !== undefined) {
      return {
        root,
        targets: targets.map((entry) => {
          const [node, path] = entry;
          if (node.type === 'summary' && path.length > 1) {
            const parent = tx.nodes.get(path.slice(0, -1), root);
            if (
              parent &&
              isElementNode(parent[0]) &&
              parent[0].type === 'details'
            ) {
              return [parent[0], parent[1]] as const;
            }
          }
          return entry;
        }),
      };
    }
  }
  return { root, targets: [] };
};

export const indentSiblings = (tx: Transaction, path: Path, root?: string) => {
  if (path.length === 1) return tx.children(root);
  const parent = tx.nodes.get(path.slice(0, -1), root)?.[0];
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
export const indentTargetTypes = (options: Record<string, unknown>) =>
  Array.isArray(options.targetPlugins)
    ? options.targetPlugins.map((t) => (typeof t === 'string' ? t : t.key))
    : ['paragraph'];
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
  const settings = () =>
    resolveIndentOptions(typeof options === 'function' ? options() : options);
  const set = (level: number, opts?: IndentCommandOptions): boolean => {
    if (!Number.isSafeInteger(level)) return false;
    const { root, targets } = resolveIndentTargets(tx, opts);
    const indent =
      Math.min(settings().indentMax, Math.max(0, level)) || undefined;
    const pathsToUpdate: Path[] = [];
    for (const [block, path] of targets) {
      if (lockedIndentTarget(block) || inListFamily(tx, block, path, root)) {
        continue;
      }
      if (block.indent === indent && block.indentStart === undefined) continue;
      pathsToUpdate.push(path);
    }
    for (const path of pathsToUpdate) {
      tx.setNodeProps(path, { indent, indentStart: undefined }, root);
    }
    return pathsToUpdate.length > 0;
  };
  const clear = (opts?: IndentCommandOptions): boolean => {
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
      tx.setNodeProps(path, patch, root);
    }
    return updates.length > 0;
  };
  const shift = (delta: 1 | -1, opts?: IndentCommandOptions): boolean => {
    const { root, targets } = resolveIndentTargets(tx, opts);
    const { indentMax, offset } = settings();
    const seen = new Set<string>();
    let changed = false;
    for (const [block, path] of targets) {
      if (seen.has(path.join(',')) || lockedIndentTarget(block)) continue;
      const listed = isIndentListBlock(block);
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
        tx.setNodeProps(p, patch, root);
        changed = true;
      }
    }
    return changed;
  };
  const increase = (opts?: IndentCommandOptions) => shift(1, opts);
  const decrease = (opts?: IndentCommandOptions) => shift(-1, opts);
  const setParagraphIndent = (
    patch: ParagraphIndentPatch,
    opts?: IndentCommandOptions
  ): boolean => {
    const { root, targets } = resolveIndentTargets(tx, opts);
    if (targets.length === 0) return false;
    let changed = false;

    for (const [block, path] of targets) {
      const inList = isIndentListBlock(block);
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
          nextPatch.indentStart = patch.indentStart;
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

      if (Object.keys(nextPatch).length > 0) {
        tx.setNodeProps(path, nextPatch, root);
        changed = true;
      }
    }

    return changed;
  };

  const setTabStops = (
    stops: unknown,
    opts?: IndentCommandOptions
  ): boolean => {
    const { root, targets } = resolveIndentTargets(tx, opts);
    if (targets.length === 0) return false;
    const normalized = normalizeParagraphTabStops(stops);
    let changed = false;

    for (const [block, path] of targets) {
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
      tx.setNodeProps(
        path,
        { tabStops: normalized.length > 0 ? normalized : undefined },
        root
      );
      changed = true;
    }

    return changed;
  };

  return {
    clear,
    decrease,
    increase,
    indent: increase,
    outdent: decrease,
    set,
    setParagraphIndent,
    setTabStops,
  };
};
