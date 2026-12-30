import {
  allBlocks,
  type Block,
  blockOf,
  contributionFacet,
  type Editor,
  type ElementNode,
  facet,
  isCollapsed,
  type Json,
  type NodeKey,
  point,
  rangeOf,
  schemaFacet,
  select,
  setProps,
  type Span,
  type Transaction,
  valueOf,
} from '../../core';
import { num } from '../../html/engine/list';
import { type BlockUpsertOptions, upsertBlockInTx } from '../basic/block-utils';
import { lockedIndentTarget, resolveIndentSiblings } from './indent-commands';
import {
  collectSameListTargets,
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

const supportsIndent = (tx: Transaction, type: string): boolean => {
  const specs = facet(tx, schemaFacet).properties.get('indent');
  if (!specs) return type === 'paragraph' || type === 'heading';
  return specs.some((s) => !s.targets || s.targets.includes(type));
};

const assignInsertedListId = (
  tx: Transaction,
  block: Block,
  listType: 'bulleted' | 'numbered' | 'task'
) => {
  const { index, siblings } = resolveIndentSiblings(tx, block);
  const previous = index > 0 ? siblings[index - 1] : undefined;
  const id =
    previous && normalizeElementListKind(previous.node) === listType
      ? previous.node.listId
      : freshListId();
  if (id !== undefined) setProps(tx, block.key, { listId: id });
};

export function createListUpdateActions(ctx: {
  readonly editor: Editor;
  readonly store?: {
    readonly get: () => { defaultLevelStyles?: DefaultListStyleScheme };
  };
  readonly tx: Transaction;
}) {
  const { editor, store, tx } = ctx;

  return {
    clear: (options?: {
      readonly at?: NodeKey | Span;
      readonly preserveProps?: boolean;
    }): boolean => {
      const blocks = resolveListTargetBlocks(tx, options?.at);
      let changed = false;
      for (const block of blocks) {
        if (lockedIndentTarget(block.node)) continue;
        const el = block.node;
        if (
          el.listStyleType !== undefined ||
          el.listType !== undefined ||
          el.type === 'list'
        ) {
          setProps(tx, block.key, {
            ...(options?.preserveProps ? {} : { checked: null }),
            indent: null,
            listId: null,
            listLevels: null,
            listRestart: null,
            listStart: null,
            listStyle: null,
            listStyleType: null,
            listType: null,
            ...(el.type === 'list' ? { type: 'paragraph' } : {}),
          });
          changed = true;
        }
      }
      return changed;
    },

    continue: (opts?: { readonly at?: NodeKey | Span }): boolean => {
      const blocks = resolveListTargetBlocks(tx, opts?.at);
      let changed = false;
      for (const block of blocks) {
        if (lockedIndentTarget(block.node)) continue;
        if (normalizeElementListKind(block.node) !== 'numbered') continue;
        const { index, siblings } = resolveIndentSiblings(tx, block);
        for (let i = index - 1; i >= 0; i -= 1) {
          const prev = siblings[i];
          if (
            !prev ||
            normalizeElementListKind(prev.node) !== 'numbered' ||
            prev.node.indent !== block.node.indent
          ) {
            continue;
          }
          if (prev.node.listId !== block.node.listId) {
            for (let j = index; j < siblings.length; j += 1) {
              const next = siblings[j];
              if (
                !next ||
                next.node.listId !== block.node.listId ||
                !next.node.listType
              ) {
                break;
              }
              if (lockedIndentTarget(next.node)) continue;
              setProps(tx, next.key, { listId: prev.node.listId ?? null });
              changed = true;
            }
          }
          break;
        }
        if (
          block.node.listRestart !== undefined ||
          block.node.listStart !== undefined
        ) {
          setProps(tx, block.key, { listRestart: null, listStart: null });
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
        readonly [key: string]: Json | undefined;
      },
      opts?: BlockUpsertOptions
    ): boolean => {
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
      const ok = upsertBlockInTx(tx, newNode, {
        replaceEmpty: true,
        ...opts,
        reuse: false,
      });
      if (!ok) return false;
      const inserted = blockOf(tx);
      if (inserted) assignInsertedListId(tx, inserted, listType);
      return true;
    },

    ordinal: (node: ElementNode) =>
      readListMarker(valueOf(tx).children, node)?.ordinal,

    restart: (opts?: {
      readonly at?: NodeKey | Span;
      readonly start?: number;
    }): boolean => {
      const startVal = opts?.start ?? 1;
      const blocks = resolveListTargetBlocks(tx, opts?.at);
      let changed = false;
      for (const block of blocks) {
        if (normalizeElementListKind(block.node) !== 'numbered') continue;
        if (
          lockedIndentTarget(block.node) ||
          facet(editor, contributionFacet).some(
            (c) =>
              c.id === 'content.non-writable' &&
              typeof c.value === 'function' &&
              (c.value as (node: ElementNode) => boolean)(block.node)
          )
        ) {
          continue;
        }
        if (block.node.listRestart !== startVal) {
          setProps(tx, block.key, { listRestart: startVal });
          changed = true;
        }
      }
      return changed;
    },

    set: (props?: {
      readonly at?: NodeKey | Span;
      readonly checked?: boolean;
      readonly indent?: number;
      readonly levels?: unknown;
      readonly style?: string | null;
      readonly type?: string;
      readonly [key: string]: unknown;
    }): boolean => {
      const range = rangeOf(tx.state.selection);
      const rawBlocks = resolveListTargetBlocks(tx, props?.at);
      const validLevels =
        props?.levels === null
          ? null
          : isPlainListLevels(props?.levels)
            ? props.levels
            : undefined;
      const applyLevels = validLevels !== undefined;
      const currentTargetsAreTask = rawBlocks.some(
        (b) => normalizeElementListKind(b.node) === 'task'
      );
      const targets =
        (!props?.at &&
          range &&
          isCollapsed(range) &&
          props?.style !== undefined) ||
        applyLevels ||
        props?.style === 'decimal-outline' ||
        ((props?.type === 'task' || currentTargetsAreTask) &&
          props?.style !== undefined)
          ? collectSameListTargets(tx, rawBlocks)
          : rawBlocks;
      const defaultLevelStyles = store?.get()?.defaultLevelStyles;
      const splitIdByOld = new Map<string, string>();
      let freshAnonListId: string | undefined;
      if (applyLevels && validLevels !== null) {
        const root = targets[0]?.root;
        const targetKeys = new Set(targets.map((b) => b.key));
        const targetKindById = new Map<string, Set<string>>();
        for (const b of targets) {
          const id =
            typeof b.node.listId === 'string' && b.node.listId.length > 0
              ? b.node.listId
              : undefined;
          const kind =
            (props?.type as 'bulleted' | 'numbered' | 'task' | undefined) ??
            normalizeElementListKind(b.node);
          if (id && (kind === 'bulleted' || kind === 'numbered')) {
            let kinds = targetKindById.get(id);
            if (!kinds) {
              kinds = new Set();
              targetKindById.set(id, kinds);
            }
            kinds.add(kind);
          }
        }
        if (targetKindById.size > 0) {
          for (const other of allBlocks(tx, root)) {
            if (targetKeys.has(other.key)) continue;
            const otherId =
              typeof other.node.listId === 'string' &&
              other.node.listId.length > 0
                ? other.node.listId
                : undefined;
            if (!otherId || !targetKindById.has(otherId)) continue;
            const otherKind = normalizeElementListKind(other.node);
            if (
              otherKind &&
              !targetKindById.get(otherId)?.has(otherKind) &&
              !splitIdByOld.has(otherId)
            ) {
              splitIdByOld.set(otherId, freshListId());
            }
          }
        }
      }
      let changed = false;

      for (const block of targets) {
        const el = block.node;
        if (
          (props?.type !== undefined || props?.indent !== undefined) &&
          !supportsIndent(tx, el.type)
        ) {
          continue;
        }
        if (lockedIndentTarget(el)) continue;
        const patch: Record<string, Json> = {};
        const currentKind = normalizeElementListKind(el);
        const effectiveType =
          (props?.type as 'bulleted' | 'numbered' | 'task' | undefined) ??
          currentKind;
        if (props?.type !== undefined) {
          patch.listType = props.type;
          if (typeof el.indent !== 'number' || el.indent <= 0) {
            patch.indent = 1;
          }
        }
        if (applyLevels) {
          if (effectiveType === 'bulleted' || effectiveType === 'numbered') {
            patch.listLevels = (validLevels ?? null) as Json;
            if (validLevels !== null) {
              const curId =
                typeof el.listId === 'string' && el.listId.length > 0
                  ? el.listId
                  : undefined;
              if (curId && splitIdByOld.has(curId)) {
                patch.listId = splitIdByOld.get(curId) ?? null;
              } else if (!curId) {
                freshAnonListId ??= freshListId();
                patch.listId = freshAnonListId;
              }
            }
          } else if (el.listLevels !== undefined) {
            patch.listLevels = null;
          }
        } else if (
          el.listLevels !== undefined &&
          (effectiveType === 'task' ||
            (props?.type !== undefined &&
              currentKind !== undefined &&
              effectiveType !== currentKind))
        ) {
          patch.listLevels = null;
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
              props.style === 'no-strikethrough' ? 'no-strikethrough' : null;
          } else if (props.style === null) {
            patch.listStyle = null;
            patch.listStyleType = null;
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
            patch.listStyle = matchesDefault ? null : props.style;
          }
        } else if (
          props?.type === 'task' &&
          el.listStyle !== undefined &&
          el.listStyle !== 'no-strikethrough'
        ) {
          patch.listStyle = null;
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
          patch.checked = null;
        }
        if (
          Object.entries(patch).some(
            ([key, value]) => (el[key] ?? null) !== value
          )
        ) {
          setProps(tx, block.key, patch);
          changed = true;
        }
      }
      return changed;
    },

    toggle: (opts?: {
      readonly at?: NodeKey | Span;
      readonly type?: string;
    }): boolean => {
      const rawType = opts?.type ?? 'bulleted';
      const listType =
        rawType === 'task' || rawType === 'todo'
          ? 'task'
          : rawType === 'numbered' || rawType === 'decimal'
            ? 'numbered'
            : 'bulleted';
      const blocks = [...resolveListTargetBlocks(tx, opts?.at)];
      if (!blocks.length) return false;
      let batchListId: string | undefined;
      const allocateBatchListId = (): string => {
        if (!batchListId) batchListId = freshListId();
        return batchListId;
      };

      if (!opts?.at && blocks.length === 1) {
        const block = blocks[0];
        if (block) {
          const current = normalizeElementListKind(block.node);
          const realHeading = facet(editor, contributionFacet).some(
            (c) => c.id === 'heading.canonical'
          );
          if (
            current &&
            current !== listType &&
            !(realHeading && block.node.type === 'heading')
          ) {
            const { index, siblings } = resolveIndentSiblings(tx, block);
            for (const dir of [-1, 1]) {
              for (
                let i = index + dir;
                i >= 0 && i < siblings.length;
                i += dir
              ) {
                const sib = siblings[i];
                if (
                  !sib ||
                  normalizeElementListKind(sib.node) !== current ||
                  sib.node.listId !== block.node.listId ||
                  sib.node.indent !== block.node.indent ||
                  (realHeading && sib.node.type === 'heading')
                ) {
                  break;
                }
                const boundary = dir === 1 ? sib : siblings[i + 1];
                if (
                  boundary &&
                  (boundary.node.listRestart !== undefined ||
                    boundary.node.listStart !== undefined)
                ) {
                  break;
                }
                blocks.push(sib);
              }
            }
          }
        }
      }

      let converted = false;
      for (const block of blocks) {
        const { node } = block;
        if (!supportsIndent(tx, node.type) || lockedIndentTarget(node)) {
          continue;
        }
        const curKind = normalizeElementListKind(node);
        if (curKind === listType) {
          setProps(tx, block.key, {
            checked: null,
            indent: num(node.indent) > 1 ? num(node.indent) - 1 : null,
            listId: null,
            listLevels: null,
            listRestart: null,
            listStart: null,
            listStyle: null,
            listStyleType: null,
            listType: null,
          });
        } else {
          let resolvedListId =
            typeof node.listId === 'string' && node.listId.length > 0
              ? node.listId
              : undefined;
          if (!resolvedListId) {
            const { index, siblings } = resolveIndentSiblings(tx, block);
            for (const sibIdx of [index - 1, index + 1]) {
              const sib = siblings[sibIdx];
              if (
                sib &&
                normalizeElementListKind(sib.node) === listType &&
                typeof sib.node.listId === 'string' &&
                sib.node.listId.length > 0
              ) {
                resolvedListId = sib.node.listId;
                break;
              }
            }
          }
          setProps(tx, block.key, {
            ...(listType === 'task'
              ? { checked: Boolean(node.checked) }
              : { checked: null }),
            indent:
              typeof node.indent === 'number' && node.indent > 0
                ? node.indent + (curKind ? 0 : 1)
                : 1,
            listId: resolvedListId ?? allocateBatchListId(),
            listType,
          });
        }
        converted = true;
      }
      return converted;
    },

    upsert: (
      props?: {
        readonly checked?: boolean;
        readonly indent?: number;
        readonly listType?: 'bulleted' | 'numbered' | 'task' | (string & {});
        readonly type?: 'bulleted' | 'numbered' | 'task' | (string & {});
        readonly [key: string]: Json | undefined;
      },
      opts?: BlockUpsertOptions
    ): boolean => {
      const rawType = props?.type ?? props?.listType ?? 'bulleted';
      const listType =
        rawType === 'task' || rawType === 'todo'
          ? 'task'
          : rawType === 'numbered' || rawType === 'decimal'
            ? 'numbered'
            : 'bulleted';
      const currentBlock =
        !opts?.after && !opts?.before && !opts?.at ? blockOf(tx) : null;
      if (
        currentBlock &&
        normalizeElementListKind(currentBlock.node) === listType
      ) {
        if (opts?.select) {
          select(tx, point(currentBlock.start, currentBlock.root));
        }
        return true;
      }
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
      const ok = upsertBlockInTx(tx, newNode, {
        replaceEmpty: true,
        ...opts,
      });
      if (!ok) return false;
      const inserted = blockOf(tx) ?? allBlocks(tx, opts?.root).at(-1);
      if (inserted) assignInsertedListId(tx, inserted, listType);
      return true;
    },
  };
}
