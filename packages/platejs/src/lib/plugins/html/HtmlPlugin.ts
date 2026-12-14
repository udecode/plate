import { parseHtmlToRoot } from '#html-parser';

import type {
  DataTransferFormat,
  DataTransferDecodeContext,
  DataTransferEncodeContext,
} from '../../../dom/plite-dom.internal';
import {
  ContentSlice,
  createDetachedContentSlice,
  deriveDocumentValue,
  getCompiledEditorSchemaFromApi,
  type EditorCoreStateView,
  type EditorDocumentValue,
  type EditorStateSchemaApi,
  type InternalEditorSchemaApi,
  type RootKey,
  type Value,
} from '../../../facade';
import {
  getCompiledPlateModel,
  getPlateModelPublication,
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
import {
  getRenderOnlyBasePlugin,
  isStaticResolvedPlugin,
} from '../../../internal/plugin/pluginResolutionCache.internal';
import { getPlateStateViewEditor } from '../../../internal/plugin/stateViewEditor.internal';
import {
  getPluginDescriptorMetadata,
  markLazyApiSafePlugin,
} from '../../../internal/utils/mergePlugins';
import type { Editor } from '../../editor';
import { withProjectedFormatEditor } from '../../editor/withPlite';
import type { AnyBasePlugin } from '../../plugin';
import { definePlugin } from '../../plugin';
import { markClipboardHtmlDocument } from './browserClipboardStyle.internal';
import { decodeCompiledHtml, prepareHtmlDocument } from './htmlDecode.internal';
import {
  domCreateElement,
  domDocumentBody,
  domReplaceChildren,
  getDomPlainText,
  restoreAppleConvertedSpaces,
  withinDomParseLimits,
} from './htmlDom';
import {
  createBrowserHtmlDocument,
  fitsHtmlByteLimit,
} from './htmlLimits.internal';
import type { ParseHtmlToRoot } from './htmlParserBackend.types.internal';
import {
  COMPILED_PLATE_HTML,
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
import { sanitizeHtmlDom } from './htmlSafety';
import {
  ReportedHtmlEncodeError,
  encodeCompiledHtml,
} from './htmlSerialize.internal';
import { inlineHtmlDocumentStyleRules } from './htmlStyleInlineCore.internal';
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
import { collapseWhiteSpace } from './htmlWhitespace.internal';
import { prepareNotionClipboardHtml } from './notionClipboard.internal';

export type { HtmlApi } from './htmlTypes';

const HTML_FORMAT_CONTEXT_BY_EDITOR = new WeakMap<
  object,
  ReturnType<typeof createPluginFormatOperationContext>
>();

const getEditorHtmlFormatContext = (editor: Editor) => {
  const owner = getPlateRuntimeOwner(editor);
  const cached = HTML_FORMAT_CONTEXT_BY_EDITOR.get(owner);

  if (cached) return cached;

  const publication = getPlateModelPublication(editor);
  const model = publication?.model ?? getCompiledPlateModel(editor);
  const pending = PENDING_PLATE_HTML.get(model.revision);
  const plugins = pending?.plugins ?? publication?.pluginList;

  if (!plugins) {
    throw new Error('Plate HTML format is not compiled for this editor.');
  }

  const getFormatContext = createPluginFormatOperationContext(
    pending?.editor ?? owner,
    model,
    plugins
  );

  HTML_FORMAT_CONTEXT_BY_EDITOR.set(owner, getFormatContext);

  return getFormatContext;
};

const HAS_STYLE_TAG_RE = /<style\b/i;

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
  markClipboardHtmlDocument(root.ownerDocument);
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

  if (typeof document !== 'undefined') {
    if (!skipMaxBytes && !fitsHtmlByteLimit(context.data)) return null;
    const targetDocument = createBrowserHtmlDocument();
    const template = domCreateElement(
      targetDocument,
      'template'
    ) as HTMLTemplateElement;

    template.innerHTML = context.data;
    if (
      !withinDomParseLimits(
        [template.content],
        DEFAULT_TEXT_PARSE_LIMITS.maxNodes,
        DEFAULT_TEXT_PARSE_LIMITS.maxDepth
      )
    ) {
      return null;
    }
    const root = domDocumentBody(targetDocument);

    if (!root) return null;
    domReplaceChildren(root, template.content);

    if (HAS_STYLE_TAG_RE.test(context.data)) {
      inlineHtmlDocumentStyleRules(root, DEFAULT_TEXT_PARSE_LIMITS, {
        removeStyleNodes: false,
      });
    }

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
      { admitsMathml: artifact.matcherIndex.tags.has('math') }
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

  const parsed = parseHtmlToRoot(
    context.data,
    'slice',
    createBrowserHtmlDocument,
    {
      admitsMathml: artifact.matcherIndex.tags.has('math'),
      skipMaxBytes,
      ...(plainText && isTransferHtml
        ? { skipWhenPlainTextEquals: plainText }
        : {}),
    }
  );

  if (!parsed.ok || parsed.skippedPlainTextMatch) return null;

  return finishDecodedTransferRoot(
    editor,
    parsed.root,
    parsed.diagnostics,
    context,
    '',
    false
  );
};

const getCompiledHtmlArtifact = (context: DataTransferDecodeContext) => {
  const activeEditor = getPlateStateViewEditor(context.state);
  const artifact = activeEditor
    ? ensureCompiledPlateHtml(activeEditor, context.state.schema)
    : null;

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

export type CompiledHtmlPlan = Readonly<{
  matcherIndex: ReturnType<typeof compileMatcherIndex>;
  prepareDocument: readonly CompiledHtmlRule[];
  rules: readonly CompiledHtmlRule[];
  serializerIndex: ReturnType<typeof compileSerializerIndex>;
}>;

type HtmlPlanTrieNode = {
  byBlockType?: Map<string, CompiledHtmlPlan>;
  children?: WeakMap<object, HtmlPlanTrieNode>;
};

type HtmlBlueprintPlanCache = WeakMap<object, HtmlPlanTrieNode>;

type PendingPlateHtml = Readonly<{
  blueprintPlans?: HtmlBlueprintPlanCache;
  editor: Editor;
  plugins: readonly AnyBasePlugin[];
}>;

const PENDING_PLATE_HTML = new WeakMap<object, PendingPlateHtml>();

const resolveDefaultHtmlBlockType = (
  editor: Editor,
  schemaApi?: EditorStateSchemaApi,
  readState?: HtmlStateReader
): string | null => {
  const resolvedSchemaApi =
    schemaApi ??
    (readState
      ? readState((state) => state.schema)
      : editor.read((state) => state.schema));
  const rootContent =
    getCompiledEditorSchemaFromApi(resolvedSchemaApi)?.primaryRoot?.content;

  return (
    rootContent?.prefix?.[0]?.type ??
    (rootContent?.defaultPlan?.kind === 'element'
      ? rootContent.defaultPlan.type
      : null)
  );
};

const DETACHED_HTML_MODEL_REVISION = Object.freeze({});

const createLazyCompiledHtmlPlan = (
  model: CompiledPlateModel,
  rules: readonly CompiledHtmlRule[],
  prepareDocument: readonly CompiledHtmlRule[]
): CompiledHtmlPlan => {
  const detachedModel = Object.freeze({
    ...model,
    revision: DETACHED_HTML_MODEL_REVISION,
  });
  let cachedMatcherIndex: ReturnType<typeof compileMatcherIndex> | undefined;
  let cachedSerializerIndex:
    | ReturnType<typeof compileSerializerIndex>
    | undefined;

  return Object.freeze({
    get matcherIndex() {
      return (cachedMatcherIndex ??= compileMatcherIndex(rules));
    },
    prepareDocument,
    rules,
    get serializerIndex() {
      return (cachedSerializerIndex ??= compileSerializerIndex(
        detachedModel,
        rules
      ));
    },
  });
};

const buildCompiledHtmlPlan = (
  editor: Editor,
  model: CompiledPlateModel,
  plugins: readonly AnyBasePlugin[],
  defaultBlockType: string | null,
  allHtmlOwnersStatic: boolean
): Readonly<{ plan: CompiledHtmlPlan; planIsEditorBound: boolean }> => {
  const canonicalPlugins = plugins.map(
    (plugin) => getRenderOnlyBasePlugin(plugin) ?? plugin
  );
  const pluginsByName = new Map(
    canonicalPlugins.map((plugin) => [plugin.name, plugin] as const)
  );
  let planIsEditorBound = !allHtmlOwnersStatic;
  const markEditorBound = () => {
    planIsEditorBound = true;
  };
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
              defaultBlockType,
              markEditorBound
            ) ?? []
        )
      )
      .sort(compareRules)
  );

  assertStaticConflicts(rules);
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

  return {
    plan: createLazyCompiledHtmlPlan(model, rules, prepareDocument),
    planIsEditorBound,
  };
};

const resolveHtmlPlanTrieNode = (
  blueprintPlans: HtmlBlueprintPlanCache | undefined,
  bindings: object,
  plugins: readonly AnyBasePlugin[],
  create: boolean
): Readonly<{ allStatic: boolean; node: HtmlPlanTrieNode | undefined }> => {
  let current = blueprintPlans?.get(bindings);

  if (!current && blueprintPlans && create) {
    blueprintPlans.set(bindings, (current = {}));
  }
  let node: HtmlPlanTrieNode | undefined = current;

  for (const plugin of plugins) {
    const canonical = getRenderOnlyBasePlugin(plugin) ?? plugin;
    const { htmlMappingContributions } = getPluginDescriptorMetadata(canonical);

    if (htmlMappingContributions.length === 0) continue;
    if (!isStaticResolvedPlugin(canonical)) {
      return { allStatic: false, node: undefined };
    }
    if (!node) continue;
    const children =
      node.children ?? (create ? (node.children = new WeakMap()) : undefined);

    if (!children) {
      node = undefined;
      continue;
    }
    let next = children.get(htmlMappingContributions);

    if (!next) {
      if (!create) {
        node = undefined;
        continue;
      }
      children.set(htmlMappingContributions, (next = {}));
    }
    node = next;
  }

  return { allStatic: true, node };
};

const SHAREABLE_HTML_PLANS = new WeakSet<CompiledHtmlPlan>();

const resolveCompiledHtmlPlan = (
  editor: Editor,
  model: CompiledPlateModel,
  plugins: readonly AnyBasePlugin[],
  defaultBlockType: string | null,
  blueprintPlans?: HtmlBlueprintPlanCache
): CompiledHtmlPlan => {
  const cacheKey = defaultBlockType ?? '';
  const lookup = resolveHtmlPlanTrieNode(
    blueprintPlans,
    model.bindings,
    plugins,
    false
  );
  const cached = lookup.allStatic
    ? lookup.node?.byBlockType?.get(cacheKey)
    : undefined;

  if (cached) return cached;

  const built = buildCompiledHtmlPlan(
    editor,
    model,
    plugins,
    defaultBlockType,
    lookup.allStatic
  );

  if (!built.planIsEditorBound) {
    SHAREABLE_HTML_PLANS.add(built.plan);
    const { node } = resolveHtmlPlanTrieNode(
      blueprintPlans,
      model.bindings,
      plugins,
      true
    );

    if (node) (node.byBlockType ??= new Map()).set(cacheKey, built.plan);
  }

  return built.plan;
};

const ensureCompiledPlateHtml = (
  editor: Editor,
  schemaApi?: EditorStateSchemaApi,
  readState?: HtmlStateReader
): CompiledHtmlPlan | null => {
  const model =
    getPlateModelPublication(editor)?.model ?? getCompiledPlateModel(editor);
  const existing = COMPILED_PLATE_HTML.get(model.revision);

  if (existing) return existing;

  const pending = PENDING_PLATE_HTML.get(model.revision);

  if (!pending) return null;

  const plan = resolveCompiledHtmlPlan(
    pending.editor,
    model,
    pending.plugins,
    resolveDefaultHtmlBlockType(editor, schemaApi, readState),
    pending.blueprintPlans
  );

  COMPILED_PLATE_HTML.set(model.revision, plan);

  return plan;
};

export const compilePlateHtmlFormat = (
  editor: Editor,
  model: CompiledPlateModel,
  plugins: readonly AnyBasePlugin[],
  blueprintPlans?: HtmlBlueprintPlanCache
): void => {
  if (!plugins.some((plugin) => plugin.name === HTML_PLUGIN_NAME)) {
    throw new Error('Plate HTML plugin is not installed.');
  }

  const owner = getPlateRuntimeOwner(editor);

  HTML_FORMAT_CONTEXT_BY_EDITOR.delete(owner);
  PENDING_PLATE_HTML.set(
    model.revision,
    Object.freeze({ blueprintPlans, editor: owner, plugins })
  );
};

export const bindValidatedPlateHtmlFormat = (
  revision: object,
  plan: CompiledHtmlPlan
): void => {
  COMPILED_PLATE_HTML.set(revision, plan);
};

export const validateCompiledPlateHtmlFormat = (
  editor: Editor,
  schemaApi?: EditorStateSchemaApi
): CompiledHtmlPlan | undefined => {
  const plan = ensureCompiledPlateHtml(editor, schemaApi);

  return plan && SHAREABLE_HTML_PLANS.has(plan) ? plan : undefined;
};

export const SHARED_HTML_DATA_TRANSFER_FORMAT: DataTransferFormat =
  Object.freeze({
    mimeType: HTML_FORMAT,
    key: HTML_HOST_KEY,
    claims: Object.freeze([{ kind: 'schema' as const }]),
    decode: (context: DataTransferDecodeContext) => {
      const activeEditor = getPlateStateViewEditor(context.state);
      const artifact = activeEditor
        ? ensureCompiledPlateHtml(activeEditor, context.state.schema)
        : null;

      if (!artifact || !activeEditor) return null;
      const slice = decodeHtmlTransferWithArtifact(
        activeEditor,
        artifact,
        context
      );

      return slice?.content.length ? slice : null;
    },
    encode: (context: DataTransferEncodeContext) => {
      const activeEditor = getPlateStateViewEditor(context.state);
      const artifact = activeEditor
        ? ensureCompiledPlateHtml(activeEditor, context.state.schema)
        : null;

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
  const artifact = ensureCompiledPlateHtml(editor, undefined, readState);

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
      : createDetachedContentSlice(children, 0, 0, {
          freezeOwned: true,
          ...(hasRoots ? { roots } : {}),
        });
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
  readState: HtmlStateReader,
  parseRoot: ParseHtmlToRoot = parseHtmlToRoot
): HtmlDocumentParseResult | HtmlSliceParseResult => {
  assertOptionsObject('HTML parse', options, true);
  resolveLossPolicy(options.lossPolicy);
  const limits = resolveTextParseLimits('HTML', options.limits);
  const artifact = ensureCompiledPlateHtml(editor, undefined, readState);

  if (!artifact) throw new Error('Plate HTML format is not compiled.');
  const getTargetDocument = () => ownerDocument ?? createBrowserHtmlDocument();
  const parsed = parseRoot(source, kind, getTargetDocument, {
    admitsMathml: artifact.matcherIndex.tags.has('math'),
    limits,
  });

  if (!parsed.ok || parsed.skippedPlainTextMatch) {
    if (!parsed.ok) return parsed;
    throw new Error('Unexpected plain-text skip during HTML parse.');
  }

  return decodeMaterializedHtmlWithEditor(
    editor,
    kind,
    parsed.root,
    parsed.diagnostics,
    options,
    readState
  );
};

export const parseHtmlWithEditor = (
  editor: Editor,
  source: string,
  options: HtmlEditorParseOptions = {},
  ownerDocument?: Document,
  readState: HtmlStateReader = (read) => editor.read(read),
  parseRoot: ParseHtmlToRoot = parseHtmlToRoot
): HtmlDocumentParseResult =>
  decodeHtmlAstWithEditor(
    editor,
    source,
    'document',
    ownerDocument,
    options,
    readState,
    parseRoot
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
  const artifact = ensureCompiledPlateHtml(editor, state.schema);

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
      document: deriveDocumentValue(outputDocument, {
        children: slice.content as Value,
      }),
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

export const HtmlPlugin = markLazyApiSafePlugin(
  definePlugin(HTML_PLUGIN_NAME, {
    api: ({ editor }): HtmlApi => ({
      parse: (source, options) => parseHtmlWithEditor(editor, source, options),
      parseSlice: (source, options) =>
        parseHtmlSliceWithEditor(editor, source, options),
      serialize: (options) => serializeHtmlWithEditor(editor, options),
    }),
  })
);
