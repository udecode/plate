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
