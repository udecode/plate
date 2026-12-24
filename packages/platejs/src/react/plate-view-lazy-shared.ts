import { type Path, pathCompare } from '../core';
import {
  EXPLICIT_CONTENT_BOUNDARY_DOMS,
  type HiddenBoundaryEntry,
  type HiddenBoundaryRegistry,
  type InactiveSelectionCoordinator,
} from './plate-view-shared';

export * from '../dom/roots/normalize';
export * from './plate-view-shared';

export const DOCUMENT_TO_INACTIVE_SEL_COORDINATOR =
  /*#__PURE__*/
  new WeakMap<Document, InactiveSelectionCoordinator>();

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

export function isPathInHiddenBoundary(
  path: Path,
  entry: HiddenBoundaryEntry
): boolean {
  if (path.length < entry.fromPath.length) return false;
  const prefix = path.slice(0, entry.fromPath.length);
  return (
    pathCompare(prefix, entry.fromPath) >= 0 &&
    pathCompare(prefix, entry.toPath) <= 0
  );
}

export function findHiddenBoundaryInRegistry(
  registry: HiddenBoundaryRegistry,
  path: Path
): HiddenBoundaryEntry | null {
  for (const entry of registry.entries.values()) {
    if (isPathInHiddenBoundary(path, entry)) return entry;
  }
  return null;
}
