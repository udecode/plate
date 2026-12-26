import type { ReactNode, RefObject } from 'react';

import {
  blockCount as plateBlockCount,
  type Descendant,
  type Editor,
  isTextNode,
  nodeKey,
  type NodeKey,
  type Path,
  pathCompare,
  pathEquals,
  type Point,
} from '../../../core';
import type { EditableSiblingProps } from '../../../react/primitives';
import {
  SYNC_INTERNAL_PORT,
  type SyncApi,
  type SyncRemoteCursor,
} from '../../../sync';
import { getOrCreateHubSyncApi } from '../../../sync/sync-hub.internal';

/** Context passed to custom sync React mapping callbacks with editor and sync API. */
export interface SyncReactMapContext {
  readonly api: SyncApi;
  readonly editor: Editor;
}

/** Context providing decoration metadata to sync decoration attribute mappers. */
export interface SyncReactDecorationContext {
  readonly decoration: Readonly<{
    attributes?: Readonly<Record<string, unknown>>;
    key: string;
  }>;
}

/** Context providing the editable ref to sync before/after editable slot renderers. */
export interface SyncReactSlotContext {
  readonly editableRef: RefObject<HTMLDivElement | null>;
}

/** Decorations and editable slot overrides returned by sync React configuration mappers. */
export interface SyncReactMappedConfig {
  readonly decorate?: Readonly<{
    attributes?: (
      ctx: SyncReactDecorationContext
    ) => Readonly<Record<string, unknown>> | undefined;
  }>;
  readonly slots?: Readonly<{
    afterEditable?: (ctx: SyncReactSlotContext) => ReactNode;
    beforeEditable?: (ctx: SyncReactSlotContext) => ReactNode;
  }>;
}

export type SyncReactMapper = (
  ctx: SyncReactMapContext
) => SyncReactMappedConfig;

export function renderMappedSlot(
  mappers: readonly SyncReactMapper[],
  slotName: 'afterEditable' | 'beforeEditable',
  slotProps: EditableSiblingProps
): ReactNode {
  const { editableRef, editor } = slotProps;
  if (!editor || mappers.length === 0) return null;
  const api = getOrCreateHubSyncApi(editor, SYNC_INTERNAL_PORT);
  const rendered: ReactNode[] = [];
  for (const fn of mappers) {
    const node = fn({ api, editor }).slots?.[slotName]?.({ editableRef });
    if (node !== undefined && node !== null) rendered.push(node);
  }
  return rendered.length > 0 ? rendered : null;
}

function serializeDecorationStyle(style: Record<string, unknown>): string {
  const parts: string[] = [];
  for (const [k, v] of Object.entries(style)) {
    if (
      v === undefined ||
      v === null ||
      v === '' ||
      (typeof v !== 'string' &&
        typeof v !== 'number' &&
        typeof v !== 'boolean' &&
        typeof v !== 'bigint')
    ) {
      continue;
    }
    const cssKey = k.startsWith('--')
      ? k
      : k.replace(/[A-Z]/g, (m) => `-${m.toLowerCase()}`);
    parts.push(`${cssKey}:${String(v)}`);
  }
  return parts.join(';');
}

function normalizeRemoteRoot(root: string | undefined): string | undefined {
  return !root || root === 'main' ? undefined : root;
}

function readRemoteSelectionRoot(
  sel: SyncRemoteCursor['selection']
): string | undefined {
  if (!sel) return undefined;
  const rawRoot =
    (sel as { readonly root?: string }).root ??
    (sel.anchor as { readonly root?: string }).root;
  return rawRoot !== undefined ? normalizeRemoteRoot(rawRoot) : undefined;
}

function readActiveRemoteSelectionSnapshot(
  editor: Editor,
  includeMeta: boolean
): {
  readonly blockRanges: ReadonlyArray<readonly [number, number]>;
  readonly signature: string;
} {
  const api = getOrCreateHubSyncApi(editor, SYNC_INTERNAL_PORT);
  const remoteList = api.remoteCursors();
  if (remoteList.length === 0) {
    return { blockRanges: [], signature: '' };
  }
  const viewRoot = normalizeRemoteRoot(editor?.state.root);
  const blockRanges: Array<readonly [number, number]> = [];
  const parts: string[] = [];
  for (const cursor of remoteList) {
    const sel = cursor.selection;
    if (!sel?.anchor || !sel?.focus) continue;
    const selRoot = readRemoteSelectionRoot(sel);
    if (selRoot !== viewRoot) continue;
    const cmp =
      pathCompare(sel.anchor.path, sel.focus.path) ||
      sel.anchor.offset - sel.focus.offset;
    if (cmp === 0) continue;
    const [start, end] =
      cmp <= 0 ? [sel.anchor, sel.focus] : [sel.focus, sel.anchor];
    const startBlock = start.path[0];
    const endBlock = end.path[0];
    if (typeof startBlock === 'number' && typeof endBlock === 'number') {
      blockRanges.push([
        Math.min(startBlock, endBlock),
        Math.max(startBlock, endBlock),
      ]);
    }
    const metaPart =
      includeMeta && cursor.meta ? `:${JSON.stringify(cursor.meta)}` : '';
    parts.push(
      `${cursor.peer}|${cursor.actor}|${start.path.join('.')}:${start.offset}-${end.path.join('.')}:${end.offset}${metaPart}`
    );
  }
  if (parts.length === 0) {
    return { blockRanges: [], signature: '' };
  }
  parts.sort();
  return { blockRanges, signature: parts.join(';') };
}

function collectRemoteSelectionRefreshHint(
  editor: Editor,
  prevRanges: ReadonlyArray<readonly [number, number]>,
  nextRanges: ReadonlyArray<readonly [number, number]>
): {
  readonly blockIndices?: readonly number[];
  readonly nodeKeys: readonly NodeKey[] | 'all';
} {
  const viewRoot = normalizeRemoteRoot(editor?.state.root);
  const blockCount = plateBlockCount(editor, viewRoot);
  const seenBlocks = new Set<number>();
  const blockIndices: number[] = [];
  const nodeKeys: NodeKey[] = [];
  for (const [start, end] of [...prevRanges, ...nextRanges]) {
    const lo = Math.max(0, start);
    const hi = Math.min(blockCount - 1, end);
    if (hi - lo > 64) return { nodeKeys: 'all' };
    for (let idx = lo; idx <= hi; idx += 1) {
      if (seenBlocks.has(idx)) continue;
      seenBlocks.add(idx);
      if (seenBlocks.size > 64) return { nodeKeys: 'all' };
      const key = nodeKey(editor, [idx], viewRoot);
      if (!key) return { nodeKeys: 'all' };
      blockIndices.push(idx);
      nodeKeys.push(key);
    }
  }
  return { blockIndices, nodeKeys };
}

export function createRemoteCursorDecorate(
  mappers: readonly SyncReactMapper[] = []
) {
  const includeMeta = mappers.length > 0;
  return {
    kinds: ['mark'] as const,
    observe: ({
      editor,
      refresh,
    }: {
      readonly editor: Editor;
      readonly refresh: (opts?: {
        readonly nodeKeys: readonly NodeKey[] | 'all';
      }) => void;
    }) => {
      let prev = readActiveRemoteSelectionSnapshot(editor, includeMeta);
      return getOrCreateHubSyncApi(
        editor,
        SYNC_INTERNAL_PORT
      ).subscribeRemoteCursors(() => {
        const next = readActiveRemoteSelectionSnapshot(editor, includeMeta);
        if (next.signature === prev.signature) return;
        const hint = collectRemoteSelectionRefreshHint(
          editor,
          prev.blockRanges,
          next.blockRanges
        );
        prev = next;
        refresh(hint);
      });
    },
    read: ({
      editor,
      entry,
    }: {
      readonly editor: Editor;
      readonly entry: readonly [Descendant, Path];
    }) => {
      const [node, path] = entry;
      if (!isTextNode(node) || node.text.length === 0) return [];
      const api = getOrCreateHubSyncApi(editor, SYNC_INTERNAL_PORT);
      const remoteList = api.remoteCursors();
      if (remoteList.length === 0) return [];
      const viewRoot = normalizeRemoteRoot(editor?.state.root);
      const mappedConfigs =
        mappers.length > 0
          ? mappers.map((fn) => fn({ api, editor }))
          : undefined;
      const items: Array<{
        readonly anchor: Point;
        readonly attributes: Record<string, unknown>;
        readonly focus: Point;
        readonly key: string;
        readonly kind: 'mark';
      }> = [];
      for (const cursor of remoteList) {
        const sel = cursor.selection;
        if (!sel?.anchor || !sel?.focus) continue;
        const selRoot = readRemoteSelectionRoot(sel);
        if (selRoot !== viewRoot) continue;
        const cmp =
          pathCompare(sel.anchor.path, sel.focus.path) ||
          sel.anchor.offset - sel.focus.offset;
        if (cmp === 0) continue;
        const [start, end] =
          cmp <= 0 ? [sel.anchor, sel.focus] : [sel.focus, sel.anchor];
        if (
          pathCompare(path, start.path) < 0 ||
          pathCompare(path, end.path) > 0
        ) {
          continue;
        }
        const from = pathEquals(path, start.path)
          ? Math.max(0, Math.min(start.offset, node.text.length))
          : 0;
        const to = pathEquals(path, end.path)
          ? Math.max(0, Math.min(end.offset, node.text.length))
          : node.text.length;
        if (to <= from) continue;

        const baseAttrs: Record<string, unknown> = {
          'data-remote-actor': cursor.actor,
          'data-remote-peer': cursor.peer,
          'data-remote-selection': '',
        };
        const decoKey = cursor.peer;
        if (mappedConfigs) {
          for (const cfg of mappedConfigs) {
            const extra = cfg.decorate?.attributes?.({
              decoration: {
                attributes: baseAttrs,
                key: decoKey,
              },
            });
            if (!extra || typeof extra !== 'object') continue;
            for (const [k, v] of Object.entries(extra)) {
              if (v === undefined || v === null) continue;
              if (k === 'style' && typeof v === 'object' && !Array.isArray(v)) {
                const css = serializeDecorationStyle(
                  v as Record<string, unknown>
                );
                if (css) {
                  baseAttrs.style =
                    typeof baseAttrs.style === 'string' && baseAttrs.style
                      ? `${baseAttrs.style};${css}`
                      : css;
                }
              } else {
                baseAttrs[k] = v;
              }
            }
          }
        }
        items.push({
          anchor: { offset: from, path },
          attributes: baseAttrs,
          focus: { offset: to, path },
          key: `remote-selection:${decoKey}:${path.join('.')}:${from}-${to}`,
          kind: 'mark',
        });
      }
      return items;
    },
    static: false as const,
  };
}
