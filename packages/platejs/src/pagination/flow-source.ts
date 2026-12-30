import { allBlocks, type Editor, hasEdits, type Receipt } from '../core';
import {
  MAX_INCREMENTAL_DIRTY_INDICES,
  type NormalizedFlowCitation,
  type NormalizedFlowSnapshot,
} from './flow-types';
import type { PagedFlowBlockHint, PagedFlowIndex } from './footnote-host';
import type {
  PageFlowMarker,
  PageFlowSnapshot,
  PageFlowSource,
  PageSettings,
  PageSettingsSource,
} from './page-settings';

export const isPageSettingsStateField = (
  s: PageSettingsSource | undefined
): s is Readonly<{ initial: () => PageSettings; key: string }> =>
  typeof s === 'object' &&
  s !== null &&
  'key' in s &&
  'initial' in s &&
  typeof s.initial === 'function';

function normalizeFlowSnapshot(raw: unknown): NormalizedFlowSnapshot | null {
  if (!raw || typeof raw !== 'object') return null;
  const blockFootnotes = new Map<string, NormalizedFlowCitation[]>();
  const blockHints = new Map<string, PagedFlowBlockHint>();
  const footnoteDefinitionKeys = new Set<string>();
  const markers: PageFlowMarker[] = [];
  const rec = raw as {
    readonly blocks?:
      | ReadonlyMap<string, PagedFlowBlockHint>
      | PageFlowSnapshot['blocks'];
    readonly footnoteDefinitionKeys?: ReadonlySet<string>;
    readonly footnotes?: PageFlowSnapshot['footnotes'];
    readonly markers?: PageFlowSnapshot['markers'];
  };
  if (rec.footnoteDefinitionKeys) {
    for (const k of rec.footnoteDefinitionKeys) {
      footnoteDefinitionKeys.add(String(k));
    }
  }
  if (rec.blocks instanceof Map) {
    for (const [rk, hint] of rec.blocks as ReadonlyMap<
      string,
      PagedFlowBlockHint
    >) {
      const bk = String(rk);
      blockHints.set(bk, hint);
      if (hint.footnotes?.length) {
        blockFootnotes.set(
          bk,
          hint.footnotes.map((fn) => {
            const definitionKey = String(fn.definitionKey);
            return Object.freeze({
              definitionKey,
              id: fn.id != null ? String(fn.id) : definitionKey,
              ...(fn.originTextOffset !== undefined
                ? { originOffset: fn.originTextOffset }
                : {}),
            });
          })
        );
      }
      if (hint.markers?.length) {
        for (const m of hint.markers) {
          markers.push({ blockKey: bk, kind: m.kind, value: m.value });
        }
      }
    }
  } else if (Array.isArray(rec.blocks)) {
    for (const b of rec.blocks as NonNullable<PageFlowSnapshot['blocks']>) {
      const bk = String(b.blockKey);
      if (b.flow) {
        blockHints.set(bk, {
          ...(b.flow.breakAfter !== undefined
            ? { pageBreakAfter: b.flow.breakAfter }
            : {}),
          ...(b.flow.breakBefore !== undefined
            ? { pageBreakBefore: b.flow.breakBefore }
            : {}),
          ...(b.flow.keepTogether !== undefined
            ? { keepLinesTogether: b.flow.keepTogether }
            : {}),
          ...(b.flow.keepWithNext !== undefined
            ? { keepWithNext: b.flow.keepWithNext }
            : {}),
        });
      }
      if (!b.citations?.length) continue;
      blockFootnotes.set(
        bk,
        b.citations.map((c) => {
          const definitionKey = String(c.definitionKey);
          footnoteDefinitionKeys.add(definitionKey);
          const originOffset = (c as Readonly<{ originTextOffset?: number }>)
            .originTextOffset;
          return Object.freeze({
            definitionKey,
            ...(c.height !== undefined ? { height: c.height } : {}),
            id: definitionKey,
            ...(originOffset !== undefined ? { originOffset } : {}),
          });
        })
      );
    }
  }
  if (Array.isArray(rec.markers)) markers.push(...rec.markers);
  return Object.freeze({
    blockFootnotes,
    blockHints,
    footnoteDefinitionKeys,
    ...(rec.footnotes ? { legacyFootnotes: rec.footnotes } : {}),
    markers,
  });
}

export function resolveFlowSource(
  source: PageFlowSource | PagedFlowIndex | undefined,
  editor: Editor | null
): NormalizedFlowSnapshot | null {
  if (!source) return null;
  const raw =
    typeof source === 'object' &&
    typeof (source as { readonly compute?: unknown }).compute === 'function'
      ? editor
        ? (source as PagedFlowIndex).compute(editor)
        : null
      : typeof source === 'function'
        ? source()
        : source;
  return normalizeFlowSnapshot(raw);
}

export const hasInlineFlowInsertions = (
  f: NormalizedFlowSnapshot | null
): boolean =>
  Boolean(
    f &&
    (f.footnoteDefinitionKeys.size > 0 ||
      f.blockFootnotes.size > 0 ||
      f.markers.length > 0 ||
      f.legacyFootnotes?.length)
  );

export function extractDirtyTopLevelIndicesFromCommit(
  receipt: Receipt,
  viewRoot: string
): readonly number[] | null {
  if (!hasEdits(receipt)) return [];
  if (receipt.dirty.length === 0) return null;
  const root = viewRoot === 'main' || !viewRoot ? undefined : viewRoot;
  const beforeBlocks = allBlocks(receipt.before, root);
  const afterBlocks = allBlocks(receipt.after, root);
  if (beforeBlocks.length !== afterBlocks.length) return null;

  const dirtySet = new Set<string>(receipt.dirty);
  const dirtyIndices: number[] = [];
  for (let i = 0; i < afterBlocks.length; i += 1) {
    const blk = afterBlocks[i];
    if (blk && dirtySet.has(blk.key)) {
      dirtyIndices.push(i);
      if (dirtyIndices.length > MAX_INCREMENTAL_DIRTY_INDICES) return null;
    }
  }
  return dirtyIndices;
}
