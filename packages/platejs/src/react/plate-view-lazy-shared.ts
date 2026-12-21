import {
  type Descendant,
  isElementNode,
  isTextNode,
  type Path,
  pathCompare,
  pathEquals,
  type Point,
} from '../core';
import {
  type CompiledBlockFold,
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

export function extractModelPlainTextForRange(
  children: readonly Descendant[],
  from: Point,
  to: Point,
  foldByBlockIndex: ReadonlyMap<number, CompiledBlockFold>
): string {
  const start = Math.max(0, from.path[0] ?? 0);
  const end = Math.min(children.length - 1, to.path[0] ?? children.length - 1);
  const blocks: string[] = [];
  for (let b = start; b <= end; b += 1) {
    if (foldByBlockIndex.get(b)?.copyPolicy === 'exclude' || !children[b]) {
      continue;
    }
    let buf = '';
    const walk = (node: Descendant, path: Path) => {
      if (isTextNode(node)) {
        if (
          pathCompare(path, from.path) < 0 ||
          pathCompare(path, to.path) > 0
        ) {
          return;
        }
        buf += node.text.slice(
          pathEquals(path, from.path) ? from.offset : 0,
          pathEquals(path, to.path) ? to.offset : node.text.length
        );
      } else if (isElementNode(node)) {
        node.children.forEach((ch, i) => walk(ch, [...path, i]));
      }
    };
    walk(children[b], [b]);
    blocks.push(buf);
  }
  return blocks.join('\n');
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
