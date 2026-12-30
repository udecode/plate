/** Exact property key or prefix matcher declared on a compiled schema property. */
export type SchemaPropertyKey =
  | string
  | Readonly<{ kind: 'prefix'; prefix: string }>;

/** Recursive selector matching element types, groups, or roots in a schema contract. */
export type SchemaTarget =
  | Readonly<{ kind: 'type'; type: string }>
  | Readonly<{ kind: 'types'; types: readonly string[] }>
  | Readonly<{ kind: 'group'; group: string }>
  | Readonly<{ kind: 'root'; root: string }>
  | Readonly<{ kind: 'parent' | 'not'; target: SchemaTarget }>
  | Readonly<{ kind: 'and' | 'or'; targets: readonly SchemaTarget[] }>;

/** Named, derived, or anonymous identity metadata for a compiled editor schema contract. */
export type EditorSchemaContractIdentity = Readonly<{
  elements?: readonly string[];
  fingerprint?: string;
  id?: string;
  kind: 'anonymous' | 'derived' | 'named';
  version?: number;
}>;

function serializeSchemaTarget(target: SchemaTarget | null): string {
  if (!target) return '*';
  switch (target.kind) {
    case 'type': {
      return `type:${target.type}`;
    }
    case 'types': {
      return `types:${[...target.types].sort().join(',')}`;
    }
    case 'group': {
      return `group:${target.group}`;
    }
    case 'root': {
      return `root:${target.root}`;
    }
    case 'parent':
    case 'not': {
      return `${target.kind}(${serializeSchemaTarget(target.target)})`;
    }
    case 'and':
    case 'or': {
      return `${target.kind}(${target.targets.map(serializeSchemaTarget).join(',')})`;
    }
    default: {
      return '*';
    }
  }
}

/** Computes the canonical contract identifier for a schema property placement and target. */
export function computeSchemaPropertyId(input: {
  readonly key: SchemaPropertyKey;
  readonly placement: 'element' | 'text';
  readonly target: SchemaTarget | null;
}): string {
  const keyStr =
    typeof input.key === 'string' ? input.key : `prefix:${input.key.prefix}`;
  return `${input.placement}:${keyStr}@${serializeSchemaTarget(input.target)}`;
}
