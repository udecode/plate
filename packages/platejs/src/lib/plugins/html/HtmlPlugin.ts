import type {
  DataTransferFormat,
  DataTransferDecodeContext,
  DataTransferEncodeContext,
} from '../../../dom/plite-dom.internal';
import {
  ContentSlice,
  createDetachedContentSlice,
  getCompiledEditorSchemaFromApi,
  type Descendant,
  type EditorCoreStateView,
  type EditorDocumentValue,
  type InternalEditorSchemaApi,
  type RootKey,
  type Value,
} from '../../../facade';
import {
  getCompiledPlateModel,
  type CompiledPlateModel,
} from '../../../internal/plugin/compilePlateModel';
import {
  DEFAULT_TEXT_PARSE_LIMITS,
  assertOptionsObject,
  resolveFormatProjection,
  resolveLossPolicy,
  resolveTextParseLimits,
} from '../../../internal/plugin/conversionLaws';
import { getPlateRuntimeOwner } from '../../../internal/plugin/plateRuntime';
import { createPluginFormatOperationContext } from '../../../internal/plugin/pluginFormatOperation';
import { getRenderOnlyBasePlugin } from '../../../internal/plugin/pluginResolutionCache.internal';
import { getPlateStateViewEditor } from '../../../internal/plugin/stateViewEditor.internal';
import { getPluginDescriptorMetadata } from '../../../internal/utils/mergePlugins';
import type { Editor } from '../../editor';
import { withProjectedFormatEditor } from '../../editor/withPlite';
import type { AnyBasePlugin } from '../../plugin';
import { definePlugin } from '../../plugin';
import {
  hasBrowserDomParser,
  parseBrowserHtmlDocument,
} from './browserDomParser.internal';
import {
  createBrowserHtmlDocument,
  fitsHtmlByteLimit,
  getHtmlAstPlainText,
  materializeHtmlAst,
  parseHtmlAst,
} from './htmlAst';
import { decodeCompiledHtml, prepareHtmlDocument } from './htmlDecode.internal';
import {
  DOCUMENT_WRAPPER_HTML_RE,
  getDomAttributeNames,
  getDomDocumentBody,
  getDomDocumentElement,
  getDomDocumentHead,
  getDomPlainText,
  restoreAppleConvertedSpaces,
  unwrapSimpleBodyHtml,
  withinDomParseLimits,
} from './htmlDom';
import {
  COMPILED_PLATE_HTML,
  COMPILED_PLATE_HTML_BY_SCHEMA,
  type CompiledHtmlRule,
  type CompiledPlateHtmlArtifact,
  HTML_FORMAT,
  HTML_HOST_KEY,
  HTML_PLUGIN_NAME,
  type HtmlMappingLoss,
  type HtmlStateReader,
  type HtmlUnsafeOutput,
  assertStaticConflicts,
  compareRules,
  compileMatcherIndex,
  compileRule,
  compileSerializerIndex,
  failedHtmlDiagnostics,
  htmlMappingDiagnostics,
  htmlTreeLocation,
  isRejectedRemoval,
  repairDiagnostic,
  schemaFailure,
  unsafeContentDiagnostic,
} from './htmlRules.internal';
import {
  type HtmlUnsafeRemoval,
  sanitizeHtmlDom,
  sanitizeHtmlElementAttributes,
} from './htmlSafety';
import {
  ReportedHtmlEncodeError,
  encodeCompiledHtml,
} from './htmlSerialize.internal';
import { inlineHtmlDocumentStyleRules } from './htmlStyleInline.internal';
import type {
  HtmlApi,
  HtmlDiagnostic,
  HtmlDocumentParseResult,
  HtmlEditorParseOptions,
  HtmlEditorSerializeOptions,
  HtmlSerializeResult,
  HtmlSliceParseResult,
  HtmlWarningDiagnostic,
} from './htmlTypes';
import {
  collapseWhiteSpace,
  freezeOwnedDecodedNodes,
} from './htmlWhitespace.internal';
import { prepareNotionClipboardHtml } from './notionClipboard.internal';

export type { HtmlApi } from './htmlTypes';

const HTML_FORMAT_CONTEXT_BY_EDITOR = new WeakMap<
  object,
  ReturnType<typeof createPluginFormatOperationContext>
>();

const getEditorHtmlFormatContext = (editor: Editor) => {
  const getFormatContext = HTML_FORMAT_CONTEXT_BY_EDITOR.get(
    getPlateRuntimeOwner(editor)
  );

  if (!getFormatContext) {
    throw new Error('Plate HTML format is not compiled for this editor.');
  }

  return getFormatContext;
};

const COMPLEX_TRANSFER_HTML_RE = /<(?:style|math|link|base)\b/i;
const HAS_STYLE_TAG_RE = /<style\b/i;
const HAS_MATH_TAG_RE = /<math\b/i;
const HAS_DOCTYPE_RE = /^\s*<!doctype\b/i;

const finishDecodedTransferRoot = (
  editor: Editor,
  root: HTMLElement,
  removals: readonly HtmlWarningDiagnostic[],
  context: DataTransferDecodeContext,
  plainText: string,
  isTransferHtml: boolean
): ContentSlice | null => {
  if (plainText && isTransferHtml && getDomPlainText(root) === plainText) {
    return null;
  }
  restoreAppleConvertedSpaces(root, context.data);
  prepareNotionClipboardHtml(root, context.snapshot);
  const result = decodeMaterializedHtmlWithEditor(
    editor,
    'slice',
    root,
    removals,
    { lossPolicy: 'allow' },
    (read) => read(context.state),
    context.snapshot,
    true
  ) as HtmlSliceParseResult;

  if (!result.ok) return null;
  result.diagnostics.forEach((diagnostic) => {
    context.report({
      impact: 'impact' in diagnostic ? diagnostic.impact : 'lossy',
      message: diagnostic.message,
    });
  });

  return result.slice;
};

const decodeHtmlTransferWithArtifact = (
  editor: Editor,
  artifact: CompiledPlateHtmlArtifact,
  context: DataTransferDecodeContext,
  skipMaxBytes = false,
  rawTransferHtml = context.snapshot.getData(HTML_FORMAT)
): ContentSlice | null => {
  const plainText = context.snapshot.getData('text/plain');
  const isTransferHtml = context.data === rawTransferHtml;

  if (
    typeof document !== 'undefined' &&
    !COMPLEX_TRANSFER_HTML_RE.test(context.data)
  ) {
    const fragmentHtml = unwrapSimpleBodyHtml(context.data);

    if (fragmentHtml !== null) {
      if (!skipMaxBytes && !fitsHtmlByteLimit(context.data)) return null;
      const targetDocument = createBrowserHtmlDocument();
      const template = targetDocument.createElement('template');

      template.innerHTML = fragmentHtml;
      if (
        !withinDomParseLimits(
          [template.content],
          DEFAULT_TEXT_PARSE_LIMITS.maxNodes,
          DEFAULT_TEXT_PARSE_LIMITS.maxDepth
        )
      ) {
        return null;
      }
      const root = getDomDocumentBody(targetDocument);

      if (!root) return null;
      root.replaceChildren(template.content);
      const removals: HtmlWarningDiagnostic[] = [];

      sanitizeHtmlDom(
        root,
        (element, removal) => {
          removals.push(
            unsafeContentDiagnostic(
              removal,
              { source: htmlTreeLocation(root, element) },
              'allow'
            ) as HtmlWarningDiagnostic
          );
        },
        { admitsMathml: false }
      );

      return finishDecodedTransferRoot(
        editor,
        root,
        removals,
        context,
        plainText,
        isTransferHtml
      );
    }
  }

  if (
    typeof document !== 'undefined' &&
    hasBrowserDomParser() &&
    DOCUMENT_WRAPPER_HTML_RE.test(context.data) &&
    !HAS_MATH_TAG_RE.test(context.data)
  ) {
    if (!skipMaxBytes && !fitsHtmlByteLimit(context.data)) return null;
    const htmlForParser = HAS_DOCTYPE_RE.test(context.data)
      ? context.data
      : `<!DOCTYPE html>${context.data}`;
    let parsedDoc: Document | null = null;

    try {
      parsedDoc = parseBrowserHtmlDocument(htmlForParser);
    } catch {
      parsedDoc = null;
    }

    if (parsedDoc) {
      const docEl = getDomDocumentElement(parsedDoc);
      const head = getDomDocumentHead(parsedDoc);
      const root = getDomDocumentBody(parsedDoc);

      if (
        !root ||
        !withinDomParseLimits(
          [head, root],
          DEFAULT_TEXT_PARSE_LIMITS.maxNodes,
          DEFAULT_TEXT_PARSE_LIMITS.maxDepth
        )
      ) {
        return null;
      }

      if (HAS_STYLE_TAG_RE.test(context.data)) {
        inlineHtmlDocumentStyleRules(parsedDoc, DEFAULT_TEXT_PARSE_LIMITS, {
          removeStyleNodes: false,
        });
      }

      const removals: HtmlWarningDiagnostic[] = [];
      const pushRemoval =
        (base: HTMLElement) =>
        (element: Element, removal: HtmlUnsafeRemoval) => {
          removals.push(
            unsafeContentDiagnostic(
              removal,
              { source: htmlTreeLocation(base, element) },
              'allow'
            ) as HtmlWarningDiagnostic
          );
        };

      if (docEl) {
        sanitizeHtmlElementAttributes(docEl, pushRemoval(docEl), false);
      }
      if (head) {
        sanitizeHtmlDom(head, pushRemoval(head), { admitsMathml: false });
      }
      sanitizeHtmlDom(root, pushRemoval(root), { admitsMathml: false });
      for (const attrName of getDomAttributeNames(root)) {
        root.removeAttribute(attrName);
      }

      return finishDecodedTransferRoot(
        editor,
        root,
        removals,
        context,
        plainText,
        isTransferHtml
      );
    }
  }

  const parsed = parseHtmlAst(context.data, 'slice', {
    admitsMathml: artifact.matcherIndex.tags.has('math'),
    skipMaxBytes,
  });

  if (!parsed.ok) return null;

  if (
    plainText &&
    isTransferHtml &&
    getHtmlAstPlainText(parsed.ast) === plainText
  ) {
    return null;
  }
  const targetDocument = createBrowserHtmlDocument();
  const root = materializeHtmlAst(parsed.ast, targetDocument);
  restoreAppleConvertedSpaces(root, context.data);
  prepareNotionClipboardHtml(root, context.snapshot);
  const result = decodeMaterializedHtmlWithEditor(
    editor,
    'slice',
    root,
    parsed.ast.diagnostics,
    { lossPolicy: 'allow' },
    (read) => read(context.state),
    context.snapshot,
    true
  ) as HtmlSliceParseResult;

  if (!result.ok) return null;
  // A payload that loses all of its content still reports what it lost.
  result.diagnostics.forEach((diagnostic) => {
    context.report({
      impact: 'impact' in diagnostic ? diagnostic.impact : 'lossy',
      message: diagnostic.message,
    });
  });

  return result.slice;
};

const getCompiledHtmlArtifact = (context: DataTransferDecodeContext) => {
  const artifact = COMPILED_PLATE_HTML_BY_SCHEMA.get(context.state.schema);

  if (!artifact) {
    throw new Error('Plate HTML format is not compiled for this editor state.');
  }

  return artifact;
};

/**
 * Decode an HTML clipboard payload with the HTML format compiled for
 * `context.state`, for a format that prepares HTML first.
 * Reports what the payload leaves out through `context.report` and returns the
 * decoded slice, which is empty when nothing is insertable. Return an empty
 * slice to claim the paste, or null to let the next format try. HTML that
 * fails to parse returns null without reports. So does HTML that only repeats
 * the plain text, unless `context.data` differs from the snapshot's
 * `text/html`. When `context.mimeType` is `'text/html'` and `context.data`
 * differs from a non-empty snapshot `'text/html'`, the 5 MiB byte limit
 * applies to the raw transfer HTML if the prepared HTML exceeds 5 MiB, while
 * the parser still enforces its node and depth limits on `context.data`.
 */
export const decodeHtmlDataTransfer = (context: DataTransferDecodeContext) => {
  const artifact = getCompiledHtmlArtifact(context);
  const activeEditor = getPlateStateViewEditor(context.state);

  if (!activeEditor) {
    throw new Error('Plate HTML format is not compiled for this editor state.');
  }
  const rawTransferHtml = context.snapshot.getData(HTML_FORMAT);
  const isPrepared =
    context.mimeType === HTML_FORMAT &&
    rawTransferHtml.length > 0 &&
    context.data !== rawTransferHtml;

  if (isPrepared) {
    if (
      !fitsHtmlByteLimit(context.data) &&
      !fitsHtmlByteLimit(rawTransferHtml)
    ) {
      return null;
    }

    return decodeHtmlTransferWithArtifact(
      activeEditor,
      artifact,
      context,
      true,
      rawTransferHtml
    );
  }

  return decodeHtmlTransferWithArtifact(
    activeEditor,
    artifact,
    context,
    false,
    rawTransferHtml
  );
};

type CompiledHtmlPlan = Readonly<{
  matcherIndex: ReturnType<typeof compileMatcherIndex>;
  prepareDocument: readonly CompiledHtmlRule[];
  rules: readonly CompiledHtmlRule[];
  serializerIndex: ReturnType<typeof compileSerializerIndex>;
}>;

type HtmlPlanTrieNode = {
  byBindings?: WeakMap<object, Map<string, CompiledHtmlPlan>>;
  children?: WeakMap<object, HtmlPlanTrieNode>;
};

const COMPILED_HTML_PLAN_TRIE_ROOT: HtmlPlanTrieNode = {};

export const compilePlateHtmlFormat = (
  editor: Editor,
  model: CompiledPlateModel,
  plugins: readonly AnyBasePlugin[]
): DataTransferFormat => {
  const schemaApi = editor.read((state) => state.schema);
  const rootContent =
    getCompiledEditorSchemaFromApi(schemaApi)?.primaryRoot?.content;
  const defaultBlockType =
    rootContent?.prefix?.[0]?.type ??
    (rootContent?.defaultPlan?.kind === 'element'
      ? rootContent.defaultPlan.type
      : null);
  const cacheKey = defaultBlockType ?? '';
  let trieNode = COMPILED_HTML_PLAN_TRIE_ROOT;
  let hasHtmlPlugin = false;

  for (const plugin of plugins) {
    if (plugin.name === HTML_PLUGIN_NAME) hasHtmlPlugin = true;
    const contributions = getPluginDescriptorMetadata(
      getRenderOnlyBasePlugin(plugin) ?? plugin
    ).htmlMappingContributions;

    if (contributions.length === 0) continue;
    let { children } = trieNode;

    if (!children) {
      children = new WeakMap();
      trieNode.children = children;
    }
    let next = children.get(contributions);

    if (!next) {
      next = {};
      children.set(contributions, next);
    }
    trieNode = next;
  }

  let plan = hasHtmlPlugin
    ? trieNode.byBindings?.get(model.bindings)?.get(cacheKey)
    : undefined;

  if (!plan) {
    const canonicalPlugins = plugins.map(
      (plugin) => getRenderOnlyBasePlugin(plugin) ?? plugin
    );
    const pluginsByName = new Map(
      canonicalPlugins.map((plugin) => [plugin.name, plugin] as const)
    );
    const rules = Object.freeze(
      canonicalPlugins
        .flatMap((plugin) =>
          getPluginDescriptorMetadata(plugin).htmlMappingContributions.flatMap(
            ({ factory, targetPlugin }) =>
              compileRule(
                editor,
                model,
                pluginsByName,
                plugin,
                targetPlugin,
                factory,
                defaultBlockType
              ) ?? []
          )
        )
        .sort(compareRules)
    );

    assertStaticConflicts(rules);
    const matcherIndex = compileMatcherIndex(rules);
    const serializerIndex = compileSerializerIndex(model, rules);
    const prepareDocument = Object.freeze(
      rules.filter((rule) => rule.declaration.prepareDocument)
    );
    const preparedOwners = new Set<string>();

    prepareDocument.forEach((rule) => {
      if (preparedOwners.has(rule.owner)) {
        throw new Error(
          `Plate HTML format owner "${rule.owner}" may declare prepareDocument once.`
        );
      }
      preparedOwners.add(rule.owner);
    });

    const htmlPlugin = pluginsByName.get(HTML_PLUGIN_NAME);

    if (!htmlPlugin) throw new Error('Plate HTML plugin is not installed.');
    plan = Object.freeze({
      matcherIndex,
      prepareDocument,
      rules,
      serializerIndex,
    });
    if (hasHtmlPlugin) {
      trieNode.byBindings ??= new WeakMap();
      let byBlockType = trieNode.byBindings.get(model.bindings);

      if (!byBlockType) {
        byBlockType = new Map();
        trieNode.byBindings.set(model.bindings, byBlockType);
      }
      byBlockType.set(cacheKey, plan);
    }
  }

  HTML_FORMAT_CONTEXT_BY_EDITOR.set(
    getPlateRuntimeOwner(editor),
    createPluginFormatOperationContext(editor, model, plugins)
  );
  COMPILED_PLATE_HTML.set(model.revision, plan);
  COMPILED_PLATE_HTML_BY_SCHEMA.set(schemaApi, plan);

  return SHARED_HTML_DATA_TRANSFER_FORMAT;
};

const SHARED_HTML_DATA_TRANSFER_FORMAT: DataTransferFormat = Object.freeze({
  mimeType: HTML_FORMAT,
  key: HTML_HOST_KEY,
  claims: Object.freeze([{ kind: 'schema' as const }]),
  decode: (context: DataTransferDecodeContext) => {
    const artifact = COMPILED_PLATE_HTML_BY_SCHEMA.get(context.state.schema);
    const activeEditor = getPlateStateViewEditor(context.state);

    if (!artifact || !activeEditor) return null;
    const slice = decodeHtmlTransferWithArtifact(
      activeEditor,
      artifact,
      context
    );

    return slice?.content.length ? slice : null;
  },
  encode: (context: DataTransferEncodeContext) => {
    const artifact = COMPILED_PLATE_HTML_BY_SCHEMA.get(context.state.schema);
    const activeEditor = getPlateStateViewEditor(context.state);

    if (!artifact || !activeEditor) return null;
    const losses: HtmlMappingLoss[] = [];
    const removals: HtmlUnsafeOutput[] = [];

    try {
      const data = encodeCompiledHtml(
        activeEditor,
        context.slice,
        artifact.serializerIndex,
        context.state,
        {
          getFormatContext: getEditorHtmlFormatContext(activeEditor),
          onLoss: (loss) => losses.push(loss),
          onUnsafe: (removal) => removals.push(removal),
          operationKey: context.slice,
        }
      );

      // Clipboard HTML is written only when it carries the slice faithfully.
      return losses.length > 0 || removals.length > 0 ? null : data;
    } catch (error) {
      if (error instanceof ReportedHtmlEncodeError) return null;

      throw error;
    }
  },
});

const decodeMaterializedHtmlWithEditor = (
  editor: Editor,
  kind: 'document' | 'slice',
  root: HTMLElement,
  parserDiagnostics: readonly HtmlWarningDiagnostic[],
  options: HtmlEditorParseOptions,
  readState: HtmlStateReader,
  operationKey: object = root,
  // Transfer negotiation isolates each mapping candidate so one failing
  // mapping delegates to a lower candidate; direct parsing reports it by throwing.
  isolateMappingErrors = false
): HtmlDocumentParseResult | HtmlSliceParseResult => {
  const model = getCompiledPlateModel(editor);
  const artifact = COMPILED_PLATE_HTML.get(model.revision);

  if (!artifact) throw new Error('Plate HTML format is not compiled.');
  const getFormatContext = getEditorHtmlFormatContext(editor);
  const lossPolicy = resolveLossPolicy(options.lossPolicy);
  const losses: HtmlMappingLoss[] = [];
  const preparedRemovals: HtmlDiagnostic[] = [];
  const { decoded, schema } = readState((state) => {
    prepareHtmlDocument(
      artifact,
      getFormatContext,
      root,
      state,
      operationKey,
      (loss) => losses.push(loss)
    );
    // Preparation runs after the source pass, so its writes are checked here.
    if (artifact.prepareDocument.length > 0) {
      sanitizeHtmlDom(
        root,
        (element, removal) =>
          preparedRemovals.push(
            unsafeContentDiagnostic(
              removal,
              { source: htmlTreeLocation(root, element) },
              lossPolicy
            )
          ),
        { admitsMathml: artifact.matcherIndex.tags.has('math') }
      );
    }
    const normalized =
      (options.collapseWhitespace ?? true) ? collapseWhiteSpace(root) : root;

    return Object.freeze({
      decoded: decodeCompiledHtml(editor, normalized, artifact, state, {
        getFormatContext,
        onLoss: (loss) => losses.push(loss),
        operationKey,
        reportMappingErrors: isolateMappingErrors,
      }),
      schema: state.schema as InternalEditorSchemaApi,
    });
  });
  const { children, hasExplicitForeignChildren, roots } = decoded;
  const rootEntries = Object.entries(roots);
  const hasRoots = rootEntries.length > 0;
  const mappingDiagnostics = htmlMappingDiagnostics(
    losses,
    'parse',
    lossPolicy
  );
  const sourceDiagnostics = parserDiagnostics.map((diagnostic) =>
    (diagnostic.code === 'html-unsafe-content' &&
      isRejectedRemoval(diagnostic, lossPolicy)) ||
    (diagnostic.code === 'html-unsupported-content' &&
      diagnostic.kind === 'element' &&
      lossPolicy === 'reject')
      ? Object.freeze({ ...diagnostic, severity: 'error' as const })
      : diagnostic
  );
  const parseDiagnostics = Object.freeze([
    ...sourceDiagnostics,
    ...preparedRemovals,
    ...mappingDiagnostics,
  ]);
  const rejectsLoss = parseDiagnostics.some(
    (diagnostic) => diagnostic.severity === 'error'
  );
  if (kind === 'slice') {
    const slice = hasExplicitForeignChildren
      ? hasRoots
        ? ContentSlice.fromJSON({
            content: children,
            openEnd: 0,
            openStart: 0,
            roots,
          })
        : ContentSlice.closed(children)
      : (() => {
          const frozenChildren = freezeOwnedDecodedNodes(children);

          if (!hasRoots) {
            return createDetachedContentSlice(frozenChildren, 0, 0);
          }

          const frozenRoots: Record<string, readonly Descendant[]> = {};

          for (const [rootName, blocks] of rootEntries) {
            frozenRoots[rootName] = freezeOwnedDecodedNodes(blocks);
          }

          return createDetachedContentSlice(frozenChildren, 0, 0, {
            roots: Object.freeze(frozenRoots),
          });
        })();
    const assertContentSliceForSchema: InternalEditorSchemaApi['assertContentSliceForSchema'] =
      schema.assertContentSliceForSchema;

    try {
      assertContentSliceForSchema(slice);
    } catch (error) {
      return schemaFailure(error, parseDiagnostics);
    }
    if (rejectsLoss) return failedHtmlDiagnostics(parseDiagnostics);

    return Object.freeze({
      diagnostics: parseDiagnostics as readonly HtmlWarningDiagnostic[],
      ok: true as const,
      slice,
    });
  }

  let fitted: ReturnType<InternalEditorSchemaApi['fitDocumentWithReport']>;

  try {
    fitted = schema.fitDocumentWithReport(
      Object.freeze({
        children: Object.freeze(children),
        ...(hasRoots ? { roots } : {}),
      }) as unknown as EditorDocumentValue
    );
  } catch (error) {
    return schemaFailure(error, parseDiagnostics);
  }
  const repairDiagnostics = fitted.repairs.map((repair) =>
    repairDiagnostic(repair, lossPolicy)
  );
  const failureIndex = repairDiagnostics.findIndex(
    (diagnostic) => diagnostic.severity === 'error'
  );

  if (failureIndex !== -1) {
    return failedHtmlDiagnostics([...parseDiagnostics, ...repairDiagnostics]);
  }
  if (rejectsLoss) {
    return failedHtmlDiagnostics([...parseDiagnostics, ...repairDiagnostics]);
  }

  return Object.freeze({
    diagnostics: Object.freeze([
      ...parseDiagnostics,
      ...(repairDiagnostics as readonly HtmlWarningDiagnostic[]),
    ]) as readonly HtmlWarningDiagnostic[],
    document: fitted.document,
    ok: true as const,
  });
};

const decodeHtmlAstWithEditor = (
  editor: Editor,
  source: string,
  kind: 'document' | 'slice',
  ownerDocument: Document | undefined,
  options: HtmlEditorParseOptions,
  readState: HtmlStateReader
): HtmlDocumentParseResult | HtmlSliceParseResult => {
  assertOptionsObject('HTML parse', options, true);
  resolveLossPolicy(options.lossPolicy);
  const limits = resolveTextParseLimits('HTML', options.limits);
  const targetDocument = ownerDocument ?? createBrowserHtmlDocument();
  const artifact = COMPILED_PLATE_HTML.get(
    getCompiledPlateModel(editor).revision
  );

  if (!artifact) throw new Error('Plate HTML format is not compiled.');
  const parsed = parseHtmlAst(source, kind, {
    limits,
    admitsMathml: artifact.matcherIndex.tags.has('math'),
  });

  if (!parsed.ok) return parsed;
  const root = materializeHtmlAst(parsed.ast, targetDocument);

  return decodeMaterializedHtmlWithEditor(
    editor,
    kind,
    root,
    parsed.ast.diagnostics,
    options,
    readState
  );
};

export const parseHtmlWithEditor = (
  editor: Editor,
  source: string,
  options: HtmlEditorParseOptions = {},
  ownerDocument?: Document,
  readState: HtmlStateReader = (read) => editor.read(read)
): HtmlDocumentParseResult =>
  decodeHtmlAstWithEditor(
    editor,
    source,
    'document',
    ownerDocument,
    options,
    readState
  ) as HtmlDocumentParseResult;

const parseHtmlSliceWithEditor = (
  editor: Editor,
  source: string,
  options: HtmlEditorParseOptions = {},
  ownerDocument?: Document,
  readState: HtmlStateReader = (read) => editor.read(read)
): HtmlSliceParseResult =>
  decodeHtmlAstWithEditor(
    editor,
    source,
    'slice',
    ownerDocument,
    options,
    readState
  ) as HtmlSliceParseResult;

const htmlDocumentDiagnostics = (
  document: EditorDocumentValue,
  readRoots: ReadonlySet<RootKey>
): readonly HtmlWarningDiagnostic[] => {
  const roots = Object.keys(document.roots ?? {}).filter(
    (root) => !readRoots.has(root)
  );
  const metadata = Object.keys(document.meta ?? {}).filter(
    (key) => key !== 'authored'
  );

  return Object.freeze([
    ...roots.map((root) =>
      Object.freeze({
        code: 'html-unsupported-root' as const,
        impact: 'lossy' as const,
        message: `Semantic HTML omits document root "${root}" because no installed HTML mapping owns its placement.`,
        root,
        severity: 'warning' as const,
      })
    ),
    ...metadata.map((key) =>
      Object.freeze({
        code: 'html-unsupported-metadata' as const,
        impact: 'lossy' as const,
        key,
        message: `Semantic HTML omits document metadata "${key}".`,
        severity: 'warning' as const,
      })
    ),
  ]);
};

export const serializeHtmlDocumentWithState = (
  editor: Editor,
  state: EditorCoreStateView,
  outputDocument: EditorDocumentValue,
  projectionDiagnostics: readonly HtmlWarningDiagnostic[],
  lossPolicy: 'allow' | 'reject'
): HtmlSerializeResult => {
  const model = getCompiledPlateModel(editor);
  const artifact = COMPILED_PLATE_HTML.get(model.revision);

  if (!artifact) throw new Error('Plate HTML format is not compiled.');
  const losses: HtmlMappingLoss[] = [];
  const removals: HtmlDiagnostic[] = [];
  const operationKey = Object.freeze({});
  const readRoots = new Set<RootKey>();
  const slice = ContentSlice.closed(outputDocument.children);
  const data = encodeCompiledHtml(
    editor,
    slice,
    artifact.serializerIndex,
    state,
    {
      document: {
        ...outputDocument,
        children: slice.content as Value,
      },
      getFormatContext: getEditorHtmlFormatContext(editor),
      onLoss: (loss) => losses.push(loss),
      onUnsafe: (removal) =>
        removals.push(
          unsafeContentDiagnostic(removal, { model: removal.model }, lossPolicy)
        ),
      operationKey,
      readRoots,
      reportMappingErrors: false,
    }
  );
  const encodeDiagnostics = [
    ...removals,
    ...htmlMappingDiagnostics(losses, 'serialize', lossPolicy),
  ];
  const warnings = Object.freeze([
    ...projectionDiagnostics,
    ...htmlDocumentDiagnostics(outputDocument, readRoots),
  ]);

  if (encodeDiagnostics.some((diagnostic) => diagnostic.severity === 'error')) {
    return failedHtmlDiagnostics([...warnings, ...encodeDiagnostics]);
  }

  return Object.freeze({
    data,
    diagnostics: Object.freeze([
      ...warnings,
      ...(encodeDiagnostics as readonly HtmlWarningDiagnostic[]),
    ]),
    ok: true as const,
  });
};

const serializeHtmlWithEditor = <V extends Value = Value>(
  editor: Editor,
  options: HtmlEditorSerializeOptions<V> = {}
): HtmlSerializeResult => {
  assertOptionsObject('HTML serialization', options, true);
  const lossPolicy = resolveLossPolicy(options.lossPolicy);
  const projection = resolveFormatProjection(options.projection);

  return withProjectedFormatEditor(
    editor,
    options.document ?? editor.read.value(),
    projection,
    (view, state, outputDocument, projectionDiagnostics) =>
      serializeHtmlDocumentWithState(
        view,
        state,
        outputDocument,
        projectionDiagnostics as readonly HtmlWarningDiagnostic[],
        lossPolicy
      )
  );
};

export const HtmlPlugin = definePlugin(HTML_PLUGIN_NAME, {
  api: ({ editor }): HtmlApi => ({
    parse: (source, options) => parseHtmlWithEditor(editor, source, options),
    parseSlice: (source, options) =>
      parseHtmlSliceWithEditor(editor, source, options),
    serialize: (options) => serializeHtmlWithEditor(editor, options),
  }),
});
