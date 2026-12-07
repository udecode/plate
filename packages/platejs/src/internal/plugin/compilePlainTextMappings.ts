import {
  type ContentSlice,
  type EditorCoreStateView,
  ElementApi,
} from '../../facade';
import type { Editor } from '../../lib/editor';
import type { AnyBasePlugin } from '../../lib/plugin';
import type { PlainTextEncodeContext } from '../../lib/plugin/PlainTextNodeMapping';
import { getPlateNodeMappingContributions } from './collectPlateNodeMappings';
import {
  getCompiledPlateModel,
  getCompiledPlatePlugin,
  getPlateRuntime,
} from './compilePlateModel';
import { getPlateRuntimeOwner } from './plateRuntime';
import {
  createContentFormatDocument,
  createPluginFormatModelView,
  createPluginFormatOperationContext,
} from './pluginFormatOperation';
import {
  serializeStructuralPlainText,
  type StructuralPlainTextInput,
  type StructuralPlainTextResult,
} from './structuralPlainText';

type ErasedPlainTextNodeMapping = Readonly<{
  encode: (context: PlainTextEncodeContext<any, any>) => string | undefined;
  priority?: number;
}>;

type CompiledPlainTextNodeMapping = Readonly<{
  mapping: ErasedPlainTextNodeMapping;
  ownedPropertyKeys: readonly string[];
  owner: string;
  plugin: AnyBasePlugin;
  schema: ReturnType<typeof getPlateNodeMappingContributions>[number]['schema'];
  targetPlugin: string;
  targetType: string | null;
}>;

type CompiledPlainTextPropertyGroup = Readonly<{
  entries: readonly CompiledPlainTextNodeMapping[];
  ownedPropertyKeys: readonly string[];
  priority: number;
  targetPlugin: string;
}>;

const FIELDS = new Set(['encode', 'priority']);
type CompiledPlainTextMappings = Readonly<{
  elementFormats: readonly CompiledPlainTextNodeMapping[];
  getContext: ReturnType<typeof createPluginFormatOperationContext>;
  propertyFormatGroups: readonly CompiledPlainTextPropertyGroup[];
}>;

const CACHE = new WeakMap<object, CompiledPlainTextMappings>();

const validateMapping = (
  owner: string,
  declaration: Readonly<Record<string, unknown>>
): ErasedPlainTextNodeMapping => {
  for (const field of Object.keys(declaration)) {
    if (!FIELDS.has(field)) {
      throw new Error(
        `Plain-text node mapping "${owner}" has unknown field "${field}".`
      );
    }
  }
  if (typeof declaration.encode !== 'function') {
    throw new Error(`Plain-text node mapping "${owner}" must define encode.`);
  }
  if (
    declaration.priority !== undefined &&
    !Number.isFinite(declaration.priority)
  ) {
    throw new Error(
      `Plain-text node mapping "${owner}" priority must be finite.`
    );
  }

  return declaration as ErasedPlainTextNodeMapping;
};

const comparePlainTextMappings = (
  left: CompiledPlainTextNodeMapping,
  right: CompiledPlainTextNodeMapping
) =>
  (right.mapping.priority ?? 0) - (left.mapping.priority ?? 0) ||
  left.owner.localeCompare(right.owner);

const compile = (editor: Editor) => {
  const owner = getPlateRuntimeOwner(editor);
  const model = getCompiledPlateModel(owner);
  const cached = CACHE.get(model.revision);

  if (cached) return cached;
  const elementFormats: CompiledPlainTextNodeMapping[] = [];
  const propertyByTarget = new Map<string, CompiledPlainTextNodeMapping[]>();

  for (const contribution of getPlateNodeMappingContributions(
    owner,
    'plainText'
  )) {
    const plugin = getCompiledPlatePlugin(owner, contribution.owner);

    if (!plugin) {
      throw new Error(
        `Plain-text node mapping owner "${contribution.owner}" is not installed.`
      );
    }
    if (contribution.targetKind === 'mark') {
      throw new Error(
        `Plain-text node mapping "${contribution.owner}" cannot target mark plugin "${contribution.targetPlugin}".`
      );
    }
    if (
      contribution.targetType === null &&
      contribution.ownedPropertyKeys.length === 0
    ) {
      throw new Error(
        `Plain-text node mapping target "${contribution.targetPlugin}" must own an element type or element property.`
      );
    }

    const entry = Object.freeze({
      mapping: validateMapping(contribution.owner, contribution.declaration),
      ownedPropertyKeys: contribution.ownedPropertyKeys,
      owner: contribution.owner,
      plugin,
      schema: contribution.schema,
      targetPlugin: contribution.targetPlugin,
      targetType: contribution.targetType,
    });

    if (entry.targetType !== null) {
      elementFormats.push(entry);
    } else {
      const group = propertyByTarget.get(entry.targetPlugin) ?? [];

      group.push(entry);
      propertyByTarget.set(entry.targetPlugin, group);
    }
  }

  elementFormats.sort(comparePlainTextMappings);

  const propertyFormatGroups = Object.freeze(
    [...propertyByTarget.entries()]
      .map(([targetPlugin, entries]) => {
        entries.sort(comparePlainTextMappings);

        return Object.freeze({
          entries: Object.freeze(entries),
          ownedPropertyKeys: entries[0].ownedPropertyKeys,
          priority: entries[0].mapping.priority ?? 0,
          targetPlugin,
        });
      })
      .sort(
        (left, right) =>
          right.priority - left.priority ||
          left.targetPlugin.localeCompare(right.targetPlugin)
      )
  );

  const compiled = Object.freeze({
    elementFormats: Object.freeze(elementFormats),
    getContext: createPluginFormatOperationContext(
      owner,
      model,
      getPlateRuntime(owner).pluginList
    ),
    propertyFormatGroups,
  });

  CACHE.set(model.revision, compiled);

  return compiled;
};

export const serializePlatePlainText = (
  editor: Editor,
  input: StructuralPlainTextInput | ContentSlice,
  state: EditorCoreStateView
): StructuralPlainTextResult => {
  const { elementFormats, getContext, propertyFormatGroups } = compile(editor);
  const document = createContentFormatDocument(input);
  const operationKey = Object.freeze({});

  return serializeStructuralPlainText(input, state, (context) => {
    const nodeType = 'type' in context.node ? context.node.type : undefined;
    let result: string | undefined;

    for (const compiled of elementFormats) {
      if (compiled.targetType !== nodeType) continue;
      const encoded = compiled.mapping.encode({
        children: context.children,
        ...getContext(compiled.plugin, state, operationKey),
        ...createPluginFormatModelView(
          document,
          context.node,
          context.path,
          context.root
        ),
        rootText: context.rootText,
      });

      if (encoded !== undefined) {
        result = encoded;
        break;
      }
    }

    if (
      result === undefined &&
      (context.state.schema.isAtom(context.node) ||
        context.state.schema.isVoid(context.node))
    ) {
      return undefined;
    }

    const matchingGroups = propertyFormatGroups.filter((group) =>
      group.ownedPropertyKeys.some((key) => key in context.node)
    );

    if (matchingGroups.length === 0) return result;

    let current = result;

    if (current === undefined) {
      const owned = ElementApi.isElement(context.node)
        ? Object.keys(context.state.schema.getElementContentRoots(context.node))
            .map((rootKey) => context.rootText(rootKey))
            .filter((value) => value.length > 0)
            .join('\n')
        : '';

      current = [context.children, owned]
        .filter((value) => value.length > 0)
        .join('\n');
    }

    let matchedProperty = false;

    for (const group of matchingGroups) {
      for (const compiled of group.entries) {
        const encoded = compiled.mapping.encode({
          children: current,
          ...getContext(compiled.plugin, state, operationKey),
          ...createPluginFormatModelView(
            document,
            context.node,
            context.path,
            context.root
          ),
          rootText: context.rootText,
        });

        if (encoded !== undefined) {
          current = encoded;
          matchedProperty = true;
          break;
        }
      }
    }

    return matchedProperty ? current : result;
  });
};

export const serializePlatePlainTextSlice = (
  editor: Editor,
  slice: ContentSlice,
  state: EditorCoreStateView
) => serializePlatePlainText(editor, slice, state).data;
