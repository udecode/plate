import type { EditorSchemaContractIdentity } from '../core/schema-targets';
import { isRecord, stringArray } from './properties';
import type {
  EditorSchemaContract,
  EditorSchemaContractChange,
  EditorSchemaContractDiff,
} from './types';

export function parseJsonSchemaContract(
  input: unknown
): EditorSchemaContract | null {
  if (!isRecord(input)) return null;
  if (
    typeof input.fingerprint !== 'string' ||
    typeof input.formatVersion !== 'number' ||
    !isRecord(input.elements) ||
    !Array.isArray(input.elements.byType) ||
    !isRecord(input.primaryRoot) ||
    !isRecord(input.properties) ||
    !Array.isArray(input.properties.byId) ||
    !Array.isArray(input.roots)
  ) {
    return null;
  }
  const rawId = input.identity;
  let identity: EditorSchemaContractIdentity;
  if (
    isRecord(rawId) &&
    rawId.kind === 'named' &&
    typeof rawId.id === 'string' &&
    typeof rawId.version === 'number'
  ) {
    identity = {
      ...(typeof rawId.fingerprint === 'string'
        ? { fingerprint: rawId.fingerprint }
        : {}),
      id: rawId.id,
      kind: 'named',
      version: rawId.version,
    };
  } else if (
    !rawId ||
    (isRecord(rawId) &&
      (rawId.kind === 'anonymous' ||
        rawId.kind === 'derived' ||
        rawId.kind === undefined))
  ) {
    const rec = isRecord(rawId) ? rawId : undefined;
    identity = {
      ...(Array.isArray(rec?.elements)
        ? { elements: stringArray(rec.elements) }
        : {}),
      ...(typeof rec?.fingerprint === 'string'
        ? { fingerprint: rec.fingerprint }
        : {}),
      ...(typeof rec?.id === 'string' ? { id: rec.id } : {}),
      kind: rec?.kind === 'derived' ? 'derived' : 'anonymous',
      ...(typeof rec?.version === 'number' ? { version: rec.version } : {}),
    };
  } else {
    return null;
  }
  return {
    ...(input as unknown as EditorSchemaContract),
    identity,
  };
}

function diffContractMap<T>(
  before: ReadonlyMap<string, T>,
  after: ReadonlyMap<string, T>,
  handlers: {
    readonly onAdded: (key: string, afterItem: T) => void;
    readonly onChanged: (key: string, beforeItem: T, afterItem: T) => void;
    readonly onRemoved: (key: string, beforeItem: T) => void;
  }
): void {
  for (const [key, afterItem] of after) {
    const beforeItem = before.get(key);
    if (!beforeItem) {
      handlers.onAdded(key, afterItem);
    } else if (JSON.stringify(beforeItem) !== JSON.stringify(afterItem)) {
      handlers.onChanged(key, beforeItem, afterItem);
    }
  }
  for (const [key, beforeItem] of before) {
    if (!after.has(key)) {
      handlers.onRemoved(key, beforeItem);
    }
  }
}

/** Compares two editor schema contracts and reports compatible or breaking changes. */
export function diffEditorSchemaContracts(
  before: EditorSchemaContract,
  after: EditorSchemaContract
): EditorSchemaContractDiff {
  const changes: EditorSchemaContractChange[] = [];
  const added: string[] = [];
  const removed: string[] = [];
  const changed: string[] = [];

  diffContractMap(
    new Map(before.elements.byType.map((e) => [e.type, e])),
    new Map(after.elements.byType.map((e) => [e.type, e])),
    {
      onAdded: (type) => {
        added.push(type);
        changes.push({
          impact: 'compatible',
          kind: 'element-added',
          path: `elements.${type}`,
          to: type,
        });
      },
      onChanged: (type, beforeEl, afterEl) => {
        changed.push(type);
        if (
          JSON.stringify(beforeEl.content) !== JSON.stringify(afterEl.content)
        ) {
          changes.push({
            impact: 'migration-required',
            kind: 'element-content-restricted',
            path: `elements.${type}.content`,
          });
        } else if (
          JSON.stringify(beforeEl.behavior) !== JSON.stringify(afterEl.behavior)
        ) {
          changes.push({
            impact: 'compatible',
            kind: 'element-changed',
            path: `elements.${type}.behavior`,
          });
        }
      },
      onRemoved: (type) => {
        removed.push(type);
        changes.push({
          from: type,
          impact: 'migration-required',
          kind: 'element-removed',
          path: `elements.${type}`,
        });
      },
    }
  );

  diffContractMap(
    new Map(before.properties.byId.map((p) => [p.id, p])),
    new Map(after.properties.byId.map((p) => [p.id, p])),
    {
      onAdded: (id, afterProp) => {
        const isRequiredWithoutDefault =
          Boolean(afterProp.descriptor.required) &&
          afterProp.descriptor.default === undefined &&
          afterProp.descriptor.generated !== true;
        changes.push({
          impact: isRequiredWithoutDefault
            ? 'migration-required'
            : 'compatible',
          kind: isRequiredWithoutDefault
            ? 'property-required'
            : 'property-added',
          path: `properties.${id}`,
          to: id,
        });
      },
      onChanged: (id, beforeProp, afterProp) => {
        const becameRequired =
          !beforeProp.descriptor.required &&
          Boolean(afterProp.descriptor.required);
        const kindChanged =
          beforeProp.descriptor.kind !== afterProp.descriptor.kind;
        changes.push({
          impact:
            becameRequired || kindChanged ? 'migration-required' : 'compatible',
          kind: becameRequired ? 'property-required' : 'property-changed',
          path: `properties.${id}`,
        });
      },
      onRemoved: (id) => {
        changes.push({
          from: id,
          impact: 'migration-required',
          kind: 'property-removed',
          path: `properties.${id}`,
        });
      },
    }
  );

  diffContractMap(
    new Map(before.roots.map((r) => [r.name ?? '__primary__', r])),
    new Map(after.roots.map((r) => [r.name ?? '__primary__', r])),
    {
      onAdded: (name) => {
        changes.push({
          impact: 'compatible',
          kind: 'root-added',
          path: `roots.${name}`,
          to: name,
        });
      },
      onChanged: (name) => {
        changes.push({
          impact: 'migration-required',
          kind: 'root-changed',
          path: `roots.${name}`,
        });
      },
      onRemoved: (name) => {
        changes.push({
          from: name,
          impact: 'migration-required',
          kind: 'root-removed',
          path: `roots.${name}`,
        });
      },
    }
  );

  if (before.unknown !== after.unknown) {
    const formatUnknownPolicy = (value: unknown): string =>
      typeof value === 'string'
        ? value
        : value === undefined
          ? 'undefined'
          : JSON.stringify(value);
    changes.push({
      from: formatUnknownPolicy(before.unknown),
      impact: after.unknown === 'reject' ? 'migration-required' : 'compatible',
      kind:
        after.unknown === 'reject'
          ? 'unknown-policy-restricted'
          : 'unknown-policy-expanded',
      path: 'unknown',
      to: formatUnknownPolicy(after.unknown),
    });
  }

  return {
    added,
    changed,
    changes,
    fromFingerprint: before.fingerprint,
    removed,
    requiresMigration: changes.some((c) => c.impact === 'migration-required'),
    toFingerprint: after.fingerprint,
  };
}
