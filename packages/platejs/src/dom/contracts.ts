import type { BlockProps, ChangeSet, Epoch, TileSpec } from '../core/contracts';
import type { CommitPhases } from '../core/ports';
import type { Commit, Descendant, NodeKey, Point } from '../core/types';
import type { MountedEditorHandle } from './types';

export type { CommitPhases };

/**
 * Lexical-style bounded DOM slot isolating editable children between optional
 * `after` (leading chrome) and `before` (trailing chrome) sibling anchors.
 */
export interface DOMSlot {
  readonly after: ChildNode | null;
  readonly before: ChildNode | null;
  readonly element: HTMLElement;
  readonly getFirstChild: () => ChildNode | null;
  readonly insertChild: (node: Node, reference?: ChildNode | null) => void;
  readonly removeChild: (node: ChildNode) => void;
}

/** Exact intra-block line break instruction rendered by a view's FragmentPort. */
export interface BlockBreak {
  readonly advance: number;
  readonly hyphen: boolean;
  readonly offset: number;
}

/** Mounted intra-block break slot owned by a single view's FragmentPort. */
export interface BreakSlot {
  readonly breaks: readonly BlockBreak[];
  readonly host: HTMLElement;
  readonly key: NodeKey;
}

/** Vertical cursor crossing context passed to FragmentPort across page gaps. */
export interface VerticalCrossContext {
  readonly editable: HTMLElement;
  readonly forward: boolean;
  readonly goalX: number;
  readonly point: Point;
  readonly root?: string;
}

/** View-scoped opt-in fragmentation port owned by Pagination Wave 2/3. */
export interface FragmentPort {
  readonly breaksOf: (key: NodeKey) => readonly BlockBreak[] | undefined;
  readonly crossVertical: (ctx: VerticalCrossContext) => Point | null;
  readonly destroy: () => void;
  readonly mapCommit: (commit: Commit | ChangeSet) => void;
  readonly write: (
    next: ReadonlyMap<NodeKey, readonly BlockBreak[]>,
    docVersion: number
  ) =>
    | { readonly deferred: readonly NodeKey[]; readonly status: 'applied' }
    | { readonly status: 'stale' };
}

/** Paged or virtualized block coordinate rectangle in surface space. */
export interface BlockRect {
  readonly height?: number;
  readonly left: number;
  readonly top: number;
  readonly width: number;
}

/** View-local block placement contract consumed by toroidal virtualization and pagination. */
export interface BlockPlacer {
  readonly rangeFor: (top: number, bottom: number) => readonly [number, number];
  readonly rectOf: (index: number) => BlockRect;
  readonly reveal?: (point: Point) => BlockRect | null;
  readonly totalHeight: () => number;
}

/** Chunked block host element enabling native `content-visibility: auto` layout skipping. */
export interface BlockHost {
  readonly element: HTMLElement;
  readonly endIndex: number;
  readonly pinned: boolean;
  readonly setPinned: (pinned: boolean) => void;
  readonly startIndex: number;
}

/** Compiled prototype-clone tile for one block type with zero per-block spec lookups. */
export interface Tile {
  readonly clone: (doc: Document) => HTMLElement;
  readonly patch: (
    element: HTMLElement,
    prevProps: BlockProps,
    nextProps: BlockProps
  ) => boolean;
  readonly plainTextEligible: boolean;
  readonly proto: HTMLElement;
  readonly spec: TileSpec;
  readonly tag: string;
}

/** Per-kit compiled tile lookup table built once from path-free BlockSpecFn entries. */
export interface CompiledTileTable {
  readonly get: (type: string) => Tile | undefined;
  readonly resolve: (props: BlockProps) => Tile;
}

/** Single mounted editor surface registered with a DocumentHostDispatcher. */
export interface InputTarget {
  readonly destroy: () => void;
  readonly editable: HTMLElement;
  readonly focus: () => void;
  readonly handleEvent: (event: Event) => boolean;
  readonly isComposing: () => boolean;
  readonly isReadOnly: () => boolean;
  readonly root?: string;
}

/** Singleton per-Document/ShadowRoot delegated event dispatcher for multi-editor scaling. */
export interface DocumentHostDispatcher {
  readonly destroy: () => void;
  readonly document: Document | ShadowRoot;
  readonly register: (target: InputTarget) => () => void;
  readonly targetCount: () => number;
}

/** Mounted editor host boundary uniting tiles, phases, fragments, placer, and dispatcher. */
export interface MountedEditor extends Pick<
  MountedEditorHandle,
  'destroy' | 'dom' | 'getBlockElement'
> {
  readonly dispatcher: DocumentHostDispatcher;
  readonly fragments?: FragmentPort;
  readonly phases: CommitPhases;
  readonly placer?: BlockPlacer;
  readonly tiles: CompiledTileTable;
}

/** Scoped render pass binding epoch, phases, tiles, key lookup, and dirty-span hooks. */
export interface Pass {
  readonly drawInitial: (start: number, end: number) => void;
  readonly epoch: Epoch;
  readonly phases: CommitPhases;
  readonly prepareDirty: (
    oldSpans: ReadonlyArray<readonly [number, number]>
  ) => void;
  readonly resolveKey: (node: Descendant) => NodeKey;
  readonly tiles: CompiledTileTable;
}
