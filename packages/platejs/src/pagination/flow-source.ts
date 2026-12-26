import type { Commit, Editor } from '../core';
import { indexGet } from '../core';
import {
  MAX_INCREMENTAL_DIRTY_INDICES,
  type NormalizedFlowCitation,
  type NormalizedFlowSnapshot,
  type PaginationFlowBlockHint,
  type PaginationFlowIndex,
} from './flow-types';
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
  const blockHints = new Map<string, PaginationFlowBlockHint>();
  const footnoteDefinitionKeys = new Set<string>();
  const markers: PageFlowMarker[] = [];
  const rec = raw as {
    readonly blocks?:
      | ReadonlyMap<string, PaginationFlowBlockHint>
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
      PaginationFlowBlockHint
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
  source: PageFlowSource | PaginationFlowIndex | undefined,
  editor: Editor | null
): NormalizedFlowSnapshot | null {
  if (!source) return null;
  const raw =
    typeof source === 'object' &&
    typeof (source as { readonly compute?: unknown }).compute === 'function'
      ? editor
        ? indexGet(editor, source as PaginationFlowIndex)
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
      (f.legacyFootnotes && f.legacyFootnotes.length > 0))
  );

export function extractDirtyTopLevelIndicesFromCommit(
  commit: Commit,
  viewRoot: string
): readonly number[] | null {
  if (!commit.steps?.length) return null;
  const dirty = new Set<number>();
  const targetRoot = viewRoot || 'main';
  for (const step of commit.steps) {
    if (
      step.kind === 'setSelection' ||
      step.kind === 'setMeta' ||
      step.kind === 'recordOp'
    ) {
      continue;
    }
    if (step.kind === 'moveNode') {
      const fr = step.fromRoot ?? 'main';
      const tr = step.toRoot ?? 'main';
      if (fr !== targetRoot && tr !== targetRoot) continue;
      if (step.from.length < 2 || step.to.length < 2) return null;
      if (fr === targetRoot) dirty.add(step.from[0]);
      if (tr === targetRoot) dirty.add(step.to[0]);
    } else {
      const stepRoot =
        'root' in step && step.root !== undefined ? step.root : 'main';
      if (stepRoot !== targetRoot) {
        continue;
      }
      if (
        step.kind === 'spliceText' ||
        step.kind === 'setLeafMarks' ||
        step.kind === 'setProps' ||
        step.kind === 'spliceChildren'
      ) {
        if (step.path.length < 1) return null;
        dirty.add(step.path[0]);
      } else if (step.kind === 'splitNode' || step.kind === 'joinNodes') {
        if (step.path.length < 2) return null;
        dirty.add(step.path[0]);
      } else return null;
    }
    if (dirty.size > MAX_INCREMENTAL_DIRTY_INDICES) return null;
  }
  return Array.from(dirty).sort((a, b) => a - b);
}
