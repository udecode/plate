import {
  countWork,
  type Descendant,
  type Editor,
  type ElementNode,
  getNodeAtDoc,
  getPluginLineage,
  isElementNode,
  type Location,
  type NodeKey,
  type Path,
  pathEquals,
  sameValue,
  type Selection as CoreSelection,
  type Transaction,
  blocksInsert,
  nodesBlock,
  nodesSet,
  pointsStart,
} from '../../core';
import { getSelectionRoot } from '../basic-styles/selection';
import { HeadingPlugin } from '../basic/heading';
import { applyListReleases, prepareListReleases } from './commands';
import { indentSiblings, lockedIndentTarget } from './indent-commands';
import { num } from './indent-options';
import {
  collectSameListTargets,
  isAncestorOrEqualPath,
  resolveListTargetBlocks,
} from './list-targets';
import {
  type DefaultListStyleScheme,
  isCompatibleListLevelLabel,
  isCompatibleListLevelStyle,
  isPlainListLevels,
  normalizeElementListKind,
  readListLevelsObj,
  resolveDefaultListStyle,
} from './markers';
import { readListMarker } from './numbering';

const freshListId = (): string => {
  const raw = globalThis.crypto?.randomUUID?.().replace(/-/g, '');
  return raw
    ? raw.slice(0, 10)
    : `l${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
};

const assignInsertedListId = (
  tx: Transaction,
  path: Path,
  listType: 'bulleted' | 'numbered' | 'task',
  root: string | undefined
) => {
  const siblings = indentSiblings(tx, path, root);
  const previous = siblings[(path.at(-1) ?? 0) - 1];
  const id =
    previous &&
    isElementNode(previous) &&
    normalizeElementListKind(previous) === listType
      ? previous.listId
      : freshListId();
  if (id !== undefined) nodesSet(tx, { listId: id }, { at: path, root });
};

export function createListUpdateActions(ctx: Record<string, unknown>) {
  const tx = ctx.tx as Transaction;
  return {
    clear: (options?: { at?: unknown; preserveProps?: boolean }) => {
      const sel = tx.selection();
      const root = getSelectionRoot(sel);
      const blocks = resolveListTargetBlocks(tx, options?.at ?? sel, root);
      let changed = false;
      for (const [node, path] of blocks) {
        if (lockedIndentTarget(node)) continue;
        const el = node;
        if (
          el.listStyleType !== undefined ||
          el.listType !== undefined ||
          el.type === 'list'
        ) {
          if (options?.preserveProps) {
            tx.tags.add('list:preserve-props');
          }
          nodesSet(
            tx,
            {
              ...(options?.preserveProps ? {} : { checked: undefined }),
              indent: undefined,
              listId: undefined,
              listLevels: undefined,
              listRestart: undefined,
              listStart: undefined,
              listStyle: undefined,
              listStyleType: undefined,
              listType: undefined,
              ...(el.type === 'list' ? { type: 'paragraph' } : {}),
            },
            { at: path, root }
          );
          changed = true;
        }
      }
      return changed;
    },
    continue: (opts?: { readonly at?: unknown }) => {
      const sel = tx.selection();
      const root = getSelectionRoot(sel);
      const blocks = resolveListTargetBlocks(
        tx,
        opts?.at !== undefined ? opts.at : sel,
        root
      );
      let changed = false;
      for (const [node, path] of blocks) {
        if (!isElementNode(node) || lockedIndentTarget(node)) continue;
        if (normalizeElementListKind(node) !== 'numbered') continue;
        const siblings = indentSiblings(tx, path, root);
        const idx = path.at(-1) ?? 0;
        for (let i = idx - 1; i >= 0; i--) {
          const prev = siblings[i];
          if (
            !isElementNode(prev) ||
            normalizeElementListKind(prev) !== 'numbered' ||
            prev.indent !== node.indent
          ) {
            continue;
          }
          if (prev.listId !== node.listId) {
            for (let j = idx; j < siblings.length; j++) {
              const next = siblings[j];
              if (
                !isElementNode(next) ||
                next.listId !== node.listId ||
                !next.listType
              ) {
                break;
              }
              if (lockedIndentTarget(next)) continue;
              nodesSet(
                tx,
                { listId: prev.listId },
                { at: [...path.slice(0, -1), j], root }
              );
              changed = true;
            }
          }
          break;
        }
        if (node.listRestart !== undefined || node.listStart !== undefined) {
          nodesSet(
            tx,
            { listRestart: undefined, listStart: undefined },
            { at: path, root }
          );
          changed = true;
        }
      }
      return changed;
    },
    insert: (
      props?: {
        readonly checked?: boolean;
        readonly indent?: number;
        readonly type?: string;
        readonly [key: string]: unknown;
      },
      opts?: {
        readonly after?: Location | NodeKey;
        readonly at?: Location | NodeKey;
        readonly before?: Location | NodeKey;
        readonly replaceEmpty?: boolean;
        readonly root?: string;
        readonly select?: boolean;
      }
    ) => {
      const rawType = props?.type ?? 'bulleted';
      const listType =
        rawType === 'task' || rawType === 'todo'
          ? 'task'
          : rawType === 'numbered' || rawType === 'decimal'
            ? 'numbered'
            : 'bulleted';
      const newNode: ElementNode = {
        ...(listType === 'task' ? { checked: props?.checked ?? false } : {}),
        children: [{ text: '' }],
        indent: typeof props?.indent === 'number' ? props.indent : 1,
        listType,
        type: 'paragraph',
      };
      const root = opts?.root ?? getSelectionRoot(tx.selection());
      const path = blocksInsert(tx, newNode, {
        replaceEmpty: true,
        ...opts,
        reuse: false,
        root,
      });
      if (!Array.isArray(path)) return false;
      assignInsertedListId(tx, path, listType, root);
      return true;
    },
    ordinal: (node: ElementNode) =>
      readListMarker(tx.children(), node)?.ordinal,
    restart: (opts?: { readonly at?: unknown; readonly start?: number }) => {
      const sel = tx.selection();
      const root = getSelectionRoot(sel);
      const startVal = opts?.start ?? 1;
      const blocks = resolveListTargetBlocks(
        tx,
        opts?.at !== undefined ? opts.at : sel,
        root
      );
      let changed = false;
      for (const [node, path] of blocks) {
        if (!isElementNode(node)) continue;
        if (normalizeElementListKind(node) !== 'numbered') continue;
        if (
          lockedIndentTarget(node) ||
          (ctx.editor as Editor).kit.pluginsOrdered.some(({ handle }) =>
            handle.spec.contributions?.some((raw) => {
              const contribution = raw as {
                point?: { id: string };
                value?: (node: ElementNode) => boolean;
              };
              return (
                contribution.point?.id === 'content.non-writable' &&
                contribution.value?.(node)
              );
            })
          )
        ) {
          continue;
        }
        if (node.listRestart !== startVal) {
          nodesSet(tx, { listRestart: startVal }, { at: path, root });
          changed = true;
        }
      }
      return changed;
    },
    set: (props?: {
      readonly checked?: boolean;
      readonly indent?: number;
      readonly levels?: unknown;
      readonly style?: string | null;
      readonly type?: string;
      readonly [key: string]: unknown;
    }) => {
      const sel = tx.selection();
      const root = getSelectionRoot(sel);
      const rawBlocks = resolveListTargetBlocks(tx, props?.at ?? sel, root);
      const validLevels =
        props?.levels === null
          ? null
          : isPlainListLevels(props?.levels)
            ? props.levels
            : undefined;
      const applyLevels = validLevels !== undefined;
      const currentTargetsAreTask = rawBlocks.some(
        ([el]) => isElementNode(el) && normalizeElementListKind(el) === 'task'
      );
      const targets =
        (!props?.at &&
          sel?.kind === 'text' &&
          pathEquals(sel.anchor.path, sel.focus.path) &&
          props?.style !== undefined) ||
        applyLevels ||
        props?.style === 'decimal-outline' ||
        ((props?.type === 'task' || currentTargetsAreTask) &&
          props?.style !== undefined)
          ? collectSameListTargets(tx, rawBlocks, root)
          : rawBlocks;
      const defaultLevelStyles = (
        (ctx.store ?? ctx.state) as
          | {
              get?: () => { defaultLevelStyles?: DefaultListStyleScheme };
            }
          | undefined
      )?.get?.()?.defaultLevelStyles;
      const splitIds = new Map<string, string>();
      const anonRunIds = new Map<string, string>();
      if (applyLevels && validLevels !== null && props?.type !== 'task') {
        const targetPathKeys = new Set<string>();
        const namedTargetIds = new Set<string>();
        const anonByParent = new Map<
          string,
          Array<readonly [number, string]>
        >();
        for (const [block, path] of targets) {
          if (lockedIndentTarget(block)) continue;
          const targetType =
            (props?.type as 'bulleted' | 'numbered' | 'task' | undefined) ??
            normalizeElementListKind(block);
          if (targetType !== 'bulleted' && targetType !== 'numbered') {
            continue;
          }
          const pathKey = path.join(',');
          targetPathKeys.add(pathKey);
          if (typeof block.listId === 'string' && block.listId.length > 0) {
            namedTargetIds.add(block.listId);
          } else {
            const parentKey = path.slice(0, -1).join(',');
            const list = anonByParent.get(parentKey) ?? [];
            list.push([path.at(-1) ?? 0, pathKey]);
            anonByParent.set(parentKey, list);
          }
        }
        if (namedTargetIds.size > 0) {
          const checkSplit = (
            nodes: readonly Descendant[],
            prefix: Path
          ): void => {
            for (let i = 0; i < nodes.length; i += 1) {
              const n = nodes[i];
              if (!isElementNode(n)) continue;
              const p = [...prefix, i];
              if (
                typeof n.listId === 'string' &&
                namedTargetIds.has(n.listId) &&
                !targetPathKeys.has(p.join(',')) &&
                !splitIds.has(n.listId)
              ) {
                splitIds.set(n.listId, freshListId());
              }
              if (n.children.length > 0) checkSplit(n.children, p);
            }
          };
          checkSplit(tx.children(root), []);
        }
        for (const entries of anonByParent.values()) {
          entries.sort((a, b) => a[0] - b[0]);
          let runId = '';
          let prevIndex = -2;
          for (const [idx, pathKey] of entries) {
            if (idx !== prevIndex + 1) runId = freshListId();
            anonRunIds.set(pathKey, runId);
            prevIndex = idx;
          }
        }
      }
      let changed = false;
      for (const [el, path] of targets) {
        if (
          (props?.type !== undefined || props?.indent !== undefined) &&
          !tx.schema.property(el.type, 'indent')
        ) {
          continue;
        }
        if (lockedIndentTarget(el)) continue;
        const patch: Record<string, unknown> = {};
        const pathKey = path.join(',');
        const currentKind = normalizeElementListKind(el);
        const effectiveType =
          (props?.type as 'bulleted' | 'numbered' | 'task' | undefined) ??
          currentKind;
        if (effectiveType === 'bulleted' || effectiveType === 'numbered') {
          if (typeof el.listId === 'string' && splitIds.has(el.listId)) {
            patch.listId = splitIds.get(el.listId);
          } else if (anonRunIds.has(pathKey)) {
            patch.listId = anonRunIds.get(pathKey);
          }
        }
        if (props?.type !== undefined) {
          patch.listType = props.type;
          if (typeof el.indent !== 'number' || el.indent <= 0) {
            patch.indent = 1;
          }
        }
        if (applyLevels) {
          if (effectiveType === 'bulleted' || effectiveType === 'numbered') {
            patch.listLevels = validLevels ?? undefined;
          } else if (el.listLevels !== undefined) {
            patch.listLevels = undefined;
          }
        } else if (
          el.listLevels !== undefined &&
          (effectiveType === 'task' ||
            (props?.type !== undefined &&
              currentKind !== undefined &&
              effectiveType !== currentKind))
        ) {
          patch.listLevels = undefined;
        }
        if (props?.indent !== undefined) {
          patch.indent = props.indent;
        }
        const nextDepth = Math.max(
          1,
          typeof (patch.indent ?? el.indent) === 'number' &&
            ((patch.indent ?? el.indent) as number) > 0
            ? Math.floor((patch.indent ?? el.indent) as number)
            : 1
        );
        const nextLevels =
          'listLevels' in patch
            ? readListLevelsObj(patch.listLevels)
            : readListLevelsObj(el.listLevels);
        const nextLevelRule = nextLevels?.[String(nextDepth)];
        if (props?.style !== undefined) {
          if (effectiveType === 'task') {
            patch.listStyle =
              props.style === 'no-strikethrough'
                ? 'no-strikethrough'
                : undefined;
          } else if (props.style === null) {
            patch.listStyle = undefined;
            patch.listStyleType = undefined;
          } else {
            const inheritedStyle =
              effectiveType &&
              isCompatibleListLevelStyle(effectiveType, nextLevelRule?.style)
                ? nextLevelRule?.style
                : effectiveType
                  ? resolveDefaultListStyle(
                      effectiveType,
                      nextDepth,
                      defaultLevelStyles
                    )
                  : undefined;
            const hasLevelLabel = Boolean(
              effectiveType &&
              isCompatibleListLevelLabel(effectiveType, nextLevelRule?.label)
            );
            const matchesDefault =
              ((effectiveType === 'numbered' && props.style === 'decimal') ||
                (effectiveType === 'bulleted' && props.style === 'disc')) &&
              inheritedStyle === props.style &&
              !hasLevelLabel;
            patch.listStyle = matchesDefault ? undefined : props.style;
          }
        } else if (
          props?.type === 'task' &&
          el.listStyle !== undefined &&
          el.listStyle !== 'no-strikethrough'
        ) {
          patch.listStyle = undefined;
        }
        if (props?.checked !== undefined) {
          patch.checked = props.checked;
        } else if (props?.type === 'task' && el.checked === undefined) {
          patch.checked = false;
        } else if (
          props?.type !== undefined &&
          props.type !== 'task' &&
          el.checked !== undefined
        ) {
          patch.checked = undefined;
        }
        if (
          Object.entries(patch).some(
            ([key, value]) => !sameValue(el[key], value)
          )
        ) {
          changed = true;
          nodesSet(tx, patch, { at: path, root });
        }
      }
      return changed;
    },
    toggle: (opts?: {
      readonly at?: Path | CoreSelection;
      readonly type?: string;
    }) => {
      const sel = tx.selection();
      const root =
        opts?.at && 'kind' in opts.at
          ? (getSelectionRoot(opts.at) ?? (ctx.editor as Editor).state.root)
          : (getSelectionRoot(sel) ?? (ctx.editor as Editor).state.root);
      const rawType = opts?.type ?? 'bulleted';
      const listType =
        rawType === 'task' || rawType === 'todo'
          ? 'task'
          : rawType === 'numbered' || rawType === 'decimal'
            ? 'numbered'
            : 'bulleted';
      const blocks = resolveListTargetBlocks(tx, opts?.at ?? sel, root);
      const ed = ctx.editor as Editor;
      const releases = prepareListReleases(ed, tx, blocks, root);
      if (!releases) return false;
      let batchListId: string | undefined;
      const allocateBatchListId = (): string => {
        if (!batchListId) {
          batchListId = freshListId();
        }
        return batchListId;
      };
      if (!opts?.at && blocks.length === 1) {
        const [node, path] = blocks[0];
        const current = normalizeElementListKind(node);
        const heading = ed?.kit.pluginsByKey.get('heading');
        const realHeading =
          heading &&
          getPluginLineage(heading.handle) === getPluginLineage(HeadingPlugin);
        if (
          current &&
          current !== listType &&
          !(realHeading && node.type === 'heading')
        ) {
          const siblings = indentSiblings(tx, path, root);
          const at = path.at(-1) ?? 0;
          for (const dir of [-1, 1]) {
            for (let i = at + dir; i >= 0 && i < siblings.length; i += dir) {
              const sib = siblings[i];
              if (
                !isElementNode(sib) ||
                normalizeElementListKind(sib) !== current ||
                sib.listId !== node.listId ||
                sib.indent !== node.indent ||
                (realHeading && sib.type === 'heading')
              ) {
                break;
              }
              const boundary = dir === 1 ? sib : siblings[i + 1];
              if (
                isElementNode(boundary) &&
                (boundary.listRestart !== undefined ||
                  boundary.listStart !== undefined)
              ) {
                break;
              }
              blocks.push([sib, [...path.slice(0, -1), i]]);
            }
          }
        }
      }
      let converted = false;
      for (const [node, path] of blocks) {
        if (!tx.schema.property(node.type, 'indent')) continue;
        if (releases.some((r) => isAncestorOrEqualPath(r.container[1], path))) {
          continue;
        }
        const curKind = normalizeElementListKind(node);
        if (curKind === listType) {
          nodesSet(
            tx,
            {
              checked: undefined,
              indent: num(node.indent) > 1 ? num(node.indent) - 1 : undefined,
              listId: undefined,
              listLevels: undefined,
              listRestart: undefined,
              listStart: undefined,
              listStyle: undefined,
              listStyleType: undefined,
              listType: undefined,
            },
            { at: path, root }
          );
        } else {
          let resolvedListId =
            typeof node.listId === 'string' && node.listId.length > 0
              ? node.listId
              : undefined;
          if (!resolvedListId) {
            const parentPath = path.slice(0, -1);
            const idx = path.at(-1) ?? 0;
            const parent =
              parentPath.length === 0
                ? { children: tx.children(root) }
                : getNodeAtDoc(tx.getValue(), parentPath, root);
            const siblings =
              parent && 'children' in parent && Array.isArray(parent.children)
                ? (parent.children as readonly Descendant[])
                : [];
            for (const sibIdx of [idx - 1, idx + 1]) {
              countWork('list.adopt');
              const sib = siblings[sibIdx];
              if (
                sib &&
                isElementNode(sib) &&
                normalizeElementListKind(sib) === listType &&
                typeof sib.listId === 'string' &&
                sib.listId.length > 0
              ) {
                resolvedListId = sib.listId;
                break;
              }
            }
          }
          nodesSet(
            tx,
            {
              ...(listType === 'task'
                ? { checked: Boolean(node.checked) }
                : { checked: undefined }),
              indent:
                typeof node.indent === 'number' && node.indent > 0
                  ? node.indent + (curKind ? 0 : 1)
                  : 1,
              listId: resolvedListId ?? allocateBatchListId(),
              listType,
            },
            { at: path, root }
          );
        }
        converted = true;
      }
      applyListReleases(tx, releases, listType, allocateBatchListId, root);
      return converted || releases.length > 0;
    },
    upsert: (
      props?: {
        readonly checked?: boolean;
        readonly indent?: number;
        readonly listType?: 'bulleted' | 'numbered' | 'task' | (string & {});
        readonly type?: 'bulleted' | 'numbered' | 'task' | (string & {});
        readonly [key: string]: unknown;
      },
      opts?: {
        readonly after?: Location | NodeKey;
        readonly at?: Location | NodeKey;
        readonly before?: Location | NodeKey;
        readonly replaceEmpty?: boolean;
        readonly root?: string;
        readonly select?: boolean;
      }
    ) => {
      const rawType = props?.type ?? props?.listType ?? 'bulleted';
      const listType =
        rawType === 'task' || rawType === 'todo'
          ? 'task'
          : rawType === 'numbered' || rawType === 'decimal'
            ? 'numbered'
            : 'bulleted';
      const newNode: ElementNode = {
        ...(listType === 'task' ? { checked: props?.checked ?? false } : {}),
        children: [{ text: '' }],
        indent:
          typeof props?.indent === 'number' && props.indent > 0
            ? props.indent
            : 1,
        listType,
        type: 'paragraph',
      };
      const selRoot = getSelectionRoot(tx.selection());
      const root = opts?.root ?? selRoot;
      const currentBlock =
        !opts?.after &&
        !opts?.before &&
        !opts?.at &&
        (opts?.root === undefined || opts.root === selRoot)
          ? nodesBlock(tx)
          : undefined;
      if (
        currentBlock &&
        isElementNode(currentBlock[0]) &&
        normalizeElementListKind(currentBlock[0]) === listType
      ) {
        if (opts?.select) {
          const point = pointsStart(tx, currentBlock[1], root);
          if (point) {
            tx.setSelection({
              anchor: point,
              focus: point,
              kind: 'text',
              ...(root ? { root } : {}),
            });
          }
        }
        return true;
      }
      const inserted = blocksInsert(tx, newNode, {
        ...(currentBlock ? { after: currentBlock[1] } : {}),
        replaceEmpty: true,
        ...opts,
        root,
      });
      if (!Array.isArray(inserted)) return false;
      assignInsertedListId(tx, inserted, listType, root);
      return true;
    },
  };
}
