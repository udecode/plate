import {
  type Editor,
  type MarkdownEncodeContext,
  PLUGINS,
} from '../../../core';
import { failInvariant } from '../../../internal/failInvariant';
import { getPlateNodeMappingContributions } from '../../../internal/plugin/collectPlateNodeMappings';
import {
  getCompiledPlateModel,
  getCompiledPlatePluginList,
} from '../../../internal/plugin/compilePlateModel';
import { getMarkdownClipboardUnwrapTypes } from '../../../internal/plugin/markdownClipboardUnwrap';
import { getPlateRuntimeOwner } from '../../../internal/plugin/plateRuntime';
import { createPluginFormatOperationContext } from '../../../internal/plugin/pluginFormatOperation';
import { markdownIntrinsicDecoders } from './markdownIntrinsics';
import {
  createDecodeContext,
  createEncoder,
  createMarkWriter,
  createNodeResolver,
  decodeDerivedTag,
  encodeDerivedTag,
  markAcceptanceOverlaps,
} from './markdownMappingsContext';
import {
  BLOCK_ID_TAG,
  compareMappings,
  type CompiledMarkdownMappings,
  type CompiledMarkdownNodeMapping,
  compiledMarkdownMappingsByRegistryKey,
  compiledMarkdownMappingsCache,
  MARK_CONTAINER_ORDER,
  type MarkdownDecoder,
  type MarkdownEncoder,
  type MarkdownMarkWriter,
  scanMarkdownTagStyles,
  UNRELATED_UNSAFE_STYLE,
  UNSAFE_MARK_STYLE,
  validateMapping,
} from './markdownMappingsValidate';
import type { MarkdownTagElement, MarkdownTagKind } from './markdownTags';

export {
  type CompiledMarkdownMappings,
  getMarkdownMappingsRegistryKey,
  type MarkdownEncoded,
  markdownMappingsRegistryKey,
} from './markdownMappingsValidate';

const intrinsicDecoder = (decode: MarkdownDecoder['decode']): MarkdownDecoder =>
  Object.freeze({
    decode,
    mark: false,
    owner: 'markdown',
    priority: Number.NEGATIVE_INFINITY,
    targetKey: null,
  });

export const compileMarkdownMappings = (
  editor: Editor
): CompiledMarkdownMappings => {
  const owner = getPlateRuntimeOwner(editor);
  const model = getCompiledPlateModel(owner);
  const cached = compiledMarkdownMappingsCache.get(model.revision);

  if (cached) return cached;

  const getFormatContext = createPluginFormatOperationContext(
    owner,
    model,
    getCompiledPlatePluginList(owner)
  );
  const rawContributions = getPlateNodeMappingContributions(owner, 'markdown');
  const markTargetPluginByKey = new Map<string, string>();

  for (const contribution of rawContributions) {
    if (
      contribution.targetKind === 'mark' &&
      contribution.targetKey !== null &&
      !markTargetPluginByKey.has(contribution.targetKey)
    ) {
      markTargetPluginByKey.set(
        contribution.targetKey,
        contribution.targetPlugin
      );
    }
  }

  const contributions = rawContributions
    .map((contribution): CompiledMarkdownNodeMapping => {
      const mapping = validateMapping(contribution);
      const aliases = new Map(Object.entries(mapping.attributes ?? {}));
      const ownedPropertyKeys = new Set(contribution.ownedPropertyKeys);
      const mark = contribution.targetKind === 'mark';

      return Object.freeze({
        aliases,
        getFormatContext,
        mapping,
        owner: contribution.owner,
        ownedPropertyKeys,
        plugin: contribution.ownerPlugin,
        resolveNode:
          mark || !contribution.targetType
            ? null
            : createNodeResolver(
                contribution.targetType,
                ownedPropertyKeys,
                aliases
              ),
        targetKey: mark ? contribution.targetKey : null,
        targetPlugin: contribution.targetPlugin,
        targetType: contribution.targetType,
      });
    })
    .sort(compareMappings);
  const decodeByNode = new Map<string, MarkdownDecoder[]>();
  const decodeByTag = new Map<string, MarkdownDecoder[]>();
  const encodeEntriesByType = new Map<
    string,
    Array<
      Readonly<{ encoder: MarkdownEncoder; owner: string; priority: number }>
    >
  >();
  const markWriters = new Map<string, MarkdownMarkWriter[]>();
  const tags = new Map<string, MarkdownTagKind>([[BLOCK_ID_TAG, 'block']]);
  const tagKind = (compiled: CompiledMarkdownNodeMapping): MarkdownTagKind => {
    // Marks have no element type: text-level.
    if (!compiled.targetType) return 'inline';
    const element = model.contribution.elements?.[compiled.targetType] as
      | Readonly<{ inline?: boolean; void?: unknown }>
      | undefined;

    return element?.inline === true ||
      element?.void === 'inline' ||
      element?.void === 'markable-inline'
      ? 'inline'
      : 'block';
  };
  const registerTag = (
    mappingOwner: string,
    name: string,
    kind: MarkdownTagKind
  ) => {
    const existing = tags.get(name);

    if (existing && existing !== kind) {
      throw new Error(
        `Markdown node mapping "${mappingOwner}" declares tag "${name}" as ${kind}, but another mapping declares it ${existing}.`
      );
    }
    tags.set(name, kind);
  };

  const pushDecoder = (
    byKind: Map<string, MarkdownDecoder[]>,
    source: string,
    decoder: MarkdownDecoder
  ) => {
    const decoders = byKind.get(source) ?? [];
    const conflict = decoders.find(
      (candidate) =>
        candidate.mark !== decoder.mark ||
        (!decoder.mark && candidate.priority === decoder.priority) ||
        (decoder.mark &&
          candidate.owner !== decoder.owner &&
          candidate.targetKey === decoder.targetKey &&
          candidate.priority === decoder.priority)
    );

    if (conflict) {
      throw new Error(
        conflict.mark === decoder.mark
          ? `Markdown node mappings "${conflict.owner}" and "${decoder.owner}" have equal-priority decode claims for "${source}".`
          : `Markdown node mappings "${conflict.owner}" and "${decoder.owner}" mix mark and element decoding for "${source}".`
      );
    }
    decoders.push(decoder);
    byKind.set(source, decoders);
  };
  const addDecoder = (
    compiled: CompiledMarkdownNodeMapping,
    decode: MarkdownDecoder['decode']
  ) => {
    const { mapping } = compiled;

    pushDecoder(
      mapping.tag === undefined ? decodeByNode : decodeByTag,
      mapping.tag ?? mapping.node ?? failInvariant('Expected a selector.'),
      Object.freeze({
        decode,
        mark: compiled.targetKey !== null,
        owner: compiled.owner,
        priority: mapping.priority ?? 0,
        targetKey: compiled.targetKey,
      })
    );
    if (mapping.tag !== undefined) {
      registerTag(compiled.owner, mapping.tag, tagKind(compiled));
      mapping.nestedTags?.forEach((name) =>
        registerTag(compiled.owner, name, 'block')
      );
    }
  };

  const addElement = (compiled: CompiledMarkdownNodeMapping) => {
    const { mapping } = compiled;
    const type =
      compiled.targetType ?? failInvariant('Expected an element target.');
    const derived = !mapping.decode && !mapping.encode;
    const { decode, encode } = mapping;

    if (decode) {
      addDecoder(compiled, (node, marks, options) =>
        decode(createDecodeContext(compiled, node, marks, options))
      );
    } else if (derived) {
      addDecoder(compiled, decodeDerivedTag(compiled));
    }
    const encoder = encode
      ? (context: MarkdownEncodeContext) => encode(context)
      : derived
        ? encodeDerivedTag(compiled)
        : undefined;

    if (!encoder) return;
    const priority = mapping.priority ?? 0;
    const existing = encodeEntriesByType.get(type) ?? [];
    const conflict = existing.find((entry) => entry.priority === priority);

    if (conflict) {
      throw new Error(
        `Markdown node mappings "${conflict.owner}" and "${compiled.owner}" have equal-priority encode claims for "${compiled.targetPlugin}".`
      );
    }
    existing.push(
      Object.freeze({
        encoder: createEncoder(compiled, encoder),
        owner: compiled.owner,
        priority,
      })
    );
    encodeEntriesByType.set(type, existing);
  };

  const addMark = (compiled: CompiledMarkdownNodeMapping) => {
    const { mapping } = compiled;
    const key =
      compiled.targetKey ?? failInvariant('Expected a mark target key.');
    const { decode, style } = mapping;

    if (mapping.tag !== undefined || mapping.node !== undefined) {
      addDecoder(
        compiled,
        decode
          ? (node, marks, options) =>
              decode(createDecodeContext(compiled, node, marks, options))
          : style
            ? (node, _marks, options) => {
                const tag = node as MarkdownTagElement;
                const target = style.toLowerCase();
                const scanned = scanMarkdownTagStyles(tag, options);

                if (scanned.unsafeProperties.has(target)) {
                  return UNSAFE_MARK_STYLE;
                }

                const matched = scanned.safeValues.get(target);

                if (matched !== undefined) return matched;

                return scanned.hasAnyUnsafe
                  ? UNRELATED_UNSAFE_STYLE
                  : undefined;
              }
            : () => mapping.value ?? true
      );
    }
    const writer = createMarkWriter(compiled);

    if (!writer) return;
    const existing = markWriters.get(key) ?? [];
    const conflict = existing.find(
      (candidate) =>
        candidate.owner !== writer.owner &&
        candidate.priority === writer.priority &&
        markAcceptanceOverlaps(candidate.acceptance, writer.acceptance)
    );

    if (conflict) {
      throw new Error(
        `Markdown node mappings "${conflict.owner}" and "${writer.owner}" have equal-priority mark writers for "${compiled.targetPlugin}".`
      );
    }
    markWriters.set(key, [...existing, writer]);
  };

  contributions.forEach((compiled) =>
    compiled.targetKey === null ? addElement(compiled) : addMark(compiled)
  );

  for (const [kind, decode] of Object.entries(markdownIntrinsicDecoders)) {
    pushDecoder(
      decodeByNode,
      kind,
      intrinsicDecoder(decode as MarkdownDecoder['decode'])
    );
  }

  const containerRank = (key: string) => {
    for (const writer of markWriters.get(key) ?? []) {
      if (writer.kind !== 'wrap') {
        const index = MARK_CONTAINER_ORDER.indexOf(writer.kind);

        return index === -1 ? MARK_CONTAINER_ORDER.length : index;
      }
      if (!writer.canDecline) break;
    }

    return MARK_CONTAINER_ORDER.length;
  };
  const freeze = <T>(map: Map<string, T[]>) =>
    new Map(
      [...map.entries()].map(([source, entries]) => [
        source,
        Object.freeze(entries),
      ])
    );
  const encodeByType = new Map(
    [...encodeEntriesByType.entries()].map(([type, entries]) => [
      type,
      Object.freeze(entries.map(({ encoder }) => encoder)),
    ])
  );
  let cachedClipboardUnwrapTypes: ReadonlySet<string> | undefined;
  const compiled = Object.freeze({
    decodeByNode: freeze(decodeByNode),
    decodeByTag: freeze(decodeByTag),
    encodeByType,
    getClipboardUnwrapTypes: () => {
      cachedClipboardUnwrapTypes ??= getMarkdownClipboardUnwrapTypes(owner);

      return cachedClipboardUnwrapTypes;
    },
    listTypePropertyId:
      model.byName[PLUGINS.list]?.propertyHandles.listType?.id ?? null,
    // Deterministic order by container rank then target plugin name,
    // independent of plugin array order and foreign priority overrides.
    markOrder: Object.freeze(
      [...markWriters.keys()].sort(
        (left, right) =>
          containerRank(left) - containerRank(right) ||
          (markTargetPluginByKey.get(left) ?? left).localeCompare(
            markTargetPluginByKey.get(right) ?? right
          )
      )
    ),
    markWriters: freeze(markWriters),
    tags,
  });

  compiledMarkdownMappingsCache.set(model.revision, compiled);

  return compiled;
};

export const registerMarkdownMappings = (
  key: object,
  mappings: CompiledMarkdownMappings
) => {
  compiledMarkdownMappingsByRegistryKey.set(key, mappings);
};

export const getRegisteredMarkdownMappings = (
  key: object
): CompiledMarkdownMappings => {
  const mappings = compiledMarkdownMappingsByRegistryKey.get(key);

  if (!mappings) {
    throw new Error(
      'Markdown mappings were not compiled for this operation schema.'
    );
  }

  return mappings;
};
