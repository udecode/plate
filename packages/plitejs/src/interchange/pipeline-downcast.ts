import {
  ContentSlice,
  type Descendant,
  type EditorDocumentRecords,
  type EditorDocumentValue,
  type Element,
  ElementApi,
  type Range,
  SchemaLensError,
  TextApi,
  captureTextQuoteAnchorInNodes,
  translateContentSliceWithSchemaLens,
  translateDocumentWithSchemaLens,
} from '../index';
import {
  INTERCHANGE_AUTHORED_KEY,
  filterAndValidateAuthoredRecords,
  nodesHaveAuthoredMarks,
  projectAuthoredForInterchange,
  stripAuthoredMarksFromNodes,
} from './authored-bridge';
import { isSafeObjectKey } from './css-safety';
import {
  AUTHORED_ATTR_KEY,
  type CompiledPipelineConfig,
  checkLossPolicyRejection,
  coalesceAdjacentMarkWrappers,
  resolveAuthoredMode,
  resolveLossPolicy,
  splitClasses,
} from './pipeline-shared';
import { sanitizeInterchangeTree } from './sanitize';
import type {
  InterchangeAnchorSidecar,
  InterchangeDiagnostic,
  InterchangeDowncastContext,
  InterchangeDowncastInput,
  InterchangeDowncastResult,
  InterchangeDowncastRule,
  InterchangeElementNode,
  InterchangeErrorDiagnostic,
  InterchangeNode,
  InterchangePreservedBag,
  InterchangeSidecars,
  InterchangeTree,
  InterchangeWarningDiagnostic,
} from './types';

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
    downcastElementRules,
    downcastMarkRules,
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

  const hasPendingAuthored = nodesHaveAuthoredMarks(sourceContent, sourceRoots);
  let anchorMapper: ((root: string, range: Range) => Range | null) | undefined;
  let exportRecords: EditorDocumentRecords | undefined;

  if (hasPendingAuthored) {
    if (authoredMode === 'strip') {
      const stripped = stripAuthoredMarksFromNodes(sourceContent);

      sourceContent = stripped.nodes;
      if (sourceRoots) {
        const nextRoots: Record<string, readonly Descendant[]> = {};

        for (const [k, v] of Object.entries(sourceRoots)) {
          nextRoots[k] = stripAuthoredMarksFromNodes(v).nodes;
        }
        sourceRoots = Object.freeze(nextRoots);
      }
      diagnostics.push(
        Object.freeze({
          action: 'dropped',
          code: 'interchange-authored-dropped',
          impact: 'lossy',
          kind: 'authored',
          message: `Stripped ${stripped.strippedCount} authored review mark(s) during downcast.`,
          severity: 'warning',
        })
      );
    } else if (authoredMode === 'accepted' || authoredMode === 'proposed') {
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
        return Object.freeze({
          diagnostics: Object.freeze<
            readonly [InterchangeErrorDiagnostic, ...InterchangeDiagnostic[]]
          >([
            Object.freeze({
              action: 'rejected',
              code: 'interchange-authored-dropped',
              impact: 'lossy',
              kind: 'authored',
              message: projected.message,
              severity: 'error',
            }),
            ...diagnostics,
          ]),
          ok: false,
        });
      }

      sourceContent = projected.document.children;
      sourceRoots = projected.document.roots;
      anchorMapper = projected.mapLocation;
      diagnostics.push(
        Object.freeze({
          action: 'dropped',
          code: 'interchange-authored-dropped',
          impact: 'lossy',
          kind: 'authored',
          message: `Projected pending authored review marks using "${authoredMode}" view.`,
          severity: 'warning',
        })
      );
    } else if (authoredMode === 'preserve') {
      exportRecords = filterAndValidateAuthoredRecords(sourceRecords).records;
    }
  } else if (authoredMode === 'preserve' && sourceRecords) {
    exportRecords = filterAndValidateAuthoredRecords(sourceRecords).records;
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
          Object.freeze({
            action: 'dropped',
            code: 'interchange-anchor-orphaned',
            impact: 'lossy',
            kind: 'anchor',
            message: `Anchor "${req.id}" was removed by "${authoredMode}" projection.`,
            severity: 'warning',
          })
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
          Object.freeze({
            action: 'dropped',
            code: 'interchange-anchor-orphaned',
            impact: 'lossy',
            kind: 'anchor',
            message: `Could not capture TextQuoteAnchor for "${req.id}".`,
            severity: 'warning',
          })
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

  const activeLens = input.schemaLens ?? options.schemaLens;

  if (activeLens) {
    try {
      if (input.kind === 'slice') {
        const translatedSlice = translateContentSliceWithSchemaLens(
          ContentSlice.fromJSON({
            content: sourceContent,
            openEnd,
            openStart,
            ...(sourceRoots ? { roots: sourceRoots } : {}),
          }),
          activeLens
        );

        sourceContent = translatedSlice.content;
        sourceRoots = translatedSlice.roots;
        ({ openEnd, openStart } = translatedSlice);
      } else {
        const translatedDoc = translateDocumentWithSchemaLens(
          {
            children: sourceContent,
            ...(sourceRoots ? { roots: sourceRoots } : {}),
            ...(exportRecords ? { records: exportRecords } : {}),
          },
          activeLens
        );

        sourceContent =
          translatedDoc.children as unknown as readonly Descendant[];
        sourceRoots = translatedDoc.roots as unknown as
          | Readonly<Record<string, readonly Descendant[]>>
          | undefined;
        if (translatedDoc.records && exportRecords) {
          exportRecords = translatedDoc.records;
        }
      }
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

  const readPreservedBag = (
    node: Descendant
  ): InterchangePreservedBag | undefined => {
    const record = node as Readonly<Record<string, unknown>>;

    if (
      unknownPolicy.mode === 'bag' &&
      Object.hasOwn(record, bagPropertyKey) &&
      typeof record[bagPropertyKey] === 'object' &&
      record[bagPropertyKey] !== null
    ) {
      return record[bagPropertyKey];
    }

    if (
      input.preservedByNodeId &&
      ElementApi.isElement(node) &&
      typeof record.id === 'string' &&
      Object.hasOwn(input.preservedByNodeId, record.id)
    ) {
      return input.preservedByNodeId[record.id];
    }

    return undefined;
  };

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

        const ctx: InterchangeDowncastContext = Object.freeze({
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

        for (let r = downcastMarkRules.length - 1; r >= 0; r -= 1) {
          const rule = downcastMarkRules[r].rule as Extract<
            InterchangeDowncastRule,
            { role: 'mark' }
          >;

          if (!Object.hasOwn(record, rule.match.key)) continue;
          if (rule.match.when && !rule.match.when(node)) continue;
          const res = rule.convert(node, ctx);

          if (!res) continue;
          consumedProps.add(rule.match.key);
          const attrs: Record<string, string> = {
            ...res.attributes,
          };

          if (res.classes && res.classes.length > 0) {
            attrs.class = res.classes.join(' ');
          }
          current = Object.freeze<InterchangeElementNode>({
            attributes: Object.freeze(attrs),
            children: Object.freeze([current]),
            kind: 'element',
            ...(res.namespace && res.namespace !== 'html'
              ? { namespace: res.namespace }
              : {}),
            ...(res.styles ? { styles: Object.freeze({ ...res.styles }) } : {}),
            tag: res.tag,
          });
        }

        if (
          authoredMode === 'preserve' &&
          Object.hasOwn(record, INTERCHANGE_AUTHORED_KEY) &&
          Array.isArray(record[INTERCHANGE_AUTHORED_KEY]) &&
          (record[INTERCHANGE_AUTHORED_KEY] as unknown[]).length > 0
        ) {
          current = Object.freeze<InterchangeElementNode>({
            attributes: Object.freeze({
              [AUTHORED_ATTR_KEY]: JSON.stringify(
                record[INTERCHANGE_AUTHORED_KEY]
              ),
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
      const ctx: InterchangeDowncastContext = Object.freeze({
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

      let emitted: readonly InterchangeNode[] | null = null;
      let dropped = false;

      for (const entry of downcastElementRules) {
        const rule = entry.rule as Extract<
          InterchangeDowncastRule,
          { role: 'element' }
        >;
        const { match } = rule;
        const matchObj =
          typeof match === 'object' && !Array.isArray(match)
            ? (match as Readonly<{
                type: string | readonly string[];
                when?: (node: Element) => boolean;
              }>)
            : undefined;
        const matchTypes: readonly string[] =
          typeof match === 'string'
            ? [match]
            : Array.isArray(match)
              ? match
              : matchObj === undefined
                ? []
                : Array.isArray(matchObj.type)
                  ? matchObj.type
                  : [matchObj.type];

        if (!matchTypes.includes(node.type)) continue;
        if (matchObj?.when && !matchObj.when(node)) continue;

        const res = rule.convert(node, ctx);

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

      if (emitted === null) {
        emitted = [
          Object.freeze<InterchangeElementNode>({
            attributes: Object.freeze({ 'data-editor-type': node.type }),
            children: convertDown(node.children, path),
            kind: 'element',
            tag: bag?.tag ?? 'div',
          }),
        ];
      }

      const firstElIdx = emitted.findIndex((n) => n.kind === 'element');

      if (firstElIdx !== -1) {
        const target = emitted[firstElIdx] as InterchangeElementNode;
        const mergedAttrs: Record<string, string> = { ...target.attributes };
        const mergedClasses = new Set<string>(splitClasses(mergedAttrs.class));
        const mergedStyles: Record<string, string> = {
          ...target.styles,
        };

        for (const entry of downcastAttributeRules) {
          const rule = entry.rule as Extract<
            InterchangeDowncastRule,
            { role: 'attribute' }
          >;

          if (!Object.hasOwn(record, rule.match.key)) continue;
          if (rule.match.type !== undefined) {
            const allowedTypes = Array.isArray(rule.match.type)
              ? rule.match.type
              : [rule.match.type];

            if (!allowedTypes.includes(node.type)) continue;
          }
          if (rule.match.when && !rule.match.when(node)) continue;

          const res = rule.convert(node, ctx);

          if (!res) continue;
          consumedProps.add(rule.match.key);
          if (res.attributes) {
            for (const [k, v] of Object.entries(res.attributes)) {
              if (isSafeObjectKey(k) && !Object.hasOwn(mergedAttrs, k)) {
                mergedAttrs[k] = v;
              }
            }
          }
          if (res.classes) {
            for (const cls of res.classes) mergedClasses.add(cls);
          }
          if (res.styles) {
            for (const [k, v] of Object.entries(res.styles)) {
              if (isSafeObjectKey(k) && !Object.hasOwn(mergedStyles, k)) {
                mergedStyles[k] = v;
              }
            }
          }
        }

        if (bag) {
          if (bag.attributes) {
            for (const [k, v] of Object.entries(bag.attributes)) {
              if (
                isSafeObjectKey(k) &&
                k !== 'style' &&
                k !== 'class' &&
                !Object.hasOwn(mergedAttrs, k)
              ) {
                mergedAttrs[k] = v;
              }
            }
          }
          if (bag.classes) {
            for (const cls of bag.classes) mergedClasses.add(cls);
          }
          if (bag.styles) {
            for (const [k, v] of Object.entries(bag.styles)) {
              if (isSafeObjectKey(k) && !Object.hasOwn(mergedStyles, k)) {
                mergedStyles[k] = v;
              }
            }
          }
        }

        if (
          authoredMode === 'preserve' &&
          Object.hasOwn(record, INTERCHANGE_AUTHORED_KEY) &&
          Array.isArray(record[INTERCHANGE_AUTHORED_KEY]) &&
          (record[INTERCHANGE_AUTHORED_KEY] as unknown[]).length > 0
        ) {
          mergedAttrs[AUTHORED_ATTR_KEY] = JSON.stringify(
            record[INTERCHANGE_AUTHORED_KEY]
          );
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
  let emittedRoots:
    | Readonly<Record<string, readonly InterchangeNode[]>>
    | undefined;

  if (sourceRoots) {
    const rootOut: Record<string, readonly InterchangeNode[]> = {};

    for (const [k, v] of Object.entries(sourceRoots)) {
      rootOut[k] = convertDown(v, []);
    }
    emittedRoots = Object.freeze(rootOut);
  }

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

  if (rejected) {
    return Object.freeze({
      diagnostics: Object.freeze<
        readonly [InterchangeErrorDiagnostic, ...InterchangeDiagnostic[]]
      >([rejected, ...diagnostics]),
      ok: false,
    });
  }

  return Object.freeze({
    diagnostics: Object.freeze(diagnostics),
    ok: true,
    tree,
  });
};
