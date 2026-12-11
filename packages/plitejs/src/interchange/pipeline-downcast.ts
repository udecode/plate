import {
  DEFAULT_SENSITIVITY_LATTICE,
  DEFAULT_SENSITIVITY_PROPERTY,
  type SensitivityLabel,
} from '../core/sensitivity';
import {
  readExplicitSensitivityLabelFailClosed,
  readSchemaRecordFieldSensitivities,
} from '../core/sensitivity-document';
import {
  ContentSlice,
  type Descendant,
  type EditorDocumentRecords,
  type EditorDocumentValue,
  ElementApi,
  type Range,
  TextApi,
  captureTextQuoteAnchorInNodes,
} from '../index';
import {
  INTERCHANGE_AUTHORED_KEY,
  filterAndValidateAuthoredRecords,
  nodesHaveAuthoredMarks,
  projectAuthoredForInterchange,
  readAuthoredMark,
  stripAuthoredMarksFromNodes,
} from './authored-bridge';
import { isPlainObject, isSafeObjectKey } from './css-safety';
import {
  AUTHORED_ATTR_KEY,
  type CompiledPipelineConfig,
  checkLossPolicyRejection,
  mapRoots,
  resolveAuthoredMode,
  resolveLossPolicy,
  splitClasses,
} from './pipeline-shared';
import {
  rejectInterchangeResult,
  sanitizeInterchangeTree,
  warnDiag,
} from './sanitize';
import type {
  InterchangeAnchorSidecar,
  InterchangeDowncastContext,
  InterchangeDowncastInput,
  InterchangeDowncastResult,
  InterchangeElementNode,
  InterchangeNode,
  InterchangePreservedBag,
  InterchangeSensitivityPolicy,
  InterchangeSidecars,
  InterchangeTree,
  InterchangeWarningDiagnostic,
} from './types';

const COALESCABLE_MARK_TAGS = new Set([
  'b',
  'code',
  'del',
  'em',
  'i',
  'ins',
  'mark',
  's',
  'span',
  'strike',
  'strong',
  'sub',
  'sup',
  'u',
]);

const areStringRecordsEqual = (
  left: Readonly<Record<string, string>> | undefined,
  right: Readonly<Record<string, string>> | undefined
): boolean => {
  if (left === right) return true;
  if (!left || !right) return false;
  const leftKeys = Object.keys(left);

  if (leftKeys.length !== Object.keys(right).length) return false;

  return leftKeys.every(
    (key) => Object.hasOwn(right, key) && left[key] === right[key]
  );
};

const coalesceAdjacentMarkWrappers = (
  nodes: readonly InterchangeNode[]
): readonly InterchangeNode[] => {
  if (nodes.length <= 1) return nodes;
  const out: InterchangeNode[] = [];

  for (const node of nodes) {
    const prev = out.at(-1);

    if (
      prev &&
      prev.kind === 'element' &&
      node.kind === 'element' &&
      prev.tag === node.tag &&
      COALESCABLE_MARK_TAGS.has(prev.tag.toLowerCase()) &&
      (prev.namespace ?? 'html') === (node.namespace ?? 'html') &&
      areStringRecordsEqual(prev.attributes, node.attributes) &&
      areStringRecordsEqual(prev.styles, node.styles)
    ) {
      out[out.length - 1] = Object.freeze({
        ...prev,
        children: coalesceAdjacentMarkWrappers([
          ...prev.children,
          ...node.children,
        ]),
      });
      continue;
    }
    out.push(node);
  }

  return Object.freeze(out);
};

const applySensitivityEgress = (
  policy: InterchangeSensitivityPolicy,
  bagPropertyKey: string,
  content: readonly Descendant[],
  roots: Readonly<Record<string, readonly Descendant[]>> | undefined,
  records: EditorDocumentRecords | undefined,
  diagnostics: InterchangeWarningDiagnostic[]
):
  | Readonly<{
      content: readonly Descendant[];
      maxSensitivity: SensitivityLabel;
      ok: true;
      records: EditorDocumentRecords | undefined;
      redactedNodeIds: ReadonlySet<string>;
      roots: Readonly<Record<string, readonly Descendant[]>> | undefined;
    }>
  | Readonly<{ deniedDetail: string; ok: false }> => {
  const lattice = policy.lattice ?? DEFAULT_SENSITIVITY_LATTICE;
  const clearance = lattice.normalize(policy.clearance);
  const labelProperty = policy.labelProperty ?? DEFAULT_SENSITIVITY_PROPERTY;
  const mode = policy.mode ?? 'reject';
  const redactionText = policy.redactionText ?? '[REDACTED]';
  const redactedNodeIds = new Set<string>();
  let deniedDetail: string | undefined;
  let emittedMax = lattice.bottom;

  const filterNodes = (
    nodes: readonly Descendant[],
    inherited: SensitivityLabel
  ): readonly Descendant[] => {
    const out: Descendant[] = [];

    for (const node of nodes) {
      if (deniedDetail) break;
      if (TextApi.isText(node)) {
        const leafLabel = lattice.join(
          inherited,
          readExplicitSensitivityLabelFailClosed(
            node,
            lattice,
            labelProperty
          ) ?? lattice.bottom
        );

        if (!lattice.dominates(clearance, leafLabel)) {
          if (mode === 'reject') {
            deniedDetail = `Text leaf sensitivity "${leafLabel.level}" exceeds export clearance "${clearance.level}".`;
            break;
          }
          diagnostics.push(
            warnDiag(
              mode === 'strip' ? 'removed' : 'dropped',
              'interchange-sensitivity-redacted',
              'lossy',
              'content',
              `Sensitivity policy (${mode}) protected text exceeding clearance "${clearance.level}".`
            )
          );
          if (mode === 'redact') {
            out.push(Object.freeze({ text: redactionText }));
          }
          continue;
        }
        emittedMax = lattice.join(emittedMax, leafLabel);
        out.push(node);
        continue;
      }

      if (ElementApi.isElement(node)) {
        const ownLabel = lattice.join(
          inherited,
          readExplicitSensitivityLabelFailClosed(
            node,
            lattice,
            labelProperty
          ) ?? lattice.bottom
        );
        const nodeId =
          typeof (node as Readonly<{ id?: unknown }>).id === 'string'
            ? (node as Readonly<{ id: string }>).id
            : undefined;

        if (!lattice.dominates(clearance, ownLabel)) {
          if (mode === 'reject') {
            deniedDetail = `Element "${node.type}" sensitivity "${ownLabel.level}" exceeds export clearance "${clearance.level}".`;
            break;
          }
          if (nodeId) redactedNodeIds.add(nodeId);
          diagnostics.push(
            warnDiag(
              mode === 'strip' ? 'removed' : 'dropped',
              'interchange-sensitivity-redacted',
              'lossy',
              'element',
              `Sensitivity policy (${mode}) protected "${node.type}" exceeding clearance "${clearance.level}".`
            )
          );
          if (mode === 'redact') {
            const cleaned: Record<string, unknown> = {
              children: Object.freeze([Object.freeze({ text: redactionText })]),
              type: node.type,
            };

            if (nodeId) cleaned.id = nodeId;
            out.push(Object.freeze(cleaned) as unknown as Descendant);
          }
          continue;
        }

        const filteredChildren = filterNodes(node.children, ownLabel);

        if (deniedDetail) break;

        if (filteredChildren.length === 0 && node.children.length > 0) {
          if (nodeId) redactedNodeIds.add(nodeId);
          continue;
        }

        const hadChildChange =
          filteredChildren.length !== node.children.length ||
          filteredChildren.some((c, i) => c !== node.children[i]);

        if (hadChildChange) {
          if (nodeId) redactedNodeIds.add(nodeId);
          const cleaned: Record<string, unknown> = {};

          for (const [k, v] of Object.entries(node)) {
            if (k === bagPropertyKey) continue;
            cleaned[k] = k === 'children' ? filteredChildren : v;
          }
          out.push(Object.freeze(cleaned) as unknown as Descendant);
        } else {
          out.push(node);
        }
        emittedMax = lattice.join(emittedMax, ownLabel);
      }
    }

    return Object.freeze(out);
  };

  const nextContent = filterNodes(content, lattice.bottom);
  let nextRoots = roots;

  if (!deniedDetail && roots) {
    const outRoots: Record<string, readonly Descendant[]> = {};

    for (const [rootKey, rootNodes] of Object.entries(roots)) {
      const filtered = filterNodes(rootNodes, lattice.bottom);

      if (deniedDetail) break;
      outRoots[rootKey] = filtered;
    }
    nextRoots = Object.freeze(outRoots);
  }

  let nextRecords = records;

  if (!deniedDetail && records) {
    const outRecords: Record<
      string,
      Record<string, Record<string, unknown>>
    > = {};

    for (const [setName, recordsById] of Object.entries(records)) {
      const fieldFloors = readSchemaRecordFieldSensitivities(
        policy.schema,
        setName,
        lattice
      );
      const filteredSet: Record<string, Record<string, unknown>> = {};

      for (const [recordId, rawRec] of Object.entries(recordsById)) {
        if (!rawRec || typeof rawRec !== 'object') continue;
        const rowLabel =
          readExplicitSensitivityLabelFailClosed(
            rawRec,
            lattice,
            labelProperty
          ) ?? lattice.bottom;

        if (!lattice.dominates(clearance, rowLabel)) {
          if (mode === 'reject') {
            deniedDetail = `Record "${setName}:${recordId}" sensitivity "${rowLabel.level}" exceeds export clearance "${clearance.level}".`;
            break;
          }
          diagnostics.push(
            warnDiag(
              'removed',
              'interchange-sensitivity-redacted',
              'lossy',
              'content',
              `Sensitivity policy (${mode}) omitted record "${setName}:${recordId}".`
            )
          );
          continue;
        }

        const keptFields: Record<string, unknown> = {};
        let effRecLabel = rowLabel;

        for (const [fieldKey, fieldVal] of Object.entries(rawRec)) {
          const floor =
            fieldVal === undefined ? undefined : fieldFloors.get(fieldKey);

          if (floor && !lattice.dominates(clearance, floor)) {
            if (mode === 'reject') {
              deniedDetail = `Record "${setName}:${recordId}" field "${fieldKey}" sensitivity "${floor.level}" exceeds export clearance "${clearance.level}".`;
              break;
            }
            diagnostics.push(
              warnDiag(
                'removed',
                'interchange-sensitivity-redacted',
                'lossy',
                'property',
                `Sensitivity policy (${mode}) omitted field "${fieldKey}" on record "${setName}:${recordId}".`
              )
            );
            continue;
          }
          if (floor) effRecLabel = lattice.join(effRecLabel, floor);
          keptFields[fieldKey] = fieldVal;
        }
        if (deniedDetail) break;
        emittedMax = lattice.join(emittedMax, effRecLabel);
        filteredSet[recordId] = Object.freeze(keptFields);
      }
      if (deniedDetail) break;
      if (Object.keys(filteredSet).length > 0) {
        outRecords[setName] = Object.freeze(filteredSet);
      }
    }
    nextRecords =
      Object.keys(outRecords).length > 0
        ? Object.freeze(outRecords)
        : undefined;
  }

  if (deniedDetail) return { deniedDetail, ok: false };

  return {
    content: nextContent,
    maxSensitivity: emittedMax,
    ok: true,
    records: nextRecords,
    redactedNodeIds,
    roots: nextRoots,
  };
};

export const runInterchangeDowncast = (
  config: CompiledPipelineConfig,
  input: InterchangeDowncastInput
): InterchangeDowncastResult => {
  if (typeof input !== 'object' || input === null || Array.isArray(input)) {
    throw new TypeError('pipeline.downcast expects a discriminated input.');
  }

  const {
    bagPropertyKey,
    defaultDowncastAuthored,
    defaultLossPolicy,
    downcastAttributeRules,
    downcastMarkRules,
    getDowncastElementRules,
    limits,
    options,
    unknownPolicy,
  } = config;
  const lossPolicy = resolveLossPolicy(input.lossPolicy, defaultLossPolicy);
  const authoredMode = resolveAuthoredMode(
    input.authored,
    defaultDowncastAuthored
  );
  const diagnostics: InterchangeWarningDiagnostic[] = [];

  let sourceContent: readonly Descendant[];
  let sourceRoots: Readonly<Record<string, readonly Descendant[]>> | undefined;
  let sourceRecords: EditorDocumentRecords | undefined;
  let openStart = 0;
  let openEnd = 0;
  const liveEditor = input.kind === 'editor' ? input.editor : undefined;

  if (input.kind === 'slice') {
    const validated = ContentSlice.fromJSON(input.slice);

    sourceContent = validated.content;
    sourceRoots = validated.roots;
    sourceRecords = input.records;
    ({ openEnd, openStart } = validated);
  } else if (input.kind === 'document') {
    sourceContent = input.document.children as unknown as readonly Descendant[];
    sourceRoots = input.document.roots as unknown as
      | Readonly<Record<string, readonly Descendant[]>>
      | undefined;
    sourceRecords = input.document.records;
  } else if (input.kind === 'editor') {
    const persisted = input.editor.read((state) => state.persisted().document);

    sourceContent = persisted.children;
    sourceRoots = persisted.roots;
    sourceRecords = persisted.records;
  } else {
    throw new TypeError(
      `Invalid downcast input kind "${String((input as Record<string, unknown>).kind)}".`
    );
  }

  const sensitivityPolicy = input.sensitivity ?? options.sensitivity;
  let redactedNodeIds: ReadonlySet<string> = new Set();
  let maxSensitivity: SensitivityLabel | undefined;

  if (sensitivityPolicy) {
    const filtered = applySensitivityEgress(
      sensitivityPolicy,
      bagPropertyKey,
      sourceContent,
      sourceRoots,
      sourceRecords,
      diagnostics
    );

    if (!filtered.ok) {
      return rejectInterchangeResult(
        Object.freeze({
          action: 'rejected',
          code: 'interchange-sensitivity-denied',
          impact: 'lossy',
          kind: 'content',
          message: filtered.deniedDetail,
          severity: 'error',
        }),
        diagnostics
      );
    }
    sourceContent = filtered.content;
    sourceRoots = filtered.roots;
    sourceRecords = filtered.records;
    ({ maxSensitivity, redactedNodeIds } = filtered);
  }

  const hasPendingAuthored = nodesHaveAuthoredMarks(sourceContent, sourceRoots);
  let anchorMapper: ((root: string, range: Range) => Range | null) | undefined;
  let exportRecords: EditorDocumentRecords | undefined;

  if (authoredMode === 'preserve') {
    exportRecords = filterAndValidateAuthoredRecords(sourceRecords).records;
  } else if (hasPendingAuthored) {
    if (authoredMode === 'strip') {
      const stripped = stripAuthoredMarksFromNodes(sourceContent);
      let totalStripped = stripped.strippedCount;

      sourceContent = stripped.nodes;
      sourceRoots = mapRoots(sourceRoots, (v) => {
        const strippedRoot = stripAuthoredMarksFromNodes(v);

        totalStripped += strippedRoot.strippedCount;

        return strippedRoot.nodes;
      });
      diagnostics.push(
        warnDiag(
          'dropped',
          'interchange-authored-dropped',
          'lossy',
          'authored',
          `Stripped ${totalStripped} authored review mark(s) during downcast.`
        )
      );
    } else {
      const docValue: EditorDocumentValue = Object.freeze({
        children: sourceContent as EditorDocumentValue['children'],
        ...(sourceRoots
          ? { roots: sourceRoots as EditorDocumentValue['roots'] }
          : {}),
        ...(sourceRecords ? { records: sourceRecords } : {}),
      });
      const projected = projectAuthoredForInterchange(docValue, authoredMode, {
        editor: liveEditor,
        projectAuthored: input.projectAuthored ?? options.projectAuthored,
      });

      if (!projected.ok) {
        return rejectInterchangeResult(
          Object.freeze({
            action: 'rejected',
            code: 'interchange-authored-dropped',
            impact: 'lossy',
            kind: 'authored',
            message: projected.message,
            severity: 'error',
          }),
          diagnostics
        );
      }

      sourceContent = projected.document.children;
      sourceRoots = projected.document.roots;
      anchorMapper = projected.mapLocation;
      diagnostics.push(
        warnDiag(
          'dropped',
          'interchange-authored-dropped',
          'lossy',
          'authored',
          `Projected pending authored review marks using "${authoredMode}" view.`
        )
      );
    }
  }

  const capturedAnchors: InterchangeAnchorSidecar[] = [];

  if (input.anchors && input.anchors.length > 0) {
    for (const req of input.anchors) {
      const rootKey = req.range.anchor.root ?? 'main';
      const effectiveRange = anchorMapper
        ? anchorMapper(rootKey, req.range)
        : req.range;

      if (!effectiveRange) {
        diagnostics.push(
          warnDiag(
            'dropped',
            'interchange-anchor-orphaned',
            'lossy',
            'anchor',
            `Anchor "${req.id}" was removed by "${authoredMode}" projection.`
          )
        );
        continue;
      }

      const anchor = captureTextQuoteAnchorInNodes(
        sourceContent,
        effectiveRange,
        {
          contextLength: input.contextLength,
          roots: sourceRoots,
          schema: options.schema,
        }
      );

      if (!anchor) {
        diagnostics.push(
          warnDiag(
            'dropped',
            'interchange-anchor-orphaned',
            'lossy',
            'anchor',
            `Could not capture TextQuoteAnchor for "${req.id}".`
          )
        );
        continue;
      }

      capturedAnchors.push(
        Object.freeze({
          anchor,
          id: req.id,
          ...(req.kind !== undefined ? { kind: req.kind } : {}),
          ...(req.meta !== undefined ? { meta: req.meta } : {}),
        })
      );
    }
  }

  const readPreservedBag = (
    node: Descendant
  ): InterchangePreservedBag | undefined => {
    if (unknownPolicy.mode === 'none') return undefined;
    const record = node as Readonly<Record<string, unknown>>;

    if (
      unknownPolicy.mode === 'bag' &&
      Object.hasOwn(record, bagPropertyKey) &&
      isPlainObject(record[bagPropertyKey])
    ) {
      return record[bagPropertyKey];
    }

    if (
      input.preservedByNodeId &&
      ElementApi.isElement(node) &&
      typeof record.id === 'string' &&
      !redactedNodeIds.has(record.id) &&
      Object.hasOwn(input.preservedByNodeId, record.id)
    ) {
      return input.preservedByNodeId[record.id];
    }

    return undefined;
  };

  const createDowncastContext = (
    record: Readonly<Record<string, unknown>>,
    consumedProps: Set<string>,
    path: readonly number[],
    bag: InterchangePreservedBag | undefined
  ): InterchangeDowncastContext =>
    Object.freeze({
      consumeProperty: (key: string) => {
        if (!Object.hasOwn(record, key) || consumedProps.has(key)) {
          return false;
        }
        consumedProps.add(key);

        return true;
      },
      convertChildren: (children) => convertDown(children, path),
      hasProperty: (key: string) =>
        Object.hasOwn(record, key) && !consumedProps.has(key),
      path: Object.freeze(path),
      preservedBag: bag,
      report: (diag) => {
        diagnostics.push(Object.freeze({ ...diag, severity: 'warning' }));
      },
      schema: options.schema,
    });

  const convertDown = (
    nodes: readonly Descendant[],
    parentPath: readonly number[]
  ): readonly InterchangeNode[] => {
    const out: InterchangeNode[] = [];

    for (let index = 0; index < nodes.length; index += 1) {
      const node = nodes[index];
      const path = [...parentPath, index];
      const record = node as Readonly<Record<string, unknown>>;
      const bag = readPreservedBag(node);

      if (TextApi.isText(node)) {
        let current: InterchangeNode = Object.freeze({
          kind: 'text',
          text: node.text,
        });
        const consumedProps = new Set<string>(['text']);
        const ctx = createDowncastContext(record, consumedProps, path, bag);

        for (let r = downcastMarkRules.length - 1; r >= 0; r -= 1) {
          const { rule } = downcastMarkRules[r];

          if (!Object.hasOwn(record, rule.match.key)) continue;
          if (rule.match.when && !rule.match.when(node)) continue;
          const res = rule.convert(node, ctx);

          if (!res) continue;
          consumedProps.add(rule.match.key);
          const attrs: Record<string, string> = {};

          if (res.attributes) {
            for (const [k, v] of Object.entries(res.attributes)) {
              if (isSafeObjectKey(k)) attrs[k] = v;
            }
          }
          if (res.classes && res.classes.length > 0) {
            const classSet = new Set(splitClasses(attrs.class));

            for (const cls of res.classes) classSet.add(cls);
            attrs.class = [...classSet].join(' ');
          }

          let safeStyles: Record<string, string> | undefined;

          if (res.styles) {
            for (const [k, v] of Object.entries(res.styles)) {
              if (!isSafeObjectKey(k)) continue;
              safeStyles ??= {};
              safeStyles[k] = v;
            }
          }

          current = Object.freeze<InterchangeElementNode>({
            attributes: Object.freeze(attrs),
            children: Object.freeze([current]),
            kind: 'element',
            ...(res.namespace && res.namespace !== 'html'
              ? { namespace: res.namespace }
              : {}),
            ...(safeStyles ? { styles: Object.freeze(safeStyles) } : {}),
            tag: res.tag,
          });
        }

        const textAuthored =
          authoredMode === 'preserve' ? readAuthoredMark(record) : undefined;

        if (textAuthored) {
          current = Object.freeze<InterchangeElementNode>({
            attributes: Object.freeze({
              [AUTHORED_ATTR_KEY]: JSON.stringify(textAuthored),
            }),
            children: Object.freeze([current]),
            kind: 'element',
            tag: 'span',
          });
        }

        out.push(current);
        continue;
      }

      const consumedProps = new Set<string>([
        'children',
        'type',
        bagPropertyKey,
        INTERCHANGE_AUTHORED_KEY,
      ]);
      const ctx = createDowncastContext(record, consumedProps, path, bag);

      let emitted: readonly InterchangeNode[] | null = null;
      let dropped = false;

      for (const entry of getDowncastElementRules(node.type)) {
        if (entry.matchObj?.when && !entry.matchObj.when(node)) continue;
        const res = entry.rule.convert(node, ctx);

        if (!res) continue;
        if (res.action === 'drop') {
          dropped = true;
          emitted = [];
        } else {
          emitted = res.nodes;
        }
        break;
      }

      if (dropped) continue;

      emitted ??= [
        Object.freeze<InterchangeElementNode>({
          attributes: Object.freeze({ 'data-editor-type': node.type }),
          children: convertDown(node.children, path),
          kind: 'element',
          tag: bag?.tag ?? 'div',
        }),
      ];

      const firstElIdx = emitted.findIndex((n) => n.kind === 'element');

      if (firstElIdx !== -1) {
        const target = emitted[firstElIdx] as InterchangeElementNode;
        const mergedAttrs: Record<string, string> = { ...target.attributes };
        const mergedClasses = new Set<string>(splitClasses(mergedAttrs.class));
        const mergedStyles: Record<string, string> = { ...target.styles };

        const mergePatch = (
          attrs: Readonly<Record<string, string>> | undefined,
          classes: readonly string[] | undefined,
          styles: Readonly<Record<string, string>> | undefined,
          skipStyleAndClass = false
        ) => {
          if (attrs) {
            for (const [k, v] of Object.entries(attrs)) {
              if (
                isSafeObjectKey(k) &&
                (!skipStyleAndClass || (k !== 'style' && k !== 'class')) &&
                !Object.hasOwn(mergedAttrs, k)
              ) {
                mergedAttrs[k] = v;
              }
            }
          }
          if (classes) {
            for (const cls of classes) mergedClasses.add(cls);
          }
          if (styles) {
            for (const [k, v] of Object.entries(styles)) {
              if (isSafeObjectKey(k) && !Object.hasOwn(mergedStyles, k)) {
                mergedStyles[k] = v;
              }
            }
          }
        };

        for (const entry of downcastAttributeRules) {
          const { allowedTypes, rule } = entry;

          if (!Object.hasOwn(record, rule.match.key)) continue;
          if (allowedTypes && !allowedTypes.has(node.type)) continue;
          if (rule.match.when && !rule.match.when(node)) continue;

          const res = rule.convert(node, ctx);

          if (!res) continue;
          consumedProps.add(rule.match.key);
          mergePatch(res.attributes, res.classes, res.styles);
        }

        if (bag) {
          mergePatch(bag.attributes, bag.classes, bag.styles, true);
        }

        const elemAuthored =
          authoredMode === 'preserve' ? readAuthoredMark(record) : undefined;

        if (elemAuthored) {
          mergedAttrs[AUTHORED_ATTR_KEY] = JSON.stringify(elemAuthored);
        }

        if (mergedClasses.size > 0) {
          mergedAttrs.class = [...mergedClasses].join(' ');
        }

        const patched = [...emitted];

        patched[firstElIdx] = Object.freeze<InterchangeElementNode>({
          ...target,
          attributes: Object.freeze(mergedAttrs),
          ...(Object.keys(mergedStyles).length > 0
            ? { styles: Object.freeze(mergedStyles) }
            : {}),
        });
        emitted = Object.freeze(patched);
      }

      out.push(...emitted);
    }

    return coalesceAdjacentMarkWrappers(out);
  };

  const emittedNodes = convertDown(sourceContent, []);
  const emittedRoots = mapRoots(sourceRoots, (v) => convertDown(v, []));

  const sidecars: InterchangeSidecars | undefined =
    capturedAnchors.length > 0 || input.foreign || exportRecords
      ? Object.freeze({
          ...(capturedAnchors.length > 0
            ? { anchors: Object.freeze(capturedAnchors) }
            : {}),
          ...(input.foreign ? { foreign: input.foreign } : {}),
          ...(exportRecords
            ? { review: Object.freeze({ records: exportRecords }) }
            : {}),
        })
      : undefined;

  let tree: InterchangeTree = Object.freeze({
    nodes: emittedNodes,
    openEnd,
    openStart,
    ...(emittedRoots ? { roots: emittedRoots } : {}),
    ...(sidecars ? { sidecars } : {}),
  });

  if (options.sanitize !== false) {
    const sanitized = sanitizeInterchangeTree(tree, {
      ...options.sanitize,
      limits,
    });

    if (!sanitized.ok) return sanitized;
    ({ tree } = sanitized);
    diagnostics.push(...sanitized.diagnostics);
  }

  const rejected = checkLossPolicyRejection(lossPolicy, diagnostics);

  if (rejected) return rejectInterchangeResult(rejected, diagnostics);

  return Object.freeze({
    diagnostics: Object.freeze(diagnostics),
    ...(maxSensitivity ? { maxSensitivity } : {}),
    ok: true,
    tree,
  });
};
