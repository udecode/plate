import type {
  AnyEditor as Editor,
  EditorCommandPlace,
  EditorDocumentValue,
  EditorUniqueHolder,
  NodeTarget,
  PlacedTarget,
  Selection,
  SnapshotIndex,
  TextTarget,
} from '../interfaces/editor';
import { LocationApi, type Span } from '../interfaces/location';
import { type Descendant, NodeApi } from '../interfaces/node';
import { type Path, PathApi } from '../interfaces/path';
import { type Point, PointApi } from '../interfaces/point';
import { type Range, RangeApi } from '../interfaces/range';
import { type NodeSelection, SelectionApi } from '../interfaces/selection';
import { getDefined } from '../internal/get-defined';
import { valueRootIndex, valueRootNodes } from './change/document-change';
import type { DocumentIndex, NodeList } from './change/document-index';
import type { JsonPoint, JsonToken } from './change/tokens';
import type { CommandProjection, FrameRefusalReason } from './command-document';
import {
  frameIndexOf,
  hiddenCaretStamp,
  projectedIndex,
} from './command-frame-projection';
import type { CompositionStamp } from './composition-stamp';
import {
  isInRemovedContent,
  landTextWrite,
  nodeAt,
  struckGridPartAt,
  struckOneTextAt,
} from './content-landing';
import { withEditorUpdateRootScope } from './draft-selection';
import { getEditorRuntimeOwner } from './editor-runtime';
import { topologyHolding } from './identity-owner';
import { getEditorUpdateRoot, isInCommandFrame } from './owner-store';
import { MAIN_ROOT_KEY } from './public-root';
import { mapSelectionThroughChange } from './selection-protocol';
import { uniqueTopologyOf } from './snapshot-index';
import {
  elementIdOf,
  getNodeTargetRoot,
  resolveNodeTargetLocation,
  UNPLACED_TARGET,
} from './state-target-routing';
import { lookupElementId } from './unique-directory';

const TEXT_STARTS = new WeakMap<
  EditorCommandPlace,
  (at: TextTarget | NodeSelection) => boolean
>();

const ELEMENT_ID_PLACES = new WeakMap<
  EditorCommandPlace,
  (id: string) => EditorUniqueHolder | null
>();

const OPTION_PLACES = new WeakMap<
  EditorCommandPlace,
  (options: Readonly<Record<string, unknown>>) => Record<string, unknown> | null
>();

const REMOVALS = new WeakMap<EditorCommandPlace, (at: unknown) => void>();

/**
 * Tells a frame that its command removes `at`, or the selection without one,
 * so a removal of content the frame hides still reaches the recorder.
 *
 * @internal
 */
export const removesAtPlace = (place: EditorCommandPlace, at: unknown) =>
  REMOVALS.get(place)?.(at);

/** @internal */
export const placeElementIdIn = (place: EditorCommandPlace, id: string) =>
  getDefined(ELEMENT_ID_PLACES.get(place))(id);

export const getOptionPlace = (place: EditorCommandPlace) =>
  getDefined(OPTION_PLACES.get(place));

const TARGET_OPTIONS = ['at', 'after', 'before'] as const;

const isOptions = (arg: unknown): arg is Readonly<Record<string, unknown>> =>
  typeof arg === 'object' &&
  arg !== null &&
  !Array.isArray(arg) &&
  !NodeApi.isDescendant(arg);

export const namesElementId = (args: readonly unknown[]) => {
  const options = args.at(-1);

  return (
    isOptions(options) &&
    TARGET_OPTIONS.some((name) => elementIdOf(options[name]) !== undefined)
  );
};

export const missedOptions = (options: unknown) =>
  Object.fromEntries(
    Object.entries(options as Record<string, unknown>).map(([name, value]) => [
      name,
      (TARGET_OPTIONS as readonly string[]).includes(name) &&
      value !== undefined
        ? UNPLACED_TARGET
        : value,
    ])
  );

/** @internal */
export const unframedPlace = (editor: Editor): EditorCommandPlace =>
  Object.freeze({
    location: ((at: NodeTarget | NodeSelection | Span) => {
      const id = elementIdOf(at);

      if (id !== undefined) return lookupElementId(editor, id)?.key ?? null;

      const hiddenFromFrame =
        isInCommandFrame(editor) &&
        (typeof at === 'string' || NodeApi.isDescendant(at)) &&
        getNodeTargetRoot(editor, at) === undefined;

      return hiddenFromFrame ? null : at;
    }) as EditorCommandPlace['location'],
  });

/** @internal */
export const refusesTextStartInStruck = (
  place: EditorCommandPlace,
  at: TextTarget | NodeSelection
) => TEXT_STARTS.get(place)?.(at) ?? false;

type Refuse = (reason: FrameRefusalReason) => void;
const keepWhereHeld: Refuse = () => {};

/**
 * Where stored locations land in a frame. A point first lands where a text
 * write lands, then maps. A range places its start forward and its end
 * backward, so stored content at its edges stays out; ends that cross collapse
 * to where the caret would go. A path keeps its node, or has no place when the
 * projection removes it. A location without a root addresses the update's
 * root, and a selection without one its own root.
 */
export const createFramePlace = (
  editor: Editor,
  projected: CommandProjection,
  stored: EditorDocumentValue,
  storedIndex: (root: string) => SnapshotIndex,
  selectionRoot: string,
  refuse: Refuse,
  stamp: CompositionStamp | null = null,
  refusesStruckTargets = true
) => {
  let heldRefusal: FrameRefusalReason | null = null;
  let located = false;
  let removal: Readonly<{ at: unknown }> | null = null;
  const compositionRoot = stamp && (stamp.place.root ?? selectionRoot);
  const compositionElement =
    stamp && compositionRoot !== null
      ? projected.map.nodePath(compositionRoot, stamp.place.path.slice(0, -1))
      : null;
  // A node the projection shows away from its stored place maps by its open
  // token, which the change deletes there and inserts where it lands.
  const nodes = (selection: NodeSelection, fallbackRoot: string) => {
    const root = SelectionApi.root(selection) ?? fallbackRoot;

    if (!projected.map.reorders(root)) return null;

    const document = valueRootNodes(stored, root) as NodeList<Descendant>;
    const place = (at: Path) =>
      nodeAt(document, at) ? projected.map.nodePath(root, at) : null;
    const paths = selection.paths.map(place);
    const anchorPath = place(selection.anchorPath);
    const focusPath = place(selection.focusPath);
    const [first, ...rest] = paths;

    if (!first || !anchorPath || !focusPath || rest.some((at) => !at)) {
      return null;
    }

    return SelectionApi.nodes([first, ...(rest as Path[])], {
      anchorPath,
      focusPath,
      mode: selection.mode,
      ...(selection.root === undefined ? {} : { root: selection.root }),
    });
  };
  const map = (selection: Selection, fallbackRoot: string) =>
    (SelectionApi.isNode(selection) && nodes(selection, fallbackRoot)) ||
    mapSelectionThroughChange(
      editor,
      selection,
      projected.map.change(),
      stored,
      projected.value,
      fallbackRoot
    ).selection;
  // A stored point maps to a position in the frame. One at a line's edge,
  // beside a leaf, reads on that leaf, so a point beside hidden content at
  // the edge stays on its line.
  const toFrame = (
    point: Point,
    root: string,
    assoc: -1 | 1,
    mapAssoc: -1 | 1 = assoc
  ) => {
    const position = projected.map.toProjected(
      root,
      valueRootIndex(stored, root).positionAt(point),
      mapAssoc < 0 ? 'backward' : 'forward'
    );

    return position === null ? null : pointIn(point, root, position, assoc);
  };
  const pointOnStoredSide = (
    after: DocumentIndex,
    root: string,
    position: number,
    side: -1 | 1,
    point: Point
  ) => {
    const placed = after.pointAt(position, side);

    if (!placed) return placed;

    const element =
      compositionElement && root === compositionRoot
        ? compositionElement
        : hiddenCaretStamp(editor, stored, projected, point, root)
          ? projected.map.nodePath(root, point.path.slice(0, -1))
          : null;

    if (!element) return placed;

    const inElement = (at: JsonPoint) =>
      PathApi.equals(at.path.slice(0, -1), element);

    if (inElement(placed)) return placed;

    const other = after.pointAt(position, side < 0 ? 1 : -1);

    return other && inElement(other) ? other : placed;
  };
  const pointIn = (
    point: Point,
    root: string,
    position: number,
    assoc: -1 | 1
  ) => {
    const after = projectedIndex(projected, root);
    const [next] =
      position < after.length ? after.slice(position, position + 1).tokens : [];
    const [previous] =
      position > 0 ? after.slice(position - 1, position).tokens : [];
    const isElement = (token: JsonToken | undefined, kind: 'close' | 'open') =>
      token?.kind === kind && token.nodeKind === 'element';
    const side =
      isElement(next, 'close') &&
      previous?.kind !== 'open' &&
      !isElement(previous, 'close')
        ? -1
        : isElement(previous, 'open') &&
            next?.kind !== 'close' &&
            !isElement(next, 'open')
          ? 1
          : assoc;
    const placed = pointOnStoredSide(after, root, position, side, point);

    return (
      placed && { ...point, offset: placed.offset, path: [...placed.path] }
    );
  };
  // A range's edge moves off content only the projection holds, such as the
  // line completion gives a container whose lines are all gone: into the
  // range when text lies that way, else out of it, so the range reaches the
  // lines it covers in the stored document and no others.
  const pastAdded = (point: Point | null, root: string, lean: -1 | 1) => {
    if (!point) return point;

    const index = projectedIndex(projected, root);
    const skip = (direction: -1 | 1) => {
      let at: JsonPoint | null = point;

      for (let span = projected.map.added(root, index.positionAt(at)); span;) {
        const edge = direction > 0 ? span.to : span.from;

        at = index.pointAt(edge, direction);

        const position = at && index.positionAt(at);

        // With no text past the span, the nearest text lies back inside it.
        if (
          position === null ||
          (direction > 0 ? position < edge : position > edge)
        ) {
          return null;
        }
        span = projected.map.added(root, position);
      }

      return at;
    };
    const placed = skip(lean) ?? skip(lean < 0 ? 1 : -1);

    return placed
      ? { ...point, offset: placed.offset, path: [...placed.path] }
      : point;
  };
  const inStruckGridPart = (
    path: Path,
    root: string,
    document: NodeList<Descendant>
  ) => {
    const part = struckGridPartAt(editor, path, document);

    return (
      part !== null &&
      projected.map.hides(
        root,
        valueRootIndex(stored, root).nodeRange(part).from + 1
      )
    );
  };
  const refusesStruck = (
    paths: readonly Path[],
    root: string,
    onRefuse: Refuse = refuse
  ) => {
    if (!refusesStruckTargets) return false;

    const document = valueRootNodes(stored, root) as NodeList<Descendant>;

    if (!paths.some((at) => inStruckGridPart(at, root, document))) {
      return false;
    }
    onRefuse('grid');

    return true;
  };
  const refusesStruckText = (
    paths: readonly Path[],
    document: NodeList<Descendant>,
    onRefuse: Refuse
  ) => {
    if (paths.some((at) => struckOneTextAt(editor, at, document))) {
      onRefuse('one-text');
    }
  };
  const insideStruckText = (paths: readonly Path[], root: string) => {
    if (!refusesStruckTargets) return false;

    const document = valueRootNodes(stored, root) as NodeList<Descendant>;

    const inside = (at: Path) => {
      const holder = struckOneTextAt(editor, at, document);

      return holder !== null && holder.length < at.length;
    };

    if (!paths.some(inside)) return false;
    refuse('one-text');

    return true;
  };
  // A caret no surviving line can take, as in a container whose every line
  // is gone, stays in what replaces its line, such as the line completion
  // gives that container.
  const caret = (point: Point, fallbackRoot: string, onRefuse: Refuse) => {
    const root = point.root ?? fallbackRoot;
    const document = valueRootNodes(stored, root) as NodeList<Descendant>;
    const landed = landTextWrite(editor, point, document);

    if (
      inStruckGridPart(point.path, root, document) ||
      inStruckGridPart(landed.path, root, document)
    ) {
      onRefuse('grid');
    }
    refusesStruckText([point.path, landed.path], document, onRefuse);
    if (projected.map.reorders(root)) {
      const at = valueRootIndex(stored, root).positionAt(landed);
      const placement = projected.map.projectRange(root, at, at);

      if (placement?.kind === 'refused') onRefuse(placement.reason);
    }

    return toFrame(
      landed,
      root,
      1,
      isInRemovedContent(editor, landed, document) ? -1 : 1
    );
  };
  // On a root the projection shows in another order, a range places through
  // the map, which refuses one whose image would not hold its content.
  const rangePlacement = (
    start: Point,
    end: Point,
    root: string,
    onRefuse: Refuse
  ) => {
    const index = valueRootIndex(stored, root);
    const placement = projected.map.projectRange(
      root,
      index.positionAt(start),
      index.positionAt(end)
    );

    if (placement?.kind === 'refused') {
      onRefuse(placement.reason);

      return null;
    }

    return placement;
  };
  const storedPathOf = (point: JsonPoint, root: string, assoc: -1 | 1) => {
    const at = projected.map.toStored(
      root,
      projectedIndex(projected, root).positionAt(point),
      assoc
    );

    return at === null
      ? null
      : (valueRootIndex(stored, root).pointAt(at, assoc)?.path ?? null);
  };
  const lastLetterBeforeHungEnd = (from: Point, to: Point, root: string) => {
    if (from.offset !== 0 || to.offset !== 0 || PathApi.hasPrevious(to.path)) {
      return null;
    }

    const index = projectedIndex(projected, root);

    return index.pointAt(index.nodeRange(PathApi.parent(to.path)).from, -1);
  };
  const writtenEnds = (from: Point, to: Point, root: string) => {
    const hung = lastLetterBeforeHungEnd(from, to, root);

    return [
      storedPathOf(from, root, 1),
      storedPathOf(to, root, -1),
      hung && storedPathOf(hung, root, -1),
    ].filter((at) => at !== null);
  };
  const span = (range: Range, fallbackRoot: string, onRefuse: Refuse) => {
    const collapsed = (point: Point) => {
      const placed = caret(point, fallbackRoot, onRefuse);

      return placed && { anchor: placed, focus: placed };
    };

    if (PointApi.equals(range.anchor, range.focus)) {
      return collapsed(range.anchor);
    }

    const root = SelectionApi.root(range) ?? fallbackRoot;

    refusesStruck([range.anchor.path, range.focus.path], root, onRefuse);
    refusesStruckText(
      [range.anchor.path, range.focus.path],
      valueRootNodes(stored, root) as NodeList<Descendant>,
      onRefuse
    );

    const backward = RangeApi.isBackward(range);
    const [start, end] = backward
      ? [range.focus, range.anchor]
      : [range.anchor, range.focus];
    const placement = projected.map.reorders(root)
      ? rangePlacement(start, end, root, onRefuse)
      : null;
    const from = pastAdded(
      placement
        ? pointIn(start, root, placement.from, 1)
        : toFrame(start, root, 1),
      root,
      1
    );
    const to = pastAdded(
      placement ? pointIn(end, root, placement.to, -1) : toFrame(end, root, -1),
      root,
      -1
    );
    if (!from || !to || PointApi.compare(from, to) >= 0) {
      return collapsed(start);
    }

    refusesStruckText(
      writtenEnds(from, to, root),
      valueRootNodes(stored, root) as NodeList<Descendant>,
      onRefuse
    );

    const [anchor, focus] = backward ? [to, from] : [from, to];

    return {
      anchor: {
        ...range.anchor,
        offset: anchor.offset,
        path: [...anchor.path],
      },
      focus: { ...range.focus, offset: focus.offset, path: [...focus.path] },
    };
  };

  const showsEveryLetter = (root: string, at: Path, text: string) => {
    const index = valueRootIndex(stored, root);
    const from = index.positionAt({ offset: 0, path: at });
    const to = index.positionAt({ offset: text.length, path: at });
    const start = projected.map.toProjected(root, from, 'forward');
    const end = projected.map.toProjected(root, to, 'backward');

    return start !== null && end !== null && end - start === to - from;
  };
  const hidesPartOf = (root: string, at: Path, text: string) =>
    text.length === 0 || !showsEveryLetter(root, at, text);
  const path = (at: Path): Path | null => {
    if (at.length === 0) return at;

    const root = getEditorUpdateRoot(editor);
    const node = nodeAt(
      valueRootNodes(stored, root) as NodeList<Descendant>,
      at
    );
    const shown =
      node && !(NodeApi.isText(node) && hidesPartOf(root, at, node.text))
        ? projected.map.nodePath(root, at)
        : null;

    return shown ?? mappedPath(at);
  };
  const mappedPath = (at: Path): Path | null => {
    const mapped = map(
      SelectionApi.nodes([at], { mode: 'block' }),
      getEditorUpdateRoot(editor)
    );

    if (mapped?.kind === 'node') return getDefined(mapped.paths[0]);

    const parentPath = at.slice(0, -1);
    const childCount = (value: EditorDocumentValue, parent: Path) => {
      const rootNodes = valueRootNodes(
        value,
        getEditorUpdateRoot(editor)
      ) as NodeList<Descendant>;

      if (parent.length === 0) return rootNodes.length;

      const node = nodeAt(rootNodes, parent);

      return node && !NodeApi.isText(node) ? node.children.length : null;
    };

    if (at.at(-1) !== childCount(stored, parentPath)) return null;

    const placed = path(parentPath);
    const count = placed && childCount(projected.value, placed);

    return placed && count !== null ? [...placed, count] : null;
  };

  function location<T extends NodeTarget | NodeSelection | Span>(
    at: T
  ): PlacedTarget<T> | null;
  function location(
    at: NodeTarget | NodeSelection | Span
  ): NodeTarget | NodeSelection | Span | null {
    located = true;
    const id = elementIdOf(at);

    if (id !== undefined) return placeElementId(id)?.key ?? null;
    const isNode = NodeApi.isDescendant(at);

    if (SelectionApi.isNode(at)) {
      const root = SelectionApi.root(at) ?? getEditorUpdateRoot(editor);

      if (refusesStruck(at.paths, root) || insideStruckText(at.paths, root)) {
        return null;
      }

      const mapped = map(at, getEditorUpdateRoot(editor));

      return mapped?.kind === 'node' ? mapped : null;
    }
    if (!isNode && PointApi.isPoint(at)) {
      return caret(at, getEditorUpdateRoot(editor), refuse);
    }
    if (LocationApi.isSpan(at)) {
      const root = getEditorUpdateRoot(editor);

      if (refusesStruck(at, root) || insideStruckText(at, root)) return null;

      const from = path(at[0]);
      const to = path(at[1]);

      return from && to && [from, to];
    }
    if (!isNode && RangeApi.isRange(at)) {
      const placed = span(at, getEditorUpdateRoot(editor), refuse);

      return placed && { ...at, ...placed };
    }

    const resolved = resolveNodeTargetLocation(editor, at as TextTarget);
    const target = resolved && PathApi.isPath(resolved) ? resolved : null;
    const root = getEditorUpdateRoot(editor);

    if (
      target &&
      (refusesStruck([target], root) || insideStruckText([target], root))
    ) {
      return null;
    }

    const placed = target ? path(target) : null;

    return placed && (typeof at === 'string' || isNode) ? at : placed;
  }

  const startsInStruckText = (at: TextTarget | NodeSelection) => {
    if (SelectionApi.isNode(at)) return false;

    const resolved = resolveNodeTargetLocation(editor, at);

    if (!resolved || !PathApi.isPath(resolved)) return false;

    const root = getEditorUpdateRoot(editor);
    const node = nodeAt(
      valueRootNodes(stored, root) as NodeList<Descendant>,
      resolved
    );

    return (
      node !== undefined &&
      insideStruckText([[...resolved, ...NodeApi.first(node, [])[1]]], root)
    );
  };
  // An id names the element that holds it in the frame's document: the copy a
  // pending move shows, never its struck original. A root the projection
  // leaves alone shows what it stores. A holder only the stored document
  // shows refuses as its key does, then places nowhere.
  const storedHolders = new Map<string, EditorUniqueHolder | null>();
  const storedHolder = (id: string) => {
    const known = storedHolders.get(id);

    if (known !== undefined) return known;

    const held = lookupElementId(editor, id);

    storedHolders.set(id, held);

    return held;
  };
  const placeElementId = (id: string) => {
    located = true;
    const held = storedHolder(id);
    const changed = projected.map.roots;

    if (held && !changed.includes(held.root)) return held;
    for (const root of changed.toSorted((a, b) =>
      a === MAIN_ROOT_KEY ? -1 : b === MAIN_ROOT_KEY ? 1 : a < b ? -1 : 1
    )) {
      const topology = uniqueTopologyOf(
        getEditorRuntimeOwner(editor),
        frameIndexOf(editor, stored, projected, root, () => storedIndex(root)),
        valueRootNodes(projected.value, root)
      );
      const [shown] = (topology &&
        topologyHolding(topology, 'id', id)?.all()) || [null];

      if (shown?.key) return { key: shown.key, path: shown.path, root };
    }
    if (held && !refusesStruck([held.path], held.root)) {
      insideStruckText([held.path], held.root);
    }

    return null;
  };
  const placeOptions = (options: Readonly<Record<string, unknown>>) => {
    const id = elementIdOf(options.at);
    const held = id === undefined ? null : storedHolder(id);
    const inHolderRoot = <T>(fn: () => T) =>
      held ? withEditorUpdateRootScope(editor, held.root, fn) : fn();
    const placed: Record<string, unknown> = { ...options };

    for (const name of ['at', 'after', 'before', 'to'] as const) {
      const target = options[name] as NodeTarget | undefined;

      if (target === undefined || target === null) continue;

      const at = inHolderRoot(() => location(target));

      if (at === null) return null;
      placed[name] = at;
    }

    const childIndexInFrame = (position: number) =>
      inHolderRoot(() => {
        const holder = resolveNodeTargetLocation(
          editor,
          placed.at as TextTarget
        );
        const child =
          holder && PathApi.isPath(holder) ? path([...holder, position]) : null;

        return child?.at(-1) ?? null;
      });
    const { position } = options;

    if (held && typeof position === 'number') {
      const index = childIndexInFrame(position);

      if (index === null) return null;
      placed.position = index;
    }

    return placed;
  };
  const place: EditorCommandPlace = Object.freeze({ location });

  TEXT_STARTS.set(place, startsInStruckText);
  ELEMENT_ID_PLACES.set(place, placeElementId);
  OPTION_PLACES.set(place, placeOptions);
  REMOVALS.set(place, (at) => {
    removal = { at };
  });
  const placeSelection = (
    selection: Selection,
    root: string,
    onRefuse: Refuse
  ): Selection => {
    if (!selection) return null;

    switch (selection.kind) {
      case 'node': {
        refusesStruck(
          selection.paths,
          SelectionApi.root(selection) ?? root,
          onRefuse
        );

        return map(selection, root);
      }

      case 'grid': {
        refusesStruck(
          [selection.anchorCellPath, selection.focusCellPath],
          SelectionApi.root(selection) ?? root,
          onRefuse
        );

        return map(selection, root);
      }

      case 'multi-range': {
        const placedRanges: Range[] = [];

        for (const range of selection.ranges) {
          const placed = span(range, root, onRefuse);

          if (placed) placedRanges.push(placed);
        }

        if (placedRanges.length === 0) return null;

        return SelectionApi.multiRange(placedRanges as [Range, ...Range[]], {
          primaryIndex: Math.min(
            selection.primaryIndex,
            placedRanges.length - 1
          ),
        });
      }

      case 'record': {
        return selection;
      }

      case 'text': {
        const placed = span(selection, root, onRefuse);

        return placed && { ...selection, ...placed };
      }

      default: {
        const _exhaustive: never = selection;

        return _exhaustive;
      }
    }
  };

  return Object.freeze({
    /**
     * Places the selection a frame starts with. One the frame cannot place
     * keeps where it would hold it, and refuses only a body that acts at it.
     */
    held: (selection: Selection): Selection =>
      placeSelection(selection, selectionRoot, (reason) => {
        heldRefusal ??= reason;
      }),
    located: () => located,
    removal: () => removal,
    place,
    /**
     * Refuses a body that placed no location, which acts at the selection,
     * when the frame could not place the selection it started with.
     */
    refuseAtHeldSelection: () => {
      if (!located && heldRefusal) refuse(heldRefusal);
    },
    selection: (selection: Selection): Selection =>
      placeSelection(selection, selectionRoot, refuse),
    bookCaret: (selection: Selection, root: string): Selection =>
      placeSelection(selection, root, keepWhereHeld),
  });
};
