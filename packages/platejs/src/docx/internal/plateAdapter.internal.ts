import {
  cloneValue,
  compilePlugins,
  compileSchema,
  createEditorState,
  type Descendant,
  type DocumentValue,
  type Editor,
  EditorSchemaValidationError,
  getNodeAt,
  getPluginStore,
  isElementNode,
  MAIN_ROOT_KEY,
  type Path,
  type Plugin,
  type ReadState,
  type RootKey,
  sameValue,
  schemaFacet,
} from '../../core';
import { collectSchemaContributions } from '../../core/validate';
import {
  assertDetachedPlugins,
  assertErrorFirstDiagnostics,
  isLiveEditor,
  partitionErrorFirstDiagnostics,
  repairLocation,
  resolveFormatProjection,
  resolveLossPolicy,
  resolvePositiveIntegerLimits,
} from '../../interchange/conversion-laws';
import type {
  PluginFormatContext,
  PluginFormatModelView,
  PluginFormatRegistry,
  PluginReference,
} from './docxMappingTypes.internal';
import {
  type AuthoredDocumentReview,
  type AuthoredDocumentReviewMark,
  type AuthoredMark,
  DocumentChange,
  type DocxAuthoredProjectionDiagnostic,
  getEditorAuthoredDocumentCapability,
  type NativeAuthoredDocumentCapability,
  readAuthoredView,
  stripMovedStandingDocument,
} from './plateAuthoredAdapter.internal';
import {
  type CompiledEditorSchema,
  getCompiledEditorSchema,
} from './plateCompiledSchema.internal';
import {
  type AdaptedPlugin,
  type CompiledPlateModel,
  getCompiledPlateModel,
  getPlateNodeMappingContributions,
  getPlateRuntime,
} from './plateRuntimeAdapter.internal';
import {
  createDetachedEditorSchema,
  type EditorStateSchemaApi,
  type InternalEditorSchemaApi,
} from './plateSchemaAdapter.internal';
import {
  createDocxView,
  deriveDocumentValue,
  type EditorApplicationSchema,
  type EditorDocumentRecords,
  type EditorDocumentValue,
  type EditorSchemaRepairCode,
  getEditorRuntimeOwner,
  getPlateDecorationSources,
  getReaderRange,
  isDocumentView,
  isRecord,
  projectEditorView,
  readAttachedDocumentRecords,
  readNamedRootChildren,
  type Value,
} from './plateViewAdapter.internal';

export {
  assertDetachedPlugins,
  assertErrorFirstDiagnostics,
  cloneValue as cloneEditorJsonValue,
  createDetachedEditorSchema,
  createDocxView,
  sameValue as dequal,
  deriveDocumentValue,
  DocumentChange,
  EditorSchemaValidationError,
  getCompiledEditorSchema,
  getCompiledPlateModel,
  getEditorAuthoredDocumentCapability,
  getEditorRuntimeOwner,
  getPlateDecorationSources,
  getPlateNodeMappingContributions,
  getPlateRuntime,
  getReaderRange,
  isDocumentView,
  isLiveEditor,
  MAIN_ROOT_KEY,
  partitionErrorFirstDiagnostics,
  projectEditorView,
  readAttachedDocumentRecords,
  readAuthoredView,
  readNamedRootChildren,
  repairLocation,
  resolveLossPolicy,
  resolvePositiveIntegerLimits,
  stripMovedStandingDocument,
};

export type {
  AdaptedPlugin,
  AuthoredDocumentReview,
  AuthoredDocumentReviewMark,
  AuthoredMark,
  CompiledEditorSchema,
  CompiledPlateModel,
  DocxAuthoredProjectionDiagnostic,
  EditorApplicationSchema,
  EditorDocumentRecords,
  EditorDocumentValue,
  EditorSchemaRepairCode,
  EditorStateSchemaApi,
  InternalEditorSchemaApi,
  NativeAuthoredDocumentCapability,
  Value,
};

const EMPTY_DOC: EditorDocumentValue = Object.freeze({
  children: Object.freeze([
    Object.freeze({
      children: Object.freeze([Object.freeze({ text: '' })]),
      type: 'paragraph',
    }),
  ]),
});

export const createPluginFormatModelView = (
  document: DocumentValue,
  node: Descendant,
  path: Path,
  root: RootKey
): PluginFormatModelView => {
  const rootNodes = readNamedRootChildren(document, root) ?? [];
  const parentPath = path.slice(0, -1);
  const parentNode = path.length > 1 ? getNodeAt(rootNodes, parentPath) : null;
  const index = path.at(-1) ?? 0;
  const previousSibling =
    index > 0 ? getNodeAt(rootNodes, [...parentPath, index - 1]) : null;

  return Object.freeze({
    document,
    node,
    parent: isElementNode(parentNode) ? parentNode : null,
    path,
    previousSibling,
    root,
  });
};

export const createPluginFormatOperationContext = (
  editor: Editor,
  model: CompiledPlateModel,
  plugins: readonly AdaptedPlugin[]
) => {
  const pluginsByName = new Map(plugins.map((p) => [p.name, p]));
  const refName = (ref: PluginReference | string) =>
    typeof ref === 'string' ? ref : (ref.key ?? ref.name);
  const registry: PluginFormatRegistry = Object.freeze({
    has: (ref) => {
      const name = refName(ref);
      return (
        name !== undefined &&
        (pluginsByName.has(name) || Boolean(model.byName[name]))
      );
    },
    type: (ref) => {
      const name = refName(ref);
      return name ? (model.byName[name]?.elementType ?? undefined) : undefined;
    },
  });
  const schema = createDetachedEditorSchema(getCompiledEditorSchema(editor));

  return (
    plugin: AdaptedPlugin | string,
    _state: unknown,
    _operationKey: object
  ): PluginFormatContext => {
    const pluginName = typeof plugin === 'string' ? plugin : plugin.name;
    const candidate = pluginsByName.get(pluginName);
    if (!candidate) {
      throw new Error(`Plate format owner "${pluginName}" is not installed.`);
    }

    let liveState: Record<string, unknown> = { ...candidate.initialState };
    try {
      const current = getPluginStore(editor, candidate.key).get();
      if (isRecord(current)) liveState = { ...liveState, ...current };
    } catch {
      // detached or stateless plugin
    }

    return Object.freeze({
      name: candidate.name,
      pluginState: Object.freeze(liveState),
      registry,
      schema,
    });
  };
};

export const projectPlateFormatDocument = (
  editor: Editor,
  document: EditorDocumentValue,
  projection: 'accepted' | 'proposed' | undefined,
  _skipInitialAssert = false
) => {
  const resolved = resolveFormatProjection(projection);
  const authored = getEditorAuthoredDocumentCapability(editor);
  if (resolved && authored) {
    return authored.projectDecided(
      document,
      resolved,
      getCompiledEditorSchema(editor)
    );
  }
  return Object.freeze({
    diagnostics: Object.freeze(
      [] as readonly DocxAuthoredProjectionDiagnostic[]
    ),
    document,
    ok: true,
    pending: 0,
  });
};

export type FormatReadState = Readonly<{
  schema: InternalEditorSchemaApi;
  value: () => EditorDocumentValue;
}>;

export const withPlateFormatCompilation = <T>(
  options: Readonly<{
    plugins: readonly Plugin[];
    schema?: EditorApplicationSchema;
  }>,
  run: (
    context: Readonly<{
      assertDocument: (document: EditorDocumentValue) => Readonly<{
        document: EditorDocumentValue;
        schema: EditorStateSchemaApi;
      }>;
      authored: NativeAuthoredDocumentCapability | undefined;
      editor: Editor;
      readDocument: <R>(
        document: EditorDocumentValue,
        projection: 'accepted' | 'proposed' | undefined,
        read: (
          state: FormatReadState,
          document: EditorDocumentValue,
          diagnostics: readonly DocxAuthoredProjectionDiagnostic[]
        ) => R
      ) => R;
      readState: <R>(read: (state: FormatReadState) => R) => R;
      schema: CompiledEditorSchema;
    }>
  ) => T
): T => {
  const compiledPlugins = compilePlugins(options.plugins);
  const schemaInputs = collectSchemaContributions(
    compiledPlugins.getFacet(schemaFacet),
    options.schema,
    compiledPlugins.pluginKeys,
    compiledPlugins.pluginOptions
  );
  const readState: ReadState = {
    destroyed: false,
    doc: EMPTY_DOC,
    docVersion: 0,
    getNodeKey: () => '',
    isProjected: false,
    plugins: compiledPlugins,
    readOnly: true,
    schema: compileSchema(schemaInputs.defs, schemaInputs.schemaConfig),
    selection: null,
    selectionVersion: 0,
    storedMarks: null,
    version: 0,
  };
  const editor = Object.freeze({
    api: Object.freeze({}),
    destroy: () => undefined,
    getPort: () => undefined,
    plugin: (pluginOrKey: string | Plugin) => {
      const key =
        typeof pluginOrKey === 'string'
          ? pluginOrKey
          : !Array.isArray(pluginOrKey) && 'key' in pluginOrKey
            ? (pluginOrKey.key ?? '')
            : '';
      return compiledPlugins.pluginKeys.has(key)
        ? compiledPlugins.pluginOptions.get(key)
        : undefined;
    },
    state: createEditorState(readState),
    '~state': readState,
  }) as unknown as Editor;

  const compiled = getCompiledEditorSchema(editor);
  const schema = createDetachedEditorSchema(compiled);
  return run(
    Object.freeze({
      assertDocument: (document) => {
        schema.assertDocument(document);
        const owned = cloneValue(document);
        return Object.freeze({
          document: owned,
          schema: createDetachedEditorSchema(compiled, owned),
        });
      },
      authored: getEditorAuthoredDocumentCapability(editor),
      editor,
      readDocument: (document, projection, read) => {
        const projected = projectPlateFormatDocument(
          editor,
          document,
          projection
        );
        return read(
          { schema, value: () => projected.document },
          projected.document,
          projected.diagnostics
        );
      },
      readState: (read) => read({ schema, value: () => EMPTY_DOC }),
      schema: compiled,
    })
  );
};
