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

export function isPageSettingsStateField(
  source: PageSettingsSource | undefined
): source is Readonly<{ initial: () => PageSettings; key: string }> {
  return (
    typeof source === 'object' &&
    source !== null &&
    'key' in source &&
    'initial' in source &&
    typeof source.initial === 'function'
  );
}

function isEditorFlowIndex(source: unknown): source is PaginationFlowIndex {
  return (
    typeof source === 'object' &&
    source !== null &&
    typeof (source as { readonly compute?: unknown }).compute === 'function'
  );
}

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
    for (const key of rec.footnoteDefinitionKeys) {
      footnoteDefinitionKeys.add(String(key));
    }
  }

  if (rec.blocks instanceof Map) {
    const blocksMap = rec.blocks as ReadonlyMap<
      string,
      PaginationFlowBlockHint
    >;
    for (const [rawBlockKey, hint] of blocksMap) {
      const blockKey = String(rawBlockKey);
      blockHints.set(blockKey, hint);
      if (hint.footnotes && hint.footnotes.length > 0) {
        blockFootnotes.set(
          blockKey,
          hint.footnotes.map((fn) => {
            const definitionKey = String(fn.definitionKey);
            return Object.freeze({
              definitionKey,
              id: fn.id != null ? String(fn.id) : definitionKey,
            });
          })
        );
      }
      if (hint.markers && hint.markers.length > 0) {
        for (const m of hint.markers) {
          markers.push({ blockKey, kind: m.kind, value: m.value });
        }
      }
    }
  } else if (Array.isArray(rec.blocks)) {
    const blocksList = rec.blocks as NonNullable<PageFlowSnapshot['blocks']>;
    for (const block of blocksList) {
      if (block.citations && block.citations.length > 0) {
        const blockKey = String(block.blockKey);
        blockFootnotes.set(
          blockKey,
          block.citations.map((c) => {
            const definitionKey = String(c.definitionKey);
            footnoteDefinitionKeys.add(definitionKey);
            return Object.freeze({
              definitionKey,
              ...(c.height !== undefined ? { height: c.height } : {}),
              id: definitionKey,
            });
          })
        );
      }
    }
  }

  if (Array.isArray(rec.markers)) {
    for (const m of rec.markers) {
      markers.push(m);
    }
  }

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
  let raw: unknown;
  if (isEditorFlowIndex(source)) {
    raw = editor ? indexGet(editor, source) : null;
  } else if (typeof source === 'function') {
    raw = source();
  } else {
    raw = source;
  }
  return normalizeFlowSnapshot(raw);
}

export function hasInlineFlowInsertions(
  flowSnap: NormalizedFlowSnapshot | null
): boolean {
  if (!flowSnap) return false;
  if (flowSnap.footnoteDefinitionKeys.size > 0) return true;
  if (flowSnap.blockFootnotes.size > 0) return true;
  if (flowSnap.markers.length > 0) return true;
  if (flowSnap.legacyFootnotes && flowSnap.legacyFootnotes.length > 0) {
    return true;
  }
  return false;
}

export function extractDirtyTopLevelIndicesFromCommit(
  commit: Commit,
  viewRoot: string
): readonly number[] | null {
  const { steps } = commit;
  if (!steps || steps.length === 0) return null;

  const dirty = new Set<number>();
  for (const step of steps) {
    if (
      step.kind === 'setSelection' ||
      step.kind === 'setMeta' ||
      step.kind === 'recordOp'
    ) {
      continue;
    }
    if ('root' in step && step.root !== undefined && step.root !== viewRoot) {
      continue;
    }
    switch (step.kind) {
      case 'spliceText':
      case 'setLeafMarks':
      case 'setProps':
      case 'spliceChildren': {
        if (step.path.length >= 1) {
          dirty.add(step.path[0]);
        } else {
          return null;
        }
        break;
      }
      case 'splitNode':
      case 'joinNodes': {
        if (step.path.length >= 2) {
          dirty.add(step.path[0]);
        } else {
          return null;
        }
        break;
      }
      case 'moveNode': {
        const fromRoot = step.fromRoot ?? viewRoot;
        const toRoot = step.toRoot ?? viewRoot;
        if (fromRoot !== viewRoot && toRoot !== viewRoot) continue;
        if (step.from.length >= 2 && step.to.length >= 2) {
          if (fromRoot === viewRoot) dirty.add(step.from[0]);
          if (toRoot === viewRoot) dirty.add(step.to[0]);
        } else {
          return null;
        }
        break;
      }
      default: {
        return null;
      }
    }
    if (dirty.size > MAX_INCREMENTAL_DIRTY_INDICES) return null;
  }

  return Array.from(dirty).sort((a, b) => a - b);
}
