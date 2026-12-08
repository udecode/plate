import {
  type ContentSlice as ContentSliceValue,
  ContentSlice,
  type Descendant,
  type EditorDocumentRecords,
  type EditorJsonValue,
  type Element,
  ElementApi,
  type SchemaLens,
  SchemaLensError,
  relocateTextQuoteAnchorInNodes,
  translateContentSliceWithSchemaLens,
} from '../index';
import {
  INTERCHANGE_AUTHORED_KEY,
  filterAndValidateAuthoredRecords,
  stripAuthoredMarksFromNodes,
  validateAuthoredMembers,
  verifyPairedMoveClosure,
} from './authored-bridge';
import { isSafeObjectKey } from './css-safety';
import {
  AUTHORED_ATTR_KEY,
  type CompiledPipelineConfig,
  applyMarksToDescendants,
  checkLossPolicyRejection,
  createConsumableTracker,
  ensureBlockChildren,
  matchesElementNode,
  maxDocumentElementDepth,
  mergeAdjacentTextNodes,
  patchElementProperties,
  resolveAuthoredMode,
  resolveLossPolicy,
} from './pipeline-shared';
import { sanitizeInterchangeTree } from './sanitize';
import type {
  InterchangeAnchorRelocationReport,
  InterchangeDiagnostic,
  InterchangeErrorDiagnostic,
  InterchangeNode,
  InterchangePreservedBag,
  InterchangeSidecars,
  InterchangeTree,
  InterchangeUpcastContext,
  InterchangeUpcastOptions,
  InterchangeUpcastResult,
  InterchangeUpcastRule,
  InterchangeWarningDiagnostic,
} from './types';

export const runInterchangeUpcast = (
  config: CompiledPipelineConfig,
  rawTree: InterchangeTree,
  upcastOptions?: InterchangeUpcastOptions
): InterchangeUpcastResult => {
  const {
    bagPropertyKey,
    defaultLossPolicy,
    defaultUpcastAuthored,
    fallbackBlockType,
    getAttributeUpcastRules,
    getElementUpcastRules,
    getMarkUpcastRules,
    limits,
    options,
    unknownPolicy,
  } = config;
  const lossPolicy = resolveLossPolicy(
    upcastOptions?.lossPolicy,
    defaultLossPolicy
  );
  const authoredMode = resolveAuthoredMode(
    upcastOptions?.authored,
    defaultUpcastAuthored
  );
  const diagnostics: InterchangeWarningDiagnostic[] = [];

  let tree = rawTree;

  if (options.sanitize !== false) {
    const sanitized = sanitizeInterchangeTree(rawTree, {
      ...options.sanitize,
      limits,
    });

    if (!sanitized.ok) return sanitized;
    ({ tree } = sanitized);
    diagnostics.push(...sanitized.diagnostics);
  }

  const preservedSidecars: Record<string, InterchangePreservedBag> = {};
  let hasPreservedSidecars = false;

  const recordBag = (
    node: Descendant,
    bag: InterchangePreservedBag,
    nodePath: readonly number[]
  ): Descendant => {
    if (unknownPolicy.mode === 'none') {
      diagnostics.push(
        Object.freeze({
          action: 'dropped',
          code: 'interchange-property-dropped',
          impact: 'lossy',
          kind: 'property',
          message: 'Dropped unconsumed foreign attributes.',
          nodePath: Object.freeze([...nodePath]),
          severity: 'warning',
        })
      );

      return node;
    }

    if (unknownPolicy.mode === 'bag') {
      diagnostics.push(
        Object.freeze({
          action: 'preserved',
          code: 'interchange-unknown-attribute-preserved',
          impact: 'lossless',
          kind: 'attribute',
          message: `Preserved unconsumed metadata in "${bagPropertyKey}".`,
          nodePath: Object.freeze([...nodePath]),
          severity: 'warning',
        })
      );

      return Object.freeze({
        ...node,
        [bagPropertyKey]: bag,
      });
    }

    const nodeId = ElementApi.isElement(node)
      ? (node as Readonly<Record<string, unknown>>).id
      : undefined;

    if (typeof nodeId === 'string' && isSafeObjectKey(nodeId)) {
      preservedSidecars[nodeId] = bag;
      hasPreservedSidecars = true;
      diagnostics.push(
        Object.freeze({
          action: 'preserved',
          code: 'interchange-unknown-attribute-preserved',
          impact: 'lossless',
          kind: 'attribute',
          message: `Preserved unconsumed metadata in sidecar for node "${nodeId}".`,
          nodePath: Object.freeze([...nodePath]),
          severity: 'warning',
        })
      );
    } else {
      diagnostics.push(
        Object.freeze({
          action: 'dropped',
          code: 'interchange-property-dropped',
          impact: 'lossy',
          kind: 'property',
          message:
            'Unconsumed foreign attributes could not be stored in id-keyed sidecar because the target node has no id.',
          nodePath: Object.freeze([...nodePath]),
          severity: 'warning',
        })
      );
    }

    return node;
  };

  const convertNodes = (
    nodes: readonly InterchangeNode[],
    parentPath: readonly number[]
  ): readonly Descendant[] => {
    const out: Descendant[] = [];

    for (let index = 0; index < nodes.length; index += 1) {
      const node = nodes[index];
      const path = [...parentPath, index];

      if (node.kind === 'comment') continue;
      if (node.kind === 'text') {
        out.push(Object.freeze({ text: node.text }));
        continue;
      }

      const tracker = createConsumableTracker(node);
      let childrenConverted: readonly Descendant[] | undefined;

      const getConvertedChildren = (
        customChildren?: readonly InterchangeNode[]
      ): readonly Descendant[] => {
        if (customChildren !== undefined) {
          return convertNodes(customChildren, path);
        }
        if (childrenConverted === undefined) {
          childrenConverted = convertNodes(node.children, path);
        }

        return childrenConverted;
      };

      const ctx: InterchangeUpcastContext = Object.freeze({
        consume: tracker.api,
        convertChildren: getConvertedChildren,
        path: Object.freeze(path),
        report: (diag) => {
          diagnostics.push(Object.freeze({ ...diag, severity: 'warning' }));
        },
        schema: options.schema,
      });

      const lowerTag = node.tag.toLowerCase();
      let produced: readonly Descendant[] | null = null;
      let explicitlyDropped = false;

      for (const entry of getElementUpcastRules(lowerTag)) {
        if (!tracker.api.hasElement()) break;
        if (!matchesElementNode(node, entry.rule.match)) continue;
        tracker.snapshot();
        const res = (
          entry.rule as Extract<InterchangeUpcastRule, { role: 'element' }>
        ).convert(node, ctx);

        if (res === undefined) {
          tracker.rollback();
          continue;
        }
        tracker.commit();
        if (res.action === 'drop') {
          explicitlyDropped = true;
          produced = [];
        } else {
          produced = res.nodes;
        }
        break;
      }

      if (explicitlyDropped) continue;

      const pendingPatches: Array<Readonly<Record<string, EditorJsonValue>>> =
        [];

      for (const entry of getAttributeUpcastRules(lowerTag)) {
        if (!matchesElementNode(node, entry.rule.match)) continue;
        tracker.snapshot();
        const res = (
          entry.rule as Extract<InterchangeUpcastRule, { role: 'attribute' }>
        ).convert(node, ctx);

        if (res === undefined) {
          tracker.rollback();
          continue;
        }
        tracker.commit();
        if (res.action === 'drop') {
          explicitlyDropped = true;
          break;
        }
        pendingPatches.push(res.properties);
      }

      if (explicitlyDropped) continue;

      const pendingMarks: Record<string, EditorJsonValue> = {};
      let hasPendingMarks = false;

      for (const entry of getMarkUpcastRules(lowerTag)) {
        if (!matchesElementNode(node, entry.rule.match)) continue;
        tracker.snapshot();
        const res = (
          entry.rule as Extract<InterchangeUpcastRule, { role: 'mark' }>
        ).convert(node, ctx);

        if (res === undefined) {
          tracker.rollback();
          continue;
        }
        tracker.commit();
        if (res.action === 'drop') {
          explicitlyDropped = true;
          break;
        }
        for (const [k, v] of Object.entries(res.marks)) {
          if (isSafeObjectKey(k) && !Object.hasOwn(pendingMarks, k)) {
            pendingMarks[k] = v;
            hasPendingMarks = true;
          }
        }
      }

      if (explicitlyDropped) continue;

      let restoredAuthored: readonly EditorJsonValue[] | null = null;

      if (Object.hasOwn(node.attributes, AUTHORED_ATTR_KEY)) {
        if (authoredMode === 'preserve') {
          try {
            const parsed = JSON.parse(node.attributes[AUTHORED_ATTR_KEY]);
            const validated = validateAuthoredMembers(parsed);

            if (validated) {
              restoredAuthored = validated;
              tracker.api.attribute(AUTHORED_ATTR_KEY);
            } else {
              diagnostics.push(
                Object.freeze({
                  action: 'removed',
                  code: 'interchange-authored-invalid',
                  impact: 'lossy',
                  kind: 'authored',
                  message: `Ignored malformed authored review payload on <${node.tag}>.`,
                  nodePath: Object.freeze(path),
                  severity: 'warning',
                })
              );
            }
          } catch {
            diagnostics.push(
              Object.freeze({
                action: 'removed',
                code: 'interchange-authored-invalid',
                impact: 'lossy',
                kind: 'authored',
                message: `Ignored invalid JSON authored review payload on <${node.tag}>.`,
                nodePath: Object.freeze(path),
                severity: 'warning',
              })
            );
          }
        } else {
          diagnostics.push(
            Object.freeze({
              action: 'dropped',
              code: 'interchange-authored-dropped',
              impact: 'lossy',
              kind: 'authored',
              message: `Stripped authored review payload on <${node.tag}> under authored="${authoredMode}".`,
              nodePath: Object.freeze(path),
              severity: 'warning',
            })
          );
        }
      }

      if (produced === null) {
        const children = getConvertedChildren();

        if (hasPendingMarks) {
          let marked = applyMarksToDescendants(children, pendingMarks);

          if (restoredAuthored) {
            marked = applyMarksToDescendants(marked, {
              [INTERCHANGE_AUTHORED_KEY]: restoredAuthored,
            });
          }
          produced = marked;
        } else if (restoredAuthored && lowerTag === 'span') {
          produced = applyMarksToDescendants(children, {
            [INTERCHANGE_AUTHORED_KEY]: restoredAuthored,
          });
        } else if (
          pendingPatches.length > 0 ||
          (unknownPolicy.preserveUnmappedElements &&
            node.children.length > 0 &&
            parentPath.length === 0)
        ) {
          const fallbackEl: Element = Object.freeze({
            children: ensureBlockChildren(children),
            type: fallbackBlockType,
          });

          produced = [fallbackEl];
        } else {
          produced = children;
          if (
            !tracker.isElementConsumed() &&
            Object.keys(node.attributes).length === 0 &&
            !node.styles &&
            lowerTag !== 'div' &&
            lowerTag !== 'span'
          ) {
            diagnostics.push(
              Object.freeze({
                action: 'unwrapped',
                code: 'interchange-unsupported-node',
                impact: 'lossless',
                kind: 'element',
                message: `Unmapped element <${node.tag}> was unwrapped.`,
                nodePath: Object.freeze(path),
                severity: 'warning',
              })
            );
          }
        }
      } else {
        if (hasPendingMarks) {
          produced = applyMarksToDescendants(produced, pendingMarks);
        }
        if (restoredAuthored) {
          produced = produced.map(
            (item) =>
              Object.freeze({
                ...item,
                [INTERCHANGE_AUTHORED_KEY]: restoredAuthored,
              }) as Descendant
          );
        }
      }

      if (pendingPatches.length > 0) {
        produced = produced.map((item) => {
          if (!ElementApi.isElement(item)) return item;
          let patched = item;

          for (const patch of pendingPatches) {
            patched = patchElementProperties(patched, patch);
          }

          return patched;
        });
      }

      const bag = tracker.getUnconsumed(unknownPolicy);

      if (bag && produced.length > 0) {
        const targetIdx = produced.findIndex((n) => ElementApi.isElement(n));

        if (targetIdx !== -1) {
          const updated = [...produced];

          updated[targetIdx] = recordBag(updated[targetIdx], bag, path);
          produced = Object.freeze(updated);
        } else if (unknownPolicy.mode === 'bag') {
          produced = produced.map((item) => recordBag(item, bag, path));
        }
      }

      out.push(...produced);
    }

    return mergeAdjacentTextNodes(out);
  };

  let content = convertNodes(tree.nodes, []);
  let roots: Readonly<Record<string, readonly Descendant[]>> | undefined;

  if (tree.roots) {
    const rootOut: Record<string, readonly Descendant[]> = {};

    for (const [rootKey, rootNodes] of Object.entries(tree.roots)) {
      rootOut[rootKey] = convertNodes(rootNodes, []);
    }
    roots = Object.freeze(rootOut);
  }

  let restoredRecords: EditorDocumentRecords | undefined;

  if (authoredMode === 'strip') {
    const stripped = stripAuthoredMarksFromNodes(content);

    content = stripped.nodes;
    if (stripped.strippedCount > 0) {
      diagnostics.push(
        Object.freeze({
          action: 'dropped',
          code: 'interchange-authored-dropped',
          impact: 'lossy',
          kind: 'authored',
          message: `Stripped ${stripped.strippedCount} authored mark(s) during upcast.`,
          severity: 'warning',
        })
      );
    }
  } else if (authoredMode === 'preserve') {
    verifyPairedMoveClosure(content, diagnostics);
    if (upcastOptions?.trustReviewSidecars && tree.sidecars?.review?.records) {
      const checked = filterAndValidateAuthoredRecords(
        tree.sidecars.review.records
      );

      restoredRecords = checked.records;
      for (const invalidKey of checked.invalidKeys) {
        diagnostics.push(
          Object.freeze({
            action: 'removed',
            code: 'interchange-authored-invalid',
            impact: 'lossy',
            kind: 'authored',
            message: `Ignored invalid authored review record set "${invalidKey}".`,
            severity: 'warning',
          })
        );
      }
    }
  }

  const maxStart = maxDocumentElementDepth(content, 'start');
  const maxEnd = maxDocumentElementDepth(content, 'end');
  const effectiveOpenStart = Math.min(tree.openStart, maxStart);
  const effectiveOpenEnd = Math.min(tree.openEnd, maxEnd);

  if (
    effectiveOpenStart !== tree.openStart ||
    effectiveOpenEnd !== tree.openEnd
  ) {
    diagnostics.push(
      Object.freeze({
        action: 'clamped',
        code: 'interchange-unsupported-node',
        impact: 'lossless',
        kind: 'content',
        message: `Adjusted open slice depths from (${tree.openStart}, ${tree.openEnd}) to (${effectiveOpenStart}, ${effectiveOpenEnd}) to fit upcasted content.`,
        severity: 'warning',
      })
    );
  }

  let slice: ContentSliceValue = ContentSlice.fromJSON({
    content,
    openEnd: effectiveOpenEnd,
    openStart: effectiveOpenStart,
    ...(roots ? { roots } : {}),
  });

  const activeLens: SchemaLens | undefined =
    upcastOptions?.schemaLens ?? options.schemaLens;

  if (activeLens) {
    try {
      slice = translateContentSliceWithSchemaLens(slice, activeLens);
    } catch (error) {
      const message =
        error instanceof SchemaLensError || error instanceof Error
          ? error.message
          : 'Schema lens translation failed.';

      return Object.freeze({
        diagnostics: Object.freeze<
          readonly [InterchangeErrorDiagnostic, ...InterchangeDiagnostic[]]
        >([
          Object.freeze({
            action: 'rejected',
            code: 'interchange-schema-lens-error',
            impact: 'lossy',
            kind: 'schema',
            message,
            severity: 'error',
          }),
          ...diagnostics,
        ]),
        ok: false,
      });
    }
  }

  const anchorRelocations: InterchangeAnchorRelocationReport[] = [];

  if (tree.sidecars?.anchors && tree.sidecars.anchors.length > 0) {
    for (const sidecar of tree.sidecars.anchors) {
      const relocation = relocateTextQuoteAnchorInNodes(
        slice.content,
        sidecar.anchor,
        {
          maxErrorRatio: upcastOptions?.maxAnchorErrorRatio,
          roots: slice.roots,
          schema: options.schema,
        }
      );

      anchorRelocations.push(
        Object.freeze({
          id: sidecar.id,
          ...(sidecar.kind !== undefined ? { kind: sidecar.kind } : {}),
          ...(sidecar.meta !== undefined ? { meta: sidecar.meta } : {}),
          relocation,
        })
      );

      if (relocation.status === 'fuzzy') {
        diagnostics.push(
          Object.freeze({
            action: 'preserved',
            code: 'interchange-anchor-fuzzy',
            impact: 'lossless',
            kind: 'anchor',
            message: `Anchor "${sidecar.id}" relocated fuzzily (distance ${relocation.distance}).`,
            severity: 'warning',
          })
        );
      } else if (relocation.status === 'orphaned') {
        diagnostics.push(
          Object.freeze({
            action: 'dropped',
            code: 'interchange-anchor-orphaned',
            impact: 'lossy',
            kind: 'anchor',
            message: `Anchor "${sidecar.id}" could not be relocated against upcasted content.`,
            severity: 'warning',
          })
        );
      }
    }
  }

  const rejected = checkLossPolicyRejection(lossPolicy, diagnostics);

  if (rejected) {
    return Object.freeze({
      diagnostics: Object.freeze<
        readonly [InterchangeErrorDiagnostic, ...InterchangeDiagnostic[]]
      >([rejected, ...diagnostics]),
      ok: false,
    });
  }

  const mergedPreserved =
    hasPreservedSidecars || tree.sidecars?.preservedByNodeId
      ? Object.freeze({
          ...tree.sidecars?.preservedByNodeId,
          ...preservedSidecars,
        })
      : undefined;

  const sidecars: InterchangeSidecars | undefined =
    tree.sidecars?.anchors ||
    tree.sidecars?.foreign ||
    mergedPreserved ||
    restoredRecords
      ? Object.freeze({
          ...(tree.sidecars?.anchors ? { anchors: tree.sidecars.anchors } : {}),
          ...(tree.sidecars?.foreign ? { foreign: tree.sidecars.foreign } : {}),
          ...(mergedPreserved ? { preservedByNodeId: mergedPreserved } : {}),
          ...(restoredRecords
            ? { review: Object.freeze({ records: restoredRecords }) }
            : {}),
        })
      : undefined;

  return Object.freeze({
    anchorRelocations: Object.freeze(anchorRelocations),
    diagnostics: Object.freeze(diagnostics),
    ok: true,
    ...(restoredRecords ? { records: restoredRecords } : {}),
    ...(sidecars ? { sidecars } : {}),
    slice,
  });
};
