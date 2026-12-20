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

export * from '../dom/input/root-helpers';
export * from './plate-view-shared';

export const DOCUMENT_TO_INACTIVE_SEL_COORDINATOR =
  /*#__PURE__*/
  new WeakMap<Document, InactiveSelectionCoordinator>();

export function isContentDOMMounted(contentDOM: HTMLElement): boolean {
  if (EXPLICIT_CONTENT_BOUNDARY_DOMS.has(contentDOM)) return true;
  const parent = contentDOM.parentElement;
  if (
    parent &&
    parent.isConnected &&
    parent.getAttribute('data-editor-content-host') === 'true'
  ) {
    return true;
  }
  const sliceState = (
    contentDOM as {
      readonly __edSliceState?: { readonly slices: ReadonlySet<unknown> };
    }
  ).__edSliceState;
  return Boolean(sliceState && sliceState.slices.size > 0);
}

export function extractModelPlainTextForRange(
  children: readonly Descendant[],
  from: Point,
  to: Point,
  foldByBlockIndex: ReadonlyMap<number, CompiledBlockFold>
): string {
  const startBlock = Math.max(0, from.path[0] ?? 0);
  const endBlock = Math.min(
    children.length - 1,
    to.path[0] ?? children.length - 1
  );
  const blockTexts: string[] = [];
  for (let b = startBlock; b <= endBlock; b += 1) {
    if (foldByBlockIndex.get(b)?.copyPolicy === 'exclude') continue;
    const block = children[b];
    if (!block) continue;
    let buf = '';
    const walk = (node: Descendant, path: Path) => {
      if (isTextNode(node)) {
        if (
          pathCompare(path, from.path) < 0 ||
          pathCompare(path, to.path) > 0
        ) {
          return;
        }
        const s = pathEquals(path, from.path) ? from.offset : 0;
        const e = pathEquals(path, to.path) ? to.offset : node.text.length;
        buf += node.text.slice(s, e);
      } else if (isElementNode(node)) {
        for (let i = 0; i < node.children.length; i += 1) {
          walk(node.children[i], [...path, i]);
        }
      }
    };
    walk(block, [b]);
    blockTexts.push(buf);
  }
  return blockTexts.join('\n');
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
  if (registry.entries.size === 0) return null;
  for (const entry of registry.entries.values()) {
    if (isPathInHiddenBoundary(path, entry)) return entry;
  }
  return null;
}
