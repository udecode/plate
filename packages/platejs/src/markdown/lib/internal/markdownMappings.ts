import type { SerializeMdContext } from './conversionTypes';
import { collectPlateMarkdownMappings } from './markdownBuiltinMappings';
import { getMarkdownClipboardUnwrapTypes } from './markdownClipboardUnwrap';
import {
  createMarkWriter,
  decodeDerivedTag,
  encodeDerivedTag,
  markAcceptanceOverlaps,
} from './markdownDerivedMappings';
import {
  type CompiledMarkdownHost,
  createPluginFormatOperationContext,
  PLUGINS,
} from './markdownHost';
import { markdownIntrinsicDecoders } from './markdownIntrinsics';
import { createDecodeContext, createEncoder } from './markdownMappingsContext';
import {
  BLOCK_ID_TAG,
  compareMappings,
  type CompiledMarkdownMappings,
  type CompiledMarkdownNodeMapping,
  compiledMarkdownMappingsCache,
  MARK_CONTAINER_ORDER,
  type MarkdownDecoder,
  type MarkdownEncoder,
  type MarkdownMarkWriter,
  type NodeShape,
  scanMarkdownTagStyles,
  type TagContent,
  UNRELATED_UNSAFE_STYLE,
  UNSAFE_MARK_STYLE,
  validateMapping,
} from './markdownMappingsValidate';
import type { MarkdownEncodeContext } from './markdownNodeMapping';
import type { MarkdownTagElement, MarkdownTagKind } from './markdownTags';

export type { CompiledMarkdownMappings } from './markdownMappingsValidate';

const createNodeResolver = (
  type: string,
  ownedPropertyKeys: ReadonlySet<string>,
  aliases: ReadonlyMap<string, string>
) => {
  let resolved: NodeShape | undefined;

  return (state: SerializeMdContext['state']): NodeShape => {
    if (resolved) return resolved;
    const element = state.schema.element(type);
    if (!element) {
      throw new Error(
        `Markdown mapping target "${type}" has no schema element.`
      );
    }
    const { inline } = element.behavior;
    const content: TagContent = element.behavior.void
      ? 'void'
      : inline
        ? 'phrasing'
        : element.content?.allowsText
          ? 'text'
          : 'flow';

    resolved = Object.freeze({
      content,
      inline,
      owned: Object.freeze(
        [...ownedPropertyKeys].flatMap((key) => {
          const property = state.schema.property({
            key,
            placement: 'element',
            type,
          });

          if (!property || property.role === 'metadata') return [];
          const descriptor = property.value as Readonly<{
            default?: unknown;
            omitDefault?: boolean;
            required?: boolean;
          }>;

          return [
            Object.freeze({
              attribute: aliases.get(key) ?? key,
              key,
              ...(Object.hasOwn(descriptor, 'default') &&
              descriptor.omitDefault !== true
                ? { materialized: Object.freeze({ value: descriptor.default }) }
                : {}),
              required: descriptor.required === true,
            }),
          ];
        })
      ),
      type,
    });

    return resolved;
  };
};

const intrinsicDecoder = (decode: MarkdownDecoder['decode']): MarkdownDecoder =>
  Object.freeze({
    decode,
    mark: false,
    owner: 'markdown',
    priority: Number.NEGATIVE_INFINITY,
    targetKey: null,
  });

export const compileMarkdownMappingsFromHost = (
  host: CompiledMarkdownHost
): CompiledMarkdownMappings => {
  const cached = compiledMarkdownMappingsCache.get(host.revisionKey);

  if (cached) return cached;

  const getFormatContext = createPluginFormatOperationContext(host);
  const rawContributions = collectPlateMarkdownMappings(host);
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
    const element = host.schema.element(compiled.targetType);

    return element?.behavior.inline === true ? 'inline' : 'block';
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

    const selector = mapping.tag ?? mapping.node;
    if (selector === undefined) throw new Error('Expected a selector.');

    pushDecoder(
      mapping.tag === undefined ? decodeByNode : decodeByTag,
      selector,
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
    const type = compiled.targetType;
    if (!type) throw new Error('Expected an element target.');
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
    const key = compiled.targetKey;
    if (!key) throw new Error('Expected a mark target key.');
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
      cachedClipboardUnwrapTypes ??= getMarkdownClipboardUnwrapTypes(host);

      return cachedClipboardUnwrapTypes;
    },
    listTypePropertyId: host.pluginsByKey.has(PLUGINS.list)
      ? 'list:element:listType'
      : null,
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

  compiledMarkdownMappingsCache.set(host.revisionKey, compiled);

  return compiled;
};
