import { formatFacet } from '../../core';
import type { CompiledMarkdownHost } from '../host';
import type { MarkdownMappingContribution } from '../mapping-types';
import { addBlockRules } from './blocks';
import { addContainerRules } from './containers';
import { addLinkRules } from './links';
import { addImageRules } from './media';
import type { MappingCollector } from './shared';
import { addTableRules } from './table';

/** The rules of every installed plugin. A built-in rule comes before a plugin's own. */
export const collectPlateMarkdownMappings = (
  host: CompiledMarkdownHost
): MarkdownMappingContribution[] => {
  const collector = createMappingCollector(host);

  addBlockRules(collector);
  addContainerRules(collector);
  addImageRules(collector);
  addLinkRules(collector);
  addTableRules(collector);

  const builtinOwners = new Set(collector.contributions.map((c) => c.owner));
  collector.contributions.push(
    ...collectCustomPluginMappings(host, builtinOwners)
  );

  return collector.contributions;
};

const createMappingCollector = (
  host: CompiledMarkdownHost
): MappingCollector => {
  const contributions: MarkdownMappingContribution[] = [];

  return {
    contributions,
    has: (key) => host.pluginsByKey.has(key),
    host,
    pushElement: (pluginKey, targetType, ownedPropertyKeys, mapping) => {
      const list = Array.isArray(mapping) ? mapping : [mapping];
      for (const m of list) {
        contributions.push({
          declaration: m,
          ownedPropertyKeys,
          owner: pluginKey,
          ownerPlugin: pluginKey,
          targetKey: null,
          targetKind: 'element',
          targetPlugin: pluginKey,
          targetType,
        });
      }
    },
    pushMark: (pluginKey, markKey, mapping) => {
      const list = Array.isArray(mapping) ? mapping : [mapping];
      for (const m of list) {
        contributions.push({
          declaration: m,
          ownedPropertyKeys: [markKey],
          owner: pluginKey,
          ownerPlugin: pluginKey,
          targetKey: markKey,
          targetKind: 'mark',
          targetPlugin: pluginKey,
          targetType: null,
        });
      }
    },
    typeOf: (key) => host.registry.type(key),
  };
};

const resolveFormatTargetPluginKey = (target: unknown): string | undefined => {
  if (typeof target === 'string') return target;
  if (!target || typeof target !== 'object') return undefined;
  const rec = target as {
    readonly handle?: { readonly key?: unknown; readonly name?: unknown };
    readonly key?: unknown;
    readonly name?: unknown;
  };
  if (typeof rec.key === 'string' && rec.key.length > 0) return rec.key;
  if (typeof rec.name === 'string' && rec.name.length > 0) return rec.name;
  if (typeof rec.handle?.key === 'string' && rec.handle.key.length > 0) {
    return rec.handle.key;
  }
  if (typeof rec.handle?.name === 'string' && rec.handle.name.length > 0) {
    return rec.handle.name;
  }
  return undefined;
};

const collectCustomPluginMappings = (
  host: CompiledMarkdownHost,
  builtinOwners: ReadonlySet<string>
): MarkdownMappingContribution[] => {
  const out: MarkdownMappingContribution[] = [];
  const markdownFormats = host.kit.plugins
    .getFacet(formatFacet)
    .get('markdown');
  if (!markdownFormats) return out;

  for (const [key, rawMd] of markdownFormats) {
    if (key === 'markdown' || builtinOwners.has(key)) continue;
    if (!rawMd || typeof rawMd !== 'object') continue;
    // Skip simple { deserialize, serialize } format objects (not node mappings)
    if (
      !Array.isArray(rawMd) &&
      ('deserialize' in rawMd || 'serialize' in rawMd) &&
      !('decode' in rawMd) &&
      !('encode' in rawMd) &&
      !('node' in rawMd) &&
      !('tag' in rawMd) &&
      !('wrap' in rawMd)
    ) {
      continue;
    }

    const list = Array.isArray(rawMd) ? rawMd : [rawMd];
    for (const item of list) {
      if (!item || typeof item !== 'object') continue;
      const rec = item as Record<string, unknown>;
      const targetPluginKey =
        typeof rec.__targetPluginKey === 'string'
          ? rec.__targetPluginKey
          : '__targetPlugin' in rec
            ? resolveFormatTargetPluginKey(rec.__targetPlugin)
            : 'target' in rec
              ? resolveFormatTargetPluginKey(rec.target)
              : undefined;
      const targetPlugin = targetPluginKey ?? key;
      const resolvedTargetType =
        host.registry.type(targetPlugin) ??
        (host.kit.schema.nodes.has(targetPlugin) ? targetPlugin : null);
      const nodeSchema = resolvedTargetType
        ? host.kit.schema.nodes.get(resolvedTargetType)
        : undefined;
      const ownedPropertyKeys = Object.keys(nodeSchema?.properties ?? {});
      const isMark = Boolean(
        rec.__isMark ?? (rawMd as { readonly __isMark?: boolean }).__isMark
      );
      const targetKind: 'element' | 'mark' = isMark
        ? 'mark'
        : resolvedTargetType
          ? 'element'
          : 'mark';
      const {
        __isMark: _isMark,
        __targetPlugin: _targetPlugin,
        __targetPluginKey: _targetPluginKey,
        ...cleanDeclaration
      } = rec;
      out.push({
        declaration: cleanDeclaration,
        ownedPropertyKeys,
        owner: key,
        ownerPlugin: key,
        targetKey: targetKind === 'mark' ? targetPlugin : null,
        targetKind,
        targetPlugin,
        targetType: resolvedTargetType,
      });
    }
  }
  return out;
};
