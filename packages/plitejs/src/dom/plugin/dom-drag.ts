import {
  type Element as EditorElement,
  ElementApi,
  NodeApi,
  type NodeKey,
  type Path,
  PathApi,
  type Point,
  type Range,
  SelectionApi,
} from '../..';
import { isBlock } from '../../core/editor-static-api';
import {
  checkFilesLanding,
  checkInsertLanding,
  checkTransfer,
  transferEntries,
} from '../../core/transfer';
import type { TransferCheck, TransferEdge } from '../../core/transfer-types';
import type { AnyEditor } from '../../interfaces/editor';
import {
  type DragSession,
  beginDragSession,
  readDragOriginX,
  readDragSession,
  readLastDragOver,
  restDrag,
} from '../utils/drag-session';
import { publishDropIndicator } from '../utils/drop-indicator';
import { usesAppleDOMHotkeys } from '../utils/environment';
import { resolveLastEditorWindow } from '../utils/weak-maps';
import {
  writeDOMRangeData,
  writeDOMSelectionData,
} from './dom-clipboard-runtime';
import type { DOMApi } from './dom-editor';
import { findEditorDOMRootRuntime } from './dom-root-runtime';

/** What `drag.start` hands the caller for its drag image. */
export type DOMDragStart = Readonly<{
  /** Pointer offset from the first preview's top-left corner. */
  origin: Readonly<{ x: number; y: number }>;
  /** Inert clones of the dragged blocks, in document order. */
  previews: readonly HTMLElement[];
}>;

/** A drop beside a block on an axis. */
export type DOMDropEdge = Readonly<{
  axis: 'x' | 'y';
  edge: 'after' | 'before';
  key: NodeKey;
}>;

/**
 * Where a drop lands: beside a block on an axis, at a block's inline start or
 * end side, or at a text point.
 */
export type DOMDropTarget =
  | DOMDropEdge
  | Readonly<{ key: NodeKey; side: 'end' | 'start' }>
  | Readonly<{ point: Point }>;

/** A pointer position, from a drag event or a custom driver. */
export type DOMDropTargetInput = Readonly<{
  altKey?: boolean;
  clientX: number;
  clientY: number;
  ctrlKey?: boolean;
  dataTransfer?: DataTransfer | null;
  target?: EventTarget | null;
}>;

/** Options for resolving a drop target or running a drop at a pointer position. */
export type DOMDropTargetOptions = Readonly<{
  /** Copy instead of move; defaults to the input's modifier. */
  copy?: boolean;
  /** The block or blocks dropped files become; resolves a files drop. */
  files?: EditorElement | readonly EditorElement[];
  /** Source view of `nodes` or `range`; defaults to the drag session's. */
  from?: AnyEditor;
  /** External block or blocks to insert; resolves through schema and transfer vetoes. */
  insert?: EditorElement | readonly EditorElement[];
  nodes?: readonly NodeKey[];
  range?: Range;
}>;

const asDOM = (editor: AnyEditor) =>
  (editor as AnyEditor & { api: { dom: DOMApi } }).api.dom;

const resolveDropCoordinates = (
  editor: AnyEditor,
  input: DOMDropTargetInput
): DOMDropTargetInput => {
  if (input.clientX !== 0 || input.clientY !== 0) return input;

  const root = asDOM(editor).root();
  const document =
    root?.ownerDocument ?? resolveLastEditorWindow(editor)?.document;
  const last = document ? readLastDragOver(document) : null;

  if (!last || !root) return input;

  const targetInRoot =
    !!last.target &&
    'nodeType' in last.target &&
    root.contains(last.target as globalThis.Node);
  const rootRect = rectOf(root);
  const pointInRoot =
    !!rootRect &&
    last.clientX >= rootRect.left &&
    last.clientX <= rootRect.right &&
    last.clientY >= rootRect.top &&
    last.clientY <= rootRect.bottom;

  if (!targetInRoot && !pointInRoot) return input;

  return {
    ...input,
    clientX: last.clientX,
    clientY: last.clientY,
    target: targetInRoot ? last.target : input.target,
  };
};

// Drop data is readable only at drop, where it would steer the caret to a
// block-fragment boundary; dragover and drop must resolve the same point.
export const pointAt = (editor: AnyEditor, rawInput: DOMDropTargetInput) => {
  const { clientX, clientY, target } = resolveDropCoordinates(editor, rawInput);
  const anchor =
    asDOM(editor).resolveEventRange({ clientX, clientY, target })?.anchor ??
    null;

  if (anchor) return anchor;

  const root = asDOM(editor).root();

  if (
    !root ||
    !target ||
    !('nodeType' in target) ||
    !root.contains(target as globalThis.Node)
  ) {
    return null;
  }

  const targetElement =
    (target as globalThis.Node).nodeType === 1
      ? (target as globalThis.Element)
      : (target as globalThis.Node).parentElement;

  if (targetElement?.closest('[data-editor-void="true"]')) return null;

  const children = editor.read.children();
  const firstHost = children[0]
    ? asDOM(editor).resolveDOMNode(children[0])
    : null;
  const firstRect = rectOf(firstHost);

  return firstRect && clientY < firstRect.top
    ? (editor.read.points.start([]) ?? null)
    : (editor.read.points.end([]) ?? null);
};

const blockEntryOf = (editor: AnyEditor, host: Element) => {
  const node = asDOM(editor).resolveNode(host);

  if (!ElementApi.isElement(node) || !isBlock(editor, node)) return null;

  const key = editor.key(node);

  return key ? { host: host as HTMLElement, key, node } : null;
};

const axisOf = (
  editor: AnyEditor,
  node: EditorElement,
  host: HTMLElement | null
) => {
  if (!host) return 'y' as const;

  const path = editor.read.nodes.path(node);
  const sibling =
    path &&
    [PathApi.next(path), PathApi.hasPrevious(path) && PathApi.previous(path)]
      .filter((candidate): candidate is Path => !!candidate)
      .map((candidate) => editor.read.nodes.get(candidate)?.[0])
      .find((candidate) => ElementApi.isElement(candidate));
  const siblingHost = sibling ? asDOM(editor).resolveDOMNode(sibling) : null;

  if (!siblingHost) return 'y' as const;

  const a = host.getBoundingClientRect();
  const b = siblingHost.getBoundingClientRect();

  return Math.abs(a.top - b.top) < Math.min(a.height, b.height) / 2 &&
    (b.left >= a.right - 1 || b.right <= a.left + 1)
    ? ('x' as const)
    : ('y' as const);
};

const lineOf = (
  host: HTMLElement,
  axis: 'x' | 'y',
  edge: 'after' | 'before'
) => {
  const rect = host.getBoundingClientRect();

  return Object.freeze(
    axis === 'y'
      ? {
          height: 0,
          width: rect.width,
          x: rect.left,
          y: edge === 'before' ? rect.top : rect.bottom,
        }
      : {
          height: rect.height,
          width: 0,
          x: edge === 'before' ? rect.left : rect.right,
          y: rect.top,
        }
  );
};

type Candidate = {
  host: HTMLElement | null;
  key: NodeKey;
  node: EditorElement;
};

const ELEMENT_HOST = '[data-editor-node="element"]:not([data-editor-inline])';
const BAND = 8;
const STRIP = 24;
const SIDE_CLEARANCE = 20;
const SHARED_EDGE = 2;

type Level = Readonly<{
  host: HTMLElement;
  node: EditorElement | null;
  path: Path;
}>;

const holdsBlocks = (editor: AnyEditor, node: EditorElement) =>
  node.children.some(
    (child) => ElementApi.isElement(child) && isBlock(editor, child)
  );

const levelAt = (
  editor: AnyEditor,
  start: globalThis.Element,
  root: HTMLElement
): Readonly<{ anchor: Candidate | null; level: Level }> => {
  let anchor: Candidate | null = null;
  let host = start.closest(ELEMENT_HOST);

  while (host && root.contains(host)) {
    const entry = blockEntryOf(editor, host);
    const path = entry && editor.read.nodes.path(entry.node);

    if (entry && path) {
      if (holdsBlocks(editor, entry.node)) {
        return { anchor, level: { host: entry.host, node: entry.node, path } };
      }
      anchor = entry;
    }
    host = host.parentElement?.closest(ELEMENT_HOST) ?? null;
  }

  return { anchor, level: { host: root, node: null, path: [] } };
};

const rectOf = (host: HTMLElement | null) => {
  const rect = host?.getBoundingClientRect();

  return rect && (rect.width > 0 || rect.height > 0) ? rect : null;
};

const xOnePixelInside = (rect: DOMRect, x: number) =>
  rect.width > 2 ? Math.min(Math.max(x, rect.left + 1), rect.right - 1) : x;

// Coverage indexes boundaries by top-level block, so a dragover reads only
// the boundaries under the top-level blocks its range touches.
const boundariesAt = (
  editor: AnyEditor,
  parent: Path,
  first: number,
  last: number
) =>
  findEditorDOMRootRuntime(editor)?.domCoverage.getBoundariesForRange({
    anchor: { offset: 0, path: [...parent, Math.max(first, 0)] },
    focus: { offset: 0, path: [...parent, last] },
  }) ?? [];

// The covered range of `path`'s children holding the unmounted child at
// `index`, so a search jumps over a virtualized or collapsed window instead of
// probing it child by child.
const unmountedRangeAt = (
  editor: AnyEditor,
  path: Path,
  index: number
): readonly [number, number] | null => {
  const boundary = findEditorDOMRootRuntime(
    editor
  )?.domCoverage.getBoundaryForPoint({ offset: 0, path: [...path, index] });

  for (const { anchor, focus } of boundary?.coveredPathRanges ?? []) {
    const first = anchor.at(-1) as number;
    const last = focus.at(-1) as number;

    if (
      anchor.length === path.length + 1 &&
      PathApi.equals(anchor.slice(0, -1), path) &&
      index >= first &&
      index <= last
    ) {
      return [first, last];
    }
  }

  return null;
};

// A page hit test stops at a shadow host, so a view inside a shadow root is
// hit-tested in its own tree.
const hitAt = (root: HTMLElement, x: number, y: number) => {
  const tree = root.getRootNode();

  return 'elementFromPoint' in tree
    ? (tree as Document | ShadowRoot).elementFromPoint(x, y)
    : null;
};

const elementUnder = (root: HTMLElement, input: DOMDropTargetInput) => {
  const hit =
    input.target && 'nodeType' in input.target
      ? (input.target as globalThis.Node)
      : hitAt(root, input.clientX, input.clientY);

  if (!hit || !root.contains(hit)) return null;

  return hit.nodeType === 1 ? (hit as globalThis.Element) : hit.parentElement;
};

// The level's child at the pointer's height, hit-tested on the level's
// center line, so a pointer in a gutter or padding costs one hit test.
const probeAt = (
  editor: AnyEditor,
  level: Level,
  root: HTMLElement,
  input: DOMDropTargetInput
): Candidate | null => {
  const box = rectOf(level.host);

  if (!box) return null;

  let host =
    hitAt(root, box.left + box.width / 2, input.clientY)?.closest(
      ELEMENT_HOST
    ) ?? null;

  while (host && host !== level.host && root.contains(host)) {
    const entry = blockEntryOf(editor, host);
    const path = entry && editor.read.nodes.path(entry.node);

    if (entry && path && PathApi.equals(path.slice(0, -1), level.path)) {
      return entry;
    }
    host = host.parentElement?.closest(ELEMENT_HOST) ?? null;
  }

  return null;
};

const anchorAt = (
  editor: AnyEditor,
  level: Level,
  root: HTMLElement,
  input: DOMDropTargetInput
): Candidate | null => {
  const probe = probeAt(editor, level, root, input);

  if (probe && axisOf(editor, probe.node, probe.host) === 'y') return probe;

  const dom = asDOM(editor);
  const children = level.node ? level.node.children : editor.read.children();
  const mounted = (index: number) => {
    const child = children[index];

    if (!ElementApi.isElement(child) || !isBlock(editor, child)) return null;

    const host = dom.resolveDOMNode(child);
    const key = editor.key(child);
    const rect = rectOf(host);

    return host && key && rect
      ? { candidate: { host, key, node: child }, rect }
      : null;
  };
  const nearestMounted = (index: number, low: number, high: number) => {
    let down = index;
    let up = index + 1;

    while (down >= low || up <= high) {
      if (down >= low) {
        const hit = mounted(down);

        if (hit) return { ...hit, index: down };
        down = (unmountedRangeAt(editor, level.path, down)?.[0] ?? down) - 1;
      }
      if (up <= high) {
        const hit = mounted(up);

        if (hit) return { ...hit, index: up };
        up = (unmountedRangeAt(editor, level.path, up)?.[1] ?? up) + 1;
      }
    }

    return null;
  };
  const first = nearestMounted(0, 0, children.length - 1);

  if (!first) return null;

  if (axisOf(editor, first.candidate.node, first.candidate.host) === 'x') {
    let nearest = first.candidate;
    let distance = Number.POSITIVE_INFINITY;

    for (let { index } = first; index < children.length; index++) {
      const hit = mounted(index);

      if (!hit) continue;

      const dx = Math.max(
        hit.rect.left - input.clientX,
        0,
        input.clientX - hit.rect.right
      );

      if (dx < distance) {
        distance = dx;
        nearest = hit.candidate;
      }
    }

    return nearest;
  }

  let low = first.index;
  let high = children.length - 1;
  let found = first.candidate;

  while (low <= high) {
    const hit = nearestMounted((low + high) >> 1, low, high);

    if (!hit) break;

    found = hit.candidate;
    if (input.clientY < hit.rect.top) {
      high = hit.index - 1;
    } else if (input.clientY > hit.rect.bottom) {
      low = hit.index + 1;
    } else {
      return hit.candidate;
    }
  }

  return found;
};

const blocksAt = (editor: AnyEditor, path: Path): Candidate[] => {
  const dom = asDOM(editor);
  const candidates: Candidate[] = [];

  for (let { length } = path; length > 0; length--) {
    const node = editor.read.nodes.get(path.slice(0, length))?.[0];
    const key = node && ElementApi.isElement(node) && editor.key(node);

    if (key && isBlock(editor, node)) {
      candidates.push({ host: dom.resolveDOMNode(node), key, node });
    }
  }

  return candidates;
};

type BandHit = Readonly<{
  candidate: Candidate;
  distance: number;
  edge: 'after' | 'before';
  line: number;
  width: number;
}>;

const containerEdgeBands = (host: HTMLElement | null, rect: DOMRect) => {
  const fallback = Math.min(BAND, rect.height / 4);
  const style = host?.ownerDocument.defaultView?.getComputedStyle(host);

  if (!host || !style) return { bottom: fallback, top: fallback };

  const maxBand = rect.height / 3;
  const scaleY = host.offsetHeight > 0 ? rect.height / host.offsetHeight : 1;
  const topInset =
    ((Number.parseFloat(style.borderTopWidth) || 0) +
      (Number.parseFloat(style.paddingTop) || 0)) *
    scaleY;
  const bottomInset =
    ((Number.parseFloat(style.borderBottomWidth) || 0) +
      (Number.parseFloat(style.paddingBottom) || 0)) *
    scaleY;

  return {
    bottom: Math.min(Math.max(fallback, bottomInset), maxBand),
    top: Math.min(Math.max(fallback, topInset), maxBand),
  };
};

const bandsAt = (
  containers: readonly Candidate[],
  input: DOMDropTargetInput
): BandHit[] =>
  containers.flatMap((candidate): BandHit[] => {
    const rect = rectOf(candidate.host);

    if (!rect) return [];

    const { bottom: bottomBand, top: topBand } = containerEdgeBands(
      candidate.host,
      rect
    );
    const top = input.clientY - rect.top;
    const bottom = rect.bottom - input.clientY;

    if (top <= topBand) {
      return [
        {
          candidate,
          distance: Math.max(0, top),
          edge: 'before' as const,
          line: rect.top,
          width: topBand,
        },
      ];
    }
    if (bottom <= bottomBand) {
      return [
        {
          candidate,
          distance: Math.max(0, bottom),
          edge: 'after' as const,
          line: rect.bottom,
          width: bottomBand,
        },
      ];
    }

    return [];
  });

const isRtl = (host: HTMLElement) =>
  host.ownerDocument.defaultView?.getComputedStyle(host).direction === 'rtl';

// Middle half only, so a drag near the top or bottom still lands above or
// below. No start strip: it sits beside the drag handle, where a straight drag
// down drifts.
const inEndStrip = (host: HTMLElement | null, input: DOMDropTargetInput) => {
  const rect = rectOf(host);

  if (
    !host ||
    !rect ||
    input.clientY < rect.top + rect.height / 4 ||
    input.clientY > rect.bottom - rect.height / 4 ||
    input.clientX < rect.left ||
    input.clientX > rect.right
  ) {
    return false;
  }

  return (
    (isRtl(host) ? input.clientX - rect.left : rect.right - input.clientX) <=
    Math.min(STRIP, rect.width / 4)
  );
};

// A drag that starts in the padding, as from a block handle, must move
// SIDE_CLEARANCE outward before the padding counts as a side, so a straight
// vertical drag still lands above or below. A drag with no recorded start
// gets the side as soon as it enters the padding.
const paddingSide = (
  root: HTMLElement,
  host: HTMLElement | null,
  input: DOMDropTargetInput
) => {
  const box = rectOf(root);
  const rect = rectOf(host);
  const view = root.ownerDocument.defaultView;

  if (
    !host ||
    !box ||
    !rect ||
    !view ||
    input.clientY < rect.top ||
    input.clientY > rect.bottom
  ) {
    return null;
  }

  const style = view.getComputedStyle(root);
  const scaleX = root.offsetWidth ? box.width / root.offsetWidth : 1;
  const origin = readDragOriginX(root.ownerDocument);
  const right =
    input.clientX >
      box.right - (Number.parseFloat(style.paddingRight) || 0) * scaleX &&
    (origin === undefined || input.clientX > origin + SIDE_CLEARANCE);
  const left =
    input.clientX <
      box.left + (Number.parseFloat(style.paddingLeft) || 0) * scaleX &&
    (origin === undefined || input.clientX < origin - SIDE_CLEARANCE);

  if (!right && !left) return null;

  return right !== isRtl(host) ? ('end' as const) : ('start' as const);
};

const COLLAPSED_REASONS = new Set(['app-collapse', 'app-hidden']);

// An edge inside content unmounted for collapse is unreachable to the user,
// ends included; virtualized content keeps its edges.
const collapsedEdge = (
  editor: AnyEditor,
  path: Path,
  edge: 'after' | 'before'
) => {
  const parent = path.slice(0, -1);
  const gap = (path.at(-1) as number) + (edge === 'after' ? 1 : 0);

  return boundariesAt(editor, parent, gap - 1, gap).some(
    (boundary) =>
      COLLAPSED_REASONS.has(boundary.reason) &&
      boundary.coveredPathRanges.some(({ anchor, focus }) => {
        const owner = anchor.slice(0, -1);
        const first = anchor.at(-1) as number;
        const last = focus.at(-1) as number;

        if (PathApi.equals(owner, parent)) {
          return gap >= first && gap <= last + 1;
        }

        const index = path[owner.length];

        return (
          path.length > anchor.length &&
          PathApi.isAncestor(owner, path) &&
          index >= first &&
          index <= last
        );
      })
  );
};

// A desktop file manager opens a folder once a drag rests on it, and Pierre's
// file tree waits 800 ms; a quick pass leaves the folder closed.
const REST_TO_OPEN_MS = 800;

const collapseUnder = (
  editor: AnyEditor,
  input: DOMDropTargetInput,
  nodes: readonly NodeKey[]
) => {
  const root = asDOM(editor).root();

  if (!root) return null;

  let host = elementUnder(root, input)?.closest(ELEMENT_HOST);

  while (host && root.contains(host)) {
    const entry = blockEntryOf(editor, host);
    const path = entry && editor.read.nodes.path(entry.node);

    if (entry && path) {
      if (nodes.includes(entry.key)) return null;

      const boundary = boundariesAt(
        editor,
        path,
        0,
        entry.node.children.length - 1
      ).find(
        ({ ownerNodeKey, reason }) =>
          reason === 'app-collapse' && ownerNodeKey === entry.key
      );

      if (boundary) return boundary.boundaryId;
    }
    host = host.parentElement?.closest(ELEMENT_HOST) ?? null;
  }

  return null;
};

/**
 * Opens the closed content of the block a block drag rests on, through its
 * coverage boundary's materialize handler with reason `drag`, so the drop can
 * land inside once the content mounts.
 */
export const restDOMBlockDrag = (
  editor: AnyEditor,
  input: DOMDropTargetInput,
  nodes: readonly NodeKey[]
) => {
  const document = resolveLastEditorWindow(editor)?.document;

  if (!document) return;

  restDrag(
    document,
    editor,
    collapseUnder(editor, input, nodes),
    REST_TO_OPEN_MS,
    (boundaryId) => {
      findEditorDOMRootRuntime(editor)?.domCoverage.materializeBoundary(
        boundaryId,
        'drag'
      );
    }
  );
};

const edgeOf = (
  editor: AnyEditor,
  { host, node }: Candidate,
  axis: 'x' | 'y',
  input: DOMDropTargetInput,
  pointOf: () => Point | null
): 'after' | 'before' => {
  const rect = rectOf(host);

  if (!rect) {
    const path = editor.read.nodes.path(node);
    const point = pointOf();

    return point && path && PathApi.isAncestor(path, point.path)
      ? point.offset * 2 < NodeApi.string(node).length
        ? 'before'
        : 'after'
      : 'after';
  }

  const before =
    axis === 'y'
      ? input.clientY < rect.top + rect.height / 2
      : host !== null && isRtl(host)
        ? input.clientX >= rect.left + rect.width / 2
        : input.clientX < rect.left + rect.width / 2;

  return before ? 'before' : 'after';
};

/**
 * Browsers may default `dropEffect` to `copy` when `effectAllowed` is
 * `copyMove`, so it never counts as copy intent.
 */
export const copyIntentOf = (
  input: DOMDropTargetInput,
  session?: DragSession | null
) =>
  !!session?.copyOnly ||
  !!(usesAppleDOMHotkeys(input) ? input.altKey : input.ctrlKey);

export const resolveDOMDropTarget = (
  editor: AnyEditor,
  rawInput: DOMDropTargetInput,
  options: DOMDropTargetOptions = {}
): DOMDropTarget | null => {
  const document = resolveLastEditorWindow(editor)?.document;

  if (!document) return null;
  const input = resolveDropCoordinates(editor, rawInput);
  const session = readDragSession(document, input.dataTransfer ?? null);
  const copy = options.copy ?? copyIntentOf(input, session);
  const from = options.from ?? session?.sourceEditor;
  const textRange =
    options.range ??
    (session?.source.kind === 'text'
      ? (session.source.anchor.resolve() ?? undefined)
      : undefined);

  if (
    !options.files &&
    !options.insert &&
    !options.nodes &&
    textRange &&
    from
  ) {
    const point = pointAt(editor, input);

    if (!point) return null;

    const check = checkTransfer(
      editor,
      { from, range: textRange, to: { point } },
      copy ? 'copy' : 'move'
    );

    return check.admitted ? { point } : null;
  }

  const nodes =
    options.nodes ??
    (session?.source.kind === 'nodes' ? session.source.keys : undefined);

  const hasFiles = Array.isArray(options.files)
    ? options.files.length > 0
    : Boolean(options.files);
  const insertOption = options.insert;
  const insertFit = Array.isArray(insertOption)
    ? insertOption.length > 0
      ? insertOption
      : null
    : insertOption
      ? [insertOption]
      : null;

  if (!hasFiles && !insertFit && !nodes) return null;

  const types = input.dataTransfer ? Array.from(input.dataTransfer.types) : [];
  const filesOption = options.files;
  const fileFit = Array.isArray(filesOption)
    ? filesOption.length > 0
      ? filesOption
      : null
    : filesOption
      ? Array.from(
          {
            length: Math.max(
              1,
              Array.from(input.dataTransfer?.items ?? []).filter(
                (item) => item.kind === 'file'
              ).length
            ),
          },
          () => filesOption
        )
      : null;
  // Resolving a caret point walks the document, so only the fallbacks pay for it.
  let point: Point | null | undefined;
  const pointOf = () => {
    if (point === undefined) {
      point = pointAt(editor, input);
    }

    return point;
  };
  const dom = asDOM(editor);
  const root = dom.root();
  const start = root && elementUnder(root, input);

  if (!root || !start) return null;

  const found = levelAt(editor, start, root);
  const { level } = found;
  let anchor = found.anchor ?? anchorAt(editor, level, root, input);
  let containers = blocksAt(editor, level.path);

  // A view without layout, such as one whose blocks measure zero, still
  // drops at the caret's block.
  if (!anchor) {
    const caret = pointOf();
    const chain = caret ? blocksAt(editor, caret.path) : [];

    [anchor = null, ...containers] = chain;
  }
  const intent = copy ? 'copy' : 'move';
  const checkEdge = (to: TransferEdge): TransferCheck => {
    const path = editor.read.nodes.path(to.key);

    if (path && collapsedEdge(editor, path, to.edge)) {
      return { admitted: false, reason: 'policy' };
    }

    return fileFit
      ? checkFilesLanding(editor, types, fileFit, to)
      : insertFit
        ? checkInsertLanding(editor, insertFit, to)
        : checkTransfer(editor, { from, nodes, to }, intent);
  };
  const landed = (
    check: TransferCheck,
    axis: 'x' | 'y'
  ): DOMDropTarget | null => {
    if (!check.admitted || !('edge' in check.to)) return null;

    const target = editor.read.nodes.get(check.to.key)?.[0];
    const targetHost = dom.resolveDOMNode(check.to.key);

    return {
      axis:
        target && ElementApi.isElement(target) && targetHost
          ? axisOf(editor, target, targetHost)
          : axis,
      edge: check.to.edge,
      key: check.to.key,
    };
  };
  // A move whose pointer is over its own blocks stays put, even where a
  // container's band overlaps them, so grabbing and releasing moves nothing.
  // A handle's gutter sits outside its block's host, so the resolved anchor
  // counts too while the pointer is alongside it.
  if (!copy && !fileFit && !insertFit && nodes) {
    const dragged = (candidate: Candidate | null) =>
      !!candidate && nodes.includes(candidate.key);
    const alongside = (candidate: Candidate) => {
      const rect = rectOf(candidate.host);

      if (!rect) return false;

      return axisOf(editor, candidate.node, candidate.host) === 'y'
        ? input.clientY >= rect.top && input.clientY <= rect.bottom
        : input.clientX >= rect.left && input.clientX <= rect.right;
    };

    if (
      [found.anchor, ...containers].some(dragged) ||
      (anchor && dragged(anchor) && alongside(anchor))
    ) {
      return null;
    }
  }

  const bands = bandsAt(containers, input);

  const grouped = new Set<BandHit>();

  // Nested containers can share one flow edge; their band is split among the
  // ones that admit the payload, the outermost nearest the edge. Bands run
  // innermost first, as `blocksAt` returns containers.
  for (const band of bands) {
    if (grouped.has(band)) continue;

    const shared = bands.filter(
      (other) =>
        other.edge === band.edge &&
        Math.abs(other.line - band.line) <= SHARED_EDGE
    );

    for (const other of shared) grouped.add(other);
    const checked = shared.map((other) => ({
      check: checkEdge({ edge: other.edge, key: other.candidate.key }),
      other,
    }));
    const admitted = checked.filter(({ check }) => check.admitted);

    if (admitted.length === 0) {
      if (
        checked.some(
          ({ check }) =>
            !check.admitted &&
            (check.reason === 'no-op' || check.reason === 'inside-source')
        )
      ) {
        return null;
      }

      continue;
    }

    const width = Math.min(...shared.map((other) => other.width));
    const slice = Math.min(
      admitted.length - 1,
      Math.floor((band.distance / Math.max(width, 1)) * admitted.length)
    );
    const winner = admitted[admitted.length - 1 - slice];

    return landed(winner.check, 'y');
  }

  if (anchor && nodes && !copy && !fileFit && !insertFit) {
    const side =
      (level.path.length === 0 && paddingSide(root, anchor.host, input)) ||
      (inEndStrip(anchor.host, input) ? ('end' as const) : null);

    if (
      side &&
      checkTransfer(
        editor,
        { from, nodes, to: { key: anchor.key, side } },
        'move'
      ).admitted
    ) {
      return { key: anchor.key, side };
    }
  }

  const anchorRect = anchor ? rectOf(anchor.host) : null;
  const inContainerChrome =
    found.anchor === null &&
    containers.length > 0 &&
    anchorRect !== null &&
    (input.clientX < anchorRect.left || input.clientX > anchorRect.right);
  // Horizontal chrome belongs only to the container that was hit (`containers[0]`);
  // if that container rejects the payload (for example a table cell or column),
  // fall back to its inner anchor before climbing to outer ancestors.
  const orderedCandidates = inContainerChrome
    ? [containers[0], ...(anchor ? [anchor] : []), ...containers.slice(1)]
    : [...(anchor ? [anchor] : []), ...containers];

  for (const candidate of orderedCandidates) {
    const axis = axisOf(editor, candidate.node, candidate.host);
    const check = checkEdge({
      edge: edgeOf(editor, candidate, axis, input, pointOf),
      key: candidate.key,
    });
    const target = landed(check, axis);

    if (target) return target;
    if (
      !check.admitted &&
      (check.reason === 'no-op' || check.reason === 'inside-source')
    ) {
      return null;
    }
  }

  const box = level.path.length === 0 ? rectOf(anchor?.host ?? null) : null;
  const contentX = box ? xOnePixelInside(box, input.clientX) : input.clientX;

  // A native event's fields are inherited getters, which a spread drops.
  return contentX === input.clientX
    ? null
    : resolveDOMDropTarget(
        editor,
        {
          clientX: contentX,
          clientY: input.clientY,
          dataTransfer: input.dataTransfer,
        },
        { ...options, copy }
      );
};

export const indicateDOMDropTarget = (
  editor: AnyEditor,
  target: DOMDropTarget | null
) => {
  if (!target || 'point' in target) {
    publishDropIndicator(editor, null);

    return;
  }

  const dom = asDOM(editor);
  const host = dom.resolveDOMNode(target.key);

  if (!host) {
    publishDropIndicator(editor, null);

    return;
  }

  if ('side' in target) {
    const edge = (target.side === 'start') !== isRtl(host) ? 'before' : 'after';

    publishDropIndicator(editor, {
      axis: 'x',
      edge,
      key: target.key,
      line: lineOf(host, 'x', edge),
    });

    return;
  }

  const visualEdge =
    target.axis === 'x' && isRtl(host)
      ? target.edge === 'before'
        ? 'after'
        : 'before'
      : target.edge;
  let line = lineOf(host, target.axis, visualEdge);

  // Stabilize the indicator for adjacent vertical edges: compute the gap
  // center between this block and its neighbor so that "P1 after" and
  // "P2 before" produce the same line.
  if (target.axis === 'y') {
    const node = dom.resolveNode(host);
    const path =
      node && ElementApi.isElement(node) ? editor.read.nodes.path(node) : null;

    if (path) {
      const neighborPath =
        target.edge === 'after'
          ? PathApi.next(path)
          : PathApi.hasPrevious(path)
            ? PathApi.previous(path)
            : null;
      const neighborNode = neighborPath
        ? editor.read.nodes.get(neighborPath)?.[0]
        : null;
      const neighborHost =
        neighborNode && ElementApi.isElement(neighborNode)
          ? dom.resolveDOMNode(neighborNode)
          : null;
      const neighborRect = rectOf(neighborHost);
      const hostRect = rectOf(host);

      if (neighborRect && hostRect) {
        const prevBottom =
          target.edge === 'after' ? hostRect.bottom : neighborRect.bottom;
        const nextTop =
          target.edge === 'after' ? neighborRect.top : hostRect.top;
        const y = (prevBottom + nextTop) / 2;
        const wider =
          hostRect.width >= neighborRect.width ? hostRect : neighborRect;

        line = Object.freeze({
          height: 0,
          width: wider.width,
          x: wider.left,
          y,
        });
      }
    }
  }

  publishDropIndicator(editor, { ...target, edge: visualEdge, line });
};

const PREVIEW_STYLE_PROPS = [
  'color',
  'direction',
  'fontFamily',
  'fontSize',
  'fontStyle',
  'fontWeight',
  'letterSpacing',
  'lineHeight',
  'paddingBottom',
  'paddingLeft',
  'paddingRight',
  'paddingTop',
  'textAlign',
  'textTransform',
] as const;

const TRANSIENT_PREVIEW_ATTRS = new Set([
  'data-actions-open',
  'data-gutter-active',
  'data-hovered',
  'data-hover-grace',
]);

const previewOf = (host: HTMLElement) => {
  const preview = host.cloneNode(true) as HTMLElement;
  const computed = host.ownerDocument.defaultView?.getComputedStyle(host);

  if (computed) {
    for (const prop of PREVIEW_STYLE_PROPS) {
      const value = computed[prop];

      if (value) preview.style[prop] = value;
    }
  }

  for (const media of preview.querySelectorAll('iframe, embed, object')) {
    media.remove();
  }
  for (const element of [preview, ...preview.querySelectorAll('*')]) {
    for (const attribute of Array.from(element.attributes)) {
      if (
        attribute.name.startsWith('data-editor') ||
        TRANSIENT_PREVIEW_ATTRS.has(attribute.name)
      ) {
        element.removeAttribute(attribute.name);
      }
    }
  }
  preview.inert = true;
  preview.setAttribute('aria-hidden', 'true');
  preview.contentEditable = 'false';

  return preview;
};

export const startDOMDrag = (
  editor: AnyEditor,
  event: Pick<DragEvent, 'clientX' | 'clientY' | 'dataTransfer'>,
  { node }: { node: EditorElement },
  copyOnly: boolean
): DOMDragStart | null => {
  const { dataTransfer } = event;
  const dom = asDOM(editor);

  if (!dataTransfer) return null;

  const rawEntries = transferEntries(editor, node);
  const entries = rawEntries.map(([entry]) => entry);
  const paths = rawEntries.map(([, path]) => path);
  const keys = entries.flatMap((entry) => editor.key(entry) ?? []);
  const hosts = entries.flatMap((entry) => dom.resolveDOMNode(entry) ?? []);

  if (keys.length === 0 || hosts.length === 0) return null;

  if (copyOnly) {
    writeDOMRangeData(
      editor,
      dataTransfer,
      SelectionApi.nodes(paths as [Path, ...Path[]], { mode: 'block' })
    );
  } else {
    editor.update.selection.setNodes(entries);
    writeDOMSelectionData(editor, dataTransfer);
  }

  const previews = hosts.map(previewOf);
  const firstPreview = previews[0];
  const lastPreview = previews.at(-1);

  if (firstPreview) {
    firstPreview.style.marginTop = '0';
    firstPreview.style.marginLeft = '0';
    firstPreview.style.marginRight = '0';
  }
  if (lastPreview) {
    lastPreview.style.marginBottom = '0';
  }

  const first = hosts[0].getBoundingClientRect();
  const session = beginDragSession({
    copyOnly,
    dataTransfer,
    document: hosts[0].ownerDocument,
    draggedBlock: true,
    hosts,
    originX: event.clientX,
    source: { keys, kind: 'nodes' },
    sourceEditor: editor,
  });

  if (!session) return null;

  // WebKit focuses the editing host under a pressed handle; a focused view
  // would paint its caret through the drag.
  if (dom.isFocused()) dom.blur();
  dataTransfer.effectAllowed = copyOnly ? 'copy' : 'copyMove';

  return {
    origin: { x: event.clientX - first.left, y: event.clientY - first.top },
    previews,
  };
};
