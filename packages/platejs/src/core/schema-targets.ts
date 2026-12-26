// Keep nominal references out of serialized schema contracts and fingerprints.
type LowerTarget = (resolve: (source: unknown) => string | undefined) => object;
export const targetResolvers =
  /*#__PURE__*/
  new WeakMap<object, LowerTarget>();
export const TARGET_LOWER_SYMBOL =
  /*#__PURE__*/
  Symbol.for('platejs.targetLower');
export function rememberTargets<T extends object>(
  t: T,
  srcs: readonly unknown[]
): T {
  const lower: LowerTarget = (res) => {
    const r = t as Record<string, unknown>;
    const types = srcs.map(
      (s, i) => res(s) ?? (Array.isArray(r.types) ? r.types[i] : r.type)
    );
    return r.kind === 'type'
      ? { ...r, type: types[0] }
      : { ...r, types, ...(r.kind === 'elements' && { elements: types }) };
  };
  targetResolvers.set(t, lower);
  if (Object.isExtensible(t)) {
    Object.defineProperty(t, TARGET_LOWER_SYMBOL, {
      configurable: true,
      value: lower,
    });
  }
  return t;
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
export function fnv1a64Hex(input: string): string {
  let h = 0xcb_f2_9c_e4_84_22_23_25n;
  for (let i = 0; i < input.length; i += 1) {
    h =
      ((h ^ BigInt(input.charCodeAt(i))) * 0x1_00_00_00_01_b3n) &
      0xff_ff_ff_ff_ff_ff_ff_ffn;
  }
  return h.toString(16).padStart(16, '0');
}
export function canonicalTargetKey(t: SchemaTarget | null | undefined): string {
  if (!t || typeof t !== 'object') return 'all';
  const k = t.kind;
  if (k === 'type' || k === 'group' || k === 'root') {
    return `${k}:${JSON.stringify((t as Record<string, unknown>)[k])}`;
  }
  if (k === 'types') return `types:${JSON.stringify([...t.types].sort())}`;
  if (k === 'parent' || k === 'not') {
    return `${k}(${canonicalTargetKey(t.target)})`;
  }
  return k === 'and' || k === 'or'
    ? `${k}(${t.targets.map(canonicalTargetKey).sort().join(',')})`
    : 'all';
}
/** Computes a stable identifier for a schema property declaration. */
export function computeSchemaPropertyId(d: {
  readonly key: SchemaPropertyKey;
  readonly placement: 'element' | 'text';
  readonly target?: SchemaTarget | null;
}): string {
  const isS = typeof d.key === 'string';
  const sel = isS ? `exact:${d.key}` : `prefix:${d.key.prefix}`;
  const lbl = isS ? d.key : `${d.key.prefix}*`;
  return `${d.placement}:${lbl}@${fnv1a64Hex(`${sel}\u0000${canonicalTargetKey(d.target ?? null)}`)}`;
}
