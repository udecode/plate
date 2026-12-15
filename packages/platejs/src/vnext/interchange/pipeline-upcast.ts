import type { Descendant, ElementNode as Element } from '../core';
import {
  ContentSlice,
  type ContentSlice as ContentSliceValue,
  type EditorDocumentRecords,
  type EditorJsonValue,
  ElementApi,
  TextApi,
  relocateTextQuoteAnchorInNodes,
} from '../core/tree-api';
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
  checkLossPolicyRejection,
  ensureBlockChildren,
  mapRoots,
  mergeAdjacentTextNodes,
  resolveAuthoredMode,
  resolveLossPolicy,
  splitClasses,
} from './pipeline-shared';
import {
  maxEdgeDepth,
  rejectInterchangeResult,
  sanitizeInterchangeTree,
  warnDiag,
} from './sanitize';
import type {
  InterchangeAnchorRelocationReport,
  InterchangeConsumable,
  InterchangeElementMatcher,
  InterchangeElementNode,
  InterchangeNode,
  InterchangePreservedBag,
  InterchangeSidecars,
  InterchangeTree,
  InterchangeUnknownAttributePolicy,
  InterchangeUpcastContext,
  InterchangeUpcastOptions,
  InterchangeUpcastResult,
  InterchangeUpcastRule,
  InterchangeWarningDiagnostic,
} from './types';

const matchesElementNode = (
  node: InterchangeElementNode,
  matcher: InterchangeElementMatcher
): boolean => {
  if (
    matcher.namespace !== undefined &&
    matcher.namespace !== (node.namespace ?? 'html')
  ) {
    return false;
  }
  if (matcher.tag !== undefined) {
    const nodeTag = node.tag.toLowerCase();
    const tags = Array.isArray(matcher.tag) ? matcher.tag : [matcher.tag];

    if (!tags.some((t) => t.toLowerCase() === nodeTag)) return false;
  }
  if (matcher.attributes) {
    for (const attr of matcher.attributes) {
      if (!Object.hasOwn(node.attributes, attr)) return false;
    }
  }
  if (matcher.classes) {
    const classSet = new Set(
      splitClasses(
        Object.hasOwn(node.attributes, 'class')
          ? node.attributes.class
          : undefined
      )
    );

    for (const cls of matcher.classes) {
      if (!classSet.has(cls)) return false;
    }
  }
  if (matcher.styles) {
    for (const prop of matcher.styles) {
      if (!node.styles || !Object.hasOwn(node.styles, prop)) return false;
    }
  }

  return !matcher.when || matcher.when(node);
};

const createConsumableTracker = (node: InterchangeElementNode) => {
  const availableAttrs = new Set<string>(
    Object.keys(node.attributes).filter(
      (k) => k !== 'class' && k !== 'style' && isSafeObjectKey(k)
    )
  );
  const availableClasses = new Set<string>(
    splitClasses(
      Object.hasOwn(node.attributes, 'class')
        ? node.attributes.class
        : undefined
    )
  );
  const availableStyles = new Set<string>(
    node.styles ? Object.keys(node.styles).filter(isSafeObjectKey) : []
  );

  let elementConsumed = false;
  // Single set keyed by `a:<attr>`, `c:<class>`, `s:<style>` for O(1) snapshot/rollback.
  const consumed = new Set<string>();
  let snapElementConsumed = false;
  let snapConsumed: string[] = [];

  const has = (
    available: ReadonlySet<string>,
    prefix: string,
    key: string
  ): boolean => available.has(key) && !consumed.has(`${prefix}${key}`);

  const claim = (
    available: ReadonlySet<string>,
    prefix: string,
    key: string
  ): boolean => {
    if (!has(available, prefix, key)) return false;
    consumed.add(`${prefix}${key}`);

    return true;
  };

  const api: InterchangeConsumable = Object.freeze({
    attribute: (name) => claim(availableAttrs, 'a:', name),
    attributes: (...names) => {
      if (names.some((name) => !has(availableAttrs, 'a:', name))) return false;
      for (const name of names) consumed.add(`a:${name}`);

      return true;
    },
    className: (name) => claim(availableClasses, 'c:', name),
    element: () => {
      if (elementConsumed) return false;
      elementConsumed = true;

      return true;
    },
    hasAttribute: (name) => has(availableAttrs, 'a:', name),
    hasClassName: (name) => has(availableClasses, 'c:', name),
    hasElement: () => !elementConsumed,
    hasStyle: (property) => has(availableStyles, 's:', property),
    style: (property) => claim(availableStyles, 's:', property),
  });

  const snapshot = () => {
    snapElementConsumed = elementConsumed;
    snapConsumed = [...consumed];
  };

  return {
    api,
    getUnconsumed: (
      policy: InterchangeUnknownAttributePolicy
    ): InterchangePreservedBag | undefined => {
      const remainingAttrs: Record<string, string> = {};
      let hasAttrs = false;

      for (const attr of [...availableAttrs].sort()) {
        if (consumed.has(`a:${attr}`) || attr === AUTHORED_ATTR_KEY) continue;
        remainingAttrs[attr] = node.attributes[attr];
        hasAttrs = true;
      }

      const remainingClasses =
        policy.preserveClasses === false
          ? []
          : [...availableClasses].filter((cls) => !consumed.has(`c:${cls}`));

      const remainingStyles: Record<string, string> = {};
      let hasStyles = false;

      if (policy.preserveStyles !== false && node.styles) {
        for (const prop of [...availableStyles].sort()) {
          if (consumed.has(`s:${prop}`)) continue;
          remainingStyles[prop] = node.styles[prop];
          hasStyles = true;
        }
      }

      const includeTag = !elementConsumed && policy.preserveUnmappedElements;

      if (
        !hasAttrs &&
        remainingClasses.length === 0 &&
        !hasStyles &&
        !includeTag
      ) {
        return undefined;
      }

      return Object.freeze({
        ...(hasAttrs ? { attributes: Object.freeze(remainingAttrs) } : {}),
        ...(remainingClasses.length > 0
          ? { classes: Object.freeze(remainingClasses) }
          : {}),
        ...(includeTag && node.namespace && node.namespace !== 'html'
          ? { namespace: node.namespace }
          : {}),
        ...(hasStyles ? { styles: Object.freeze(remainingStyles) } : {}),
        ...(includeTag ? { tag: node.tag } : {}),
      });
    },
    isElementConsumed: () => elementConsumed,
    rollback: () => {
      elementConsumed = snapElementConsumed;
      consumed.clear();
      for (const entry of snapConsumed) consumed.add(entry);
    },
    snapshot,
  };
};

const applyMarksToDescendants = (
  nodes: readonly Descendant[],
  marks: Readonly<Record<string, EditorJsonValue>>
): readonly Descendant[] => {
  const markEntries = Object.entries(marks).filter(([k]) => isSafeObjectKey(k));

  if (markEntries.length === 0) return nodes;

  const visit = (list: readonly Descendant[]): readonly Descendant[] =>
    list.map((node): Descendant => {
      if (TextApi.isText(node)) {
        const next: Record<string, unknown> = {};

        for (const [key, value] of markEntries) next[key] = value;
        for (const [key, value] of Object.entries(node)) next[key] = value;

        return next as Descendant;
      }

      return { ...node, children: visit(node.children) };
    });

  return visit(nodes);
};

const patchElementProperties = (
  node: Element,
  properties: Readonly<Record<string, EditorJsonValue>>,
  onConflict?: (key: string) => void
): Element => {
  const next: Record<string, unknown> = { ...node };

  for (const [key, value] of Object.entries(properties)) {
    if (
      key === 'children' ||
      key === 'text' ||
      key === 'type' ||
      !isSafeObjectKey(key)
    ) {
      continue;
    }
    if (Object.hasOwn(next, key)) {
      if (next[key] !== value) onConflict?.(key);
      continue;
    }
    next[key] = value;
  }

  return next as Element;
};

export const runInterchangeUpcast = (
  config: CompiledPipelineConfig,
  rawTree: InterchangeTree,
  upcastOptions?: InterchangeUpcastOptions,
  internal?: Readonly<{
    initialDiagnostics?: readonly InterchangeWarningDiagnostic[];
    skipSanitize?: boolean;
  }>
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
  const diagnostics: InterchangeWarningDiagnostic[] =
    internal?.initialDiagnostics ? [...internal.initialDiagnostics] : [];

  let tree = rawTree;

  if (!internal?.skipSanitize && options.sanitize !== false) {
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
        warnDiag(
          'dropped',
          'interchange-property-dropped',
          'lossy',
          'property',
          'Dropped unconsumed foreign attributes.',
          nodePath
        )
      );

      return node;
    }

    if (unknownPolicy.mode === 'bag') {
      diagnostics.push(
        warnDiag(
          'preserved',
          'interchange-unknown-attribute-preserved',
          'lossless',
          'attribute',
          `Preserved unconsumed metadata in "${bagPropertyKey}".`,
          nodePath
        )
      );

      return { ...node, [bagPropertyKey]: bag };
    }

    const nodeId = ElementApi.isElement(node)
      ? (node as Readonly<Record<string, unknown>>).id
      : undefined;

    if (typeof nodeId === 'string' && isSafeObjectKey(nodeId)) {
      preservedSidecars[nodeId] = bag;
      hasPreservedSidecars = true;
      diagnostics.push(
        warnDiag(
          'preserved',
          'interchange-unknown-attribute-preserved',
          'lossless',
          'attribute',
          `Preserved unconsumed metadata in sidecar for node "${nodeId}".`,
          nodePath
        )
      );
    } else {
      diagnostics.push(
        warnDiag(
          'dropped',
          'interchange-property-dropped',
          'lossy',
          'property',
          'Unconsumed foreign attributes could not be stored in id-keyed sidecar because the target node has no id.',
          nodePath
        )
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
        out.push({ text: node.text });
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
        childrenConverted ??= convertNodes(node.children, path);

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
      const pendingPatches: Array<Readonly<Record<string, EditorJsonValue>>> =
        [];
      const pendingMarks: Record<string, EditorJsonValue> = {};
      let hasPendingMarks = false;

      const runRules = <TRes extends { action: string }>(
        rules: ReadonlyArray<ReturnType<typeof getElementUpcastRules>[number]>,
        invoke: (rule: InterchangeUpcastRule) => TRes | undefined,
        onAccept: (res: TRes) => boolean
      ): boolean => {
        for (const entry of rules) {
          if (!matchesElementNode(node, entry.matcher)) continue;
          tracker.snapshot();
          const res = invoke(entry.rule);

          if (res === undefined) {
            tracker.rollback();
            continue;
          }
          if (res.action === 'drop') {
            explicitlyDropped = true;

            return false;
          }
          if (onAccept(res)) break;
        }

        return !explicitlyDropped;
      };

      if (
        !runRules(
          getElementUpcastRules(lowerTag),
          (rule) =>
            tracker.api.hasElement()
              ? (
                  rule as Extract<InterchangeUpcastRule, { role: 'element' }>
                ).convert(node, ctx)
              : undefined,
          (res) => {
            if (res.action === 'replace') produced = res.nodes;

            return true;
          }
        ) ||
        !runRules(
          getAttributeUpcastRules(lowerTag),
          (rule) =>
            (
              rule as Extract<InterchangeUpcastRule, { role: 'attribute' }>
            ).convert(node, ctx),
          (res) => {
            if (res.action === 'patch') pendingPatches.push(res.properties);

            return false;
          }
        ) ||
        !runRules(
          getMarkUpcastRules(lowerTag),
          (rule) =>
            (rule as Extract<InterchangeUpcastRule, { role: 'mark' }>).convert(
              node,
              ctx
            ),
          (res) => {
            if (res.action === 'mark') {
              for (const [k, v] of Object.entries(res.marks)) {
                if (isSafeObjectKey(k) && !Object.hasOwn(pendingMarks, k)) {
                  pendingMarks[k] = v;
                  hasPendingMarks = true;
                }
              }
            }

            return false;
          }
        )
      ) {
        continue;
      }

      let restoredAuthored: readonly EditorJsonValue[] | null = null;

      if (Object.hasOwn(node.attributes, AUTHORED_ATTR_KEY)) {
        if (authoredMode === 'preserve') {
          try {
            const validated = validateAuthoredMembers(
              JSON.parse(node.attributes[AUTHORED_ATTR_KEY])
            );

            if (validated) {
              restoredAuthored = validated;
              tracker.api.attribute(AUTHORED_ATTR_KEY);
            } else {
              diagnostics.push(
                warnDiag(
                  'removed',
                  'interchange-authored-invalid',
                  'lossy',
                  'authored',
                  `Ignored malformed authored review payload on <${node.tag}>.`,
                  path
                )
              );
            }
          } catch {
            diagnostics.push(
              warnDiag(
                'removed',
                'interchange-authored-invalid',
                'lossy',
                'authored',
                `Ignored invalid JSON authored review payload on <${node.tag}>.`,
                path
              )
            );
          }
        } else {
          diagnostics.push(
            warnDiag(
              'dropped',
              'interchange-authored-dropped',
              'lossy',
              'authored',
              `Stripped authored review payload on <${node.tag}> under authored="${authoredMode}".`,
              path
            )
          );
        }
      }

      let flattenedToBlockChildren = false;

      if (produced === null) {
        const children = getConvertedChildren();

        const allBlockChildren =
          children.length > 0 &&
          children.every(
            (child) =>
              ElementApi.isElement(child) &&
              !(options.schema?.isInline?.(child) ?? child.type === 'a')
          );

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
          (pendingPatches.length > 0 && !allBlockChildren) ||
          (unknownPolicy.preserveUnmappedElements &&
            node.children.length > 0 &&
            parentPath.length === 0)
        ) {
          produced = [
            {
              children: ensureBlockChildren(children),
              type: fallbackBlockType,
            },
          ];
        } else {
          produced = children;
          flattenedToBlockChildren =
            pendingPatches.length > 0 && allBlockChildren;
          if (
            !tracker.isElementConsumed() &&
            pendingPatches.length === 0 &&
            Object.keys(node.attributes).length === 0 &&
            !node.styles &&
            lowerTag !== 'div' &&
            lowerTag !== 'span'
          ) {
            diagnostics.push(
              warnDiag(
                'unwrapped',
                'interchange-unsupported-node',
                'lossless',
                'element',
                `Unmapped element <${node.tag}> was unwrapped.`,
                path
              )
            );
          }
        }
      } else {
        if (hasPendingMarks) {
          produced = applyMarksToDescendants(produced, pendingMarks);
        }
        if (restoredAuthored) {
          produced = produced.map((item) => ({
            ...item,
            [INTERCHANGE_AUTHORED_KEY]: restoredAuthored,
          }));
        }
      }

      if (pendingPatches.length > 0) {
        const onConflict = flattenedToBlockChildren
          ? (key: string) => {
              diagnostics.push(
                warnDiag(
                  'dropped',
                  'interchange-unsupported-node',
                  'lossy',
                  'attribute',
                  `Dropped conflicting wrapper property "${key}" when flattening <${node.tag}> onto child block.`,
                  path
                )
              );
            }
          : undefined;

        produced = produced.map((item) => {
          if (!ElementApi.isElement(item)) return item;
          let patched = item;

          for (const patch of pendingPatches) {
            patched = patchElementProperties(patched, patch, onConflict);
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
          produced = updated;
        } else if (unknownPolicy.mode === 'bag') {
          produced = produced.map((item) => recordBag(item, bag, path));
        } else {
          recordBag(produced[0], bag, path);
        }
      }

      out.push(...produced);
    }

    return mergeAdjacentTextNodes(out);
  };

  let content = convertNodes(tree.nodes, []);
  let roots = mapRoots(tree.roots, (rootNodes) => convertNodes(rootNodes, []));
  let restoredRecords: EditorDocumentRecords | undefined;

  if (authoredMode === 'strip') {
    const strippedMain = stripAuthoredMarksFromNodes(content);
    let totalStripped = strippedMain.strippedCount;

    content = strippedMain.nodes;
    roots = mapRoots(roots, (rootNodes) => {
      const strippedRoot = stripAuthoredMarksFromNodes(rootNodes);

      totalStripped += strippedRoot.strippedCount;

      return strippedRoot.nodes;
    });
    if (totalStripped > 0) {
      diagnostics.push(
        warnDiag(
          'dropped',
          'interchange-authored-dropped',
          'lossy',
          'authored',
          `Stripped ${totalStripped} authored mark(s) during upcast.`
        )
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
          warnDiag(
            'removed',
            'interchange-authored-invalid',
            'lossy',
            'authored',
            `Ignored invalid authored review record set "${invalidKey}".`
          )
        );
      }
    }
  }

  const getDocumentChildren = (node: Descendant) =>
    ElementApi.isElement(node) ? node.children : undefined;
  const effectiveOpenStart = Math.min(
    tree.openStart,
    maxEdgeDepth(content, 'start', getDocumentChildren)
  );
  const effectiveOpenEnd = Math.min(
    tree.openEnd,
    maxEdgeDepth(content, 'end', getDocumentChildren)
  );

  if (
    effectiveOpenStart !== tree.openStart ||
    effectiveOpenEnd !== tree.openEnd
  ) {
    diagnostics.push(
      warnDiag(
        'clamped',
        'interchange-unsupported-node',
        'lossless',
        'content',
        `Adjusted open slice depths from (${tree.openStart}, ${tree.openEnd}) to (${effectiveOpenStart}, ${effectiveOpenEnd}) to fit upcasted content.`
      )
    );
  }

  const slice: ContentSliceValue = ContentSlice.fromJSON({
    content,
    openEnd: effectiveOpenEnd,
    openStart: effectiveOpenStart,
    ...(roots ? { roots } : {}),
  });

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
          warnDiag(
            'preserved',
            'interchange-anchor-fuzzy',
            'lossless',
            'anchor',
            `Anchor "${sidecar.id}" relocated fuzzily (distance ${relocation.distance}).`
          )
        );
      } else if (relocation.status === 'orphaned') {
        diagnostics.push(
          warnDiag(
            'dropped',
            'interchange-anchor-orphaned',
            'lossy',
            'anchor',
            `Anchor "${sidecar.id}" could not be relocated against upcasted content.`
          )
        );
      }
    }
  }

  const rejected = checkLossPolicyRejection(lossPolicy, diagnostics);

  if (rejected) return rejectInterchangeResult(rejected, diagnostics);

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
