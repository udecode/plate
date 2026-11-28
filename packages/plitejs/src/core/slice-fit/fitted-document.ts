import type {
  ContentSlice,
  Descendant,
  EditorDocumentValue,
  EditorSelectionMapContext,
  Path,
  Point,
  Range,
  RootKey,
  Selection,
  Value,
} from '../../interfaces';
import { ElementApi, NodeApi } from '../../interfaces';
import type { ChangeDraft, DraftStep } from '../change/builder';
import {
  DocumentChange,
  createInternalDocumentChange,
  getInternalDocumentChangeEntries,
  mapInternalDocumentChangePosition,
} from '../change/document-change';
import type { DocumentIndex } from '../change/document-index';
import type { Relocation } from '../change/lineage';
import { historyFollowsAllFacts } from '../change/record';
import { RootChange, type RootChangeSection } from '../change/root-change';
import { sliceFacts } from '../change/slice-facts';
import { PreparedTokenSlice, commonSuffixLength } from '../change/tokens';
import { profileCoreDuration } from '../profiling';
import { toPublicRoot } from '../public-root';
import {
  mapCanonicalRepresentationPoint,
  type CanonicalFitPreparation,
} from '../representation';
import { mapSelectionWithContext } from '../selection-protocol';
import type {
  MaterializedSliceFitCandidate,
  SliceBoundaryCandidate,
} from './frontier';
import { FitOriginLog, type FitSection } from './origin';
import {
  landedRelocations,
  type FitLanding,
  type RootFitPathProvenance,
} from './provenance';
import type { SliceFitterDependencies } from './types';

// A local candidate replaces through the end of its block and re-emits the
// unchanged tail; mapped as a replacement, that tail pins forward anchors at
// the insertion point to the replacement's start.
// Trimmed to nothing, an identical replacement would read as a fit that
// changed nothing, and the range guard would refuse its placement.
const trimsEverything = (
  trimmed: number,
  {
    from,
    insert,
    to,
  }: Readonly<{ from: number; insert: PreparedTokenSlice; to: number }>
) => trimmed === insert.length && trimmed === to - from;

export const withoutUnchangedTail = <T extends FitSection>(
  document: DocumentIndex,
  candidate: T
): T => {
  if (
    ('semanticChange' in candidate && candidate.semanticChange) ||
    candidate.to === candidate.from
  ) {
    return candidate;
  }

  const { insert } = candidate;
  const replaced = document.slice(candidate.from, candidate.to);
  const common = commonSuffixLength(
    replaced.tokens,
    insert.tokens,
    Math.min(replaced.length, insert.length)
  );

  if (common === 0) return candidate;
  const replacedStart = replaced.length - common;
  const insertStart = insert.length - common;
  // Close tokens carry no type, so the common suffix can pair a replaced or
  // ancestor block's close with the close of a block the insert adds after its
  // first close. Keep that close when the replaced range opened the block, or
  // when a closes-only tail pairs closes of different element types.
  const insertOpens: Array<Readonly<{ split: boolean; type: unknown }>> = [];
  let seenElementClose = false;

  for (const [index, token] of insert.tokens.entries()) {
    if (insert.offsets[index] >= insertStart) break;
    if (token.kind === 'open' && token.nodeKind === 'element') {
      insertOpens.push({ split: seenElementClose, type: token.props.type });
    } else if (token.kind === 'close' && token.nodeKind === 'element') {
      seenElementClose = true;
      insertOpens.pop();
    }
  }

  let cut = replacedStart;
  const docOpens: Array<Readonly<{ inReplaced: boolean; type: unknown }>> =
    document
      .openContextAt(candidate.from)
      .filter(
        ({ from, kind, to }) =>
          kind === 'element' && from < candidate.from && candidate.from < to
      )
      .map(({ path }) => ({
        inReplaced: false,
        type: document.node(path).type,
      }));
  let tailDepth = 0;
  let tailHasContent = false;

  for (const [index, token] of replaced.tokens.entries()) {
    const at = replaced.offsets[index];

    if (at < replacedStart) {
      if (token.kind === 'open' && token.nodeKind === 'element') {
        docOpens.push({ inReplaced: true, type: token.props.type });
      } else if (token.kind === 'close' && token.nodeKind === 'element') {
        docOpens.pop();
      }
    } else if (token.kind !== 'close') {
      tailHasContent = true;
      if (token.kind === 'open' && token.nodeKind === 'element') {
        tailDepth += 1;
      }
    } else if (token.nodeKind === 'element') {
      if (tailDepth > 0) {
        tailDepth -= 1;
      } else {
        const docOpen = docOpens.pop();
        const insertOpen = insertOpens.pop();

        if (
          insertOpen?.split &&
          docOpen &&
          (docOpen.inReplaced ||
            (!tailHasContent && insertOpen.type !== docOpen.type))
        ) {
          cut = at + 1;
        }
      }
    }
  }

  const tail = replaced.length - cut;

  return tail === 0 || trimsEverything(tail, candidate)
    ? candidate
    : Object.freeze({
        ...candidate,
        insert: insert.slice(0, insert.length - tail),
        to: candidate.to - tail,
      });
};

export const lookAlikeChange = (
  document: DocumentIndex,
  candidate: MaterializedSliceFitCandidate,
  plain: Readonly<{
    changes: ReadonlyArray<
      Readonly<{ from: number; insert: PreparedTokenSlice; to: number }>
    >;
    properties: readonly RootChangeSection[];
  }>
) =>
  candidate.semanticChange
    ? RootChange.create(document, candidate.semanticChange)
    : RootChange.create(document, [
        ...plain.properties,
        ...plain.changes.map(({ from, insert, to }) => ({
          from,
          insert,
          to,
        })),
      ]);

/**
 * A move's raw landing, with the relocations that tie each landed text to
 * the text it came from, so the canonical pass can judge a value it carried.
 */
const landedMove = (
  builder: ChangeDraft,
  change: DocumentChange,
  fitLanding?: FitLanding
) => {
  if (
    !builder.tracksPlaces ||
    fitLanding?.kind !== 'move' ||
    fitLanding.sources.length === 0
  ) {
    return {};
  }

  const indexedAfter = new Map<string, DocumentIndex>();
  const relocations: Relocation[] = [];

  for (const [root, rootChange] of getInternalDocumentChangeEntries(change)) {
    const after = rootChange.apply(builder.getIndex(root));

    indexedAfter.set(root, after);
    relocations.push(
      ...landedRelocations(root, after, rootChange, fitLanding.sources)
    );
  }

  return relocations.length > 0 ? { indexedAfter, relocations } : {};
};

const fittedFacts = (builder: ChangeDraft, change: DocumentChange) =>
  historyFollowsAllFacts()
    ? sliceFacts(change, (root) => builder.getIndex(root))
    : undefined;

const getNodeToken = (node: Descendant, kind: 'close' | 'open') => {
  if (kind === 'close') {
    return {
      kind,
      nodeKind: NodeApi.isText(node) ? ('text' as const) : ('element' as const),
    };
  }

  if (NodeApi.isText(node)) {
    const { text: _text, ...props } = node;

    return { kind, nodeKind: 'text' as const, props };
  }

  const { children: _children, ...props } = node;

  return { kind, nodeKind: 'element' as const, props };
};

export const getContentEndOffset = (slice: PreparedTokenSlice) => {
  let offset = slice.length;

  for (let index = slice.tokens.length - 1; index >= 0; index--) {
    if (slice.tokens[index]?.kind !== 'close') break;

    offset -= 1;
  }

  return offset;
};

export const createFittedDocumentHelpers = <V extends Value>(
  deps: SliceFitterDependencies<V>
) => {
  const { getDescendant, getEditor, getElementBehavior, schemaApi: api } = deps;

  const endsInInlineVoid = (slice: ContentSlice) => {
    let node = slice.content.at(-1);

    while (node && ElementApi.isElement(node)) {
      const behavior = getElementBehavior(node);

      if (behavior.inline && behavior.void) return true;
      node = node.children.at(-1);
    }

    return false;
  };

  const restorePartiallyDeletedContext = (
    document: DocumentIndex,
    rootChildren: readonly Descendant[],
    start: Point,
    end: Point,
    boundary: SliceBoundaryCandidate,
    exactFrom: number,
    exactTo: number,
    insert: PreparedTokenSlice
  ) => {
    const tokens: Array<ReturnType<typeof getNodeToken>> = [];

    if (boundary.from < exactFrom && boundary.to === exactTo) {
      for (let depth = 1; depth <= end.path.length; depth++) {
        const path = end.path.slice(0, depth);
        const node = getDescendant(rootChildren, path);

        if (!node) continue;

        const range = document.nodeRange(path);

        if (range.from >= boundary.from && range.from < exactTo) {
          tokens.push(getNodeToken(node, 'open'));
        }
      }
    }

    const prefix = PreparedTokenSlice.fromJSON(tokens);

    tokens.length = 0;
    if (boundary.from === exactFrom && boundary.to > exactTo) {
      for (let depth = start.path.length; depth > 0; depth--) {
        const path = start.path.slice(0, depth);
        const node = getDescendant(rootChildren, path);

        if (!node) continue;

        const range = document.nodeRange(path);

        if (range.to > exactFrom && range.to <= boundary.to) {
          tokens.push(getNodeToken(node, 'close'));
        }
      }
    }

    const suffix = PreparedTokenSlice.fromJSON(tokens);

    const restored =
      prefix.length === 0 && suffix.length === 0
        ? insert
        : PreparedTokenSlice.concat([prefix, insert, suffix]);
    const origins = new FitOriginLog();

    origins.add(prefix.length, 'fit');
    origins.add(insert.length, 'slice');
    origins.add(suffix.length, 'fit');

    return {
      content: { from: prefix.length, to: prefix.length + insert.length },
      insert: restored,
      origins: origins.seal(restored),
      selectionOffset: prefix.length + getContentEndOffset(insert),
    };
  };

  const prepareFittedDocument = (
    builder: ChangeDraft,
    rawChange: DocumentChange,
    diffsWholeValue: boolean,
    stepFit: DraftStep['fit'],
    fitPreparation?: CanonicalFitPreparation,
    trustedCanonical?: Readonly<{
      createIndexes: () => ReadonlyMap<string, DocumentIndex>;
      runtimeCandidatePaths: ReadonlyMap<
        string,
        ReadonlyArray<readonly number[]>
      >;
    }>,
    fitLanding?: FitLanding
  ) => {
    const facts = diffsWholeValue ? undefined : fittedFacts(builder, rawChange);

    if (trustedCanonical) {
      const indexedAfter = profileCoreDuration(
        'slice-fit-changeset-apply',
        trustedCanonical.createIndexes
      );
      const runtimeCandidates = new Map(
        [...trustedCanonical.runtimeCandidatePaths].map(([root, paths]) => {
          const index = indexedAfter.get(root);

          if (!index) {
            throw new Error(
              `Missing trusted indexed result for runtime candidates in root "${root}".`
            );
          }

          return [
            root,
            Object.freeze(
              paths.map((path) =>
                Object.freeze({
                  node: index.node([...path] as Path),
                  path,
                })
              )
            ),
          ] as const;
        })
      );
      const step = builder.applyTrustedCanonical(rawChange, {
        facts,
        fit: stepFit,
        indexedAfter,
        origin: 'slice',
        runtimeCandidates,
      });

      return {
        canonicalAfter: step.after as EditorDocumentValue,
        canonicalIndexes: step.indexedAfter,
        change: rawChange,
        constructionChange: DocumentChange.empty,
        prepared: builder.prepare(rawChange, { classify: false }),
        rawAfter: step.after as EditorDocumentValue,
        rawIndexes: step.indexedAfter,
      };
    }

    const rawStep = profileCoreDuration('slice-fit-changeset-apply', () =>
      builder.apply(rawChange, {
        classify: false,
        facts,
        fit: stepFit,
        origin: 'slice',
        ...landedMove(builder, rawChange, fitLanding),
      })
    );
    const constructionStep = profileCoreDuration(
      'slice-fit-canonical-change-finalize',
      () => builder.finalize(fitPreparation, { classify: false })
    );
    const canonicalAfter = builder.value as EditorDocumentValue;
    const change = profileCoreDuration('slice-fit-canonical-change-map', () =>
      builder.classify()
    );
    const constructionChange = constructionStep?.change ?? DocumentChange.empty;

    return {
      canonicalAfter,
      canonicalIndexes: constructionStep?.indexedAfter ?? rawStep.indexedAfter,
      change,
      constructionChange,
      prepared: builder.prepare(change),
      rawAfter: rawStep.after as EditorDocumentValue,
      rawIndexes: rawStep.indexedAfter,
    };
  };

  const mapFittedSelectionPoint = (
    rawDocument: DocumentIndex,
    canonicalDocument: DocumentIndex,
    constructionChange: DocumentChange,
    root: string,
    rawPosition: number,
    selectionAssociation: -1 | 1 = -1
  ) => {
    const rawPoint = rawDocument.pointAt(rawPosition, selectionAssociation);

    return rawPoint
      ? mapCanonicalRepresentationPoint(
          getEditor(),
          rawDocument,
          canonicalDocument,
          constructionChange,
          root,
          { offset: rawPoint.offset, path: [...rawPoint.path] },
          selectionAssociation === 1 || rawPoint.offset === 0 ? 1 : -1
        )
      : null;
  };

  const mapFittedLanding = (
    rawDocument: DocumentIndex,
    canonicalDocument: DocumentIndex,
    constructionChange: DocumentChange,
    root: string,
    content: Readonly<{ from: number; to: number }>
  ): Range | null => {
    const edge = (position: number, inward: -1 | 1): Point | null => {
      const raw =
        rawDocument.pointAt(position, inward) ??
        rawDocument.pointAt(position, inward === 1 ? -1 : 1);
      const point =
        raw &&
        mapCanonicalRepresentationPoint(
          getEditor(),
          rawDocument,
          canonicalDocument,
          constructionChange,
          root,
          { offset: raw.offset, path: [...raw.path] },
          inward
        );

      return (
        point && {
          offset: point.offset,
          path: [...point.path],
          ...(root === 'main' ? {} : { root }),
        }
      );
    };
    const anchor = edge(content.from, 1);
    const focus = edge(content.to, -1);

    return anchor && focus ? { anchor, focus } : null;
  };

  const resolveExternalDocumentPoint = (
    source: readonly Descendant[],
    document: DocumentIndex,
    point: Point
  ): Point | null => {
    const direct = getDescendant(source, point.path);

    if (direct && NodeApi.isText(direct)) {
      return {
        offset: Math.min(point.offset, direct.text.length),
        path: [...point.path],
        ...(point.root === undefined ? {} : { root: point.root }),
      };
    }
    if (direct && ElementApi.isElement(direct)) {
      const [first, path] = NodeApi.first(direct, []);

      if (NodeApi.isText(first)) {
        return {
          offset: Math.min(point.offset, first.text.length),
          path: [...point.path, ...path],
          ...(point.root === undefined ? {} : { root: point.root }),
        };
      }
    }

    const fallback = document.pointAt(0, 1);

    return fallback
      ? {
          offset: fallback.offset,
          path: [...fallback.path],
          ...(point.root === undefined ? {} : { root: point.root }),
        }
      : null;
  };

  const createExternalRootMapper = (
    source: readonly Descendant[],
    sourceDocument: DocumentIndex,
    provenance: RootFitPathProvenance,
    constructionChange: DocumentChange,
    root: RootKey,
    rawDocument: DocumentIndex,
    canonicalDocument: DocumentIndex
  ) => {
    const resolveSourcePoint = (point: Point) =>
      resolveExternalDocumentPoint(source, sourceDocument, point);
    const getCanonicalAssociation = (point: Point, fallback: -1 | 1) => {
      const node = getDescendant(source, point.path);

      if (!node || !NodeApi.isText(node) || node.text !== '') return fallback;
      const index = point.path.at(-1);

      if (index === undefined) return fallback;
      const parent = getDescendant(source, point.path.slice(0, -1));

      if (!parent || !ElementApi.isElement(parent)) return fallback;
      const previous = parent.children[index - 1];

      return previous &&
        ElementApi.isElement(previous) &&
        api.isInline(previous)
        ? 1
        : fallback;
    };
    let textAlignedChange: DocumentChange | undefined;
    const getTextAlignedChange = () => {
      if (!textAlignedChange) {
        const aligned = constructionChange.empty
          ? null
          : RootChange.aligned(rawDocument, canonicalDocument);

        textAlignedChange = aligned
          ? createInternalDocumentChange(new Map([[root, aligned]]))
          : constructionChange;
      }

      return textAlignedChange;
    };
    const mapPoint: EditorSelectionMapContext['mapPoint'] = (
      point,
      options = {}
    ) => {
      const sourcePoint = resolveSourcePoint(point);

      if (!sourcePoint) return null;
      const association = getCanonicalAssociation(
        sourcePoint,
        options.association === 'backward' ? -1 : 1
      );
      const rawPoint = provenance.mapPoint(
        sourcePoint,
        sourceDocument,
        rawDocument,
        association,
        options.deletion
      );

      if (!rawPoint) return null;
      const mapped = constructionChange.empty
        ? { offset: rawPoint.offset, path: [...rawPoint.path] }
        : mapCanonicalRepresentationPoint(
            getEditor(),
            rawDocument,
            canonicalDocument,
            getTextAlignedChange(),
            root,
            { offset: rawPoint.offset, path: [...rawPoint.path] },
            association
          );

      return mapped
        ? {
            offset: mapped.offset,
            path: [...mapped.path],
            ...(point.root === undefined ? {} : { root }),
          }
        : null;
    };
    const mapPath: EditorSelectionMapContext['mapPath'] = (
      path,
      options = {}
    ) => {
      const association = options.association === 'backward' ? -1 : 1;
      const rawPath = provenance.mapPath(
        path,
        sourceDocument,
        association,
        options.deletion
      );
      const rawNode = rawPath ? rawDocument.nodeRange(rawPath) : null;

      if (!rawNode) return null;
      const mappedPosition = mapInternalDocumentChangePosition(
        getTextAlignedChange(),
        root,
        rawNode.from,
        association,
        options.deletion === 'drop' ? 'around' : undefined
      );
      const mappedNode =
        mappedPosition === null
          ? null
          : canonicalDocument.nodeStartingAt(mappedPosition);

      return mappedNode ? [...mappedNode.path] : null;
    };
    const mapRange: EditorSelectionMapContext['mapRange'] = (
      range,
      options = {}
    ) => {
      const sourceAnchor = resolveSourcePoint(range.anchor);
      const sourceFocus = resolveSourcePoint(range.focus);

      if (!sourceAnchor || !sourceFocus) return null;
      const anchorPosition = sourceDocument.positionAt(sourceAnchor);
      const focusPosition = sourceDocument.positionAt(sourceFocus);
      const forward = anchorPosition <= focusPosition;
      const associations =
        options.association === 'backward'
          ? (['backward', 'backward'] as const)
          : options.association === 'forward'
            ? (['forward', 'forward'] as const)
            : options.association === 'outward'
              ? forward
                ? (['backward', 'forward'] as const)
                : (['forward', 'backward'] as const)
              : forward
                ? (['forward', 'backward'] as const)
                : (['backward', 'forward'] as const);
      const anchor = mapPoint(range.anchor, {
        association: associations[0],
        deletion: options.deletion,
      });
      const focus = mapPoint(range.focus, {
        association: associations[1],
        deletion: options.deletion,
      });

      return anchor && focus ? { anchor, focus } : null;
    };
    const context: EditorSelectionMapContext = Object.freeze({
      mapPath,
      mapPoint,
      mapRange,
      root: toPublicRoot(root),
    });

    return (
      selection: NonNullable<Selection>,
      association: 'backward' | 'inward'
    ) => mapSelectionWithContext(selection, context, { association });
  };

  return {
    createExternalRootMapper,
    endsInInlineVoid,
    mapFittedLanding,
    mapFittedSelectionPoint,
    prepareFittedDocument,
    resolveExternalDocumentPoint,
    restorePartiallyDeletedContext,
  };
};
