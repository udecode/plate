import {
  type PluginHandle,
  type PluginNode,
  type CapabilitySlot,
  type CommitAdmission,
  type CommitDraft,
  type Descendant,
  type DocumentValue,
  type EditorLensPort,
  getPlainText,
  isElementNode,
  type NodeKey,
  type Path,
  type Range,
  type RootKey,
} from '../core';
import type { FoldInterval, FoldingRegions } from './folding-regions';
import type { FoldProvider } from './providers';

export * from './folding-regions';
export * from './providers';

/** Tagged block anchor keeping durable `element.id` and ephemeral `NodeKey` namespaces disjoint. */
export type FoldAnchor =
  | Readonly<{ id: string; kind: 'id' }>
  | Readonly<{ key: NodeKey | string; kind: 'key' }>;

/** Target accepted by `FoldController` query and mutation methods. */
export type FoldTarget = FoldAnchor | NodeKey | Path | string;

/** Materialized metadata for one foldable region in a `FoldController`. */
export type FoldRegionInfo = Readonly<{
  anchor: FoldAnchor;
  collapsed: boolean;
  depth: number;
  endIndex: number;
  hiddenEndIndex: number;
  hiddenStartIndex: number;
  includeHeader: boolean;
  index: number;
  kind: string | undefined;
  parentIndex: number;
  startIndex: number;
}>;

/** Referentially stable snapshot for `useSyncExternalStore` consumers. */
export type FoldSnapshot = Readonly<{
  collapsedIntervals: readonly FoldInterval[];
  regions: FoldingRegions;
  version: number;
}>;

/** Options for `createFoldController`. */
export type FoldControllerOptions = Readonly<{
  autoUnfoldOnSelection?: boolean;
  initialCollapsed?: readonly string[];
  providers: readonly FoldProvider[];
  root?: RootKey;
}>;

/** View-local, transaction-mapped outline folding controller over stable CRDT block IDs. */
export type FoldController = Readonly<{
  deserialize: (ids: readonly string[]) => boolean;
  destroy: () => void;
  fold: (target: FoldTarget) => boolean;
  foldAll: (
    options?: Readonly<{ kind?: string; maxDepth?: number }>
  ) => boolean;
  getRegionFor: (target: FoldTarget) => FoldRegionInfo | null;
  getRegions: () => FoldingRegions;
  isCollapsed: (target: FoldTarget) => boolean;
  reveal: (target: FoldTarget | Range) => boolean;
  revealRange: (range: Range) => boolean;
  readonly root: RootKey;
  serialize: () => readonly string[];
  snapshot: () => FoldSnapshot;
  subscribe: (listener: () => void) => () => void;
  toggle: (target: FoldTarget) => boolean;
  unfold: (target: FoldTarget) => boolean;
  unfoldAll: () => boolean;
}>;

/** Single ancestor entry in a hoisted outline breadcrumb trail. */
export type OutlineBreadcrumb = Readonly<{
  id: string;
  kind: 'container' | 'section';
  label: string;
  path: Path;
}>;

/** Why a previously active hoist target became invalid. */
export type HoistInvalidationReason = 'range-invalid' | 'target-deleted';

type OutlineEditorLens = EditorLensPort & {
  readonly capability: CapabilitySlot<Record<string, never>>;
  readonly checkWrite: (draft: CommitDraft) => CommitAdmission;
  readonly definition: Readonly<{
    allowWrite?: (draft: CommitDraft) => CommitAdmission;
    name?: string;
    readOnly?: boolean;
    scopeTags?: readonly string[];
  }>;
  readonly name: string;
  readonly plugin: PluginNode & PluginHandle<any>;
  readonly project: (
    nodes: readonly Descendant[],
    root?: string
  ) => readonly Descendant[];
  readonly projectValue: (value: DocumentValue) => DocumentValue;
  readonly readOnly: boolean;
  readonly scopeTags?: readonly string[];
};

/** Referentially stable hoist controller snapshot for `useSyncExternalStore`. */
export type HoistState = Readonly<{
  breadcrumbs: readonly OutlineBreadcrumb[];
  invalidationReason: HoistInvalidationReason | null;
  lens: OutlineEditorLens | null;
  nearestValidAncestorId: string | null;
  status: 'active' | 'invalidated' | 'root';
  targetId: string | null;
}>;

/** Reactive non-destructive hoist-root zoom controller with breadcrumb invalidation. */
export type HoistController = Readonly<{
  destroy: () => void;
  fallbackToAncestor: () => boolean;
  snapshot: () => HoistState;
  subscribe: (listener: () => void) => () => void;
  zoomOut: () => boolean;
  zoomRoot: () => void;
  zoomTo: (targetId: string) => boolean;
}>;

/** Heading entry extracted for a document outline with its level, path, and text. */
export interface OutlineItem {
  readonly blockIndex: number;
  readonly level: number;
  readonly path: Path;
  readonly text: string;
}

function headingLevelOf(node: Descendant): number | null {
  if (!isElementNode(node)) return null;
  if (/^h[1-6]$/.test(node.type)) return Number(node.type.slice(1));
  if (node.type === 'heading') {
    return Math.min(6, Math.max(1, Number(node.level) || 1));
  }
  if (node.type === 'summary' || node.type === 'detailsSummary') {
    const level = Number(node.level);
    if (Number.isFinite(level) && level >= 1 && level <= 6) {
      return Math.floor(level);
    }
  }
  return null;
}

/** Extracts a flat list of heading outline items from document blocks. */
export function extractOutline(blocks: readonly Descendant[]): OutlineItem[] {
  const items: OutlineItem[] = [];
  const walk = (
    list: readonly Descendant[],
    prefix: Path,
    topIndex: number
  ) => {
    for (let i = 0; i < list.length; i += 1) {
      const node = list[i];
      const path = [...prefix, i];
      const blockIndex = prefix.length === 0 ? i : topIndex;
      const level = headingLevelOf(node);
      if (level !== null) {
        items.push({
          blockIndex,
          level,
          path,
          text: getPlainText([node]),
        });
      } else if (isElementNode(node)) {
        walk(node.children, path, blockIndex);
      }
    }
  };
  walk(blocks, [], 0);
  return items;
}

/** Returns the heading block and all following blocks belonging to its section. */
export function hoistSection(
  blocks: readonly Descendant[],
  headingBlockIndex: number
): readonly Descendant[] {
  const startNode = blocks[headingBlockIndex];
  const startLevel = startNode ? headingLevelOf(startNode) : null;
  if (startLevel === null) return [];
  let end = blocks.length;
  for (let i = headingBlockIndex + 1; i < blocks.length; i += 1) {
    const lvl = headingLevelOf(blocks[i]);
    if (lvl !== null && lvl <= startLevel) {
      end = i;
      break;
    }
  }
  return blocks.slice(headingBlockIndex, end);
}
