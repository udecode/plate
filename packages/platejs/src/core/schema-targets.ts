// Keep nominal references out of serialized schema contracts and fingerprints.
type LowerTarget = (resolve: (source: unknown) => string | undefined) => object;
export const targetResolvers = new WeakMap<object, LowerTarget>();

export function rememberTargets<T extends object>(
  target: T,
  sources: readonly unknown[]
): T {
  targetResolvers.set(target, (resolve) => {
    const raw = target as Record<string, unknown>;
    const types = sources.map(
      (source, index) =>
        resolve(source) ??
        (Array.isArray(raw.types) ? raw.types[index] : raw.type)
    );
    return raw.kind === 'type'
      ? { ...raw, type: types[0] }
      : {
          ...raw,
          types,
          ...(raw.kind === 'elements' ? { elements: types } : {}),
        };
  });
  return target;
}

/** Predicate tree matching schema elements, groups, or document roots. */
export type SchemaTarget =
  | Readonly<{ kind: 'type'; type: string }>
  | Readonly<{ kind: 'types'; types: readonly string[] }>
  | Readonly<{ kind: 'group'; group: string }>
  | Readonly<{ kind: 'root'; root: string }>
  | Readonly<{ kind: 'parent' | 'not'; target: SchemaTarget }>
  | Readonly<{ kind: 'and' | 'or'; targets: readonly SchemaTarget[] }>;

/** Exact property name or prefix pattern declared in an editor schema. */
export type SchemaPropertyKey =
  | string
  | Readonly<{ kind?: 'prefix'; prefix: string }>;

/** Identity metadata distinguishing anonymous, derived, and named schema contracts. */
export type EditorSchemaContractIdentity =
  | Readonly<{
      elements?: readonly string[];
      fingerprint?: string;
      id?: string;
      kind: 'anonymous' | 'derived';
      version?: number;
    }>
  | Readonly<{
      fingerprint?: string;
      id: string;
      kind: 'named';
      version: number;
    }>;

const FNV_OFFSET_BASIS = 0xcb_f2_9c_e4_84_22_23_25n;
const FNV_PRIME = 0x1_00_00_00_01_b3n;
const FNV_MASK = 0xff_ff_ff_ff_ff_ff_ff_ffn;

export function fnv1a64Hex(input: string): string {
  let hash = FNV_OFFSET_BASIS;
  for (let i = 0; i < input.length; i += 1) {
    hash ^= BigInt(input.charCodeAt(i));
    hash = (hash * FNV_PRIME) & FNV_MASK;
  }
  return hash.toString(16).padStart(16, '0');
}

export function canonicalTargetKey(
  target: SchemaTarget | null | undefined
): string {
  if (!target || typeof target !== 'object') return 'all';
  const k = target.kind;
  if (k === 'type' || k === 'group' || k === 'root') {
    return `${k}:${JSON.stringify((target as Record<string, unknown>)[k])}`;
  }
  if (k === 'types') return `types:${JSON.stringify([...target.types].sort())}`;
  if (k === 'parent' || k === 'not') {
    return `${k}(${canonicalTargetKey(target.target)})`;
  }
  if (k === 'and' || k === 'or') {
    return `${k}(${target.targets.map(canonicalTargetKey).sort().join(',')})`;
  }
  return 'all';
}

/** Computes a stable identifier for a schema property declaration. */
export function computeSchemaPropertyId(declaration: {
  readonly key: SchemaPropertyKey;
  readonly placement: 'element' | 'text';
  readonly target?: SchemaTarget | null;
}): string {
  const selector =
    typeof declaration.key === 'string'
      ? `exact:${declaration.key}`
      : `prefix:${declaration.key.prefix}`;
  const label =
    typeof declaration.key === 'string'
      ? declaration.key
      : `${declaration.key.prefix}*`;
  const hash = fnv1a64Hex(
    `${selector}\u0000${canonicalTargetKey(declaration.target ?? null)}`
  );
  return `${declaration.placement}:${label}@${hash}`;
}

/** Format callbacks can retain this schema without retaining an editor or its kit. */
export function formatSchema(
  type: string | undefined,
  fields: unknown,
  element: boolean
) {
  const properties = Object.fromEntries(
    Object.entries(fields && typeof fields === 'object' ? fields : {}).map(
      ([key, spec]) => {
        const target =
          element && type
            ? { kind: 'type' as const, type }
            : (spec as { target?: SchemaTarget } | undefined)?.target;
        const placement = 'element' as const;
        return [
          key,
          {
            key,
            placement,
            kind: 'schema-property',
            id: computeSchemaPropertyId({ key, placement, target }),
          },
        ];
      }
    )
  );
  return type ? { type, properties } : { properties };
}
