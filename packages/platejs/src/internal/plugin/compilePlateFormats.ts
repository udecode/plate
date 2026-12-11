import type {
  DataTransferFormat,
  DataTransferDecodeContext,
  DataTransferSchemaClaim,
  DataTransferEncodeContext,
} from '../../dom/plite-dom.internal';
import { dataTransferFormats } from '../../dom/plite-dom.internal';
import { type ContentSlice, schema } from '../../facade';
import type { Editor } from '../../lib/editor';
import type {
  AnyBasePlugin,
  PluginDataTransferDecodeContext,
  PluginDataTransferEncodeContext,
  PluginFormatContext,
} from '../../lib/plugin';
import {
  compilePlateHtmlFormat,
  type HtmlBlueprintPlanCache,
  SHARED_HTML_DATA_TRANSFER_FORMAT,
} from '../../lib/plugins/html/HtmlPlugin';
import { serializePlatePlainTextSlice } from './compilePlainTextMappings';
import {
  type CompiledPlateModel,
  type CompiledModelBinding,
  getPlateModelPublication,
} from './compilePlateModel';
import { getPlateRuntimeOwner } from './plateRuntime';
import { createPluginFormatOperationContext } from './pluginFormatOperation';
import { isStaticResolvedPlugin } from './pluginResolutionCache.internal';
import { getPlateStateViewEditor } from './stateViewEditor.internal';

type FormatDeclaration = Readonly<{
  accept?: (context: PluginDataTransferDecodeContext) => boolean;
  decode?: (context: PluginDataTransferDecodeContext) => ContentSlice | null;
  encode?: (context: PluginDataTransferEncodeContext) => string | null;
  mimeType: string;
  priority?: number;
  scope?: 'document';
}>;

type CompiledFormatDeclaration = Readonly<{
  claims: readonly DataTransferSchemaClaim[];
  formatPriority: number;
  decode?: NonNullable<DataTransferFormat['decode']>;
  encode?: NonNullable<DataTransferFormat['encode']>;
  mimeType: string;
  owner: string;
  accept?: NonNullable<DataTransferFormat['accept']>;
}>;

const declarationKeys = new Set([
  'decode',
  'encode',
  'mimeType',
  'priority',
  'accept',
  'scope',
]);

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

const formatUnknownValue = (value: unknown): string => {
  if (typeof value === 'string') return value;

  try {
    return JSON.stringify(value) ?? typeof value;
  } catch {
    return typeof value;
  }
};

const getClaims = (
  owner: string,
  scope: unknown,
  binding: CompiledModelBinding | undefined
): readonly DataTransferSchemaClaim[] => {
  if (scope === 'document') {
    return Object.freeze([{ kind: 'schema' }]);
  }
  if (scope !== undefined) {
    throw new Error(
      `Plate format owner "${owner}" has unknown scope "${formatUnknownValue(scope)}".`
    );
  }

  const claims: DataTransferSchemaClaim[] = [];

  if (binding?.elementType) {
    claims.push({ kind: 'element', type: binding.elementType });
  }
  claims.push(...(binding?.properties ?? []));

  if (claims.length === 0) {
    throw new Error(
      `Plate format owner "${owner}" must declare an element or property schema binding, or use document scope.`
    );
  }

  return Object.freeze(claims);
};

const compileDeclaration = (
  ownerName: string,
  model: CompiledPlateModel,
  getFormatContext: (
    ownerName: string,
    state: DataTransferDecodeContext['state'],
    operationKey: object
  ) => PluginFormatContext,
  mimeType: string,
  value: unknown
): CompiledFormatDeclaration => {
  if (!mimeType || !mimeType.includes('/')) {
    throw new Error(`Plate format owner "${ownerName}" must use a MIME type.`);
  }
  if (!isRecord(value)) {
    throw new Error(
      `Plate format "${ownerName}/${mimeType}" must be an object.`
    );
  }

  for (const key of Object.keys(value)) {
    if (!declarationKeys.has(key)) {
      throw new Error(
        `Plate format "${ownerName}/${mimeType}" has unknown field "${key}".`
      );
    }
  }

  const declaration = value as FormatDeclaration;
  const { accept, decode, encode } = declaration;

  if (!decode && !encode) {
    throw new Error(
      `Plate format "${ownerName}/${mimeType}" must define decode or encode.`
    );
  }
  for (const key of ['decode', 'encode', 'accept'] as const) {
    if (
      declaration[key] !== undefined &&
      typeof declaration[key] !== 'function'
    ) {
      throw new Error(
        `Plate format "${ownerName}/${mimeType}" field "${key}" must be a function.`
      );
    }
  }
  if (
    declaration.priority !== undefined &&
    !Number.isFinite(declaration.priority)
  ) {
    throw new Error(
      `Plate format "${ownerName}/${mimeType}" priority must be finite.`
    );
  }

  return Object.freeze({
    claims: getClaims(ownerName, declaration.scope, model.byName[ownerName]),
    formatPriority: declaration.priority ?? 0,
    ...(decode
      ? {
          decode: (context: DataTransferDecodeContext) =>
            decode({
              ...context,
              ...getFormatContext(ownerName, context.state, context.snapshot),
            }),
        }
      : {}),
    ...(encode
      ? {
          encode: (context: DataTransferEncodeContext) =>
            encode({
              ...context,
              ...getFormatContext(ownerName, context.state, context.slice),
            }),
        }
      : {}),
    mimeType,
    owner: ownerName,
    ...(accept
      ? {
          accept: (context: DataTransferDecodeContext) =>
            accept({
              ...context,
              ...getFormatContext(ownerName, context.state, context.snapshot),
            }),
        }
      : {}),
  });
};

const compareDeclarations = (
  left: CompiledFormatDeclaration,
  right: CompiledFormatDeclaration
) =>
  right.formatPriority - left.formatPriority ||
  left.owner.localeCompare(right.owner) ||
  left.mimeType.localeCompare(right.mimeType);

const claimKey = (claim: DataTransferSchemaClaim) => {
  if ('kind' in claim && claim.kind === 'schema') {
    return '*';
  }
  if ('kind' in claim && claim.kind === 'element') {
    return `element:${claim.type}`;
  }

  return `property:${claim.placement}:${schema.handle.property(claim).id}`;
};

const claimsOverlap = (
  left: readonly DataTransferSchemaClaim[],
  right: readonly DataTransferSchemaClaim[]
) => {
  const leftKeys = new Set(left.map(claimKey));
  const rightKeys = new Set(right.map(claimKey));

  return (
    leftKeys.has('*') ||
    rightKeys.has('*') ||
    [...leftKeys].some((key) => rightKeys.has(key))
  );
};

const assertPriorityClaims = (
  declarations: readonly CompiledFormatDeclaration[],
  direction: 'decode' | 'encode'
) => {
  for (let index = 0; index < declarations.length; index++) {
    const left = declarations[index];

    for (const right of declarations.slice(index + 1)) {
      if (
        left.formatPriority === right.formatPriority &&
        claimsOverlap(left.claims, right.claims)
      ) {
        throw new Error(
          `Plate formats "${left.owner}/${left.mimeType}" and "${right.owner}/${right.mimeType}" have equal priority and competing ${direction} claims.`
        );
      }
    }
  }
};

const SHARED_PLAIN_TEXT_FORMAT_PLUGIN = dataTransferFormats(
  'core:structural-plain-text-format',
  [
    Object.freeze({
      mimeType: 'text/plain',
      key: 'core:structural-plain-text',
      encode: (context: DataTransferEncodeContext) => {
        const owner = getPlateStateViewEditor(context.state);

        if (!owner) return null;

        return serializePlatePlainTextSlice(
          owner,
          context.slice,
          context.state
        );
      },
    }) satisfies DataTransferFormat,
  ]
);

let sharedHtmlFormatPlugin:
  | ReturnType<typeof dataTransferFormats<'core:html-format'>>
  | undefined;
let sharedDefaultFormatPlugins:
  | readonly [
      typeof SHARED_PLAIN_TEXT_FORMAT_PLUGIN,
      ReturnType<typeof dataTransferFormats<'core:html-format'>>,
    ]
  | undefined;

const getSharedHtmlFormatPlugin = () =>
  (sharedHtmlFormatPlugin ??= dataTransferFormats('core:html-format', [
    SHARED_HTML_DATA_TRANSFER_FORMAT,
  ]));

const getSharedDefaultFormatPlugins = () =>
  (sharedDefaultFormatPlugins ??= Object.freeze([
    SHARED_PLAIN_TEXT_FORMAT_PLUGIN,
    getSharedHtmlFormatPlugin(),
  ] as const));

const FORMAT_OPERATION_CONTEXT_BY_EDITOR = new WeakMap<
  Editor,
  ReturnType<typeof createPluginFormatOperationContext>
>();

type CompiledCustomFormatPlugin = ReturnType<
  typeof dataTransferFormats<`${string}:format:${number}`>
>;

export type CompiledPlateFormatBlueprint = {
  customFormatPlugins?: readonly CompiledCustomFormatPlugin[];
  customFormatSources?: readonly unknown[];
  htmlPlansByBindings?: HtmlBlueprintPlanCache;
};

const getSharedFormatContext = (
  ownerName: string,
  state: DataTransferDecodeContext['state'],
  operationKey: object
) => {
  const activeEditor = getPlateStateViewEditor(state);
  const owner = activeEditor ? getPlateRuntimeOwner(activeEditor) : undefined;
  let resolver = owner
    ? FORMAT_OPERATION_CONTEXT_BY_EDITOR.get(owner)
    : undefined;

  if (!resolver && owner) {
    const publication = getPlateModelPublication(owner);

    if (publication) {
      resolver = createPluginFormatOperationContext(
        owner,
        publication.model,
        publication.pluginList
      );
      FORMAT_OPERATION_CONTEXT_BY_EDITOR.set(owner, resolver);
    }
  }

  if (!resolver) {
    throw new Error(
      `Plate format owner "${ownerName}" has no active editor format context.`
    );
  }

  return resolver(ownerName, state, operationKey);
};

const EMPTY_FORMAT_PLUGINS: readonly CompiledCustomFormatPlugin[] =
  Object.freeze([]);

const sameArrayRefs = (
  left: readonly unknown[] | undefined,
  right: readonly unknown[]
): boolean => {
  if (!left || left.length !== right.length) return false;
  for (let i = 0; i < left.length; i += 1) {
    if (left[i] !== right[i]) return false;
  }

  return true;
};

export const compilePlateFormats = (
  editor: Editor,
  model: CompiledPlateModel,
  plugins: readonly AnyBasePlugin[],
  blueprintFormats?: CompiledPlateFormatBlueprint
) => {
  let htmlPlansByBindings: HtmlBlueprintPlanCache | undefined;

  if (blueprintFormats) {
    blueprintFormats.htmlPlansByBindings ??= new WeakMap();
    ({ htmlPlansByBindings } = blueprintFormats);
  }
  compilePlateHtmlFormat(editor, model, plugins, htmlPlansByBindings);

  const customFormatSources: unknown[] = [];
  let canCacheCustomFormats = Boolean(blueprintFormats);

  for (const plugin of plugins) {
    if (
      !Array.isArray(plugin.dataTransferFormats) ||
      plugin.dataTransferFormats.length === 0
    ) {
      continue;
    }
    customFormatSources.push(plugin.dataTransferFormats);
    if (!isStaticResolvedPlugin(plugin)) {
      canCacheCustomFormats = false;
    }
  }

  if (customFormatSources.length === 0) {
    return getSharedDefaultFormatPlugins();
  }

  const getEditorFormatContext = createPluginFormatOperationContext(
    editor,
    model,
    plugins
  );

  FORMAT_OPERATION_CONTEXT_BY_EDITOR.set(
    getPlateRuntimeOwner(editor),
    getEditorFormatContext
  );

  let customPlugins =
    canCacheCustomFormats &&
    sameArrayRefs(blueprintFormats?.customFormatSources, customFormatSources)
      ? blueprintFormats?.customFormatPlugins
      : undefined;

  if (!customPlugins) {
    const declarations = plugins.flatMap((plugin) => {
      if (!Array.isArray(plugin.dataTransferFormats)) return [];

      return plugin.dataTransferFormats.map((declaration) => {
        if (
          !isRecord(declaration) ||
          typeof declaration.mimeType !== 'string'
        ) {
          throw new Error(
            `Plate data transfer format owner "${plugin.name}" must declare a MIME type.`
          );
        }

        return compileDeclaration(
          plugin.name,
          model,
          getSharedFormatContext,
          declaration.mimeType,
          declaration
        );
      });
    });

    const byFormat = new Map<string, CompiledFormatDeclaration[]>();
    const ownerFormats = new Set<string>();

    declarations.forEach((declaration) => {
      const ownerFormat = `${declaration.owner}\0${declaration.mimeType}`;

      if (ownerFormats.has(ownerFormat)) {
        throw new Error(
          `Plate format owner "${declaration.owner}" must declare "${declaration.mimeType}" once with decode and encode in the same object.`
        );
      }
      ownerFormats.add(ownerFormat);

      const formatDeclarations = byFormat.get(declaration.mimeType) ?? [];

      formatDeclarations.push(declaration);
      byFormat.set(declaration.mimeType, formatDeclarations);
    });
    for (const formatDeclarations of byFormat.values()) {
      assertPriorityClaims(
        formatDeclarations.filter((declaration) => declaration.decode),
        'decode'
      );
      assertPriorityClaims(
        formatDeclarations.filter((declaration) => declaration.encode),
        'encode'
      );
    }

    const orderedDeclarations = [...declarations]
      .sort(compareDeclarations)
      .reverse();

    customPlugins =
      orderedDeclarations.length === 0
        ? EMPTY_FORMAT_PLUGINS
        : Object.freeze(
            orderedDeclarations.map((declaration, index) =>
              dataTransferFormats(`${declaration.owner}:format:${index}`, [
                Object.freeze({
                  mimeType: declaration.mimeType,
                  key: `${declaration.owner}:${declaration.mimeType}`,
                  ...(declaration.accept ? { accept: declaration.accept } : {}),
                  ...(declaration.decode ? { decode: declaration.decode } : {}),
                  ...(declaration.encode ? { encode: declaration.encode } : {}),
                }),
              ])
            )
          );
    if (canCacheCustomFormats && blueprintFormats) {
      blueprintFormats.customFormatSources = Object.freeze(customFormatSources);
      blueprintFormats.customFormatPlugins = customPlugins;
    }
  }

  return Object.freeze([
    SHARED_PLAIN_TEXT_FORMAT_PLUGIN,
    getSharedHtmlFormatPlugin(),
    ...customPlugins,
  ]);
};
