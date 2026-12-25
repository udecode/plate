import { defineFacet, type Facet } from './facet';
import { schemaFacet } from './facets';
import type { CompiledPlugins } from './plugin-core';
import { failType, isFunction, isObj, isString } from './plugin-utils';
import type { PluginDataTransferFormatDeclaration } from './transfer-formats';

const ALLOWED_FIELDS =
  /*#__PURE__*/
  new Set(['accept', 'decode', 'encode', 'mimeType', 'priority', 'scope']);

export const transferFormatOwnerKey = (format: unknown): string =>
  isObj(format) &&
  isString((format as { readonly __ownerKey?: unknown }).__ownerKey)
    ? (format as { readonly __ownerKey: string }).__ownerKey
    : '';

const pluginHasSchemaBinding = (
  plugins: CompiledPlugins,
  ownerKey: string
): boolean =>
  plugins.getFacet(schemaFacet).some((item) => {
    if (item.kind === 'node') {
      return (item.pluginKey ?? item.node.type) === ownerKey;
    }
    if (item.kind === 'mark') return item.key === ownerKey;
    if (item.kind === 'property') {
      return (item.pluginKey ?? item.key) === ownerKey;
    }
    if (item.kind === 'raw') return item.pluginKey === ownerKey;
    return false;
  });

export function validateTransferFormatEntries(
  rawEntries: readonly PluginDataTransferFormatDeclaration[],
  plugins?: CompiledPlugins
): readonly PluginDataTransferFormatDeclaration[] {
  const entries: PluginDataTransferFormatDeclaration[] = [];
  const declared = new Set<string>();
  for (const format of rawEntries) {
    const owner = transferFormatOwnerKey(format);
    const label = owner
      ? `Plate format owner "${owner}"`
      : 'Plate transfer format';
    const { mimeType, priority = 0, scope } = format;
    if (!isString(mimeType) || !/^[^\s/]+\/[^\s/]+$/.test(mimeType)) {
      failType(`${label} must use a MIME type.`);
    }
    const id = owner
      ? `Plate format "${owner}/${mimeType}"`
      : `Plate format "${mimeType}"`;
    for (const field of Object.keys(format)) {
      if (!ALLOWED_FIELDS.has(field)) {
        failType(`${id} has unknown field "${field}".`);
      }
    }
    for (const field of ['accept', 'decode', 'encode'] as const) {
      if (format[field] !== undefined && !isFunction(format[field])) {
        failType(`${id} field "${field}" must be a function.`);
      }
    }
    if (!format.decode && !format.encode) {
      failType(`${id} must define decode or encode.`);
    }
    if (!Number.isFinite(priority)) {
      failType(`${id} priority must be finite.`);
    }
    if (scope !== undefined && scope !== 'document') {
      failType(`${label} has unknown scope "${String(scope)}".`);
    }
    if (!scope && owner && plugins && !pluginHasSchemaBinding(plugins, owner)) {
      failType(
        `${label} must declare an element or property schema binding, or use document scope.`
      );
    }
    const ownerMime = `${owner}\0${mimeType}`;
    if (owner && declared.has(ownerMime)) {
      failType(
        `Plate format owner "${owner}" must declare "${mimeType}" once with decode and encode in the same object.`
      );
    }
    declared.add(ownerMime);
    const cloned = { ...format, priority };
    if (owner) {
      Object.defineProperty(cloned, '__ownerKey', {
        enumerable: false,
        value: owner,
      });
    }
    entries.push(cloned);
  }
  entries.sort(
    (a, b) =>
      (b.priority ?? 0) - (a.priority ?? 0) ||
      transferFormatOwnerKey(a).localeCompare(transferFormatOwnerKey(b)) ||
      a.mimeType.localeCompare(b.mimeType)
  );
  const claims = new Map<string, PluginDataTransferFormatDeclaration>();
  for (const fmt of entries) {
    const owner = transferFormatOwnerKey(fmt);
    for (const dir of ['decode', 'encode'] as const) {
      if (!fmt[dir]) continue;
      const mime = fmt.mimeType;
      const key = `${fmt.priority ?? 0}:${dir}:${mime}`;
      const prev = claims.get(key);
      if (prev && (fmt.scope === 'document' || prev.scope === 'document')) {
        const prevOwner = transferFormatOwnerKey(prev);
        const left = prevOwner ? `${prevOwner}/${mime}` : mime;
        const right = owner ? `${owner}/${mime}` : mime;
        failType(
          `Plate formats "${left}" and "${right}" have equal priority and competing ${dir} claims.`
        );
      }
      claims.set(key, fmt);
    }
  }
  return entries;
}

/** Facet collecting custom clipboard/drag data transfer format declarations. */
export const dataTransferFormatFacet: Facet<PluginDataTransferFormatDeclaration> =
  /*#__PURE__*/
  defineFacet<PluginDataTransferFormatDeclaration>(
    'platejs:dataTransferFormat',
    undefined,
    (values, compiled) => {
      if (values.length) {
        validateTransferFormatEntries(values, compiled as CompiledPlugins);
      }
    }
  );
