import type {
  ContentSlice,
  Descendant,
  EditorDocumentValue,
  Element,
  Path,
  Point,
  Range,
  Value,
} from '../../interfaces';
import { ElementApi, NodeApi, RangeApi, SelectionApi } from '../../interfaces';
import { getDefined } from '../../internal/get-defined';
import { reconcileRootChangeWithoutIdMutation } from '../change/builder';
import {
  DocumentChange,
  createInternalDocumentChange,
} from '../change/document-change';
import { DocumentIndex } from '../change/document-index';
import { RootChange } from '../change/root-change';
import {
  PreparedTokenSlice,
  PreparedTokenSliceStructureError,
  encodeNodes,
  getPreparedDocumentSlice,
  type JsonNode,
} from '../change/tokens';
import { cloneFrozen } from '../clone';
import {
  ContentSlice as ContentSliceValue,
  encodeContentSlice,
} from '../content-slice';
import { getReplaceableEmptyBlock } from '../is-empty-element';
import { profileCoreDuration } from '../profiling';
import {
  bindCanonicalFitPreparation,
  bindCanonicalFitPreparations,
  getProtectedInlineSpacerEntries,
  prepareCanonicalFitSlice,
  prepareCanonicalRootFit,
} from '../representation';
import { EditorSchemaValidationError } from '../schema-validation';
import { createBoundaryFinder } from './boundary-candidates';
import { createContentFitter } from './content-fitting';
import {
  applyPasteEdgePlan,
  keptPropertySections,
  planPasteEdges,
} from './edge-plan';
import {
  createFittedDocumentHelpers,
  getContentEndOffset,
  lookAlikeChange,
  withoutUnchangedTail,
} from './fitted-document';
import {
  selectSliceFitCandidate,
  type SliceBoundaryCandidate,
  type SliceFitCandidate,
  type SliceVariantFamily,
} from './frontier';
import { createLocalTextCandidate } from './local-candidate';
import {
  FitOriginLog,
  type FitSection,
  fitSections,
  sliceOrigins,
} from './origin';
import {
  createRootFitPathProvenance,
  getTextEdge,
  pointsEqual,
} from './provenance';
import { createStructuralHelpers } from './structural-candidate';
import type {
  CompiledSliceFitter,
  FitOpenToken,
  FitToken,
  InternalSliceFitOptions,
  InternalSlicePlacementFit,
  InternalSlicePlacementsFitOptions,
  InternalSlicePlacementsFitResult,
  SliceFitRuntimeTargetOptions,
  SliceFitterDelegate,
  SliceFitterDependencies,
} from './types';
import { createVariantFamilyBuilder } from './variant-families';

export type {
  InternalSliceFitOptions,
  InternalSlicePlacementFit,
  InternalSlicePlacementsFitOptions,
  InternalSlicePlacementsFitResult,
  SliceFitRuntimeTargetOptions,
  SliceFitterDelegate,
} from './types';

const compileSliceFitter = <V extends Value>(
  input: SliceFitterDependencies<V>
): CompiledSliceFitter => {
  const {
    canContain,
    contentAllows,
    contentAllowsAt,
    editorRootLabel,
    elementUsesInlineContent,
    getCompiledElement,
    getDescendant,
    getDocumentRoot,
    getDocumentRootProgram,
    getEditor,
    getElementAncestors,
    getElementBehavior,
    getElementContentRoots,
    getElementSlicePolicy,
    getElementType,
    revision,
    schema,
    schemaApi: api,
    structurallyEqual,
    validateSliceVocabulary,
  } = input;
  const getDeclarativeSchema = () => schema;
  const contentFitter = createContentFitter(input);
  const {
    acceptsReplacement,
    contextsShareContent,
    findWrapping,
    fitClosedContent,
    fitClosedNode,
    fitClosedSliceInterior,
    fitDetachedContent,
    fitDirectContent,
    getSliceEdgeOpenDepth,
  } = contentFitter;
  const getSliceVariantFamilies = createVariantFamilyBuilder(
    input,
    contentFitter
  );
  const {
    getBoundaryCandidates,
    getCaretOutsideInlineEdge,
    getPrefixInsertionBoundary,
  } = createBoundaryFinder(input, contentFitter);
  const {
    createExternalRootMapper,
    endsInInlineVoid,
    mapFittedLanding,
    mapFittedSelectionPoint,
    prepareFittedDocument,
    resolveExternalDocumentPoint,
    restorePartiallyDeletedContext,
  } = createFittedDocumentHelpers(input);

  const fit = (
    slice: ContentSlice,
    options: InternalSliceFitOptions
  ): boolean => {
    const value = options.builder.value as EditorDocumentValue;
    const sourceSlice = profileCoreDuration('slice-fit-input', () =>
      ContentSliceValue.fromJSON(slice)
    );
    const rootPathProvenance =
      options.target.kind === 'root'
        ? (options.target.report?.provenance ??
          (options.target.selection || options.target.ranges
            ? createRootFitPathProvenance(sourceSlice.content)
            : null))
        : null;
    const rangeTarget = options.target.kind === 'range' ? options.target : null;
    const root =
      options.target.kind === 'root'
        ? options.target.root
        : (RangeApi.edges(options.target.at)[0].root ?? 'main');
    const missingRoot =
      root !== 'main' && !Object.hasOwn(value.roots ?? {}, root);

    if (rangeTarget) {
      const [rangeStart, rangeEnd] = RangeApi.edges(rangeTarget.at);

      if ((rangeEnd.root ?? 'main') !== (rangeStart.root ?? 'main')) {
        throw new Error('A slice replacement cannot span editor roots.');
      }
    }
    if (rangeTarget && missingRoot) {
      throw new Error(
        `Cannot fit content into missing editor ${editorRootLabel(root)}.`
      );
    }
    if (
      options.target.kind === 'root' &&
      (sourceSlice.openStart !== 0 || sourceSlice.openEnd !== 0)
    ) {
      return false;
    }

    try {
      profileCoreDuration('slice-fit-vocabulary-validation', () => {
        validateSliceVocabulary(sourceSlice.content);
      });
    } catch (error) {
      if (error instanceof EditorSchemaValidationError) return false;

      throw error;
    }

    const declarative = getDeclarativeSchema();
    const grammarFittedInput = declarative
      ? fitClosedSliceInterior(
          declarative,
          sourceSlice,
          root,
          rootPathProvenance ?? undefined,
          options.target.kind === 'root'
            ? options.target.report?.repairs
            : undefined
        )
      : sourceSlice;

    if (!grammarFittedInput) return false;

    const preparedInput =
      options.target.kind === 'root'
        ? null
        : profileCoreDuration('slice-fit-canonical-preparation', () =>
            prepareCanonicalFitSlice(
              getEditor(),
              declarative,
              grammarFittedInput,
              getDeclarativeSchema,
              root,
              api
            )
          );
    let inputSlice = preparedInput?.slice ?? grammarFittedInput;
    const targetRootProgram = declarative
      ? (getDocumentRootProgram(declarative, root, value) ?? null)
      : null;

    if (options.target.kind === 'root' && declarative && targetRootProgram) {
      const stage = rootPathProvenance?.stage(inputSlice.content);
      const repairs = options.target.report?.repairs;
      const report =
        stage && repairs ? { inputsOf: stage.inputsOf, repairs } : undefined;
      const fittedRoot = fitClosedContent(
        declarative,
        targetRootProgram,
        inputSlice.content,
        { fitOrigins: stage?.origins, path: [], report, root },
        false,
        true
      );

      if (!fittedRoot) return false;
      if (
        fittedRoot.length !== inputSlice.content.length ||
        fittedRoot.some((node, index) => node !== inputSlice.content[index])
      ) {
        stage?.advance(fittedRoot);
        inputSlice = ContentSliceValue.closed(fittedRoot);
      }
    }

    if (
      inputSlice.openStart >
        getSliceEdgeOpenDepth(inputSlice.content, 'start') ||
      inputSlice.openEnd > getSliceEdgeOpenDepth(inputSlice.content, 'end')
    ) {
      return false;
    }

    const rootChildren = getDocumentRoot(value, root);
    const document = profileCoreDuration('slice-fit-target-index', () =>
      DocumentIndex.fromValue(rootChildren as readonly JsonNode[])
    );
    const rootPoint: Point = {
      offset: 0,
      path: [],
      ...(root === 'main' ? {} : { root }),
    };

    if (rangeTarget && !rangeTarget.exactBounds) {
      const outside = getCaretOutsideInlineEdge(
        inputSlice,
        rangeTarget.at,
        rootChildren
      );
      const landedOutsideInline =
        !!outside &&
        fit(slice, { ...options, target: { ...rangeTarget, at: outside } });

      if (landedOutsideInline) return true;
    }

    const at: Range =
      options.target.kind === 'root'
        ? { anchor: rootPoint, focus: rootPoint }
        : options.target.at;
    const [start, end] = RangeApi.edges(at);
    const emptyCaretBlockPath =
      options.target.kind === 'root'
        ? null
        : (getReplaceableEmptyBlock(
            at,
            (path) => getDescendant(rootChildren, path),
            {
              getElementBehavior,
              getElementContentRoots,
              getElementSlicePolicy,
            }
          )?.[1] ?? null);

    if (
      options.target.kind === 'range' &&
      options.target.replaceEmptyBlock &&
      !emptyCaretBlockPath
    ) {
      return false;
    }
    const exactBounds =
      options.target.kind === 'root'
        ? { from: 0, to: document.length }
        : (options.target.exactBounds ??
          (options.target.replaceEmptyBlock && emptyCaretBlockPath
            ? document.nodeRange(emptyCaretBlockPath)
            : undefined));
    const exactFrom = exactBounds?.from ?? document.positionAt(start);
    const exactTo = exactBounds?.to ?? document.positionAt(end);
    const collapsed = exactFrom === exactTo;
    const fitLanding =
      options.target.kind === 'range' ? options.target.fitLanding : undefined;
    const isMove = fitLanding?.kind === 'move';
    const edgePlan =
      options.target.kind === 'range'
        ? planPasteEdges(document, {
            at,
            callerBounds: options.target.exactBounds,
            collapsed,
            contentAllowsAt,
            declarative: getDeclarativeSchema(),
            elementPropertiesForSplitUnder: (node, ancestors, targetRoot) =>
              api.elementPropertiesForSplitUnder(node, ancestors, targetRoot),
            emptyPath: emptyCaretBlockPath,
            exactTo,
            getCompiledElement,
            getElementAncestors,
            getElementBehavior,
            getElementType,
            inputSlice,
            isMove,
            replaceEmpty: Boolean(options.target.replaceEmptyBlock),
            root,
            rootChildren,
            targetRootProgram,
          })
        : null;
    const sameTextPath =
      start.path.length === end.path.length &&
      start.path.every((part, index) => part === end.path[index]);
    const targetText = start.path.length > 0 ? document.node(start.path) : null;
    const targetParentPath = start.path.slice(0, -1);
    const targetParent = getDescendant(rootChildren, targetParentPath);
    const caretSplitsBlockContent = (() => {
      if (
        !collapsed ||
        !ElementApi.isElement(targetParent) ||
        getElementBehavior(targetParent).inline
      ) {
        return false;
      }

      const startEdge = getTextEdge(targetParent, targetParentPath, 'start');
      const endEdge = getTextEdge(targetParent, targetParentPath, 'end');

      return Boolean(
        startEdge &&
        endEdge &&
        !pointsEqual(start, startEdge) &&
        !pointsEqual(end, endEdge)
      );
    })();
    const boundaries =
      options.target.kind === 'root'
        ? []
        : profileCoreDuration('slice-fit-boundaries', () =>
            getBoundaryCandidates(
              at,
              rootChildren,
              document,
              inputSlice,
              targetRootProgram,
              rangeTarget?.contentBounds,
              exactBounds,
              emptyCaretBlockPath
            )
          );
    let variantFamilies: readonly SliceVariantFamily[] | undefined;
    const getTargetVariantFamilies = () =>
      (variantFamilies ??=
        options.target.kind === 'root'
          ? []
          : profileCoreDuration('slice-fit-variants', () =>
              getSliceVariantFamilies(
                inputSlice,
                at,
                root,
                rootChildren,
                targetRootProgram
              )
            ));

    const tokenLength = (token: FitToken) =>
      token.kind === 'text' ? token.text.length : 1;
    const openTokenNode = (token: FitOpenToken): Descendant => {
      if (token.sourceNode) return token.sourceNode as Descendant;

      return token.nodeKind === 'text'
        ? { ...token.props, text: '' }
        : ({ ...token.props, children: [] } as unknown as Element);
    };
    const rootContainmentByKind = new Map<string, boolean>();
    const rootCanContain = (child: Descendant) => {
      const kind = NodeApi.isText(child)
        ? 'text'
        : `element:${getElementType(child) ?? ''}`;
      const cached = rootContainmentByKind.get(kind);

      if (cached !== undefined) return cached;
      const innerSchema11 = getDeclarativeSchema();
      const rootContent = targetRootProgram;
      const allowed =
        innerSchema11 && rootContent
          ? contentAllows(innerSchema11, rootContent, child)
          : ElementApi.isElement(child) && !getElementBehavior(child).inline;

      rootContainmentByKind.set(kind, allowed);

      return allowed;
    };
    const openTokenAt = new WeakMap<FitOpenToken, number>();
    const getOpenContext = (position: number): FitOpenToken[] =>
      profileCoreDuration('slice-fit-open-context', () =>
        document
          .openContextAt(position)
          .filter(({ from, to }) => from < position && position < to)
          .map(({ from, path }) => {
            const token = encodeNodes([document.node(path)]).slice.tokens[0];

            if (token?.kind !== 'open') {
              throw new Error(`Missing open token at document path [${path}].`);
            }
            openTokenAt.set(token, from);

            return token;
          })
      );
    const openContextsMatch = (left: FitOpenToken, right: FitOpenToken) => {
      const leftNode = openTokenNode(left);
      const rightNode = openTokenNode(right);

      return NodeApi.isText(leftNode) && NodeApi.isText(rightNode)
        ? true
        : ElementApi.isElement(leftNode) &&
            ElementApi.isElement(rightNode) &&
            getElementType(leftNode) === getElementType(rightNode);
    };
    const leafBlocksShareContent = (
      left: FitOpenToken,
      right: FitOpenToken
    ) => {
      const leftNode = openTokenNode(left);
      const rightNode = openTokenNode(right);

      return (
        (NodeApi.isText(leftNode) && NodeApi.isText(rightNode)) ||
        (ElementApi.isElement(leftNode) &&
          ElementApi.isElement(rightNode) &&
          contextsShareContent(leftNode, rightNode))
      );
    };
    let startContext: FitOpenToken[] | undefined;
    let endContext: FitOpenToken[] | undefined;
    const getStartContext = () => (startContext ??= getOpenContext(exactFrom));
    const getEndContext = () => (endContext ??= getOpenContext(exactTo));
    const getLocalSyncPosition = () => {
      let sync = exactTo;
      let parentPath = end.path.slice(0, -1);

      while (parentPath.length > 0) {
        const parent = getDescendant(rootChildren, parentPath);

        if (!parent || !ElementApi.isElement(parent)) break;
        const behavior = getElementBehavior(parent);

        if (
          behavior.isolating ||
          behavior.void ||
          getElementSlicePolicy(parent).preserveContext
        ) {
          break;
        }

        const childIndex = end.path[parentPath.length];

        if (
          !elementUsesInlineContent(parent) &&
          childIndex !== parent.children.length - 1
        ) {
          break;
        }

        sync = document.nodeRange(parentPath).to;
        parentPath = parentPath.slice(0, -1);
      }

      return sync;
    };
    const targetHasInlineAncestor = start.path
      .slice(0, -1)
      .map((_part, index) =>
        getDescendant(rootChildren, start.path.slice(0, index + 1))
      )
      .some(
        (node) => ElementApi.isElement(node) && getElementBehavior(node).inline
      );

    const localContext = {
      boundaries,
      collapsed,
      contentFitter,
      declarative,
      deps: input,
      document,
      edgePlan,
      emptyCaretBlockPath,
      end,
      endsInInlineVoid,
      exactBounds,
      exactFrom,
      exactTo,
      getContentEndOffset,
      getEndContext,
      getLocalSyncPosition,
      getOpenContext,
      getStartContext,
      inputSlice,
      isMove,
      leafBlocksShareContent,
      openContextsMatch,
      openTokenAt,
      openTokenNode,
      rootCanContain,
      rootChildren,
      sameTextPath,
      start,
      targetHasInlineAncestor,
      targetParent,
      targetText,
      tokenLength,
    };
    const {
      canApplyLocalOpenBlockCandidate,
      createSeeds,
      createStructuralCandidates,
      getInsertionContent,
      isStructurallyApplicable,
      materializeCandidate,
      preferOpenVariants,
      textCell,
    } = createStructuralHelpers({
      boundaries,
      caretSplitsBlockContent,
      collapsed,
      contentFitter,
      declarative,
      deps: input,
      document,
      edgePlan,
      end,
      endsInInlineVoid,
      exactBounds,
      exactFrom,
      exactTo,
      getContentEndOffset,
      getOpenContext,
      getTargetVariantFamilies,
      inputSlice,
      openTokenNode,
      restorePartiallyDeletedContext,
      root,
      rootCanContain,
      rootChildren,
      sameTextPath,
      sourceSlice,
      start,
      targetHasInlineAncestor,
      targetKind: options.target.kind,
      targetParent,
      targetRootProgram,
      targetText,
    });

    const directLocalCandidate =
      inputSlice.openStart === 1 && inputSlice.openEnd === 1
        ? createLocalTextCandidate(localContext, inputSlice, 0)
        : null;
    const selectedPrefixCandidate = ((): SliceFitCandidate | null => {
      if (
        options.target.kind !== 'range' ||
        textCell ||
        exactBounds ||
        !sameTextPath ||
        collapsed ||
        !targetText ||
        !NodeApi.isText(targetText)
      ) {
        return null;
      }

      const boundary = getPrefixInsertionBoundary(
        at,
        rootChildren,
        document,
        inputSlice,
        targetRootProgram,
        true
      );

      if (boundary === null) return null;
      const retained = document.slice(exactTo, boundary);
      const incoming = encodeContentSlice(inputSlice);
      const insert = PreparedTokenSlice.concat([retained, incoming]);
      const origins = new FitOriginLog();

      origins.add(retained.length, 'document', exactTo);
      origins.add(incoming.length, 'slice');

      return {
        content: {
          from: retained.length,
          to: retained.length + incoming.length,
        },
        cost: -1,
        from: exactFrom,
        insert,
        origins: origins.seal(insert),
        selectionOffset: retained.length + getContentEndOffset(incoming),
        to: boundary,
        ...(preparedInput ? { preparation: preparedInput.preparation } : {}),
      };
    })();
    const closedBoundaryCandidate = ((): SliceFitCandidate | null => {
      if (
        options.target.kind !== 'range' ||
        inputSlice.openStart !== 0 ||
        inputSlice.openEnd !== 0
      ) {
        return null;
      }

      let boundary = exactBounds ? { cost: 0, ...exactBounds } : undefined;

      if (!boundary) {
        const head = inputSlice.content[0];

        if (
          !emptyCaretBlockPath ||
          !ElementApi.isElement(head) ||
          !(getElementBehavior(head).object || getElementBehavior(head).void)
        ) {
          return null;
        }

        const range = document.nodeRange(emptyCaretBlockPath);

        boundary = boundaries.find(
          (item) => item.from === range.from && item.to === range.to
        );
      }
      if (!boundary) return null;
      const insert = encodeContentSlice(inputSlice);

      const candidate = {
        content: { from: 0, to: insert.length },
        cost: boundary.cost,
        from: boundary.from,
        insert,
        origins: sliceOrigins(insert),
        selectionOffset: getContentEndOffset(insert),
        to: boundary.to,
        ...(preparedInput ? { preparation: preparedInput.preparation } : {}),
      };

      return isStructurallyApplicable(candidate) ? candidate : null;
    })();
    const selectedCandidate: SliceFitCandidate | null =
      options.target.kind === 'root'
        ? (() => {
            const insert = encodeContentSlice(inputSlice);

            return Object.freeze({
              content: { from: 0, to: insert.length },
              cost: 0,
              from: 0,
              insert,
              origins: sliceOrigins(insert),
              selectionOffset: getContentEndOffset(insert),
              to: document.length,
            });
          })()
        : (closedBoundaryCandidate ??
          selectedPrefixCandidate ??
          (directLocalCandidate &&
          'preparedOpenBlock' in directLocalCandidate &&
          isStructurallyApplicable(directLocalCandidate)
            ? {
                ...directLocalCandidate,
                ...(preparedInput
                  ? { preparation: preparedInput.preparation }
                  : {}),
              }
            : selectSliceFitCandidate({
                candidates: ({ state, variant }) => {
                  if (
                    (state.kind === 'local' ||
                      (variant.slice.content.length > 1 &&
                        start.path.length > 2)) &&
                    variant.slice.openStart === inputSlice.openStart &&
                    variant.slice.openStart > 1 &&
                    !getInsertionContent(variant.slice) &&
                    sameTextPath &&
                    collapsed &&
                    targetText &&
                    NodeApi.isText(targetText) &&
                    start.offset === targetText.text.length &&
                    targetText.text.length > 0
                  ) {
                    return [];
                  }
                  if (state.kind === 'local') {
                    const candidate = profileCoreDuration(
                      'slice-fit-local-candidates',
                      () =>
                        createLocalTextCandidate(
                          localContext,
                          variant.slice,
                          state.cost,
                          {
                            allowAsymmetricOpen:
                              state.family.priority < 0 ||
                              (inputSlice.openStart === 0 &&
                                inputSlice.openEnd === 0 &&
                                (state.family.maxOpenStart === 0) !==
                                  (state.family.maxOpenEnd === 0)),
                            allowSyncSkip: state.family.priority < 0,
                          }
                        )
                    );

                    if (
                      candidate &&
                      canApplyLocalOpenBlockCandidate(variant.slice) &&
                      isStructurallyApplicable(candidate)
                    ) {
                      return [
                        state.family.index === 0
                          ? {
                              ...candidate,
                              ...(preparedInput
                                ? {
                                    preparation: preparedInput.preparation,
                                  }
                                : {}),
                            }
                          : candidate,
                      ];
                    }

                    return [];
                  }

                  const candidates = profileCoreDuration(
                    'slice-fit-structural-candidates',
                    () =>
                      createStructuralCandidates(
                        state.boundary as SliceBoundaryCandidate,
                        variant,
                        state.cost
                      )
                  );

                  const structurallyApplicable = candidates.filter(
                    isStructurallyApplicable
                  );

                  return state.family.index === 0
                    ? structurallyApplicable.map((candidate) => ({
                        ...candidate,
                        ...(preparedInput
                          ? {
                              preparation: preparedInput.preparation,
                            }
                          : {}),
                      }))
                    : structurallyApplicable;
                },
                exactFrom,
                inputSlice,
                preferOpenVariants,
                seeds: createSeeds(),
              })));

    if (!selectedCandidate) return false;
    const isPreparedCandidate = 'preparedOpenBlock' in selectedCandidate;
    const edgeApplied = profileCoreDuration(
      'slice-fit-candidate-materialize',
      () => {
        const materialized = materializeCandidate(selectedCandidate);

        if (isPreparedCandidate || !edgePlan) {
          return {
            candidate: materialized,
            edgeOnlySections: null,
            propertyWrites: [],
          };
        }

        return applyPasteEdgePlan({
          candidate: materialized,
          declarative: getDeclarativeSchema(),
          document,
          edgePlan,
          exactTo,
        });
      }
    );
    const fittedCandidate = edgeApplied.candidate;
    const edgePropertySections = keptPropertySections(
      edgeApplied.propertyWrites
    );
    const allowKeptHead =
      Boolean(edgePlan) &&
      (!exactBounds ||
        Boolean(
          rangeTarget?.replaceEmptyBlock && edgePlan?.head.kind === 'keep'
        ));
    const sections =
      allowKeptHead && rangeTarget?.byLook !== 'commit'
        ? [
            ...edgePropertySections,
            ...fitSections(fittedCandidate).filter(
              (section) =>
                section.from !== section.to || section.insert.length > 0
            ),
          ]
        : null;
    const trimSection = <T extends FitSection>(section: T) =>
      options.target.kind === 'range' && !exactBounds
        ? withoutUnchangedTail(document, section)
        : section;
    const materializedCandidate = !edgeApplied.edgeOnlySections
      ? trimSection(fittedCandidate)
      : fittedCandidate;
    const plain =
      allowKeptHead && !materializedCandidate.semanticChange
        ? {
            changes: edgeApplied.edgeOnlySections
              ? edgeApplied.edgeOnlySections.map(trimSection)
              : [materializedCandidate],
            properties: edgePropertySections,
          }
        : { changes: [materializedCandidate], properties: [] };
    const candidate = materializedCandidate.preparation
      ? Object.freeze({
          ...materializedCandidate,
          preparation: bindCanonicalFitPreparation(
            materializedCandidate.preparation,
            sections?.flatMap(({ insert }) =>
              insert && insert.length > 0 ? [insert] : []
            ) ?? plain.changes.map(({ insert }) => insert)
          ),
        })
      : materializedCandidate;

    const canonicalRootChange = profileCoreDuration(
      'slice-fit-changeset-build',
      () =>
        options.target.kind === 'root' &&
        candidate.from === 0 &&
        candidate.to === document.length
          ? reconcileRootChangeWithoutIdMutation(
              document,
              inputSlice.content as readonly JsonNode[]
            )
          : RootChange.create(document, [
              ...plain.properties,
              ...plain.changes.map(({ from, insert, to }) => ({
                from,
                insert,
                to,
              })),
            ])
    );
    const rootChange = sections
      ? RootChange.create(document, sections)
      : candidate.semanticChange
        ? RootChange.create(document, candidate.semanticChange)
        : canonicalRootChange;
    const stepFit =
      options.target.kind === 'range' && options.target.byLook === 'carry'
        ? Object.freeze({
            ...(sections
              ? { lookAlike: lookAlikeChange(document, fittedCandidate, plain) }
              : {}),
            paste: options.target.paste ?? {},
          })
        : undefined;

    if (
      options.target.kind === 'range' &&
      rootChange.empty &&
      (inputSlice.content.length > 0 || exactFrom !== exactTo)
    ) {
      return false;
    }

    const candidateChange = createInternalDocumentChange(
      rootChange.empty ? new Map() : new Map([[root, rootChange]]),
      missingRoot ? { createRoots: [root] } : {}
    );
    const rootInputMatchesTarget =
      options.target.kind === 'root' &&
      !missingRoot &&
      structurallyEqual(rootChildren, inputSlice.content);
    const rawChange = rootInputMatchesTarget
      ? DocumentChange.empty
      : candidateChange;
    const rootFitProvenance =
      options.target.kind === 'root' &&
      (options.target.selection || options.target.ranges) &&
      rootPathProvenance
        ? Object.freeze({
            paths: rootPathProvenance,
            rawDocument: rootInputMatchesTarget
              ? document
              : rootChange.apply(document),
            sourceDocument: DocumentIndex.fromValue(sourceSlice.content),
          })
        : null;
    let fittedDocument: ReturnType<typeof prepareFittedDocument>;
    const protectedInlineSpacerPaths =
      options.target.kind === 'root' &&
      !options.target.omitSelectionSpacers &&
      options.target.selection &&
      RangeApi.isRange(options.target.selection) &&
      rootFitProvenance
        ? (() => {
            const provenance = rootFitProvenance;
            const points = [
              options.target.selection.anchor,
              options.target.selection.focus,
            ].flatMap((point) => {
              const sourcePoint = resolveExternalDocumentPoint(
                sourceSlice.content,
                provenance.sourceDocument,
                point
              );

              if (!sourcePoint) return [];
              const mapped = provenance.paths.mapPoint(
                sourcePoint,
                provenance.sourceDocument,
                provenance.rawDocument,
                -1
              );

              return mapped
                ? [{ offset: mapped.offset, path: [...mapped.path] }]
                : [];
            });

            return getProtectedInlineSpacerEntries(
              getEditor(),
              provenance.rawDocument.value as readonly Descendant[],
              points,
              api
            ).map(({ path }) => path);
          })()
        : undefined;
    const fitPreparation =
      options.target.kind === 'root'
        ? prepareCanonicalRootFit(
            getDeclarativeSchema(),
            getDeclarativeSchema,
            root,
            protectedInlineSpacerPaths
          )
        : candidate.preparation;

    try {
      fittedDocument = profileCoreDuration('slice-fit-canonicalize', () =>
        prepareFittedDocument(
          options.builder.fork(),
          rawChange,
          options.target.kind === 'root',
          stepFit,
          fitPreparation,
          candidate.trustedCanonical
            ? {
                createIndexes: () =>
                  new Map([[root, canonicalRootChange.apply(document)]]),
                runtimeCandidatePaths: new Map([
                  [root, candidate.runtimeCandidatePaths ?? Object.freeze([])],
                ]),
              }
            : undefined,
          fitLanding
        )
      );
    } catch (error) {
      if (
        error instanceof PreparedTokenSliceStructureError ||
        error instanceof EditorSchemaValidationError
      ) {
        return false;
      }

      throw error;
    }

    const { canonicalIndexes, constructionChange, prepared, rawIndexes } =
      fittedDocument;
    const rawIndex =
      rawIndexes.get(root) ?? rootFitProvenance?.rawDocument ?? null;
    const canonicalIndex = canonicalIndexes.get(root) ?? rawIndex;

    const point =
      options.target.kind === 'range'
        ? profileCoreDuration('slice-fit-selection-map', () => {
            if (!rawIndex || !canonicalIndex) {
              throw new Error('Fitted range did not retain its root indexes.');
            }
            const rawSelectionPosition =
              candidate.from + candidate.selectionOffset;

            return mapFittedSelectionPoint(
              rawIndex,
              canonicalIndex,
              constructionChange,
              root,
              rawSelectionPosition,
              candidate.selectionAssociation
            );
          })
        : null;

    if (options.target.kind === 'range' && canonicalIndex) {
      // Construction merges text leaves, so a text parent's child count is
      // known only now; a count past its `max` would fail at commit.
      const canonicalChildren = canonicalIndex.value as readonly Descendant[];
      const parentPaths = [start.path.slice(0, -1)];

      if (point) parentPaths.push(point.path.slice(0, -1));

      for (const path of parentPaths) {
        const parent = getDescendant(canonicalChildren, path);

        if (!ElementApi.isElement(parent)) continue;
        const content = getCompiledElement(parent)?.content;

        if (
          content?.allowsText &&
          content.max !== null &&
          parent.children.length > content.max
        ) {
          return false;
        }
      }
    }

    const mapExternal =
      options.target.kind === 'root' &&
      rootFitProvenance &&
      rawIndex &&
      canonicalIndex
        ? createExternalRootMapper(
            sourceSlice.content,
            rootFitProvenance.sourceDocument,
            rootFitProvenance.paths,
            constructionChange,
            root,
            rawIndex,
            canonicalIndex
          )
        : null;
    const externalSelection =
      options.target.kind === 'root' && options.target.selection && mapExternal
        ? mapExternal(options.target.selection, 'backward')
        : null;
    const externalRanges =
      options.target.kind === 'root'
        ? options.target.ranges?.map((range) => {
            const mapped = mapExternal?.(SelectionApi.text(range), 'inward');

            return mapped && RangeApi.isRange(mapped)
              ? { anchor: mapped.anchor, focus: mapped.focus }
              : null;
          })
        : undefined;

    if (
      options.target.kind === 'root' &&
      options.target.selection &&
      !externalSelection
    ) {
      return false;
    }

    const selection = externalSelection
      ? externalSelection
      : point
        ? cloneFrozen(
            SelectionApi.text({
              anchor: {
                offset: point.offset,
                path: [...point.path],
                ...(root === 'main' ? {} : { root }),
              },
              focus: {
                offset: point.offset,
                path: [...point.path],
                ...(root === 'main' ? {} : { root }),
              },
            })
          )
        : undefined;
    const landing =
      options.target.kind === 'range' &&
      options.target.reportLanding &&
      rawIndex &&
      canonicalIndex
        ? mapFittedLanding(rawIndex, canonicalIndex, constructionChange, root, {
            from: candidate.from + candidate.content.from,
            to: candidate.from + candidate.content.to,
          })
        : null;
    const step = options.builder.adopt(prepared);

    if (!step) {
      throw new Error('Prepared slice fit does not match its transaction.');
    }

    options.apply?.(step, selection, landing, externalRanges);

    return true;
  };

  const fitContent: CompiledSliceFitter['fitContent'] = (slice, options) =>
    fitDetachedContent(fit, slice, options);

  // Fit disjoint exact-children replacements in one RootChange so multi-cell
  // fills run canonicalization, index mapping, and validation once instead of
  // once per placement.
  const fitPlacements = (
    placements: readonly InternalSlicePlacementFit[],
    options: InternalSlicePlacementsFitOptions
  ): InternalSlicePlacementsFitResult => {
    const { builder, root } = options;
    const value = builder.value as EditorDocumentValue;
    const document = builder.getIndex(root);
    const rootChildren = getDocumentRoot(value, root);
    const declarative = getDeclarativeSchema();
    const planned: Array<
      Readonly<{
        from: number;
        insert: PreparedTokenSlice;
        parentPath: Path;
        selectionOffset: number;
        startParentPath: Path;
        to: number;
      }>
    > = [];
    const trustedNodes: object[] = [];
    const inserts: PreparedTokenSlice[] = [];

    for (const placement of placements) {
      const sourceSlice = ContentSliceValue.fromJSON(placement.slice);

      if (sourceSlice.openStart !== 0 || sourceSlice.openEnd !== 0) {
        return 'fallback';
      }
      if (
        sourceSlice.content.length === 0 &&
        placement.bounds.from === placement.bounds.to
      ) {
        return 'fallback';
      }

      try {
        validateSliceVocabulary(sourceSlice.content);
      } catch (error) {
        if (error instanceof EditorSchemaValidationError) return 'invalid';
        throw error;
      }

      const grammarFittedInput = declarative
        ? fitClosedSliceInterior(declarative, sourceSlice, root)
        : sourceSlice;

      if (!grammarFittedInput) return 'invalid';

      const preparedInput = prepareCanonicalFitSlice(
        getEditor(),
        declarative,
        grammarFittedInput,
        getDeclarativeSchema,
        root,
        api
      );
      const inputSlice = preparedInput?.slice ?? grammarFittedInput;
      const insert = encodeContentSlice(inputSlice);
      const prepared = getPreparedDocumentSlice(insert);

      if (!prepared || !prepared.nodes.every(NodeApi.isDescendant)) {
        return 'fallback';
      }

      const parent = getDescendant(rootChildren, placement.parentPath);

      if (!parent || !ElementApi.isElement(parent)) return 'fallback';

      const applicable =
        prepared.nodes.length === 0
          ? true
          : !declarative
            ? prepared.nodes.every((child) => canContain(parent, child))
            : (() => {
                const parentType = getElementType(parent);
                const program = parentType
                  ? declarative.elements.byType.get(parentType)?.content
                  : null;

                if (!program) return false;

                return acceptsReplacement(
                  declarative,
                  program,
                  parent.children,
                  0,
                  parent.children.length,
                  prepared.nodes,
                  {
                    ancestors: getElementAncestors(
                      rootChildren,
                      placement.parentPath,
                      { includeTarget: true }
                    ),
                    path: placement.parentPath,
                    root,
                  }
                );
              })();

      if (!applicable) return 'fallback';
      if (
        insert.length === 0 &&
        placement.bounds.from === placement.bounds.to &&
        inputSlice.content.length > 0
      ) {
        return 'invalid';
      }

      for (const node of inputSlice.content) trustedNodes.push(node);
      inserts.push(insert);
      planned.push({
        from: placement.bounds.from,
        insert,
        parentPath: placement.parentPath,
        selectionOffset: getContentEndOffset(insert),
        startParentPath: RangeApi.edges(placement.at)[0].path.slice(0, -1),
        to: placement.bounds.to,
      });
    }

    const rootChange = RootChange.create(
      document,
      planned.map(({ from, insert, to }) => ({ from, insert, to }))
    );

    if (rootChange.empty) return 'invalid';

    const rawChange = createInternalDocumentChange(
      new Map([[root, rootChange]])
    );
    const fitPreparation = bindCanonicalFitPreparations(
      declarative,
      getDeclarativeSchema,
      trustedNodes,
      inserts
    );
    let fittedDocument: ReturnType<typeof prepareFittedDocument>;

    try {
      fittedDocument = prepareFittedDocument(
        builder.fork(),
        rawChange,
        false,
        undefined,
        fitPreparation
      );
    } catch (error) {
      if (
        error instanceof PreparedTokenSliceStructureError ||
        error instanceof EditorSchemaValidationError
      ) {
        return 'invalid';
      }
      throw error;
    }

    const { canonicalIndexes, constructionChange, prepared, rawIndexes } =
      fittedDocument;
    const rawIndex = rawIndexes.get(root) ?? null;
    const canonicalIndex = canonicalIndexes.get(root) ?? rawIndex;

    if (!rawIndex || !canonicalIndex) {
      throw new Error('Fitted range did not retain its root indexes.');
    }

    const last = getDefined(planned.at(-1));
    const rawSelectionPosition =
      getDefined(rootChange.mapPos(last.from, -1)) + last.selectionOffset;
    const point = mapFittedSelectionPoint(
      rawIndex,
      canonicalIndex,
      constructionChange,
      root,
      rawSelectionPosition
    );
    const canonicalChildren = canonicalIndex.value as readonly Descendant[];
    const checkedPaths = [
      ...planned.map(({ startParentPath }) => startParentPath),
      ...(point ? [point.path.slice(0, -1)] : []),
    ];

    for (const path of checkedPaths) {
      const parent = getDescendant(canonicalChildren, path);

      if (!ElementApi.isElement(parent)) continue;
      const content = getCompiledElement(parent)?.content;

      if (
        content?.allowsText &&
        content.max !== null &&
        parent.children.length > content.max
      ) {
        return 'invalid';
      }
    }

    const selection = point
      ? cloneFrozen(
          SelectionApi.text({
            anchor: {
              offset: point.offset,
              path: [...point.path],
              ...(root === 'main' ? {} : { root }),
            },
            focus: {
              offset: point.offset,
              path: [...point.path],
              ...(root === 'main' ? {} : { root }),
            },
          })
        )
      : undefined;
    const step = builder.adopt(prepared);

    if (!step) {
      throw new Error('Prepared slice fit does not match its transaction.');
    }

    options.apply?.(step, selection);

    return 'fitted';
  };

  const fitClosedBlock = (
    block: Element,
    options: SliceFitRuntimeTargetOptions
  ): Element | null => {
    const declarative = getDeclarativeSchema();

    if (!declarative) return block;

    const fitted = fitClosedNode(declarative, block, options, false);

    return fitted && ElementApi.isElement(fitted) ? fitted : null;
  };

  return Object.freeze({
    fit,
    fitClosedBlock,
    fitDirectContent,
    fitPlacements,
    fitContent,
    findWrapping,
    revision,
    schema,
  });
};

export const createCompiledSliceFitterDelegate = <V extends Value>(
  getDependencies: () => SliceFitterDependencies<V>
): SliceFitterDelegate => {
  let compiled: CompiledSliceFitter | null = null;
  const getCompiled = () => {
    const dependencies = getDependencies();

    if (
      compiled?.schema !== dependencies.schema ||
      compiled.revision !== dependencies.revision
    ) {
      compiled = compileSliceFitter(dependencies);
    }

    return compiled;
  };

  return Object.freeze({
    fit: (slice, options) => getCompiled().fit(slice, options),
    fitClosedBlock: (block, options) =>
      getCompiled().fitClosedBlock(block, options),
    fitDirectContent: (schema, content, children, ancestors, options) =>
      getCompiled().fitDirectContent(
        schema,
        content,
        children,
        ancestors,
        options
      ),
    fitPlacements: (placements, options) =>
      getCompiled().fitPlacements(placements, options),
    fitContent: (slice, options) => getCompiled().fitContent(slice, options),
    findWrapping: (parent, child) => getCompiled().findWrapping(parent, child),
  });
};
