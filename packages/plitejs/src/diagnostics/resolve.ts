import {
  type Descendant,
  type Editor,
  type Element,
  ElementApi,
  type NodeTextRangeView,
  type Path,
  PathApi,
  type Range,
  RangeApi,
  type RelocateTextQuoteOptions,
  type RootKey,
  TextApi,
  type TextQuoteAnchor,
  relocateTextQuoteAnchorInNodes,
} from '../index';
import {
  captureSingleBlockQuote,
  computeBlockKind,
  crossesVoid,
  locatePointInBlock,
  projectBlock,
  rangeFromProjection,
} from './projection';
import type { Diagnostic, ResolvedDiagnosticTarget } from './types';

const isEditorLike = (view: Editor | NodeTextRangeView): view is Editor =>
  typeof (view as { id?: unknown }).id === 'string';

const toReadView = (view: Editor | NodeTextRangeView): NodeTextRangeView =>
  isEditorLike(view) ? view.read : view;

const getRootChildren = (
  view: NodeTextRangeView,
  root?: RootKey
): readonly Descendant[] | null => {
  if (root === undefined || root === 'main') {
    const rawChildren = (
      view as unknown as { children?: () => readonly Descendant[] }
    ).children;

    if (typeof rawChildren === 'function') return rawChildren();

    const rawValue = (
      view as unknown as {
        value?: () => Readonly<{ children: readonly Descendant[] }>;
      }
    ).value;

    return typeof rawValue === 'function' ? rawValue().children : null;
  }

  const rootApi = (
    view as unknown as {
      roots?: { get?: (key: RootKey) => readonly Descendant[] | undefined };
    }
  ).roots;

  return rootApi?.get?.(root) ?? null;
};

const getNodeEntryByKey = (
  view: NodeTextRangeView,
  key: string,
  root?: RootKey
): readonly [Element, Path] | null => {
  const nodesApi = view.nodes as unknown as {
    get?: (
      nodeKey: string,
      options?: Readonly<{ root?: RootKey }>
    ) => readonly [Descendant, Path] | null | undefined;
  };
  const found =
    root !== undefined ? nodesApi.get?.(key, { root }) : nodesApi.get?.(key);

  if (!found || !ElementApi.isElement(found[0])) return null;

  return [found[0], found[1]];
};

const getNodeEntryById = (
  view: NodeTextRangeView,
  id: string,
  root?: RootKey
): readonly [Element, Path] | null => {
  const nodesApi = view.nodes as unknown as {
    byId?: (
      nodeId: string,
      options?: Readonly<{ root?: RootKey }>
    ) =>
      | Readonly<{ node: Descendant; path: Path }>
      | readonly [Descendant, Path]
      | null
      | undefined;
  };
  const found =
    root !== undefined ? nodesApi.byId?.(id, { root }) : nodesApi.byId?.(id);

  if (!found) return null;

  if (Array.isArray(found)) {
    return ElementApi.isElement(found[0]) ? [found[0], found[1]] : null;
  }

  const obj = found as Readonly<{ node?: Descendant; path?: Path }>;

  if (!obj.node || !obj.path || !ElementApi.isElement(obj.node)) return null;

  return [obj.node, obj.path];
};

const getNodeAtPath = (
  view: NodeTextRangeView,
  path: Path,
  root?: RootKey
): Descendant | null => {
  const children = getRootChildren(view, root);

  if (!children || path.length === 0) return null;

  let current: Descendant | undefined = children[path[0]];

  for (let i = 1; i < path.length; i += 1) {
    if (!current || !ElementApi.isElement(current)) return null;
    current = current.children[path[i]];
  }

  return current ?? null;
};

const validatePoint = (
  view: NodeTextRangeView,
  point: Range['anchor'],
  root?: RootKey
): boolean => {
  const node = getNodeAtPath(view, point.path, root);

  return (
    node !== null &&
    TextApi.isText(node) &&
    point.offset >= 0 &&
    point.offset <= node.text.length
  );
};

const extractRangeText = (
  view: NodeTextRangeView,
  range: Range,
  root?: RootKey
): string | null => {
  const [start, end] = RangeApi.edges(range);

  if (PathApi.equals(start.path, end.path)) {
    const node = getNodeAtPath(view, start.path, root);

    if (!node || !TextApi.isText(node)) return null;

    return node.text.slice(start.offset, end.offset);
  }

  const children = getRootChildren(view, root);

  if (!children) return null;

  const chunks: string[] = [];
  let started = false;
  let finished = false;

  const walk = (nodes: readonly Descendant[], parent: Path) => {
    for (let i = 0; i < nodes.length; i += 1) {
      if (finished) return;
      const node = nodes[i];
      const path = [...parent, i];

      if (TextApi.isText(node)) {
        if (!started && PathApi.equals(path, start.path)) {
          started = true;
          chunks.push(node.text.slice(start.offset));
          continue;
        }
        if (started) {
          if (PathApi.equals(path, end.path)) {
            chunks.push(node.text.slice(0, end.offset));
            finished = true;

            return;
          }
          if (view.nodes.isContent(node)) chunks.push(node.text);
        }
        continue;
      }

      if (ElementApi.isElement(node)) {
        if (started && view.schema.isVoid?.(node)) {
          chunks.push('\uFFFC');
          continue;
        }
        walk(node.children, path);
      }
    }
  };

  walk(children, []);

  return finished ? chunks.join('') : null;
};

const relocateQuote = (
  view: NodeTextRangeView,
  anchor: TextQuoteAnchor,
  options?: RelocateTextQuoteOptions
): ResolvedDiagnosticTarget => {
  const children = getRootChildren(view, anchor.root);

  if (!children) {
    return Object.freeze({
      kind: 'orphaned',
      status: 'orphaned',
      verifiedLive: false,
    });
  }

  const relocated = relocateTextQuoteAnchorInNodes(children, anchor, options);

  if (relocated.status === 'orphaned') {
    return Object.freeze({
      kind: 'orphaned',
      status: 'orphaned',
      verifiedLive: false,
    });
  }

  return Object.freeze({
    ...(relocated.status === 'fuzzy' ? { distance: relocated.distance } : {}),
    kind: 'range',
    range: relocated.range,
    ...(anchor.root !== undefined ? { root: anchor.root } : {}),
    status: relocated.status,
    // Relocated quotes can display and navigate, never blindly authorize writes.
    verifiedLive: false,
  });
};

/** Resolve a diagnostic's target against a live editor or read view, reporting whether it is verified live for safe writes. */
export const resolveDiagnosticTarget = (
  viewInput: Editor | NodeTextRangeView,
  diagnostic: Diagnostic,
  options?: RelocateTextQuoteOptions
): ResolvedDiagnosticTarget => {
  const view = toReadView(viewInput);
  const { matchedText, target } = diagnostic;

  switch (target.kind) {
    case 'document': {
      return Object.freeze({
        kind: 'document',
        ...(target.root !== undefined ? { root: target.root } : {}),
        status: 'exact',
        verifiedLive: true,
      });
    }

    case 'node': {
      let found: readonly [Element, Path] | null = null;
      const resolvedKey = target.blockKey;

      if (target.blockKey !== undefined) {
        found = getNodeEntryByKey(view, target.blockKey, target.root);
      }
      if (!found && target.nodeId !== undefined) {
        found = getNodeEntryById(view, target.nodeId, target.root);
      }
      if (!found && target.path !== undefined) {
        const node = getNodeAtPath(view, target.path, target.root);

        if (node && ElementApi.isElement(node)) {
          found = [node, target.path];
        }
      }

      if (!found) {
        return Object.freeze({
          kind: 'orphaned',
          status: 'orphaned',
          verifiedLive: false,
        });
      }

      return Object.freeze({
        ...(resolvedKey !== undefined ? { blockKey: resolvedKey } : {}),
        kind: 'node',
        path: found[1],
        ...(target.root !== undefined ? { root: target.root } : {}),
        status: 'exact',
        verifiedLive: true,
      });
    }

    case 'block-text': {
      const byKey = getNodeEntryByKey(view, target.blockKey, target.root);
      const found =
        byKey ??
        (target.blockId !== undefined
          ? getNodeEntryById(view, target.blockId, target.root)
          : null);

      if (found && computeBlockKind(view, found[0]) === 'text-block') {
        const projection = projectBlock(view, found[0]);

        if (
          target.start >= 0 &&
          target.start < target.end &&
          target.end <= projection.text.length &&
          !crossesVoid(projection.voidOffsets, target.start, target.end) &&
          (matchedText === undefined ||
            projection.text.slice(target.start, target.end) === matchedText)
        ) {
          const range = rangeFromProjection(
            projection,
            found[1],
            target.start,
            target.end
          );

          if (range) {
            return Object.freeze({
              blockKey: target.blockKey,
              kind: 'range',
              range,
              ...(target.root !== undefined ? { root: target.root } : {}),
              status: 'exact',
              verifiedLive: byKey !== null || target.blockId !== undefined,
            });
          }
        }
      }

      if (target.quote) {
        return relocateQuote(view, target.quote, options);
      }

      return Object.freeze({
        kind: 'orphaned',
        status: 'orphaned',
        verifiedLive: false,
      });
    }

    case 'range': {
      const valid =
        validatePoint(view, target.range.anchor, target.root) &&
        validatePoint(view, target.range.focus, target.root);

      if (valid) {
        const liveText =
          matchedText !== undefined
            ? extractRangeText(view, target.range, target.root)
            : matchedText;

        if (matchedText === undefined || liveText === matchedText) {
          return Object.freeze({
            kind: 'range',
            range: target.range,
            ...(target.root !== undefined ? { root: target.root } : {}),
            status: 'exact',
            verifiedLive: true,
          });
        }
      }

      if (target.quote) {
        return relocateQuote(view, target.quote, options);
      }

      return Object.freeze({
        kind: 'orphaned',
        status: 'orphaned',
        verifiedLive: false,
      });
    }

    case 'quote': {
      return relocateQuote(view, target.anchor, options);
    }

    case 'record': {
      const recordsApi = (
        view as unknown as {
          records?: {
            has?: (set: string, id: string) => boolean;
          };
        }
      ).records;

      if (typeof recordsApi?.has === 'function') {
        let exists = false;

        try {
          exists = recordsApi.has(target.recordSet, target.recordId);
        } catch {
          exists = false;
        }
        if (exists) {
          return Object.freeze({
            ...(target.field !== undefined ? { field: target.field } : {}),
            kind: 'record' as const,
            recordId: target.recordId,
            recordSet: target.recordSet,
            status: 'exact' as const,
            verifiedLive: true,
          });
        }
      }

      return Object.freeze({
        kind: 'orphaned',
        status: 'orphaned',
        verifiedLive: false,
      });
    }

    default: {
      return Object.freeze({
        kind: 'orphaned',
        status: 'orphaned',
        verifiedLive: false,
      });
    }
  }
};

/** Capture a resilient `TextQuoteAnchor` for a diagnostic span so it can be relocated for display or navigation after edits or eviction. */
export const captureDiagnosticQuote = (
  viewInput: Editor | NodeTextRangeView,
  diagnostic: Diagnostic
): TextQuoteAnchor | null => {
  const view = toReadView(viewInput);
  const { target } = diagnostic;

  if (target.kind === 'quote') return target.anchor;

  if (target.kind === 'block-text') {
    if (target.quote) return target.quote;

    const found =
      getNodeEntryByKey(view, target.blockKey, target.root) ??
      (target.blockId !== undefined
        ? getNodeEntryById(view, target.blockId, target.root)
        : null);

    if (!found || computeBlockKind(view, found[0]) !== 'text-block') {
      return null;
    }

    const projection = projectBlock(view, found[0]);

    return captureSingleBlockQuote(
      projection,
      found[0],
      target.start,
      target.end,
      target.root
    );
  }

  if (target.kind === 'range') {
    if (target.quote) return target.quote;

    const [startEdge, endEdge] = RangeApi.edges(target.range);
    const common = PathApi.common(startEdge.path, endEdge.path);

    for (let depth = common.length; depth >= 1; depth -= 1) {
      const candidatePath = common.slice(0, depth);
      const node = getNodeAtPath(view, candidatePath, target.root);

      if (!node || !ElementApi.isElement(node)) continue;
      if (computeBlockKind(view, node) !== 'text-block') continue;

      const startLoc = locatePointInBlock(view, node, candidatePath, startEdge);
      const endLoc = locatePointInBlock(view, node, candidatePath, endEdge);

      if (startLoc?.kind !== 'text' || endLoc?.kind !== 'text') return null;

      const projection = projectBlock(view, node);

      return captureSingleBlockQuote(
        projection,
        node,
        startLoc.offset,
        endLoc.offset,
        target.root
      );
    }
  }

  return null;
};
