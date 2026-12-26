import { type Editor, type Path, selectionGet } from '../../../core';
import type { MountedEditorHandle } from '../../../dom';
import { setRuntimeStyle } from '../../../dom/dom-tree';
import { findChildRootOwnerInEditor } from '../../../dom/roots/normalize';
import type { PageGapSnapshot } from '../../../react/pagination-bridge';

const normalizeRoot = (root: string | undefined): string | undefined =>
  root && root !== 'main' ? root : undefined;

function mainOwnerBlockIndex(editor: Editor, childRoot: string): number | null {
  let root = childRoot;
  const seen = new Set<string>();
  while (root && root !== 'main' && !seen.has(root)) {
    seen.add(root);
    const owner = findChildRootOwnerInEditor(editor, root);
    if (!owner?.ownerPath.length) return null;
    if (owner.ownerRoot === 'main') return owner.ownerPath[0] ?? null;
    root = owner.ownerRoot;
  }
  return null;
}

const readDomNodeKeyAttr = (el: Element) =>
  el.getAttribute('data-editor-node-key') ??
  el.getAttribute('data-widget-key') ??
  el.getAttribute('data-node-key');

/** Syncs pinned viewport block indexes with a virtualized mounted editor handle. */
export function syncPagedViewportPins(
  handle: MountedEditorHandle,
  prevSet: Set<number>,
  nextIndexes: readonly number[],
  notifyMountedBlocksChanged: () => void
): void {
  const nextSet = new Set(nextIndexes);
  let mutated = false;
  for (const prevIdx of prevSet) {
    if (!nextSet.has(prevIdx)) {
      handle.unpinBlock?.(prevIdx, 'widget');
      prevSet.delete(prevIdx);
      mutated = true;
    }
  }
  for (const idx of nextIndexes) {
    if (!prevSet.has(idx)) {
      handle.pinBlock?.(idx, 'widget');
      prevSet.add(idx);
      mutated = true;
    }
  }
  if (mutated) notifyMountedBlocksChanged();
}

/** Captures active pagination page-gap markers before a view unmounts or remounts. */
export function snapshotPageGaps(el: HTMLElement): PageGapSnapshot | null {
  const gaps: PageGapSnapshot = new Map();
  for (const ch of el.children) {
    const token = ch.getAttribute('data-editor-page-gap');
    const k = token !== null ? readDomNodeKeyAttr(ch) : null;
    if (k && token !== null) {
      const margin =
        ch instanceof HTMLElement
          ? ch.style.getPropertyValue('--editor-page-gap')
          : '';
      gaps.set(k, { margin, token });
    }
  }
  return gaps.size ? gaps : null;
}

/** Restores previously captured pagination page-gap markers onto remounted child blocks. */
export function restorePageGaps(el: HTMLElement, gaps: PageGapSnapshot): void {
  for (const ch of el.children) {
    const k = readDomNodeKeyAttr(ch);
    const gap = k ? gaps.get(k) : undefined;
    if (!gap) continue;
    ch.setAttribute('data-editor-page-gap', gap.token);
    if (gap.margin && ch instanceof HTMLElement) {
      setRuntimeStyle(ch, 'pagination', { '--editor-page-gap': gap.margin });
    }
  }
}

/** Subscribes to top-level block indexes that must remain mounted for active selection or nested focus in paged mode. */
export function subscribePagedRetainedIndexes(
  editor: Editor,
  mountedEditable: HTMLElement | null,
  emptyIndexes: readonly number[],
  setRetained: (next: readonly number[]) => void
): () => void {
  let prev = emptyIndexes;
  const syncRetained = () => {
    const next = new Set<number>();
    const addOwner = (r: string) => {
      const i = mainOwnerBlockIndex(editor, r);
      if (i !== null) next.add(i);
    };
    const addPath = ([i]: Path) => {
      if (typeof i === 'number') next.add(i);
    };
    const sel = selectionGet(editor);
    const root = sel && 'root' in sel ? normalizeRoot(sel.root) : undefined;
    if (root) addOwner(root);
    else if (sel?.kind === 'text') {
      addPath(sel.anchor.path);
      addPath(sel.focus.path);
    } else if (sel?.kind === 'node') {
      for (const p of sel.paths) addPath(p);
    }
    const active = mountedEditable?.ownerDocument.activeElement;
    if (active instanceof HTMLElement && mountedEditable?.contains(active)) {
      const focusedRoot = active
        .closest('[data-editor-root]')
        ?.getAttribute('data-editor-root');
      if (focusedRoot && focusedRoot !== root) addOwner(focusedRoot);
    }
    const sorted = next.size
      ? Array.from(next).sort((a, b) => a - b)
      : emptyIndexes;
    if (prev.length !== sorted.length || prev.some((v, i) => v !== sorted[i])) {
      prev = sorted;
      setRetained(sorted);
    }
  };
  syncRetained();
  const unsub = editor.subscribe(syncRetained);
  const doc = mountedEditable?.ownerDocument;
  doc?.addEventListener('focusin', syncRetained, true);
  return () => {
    unsub();
    doc?.removeEventListener('focusin', syncRetained, true);
  };
}
