import { type Editor, type Path, pathCompare } from '../core';
import { findChildRootOwnerInEditor } from '../dom/roots/normalize';
import {
  EXPLICIT_CONTENT_BOUNDARY_DOMS,
  type HiddenBoundaryEntry,
  type HiddenBoundaryRegistry,
} from './plate-view-shared';

export * from '../dom/roots/normalize';
export * from './plate-view-shared';

export function isContentDOMMounted(contentDOM: HTMLElement): boolean {
  if (EXPLICIT_CONTENT_BOUNDARY_DOMS.has(contentDOM)) return true;
  const p = contentDOM.parentElement;
  if (p?.isConnected && p.getAttribute('data-editor-content-host') === 'true') {
    return true;
  }
  const s = (
    contentDOM as {
      readonly __edSliceState?: { readonly slices: ReadonlySet<unknown> };
    }
  ).__edSliceState;
  return Boolean(s?.slices.size);
}

export const isPathInHiddenBoundary = (
  path: Path,
  entry: HiddenBoundaryEntry
): boolean =>
  path.length >= entry.fromPath.length &&
  pathCompare(path.slice(0, entry.fromPath.length), entry.fromPath) >= 0 &&
  pathCompare(path.slice(0, entry.fromPath.length), entry.toPath) <= 0;

export const findHiddenBoundaryInRegistry = (
  registry: HiddenBoundaryRegistry,
  path: Path
): HiddenBoundaryEntry | null =>
  [...registry.entries.values()].find((e) => isPathInHiddenBoundary(path, e)) ??
  null;

export function mainOwnerBlockIndex(
  editor: Editor,
  childRoot: string
): number | null {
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
