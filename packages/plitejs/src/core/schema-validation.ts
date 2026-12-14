import type { SchemaTarget } from '../interfaces/schema';
import type {
  EditorSchemaValidationCode,
  EditorSchemaValidationDiagnostic,
  EditorSchemaValidationPropertyContext,
} from '../interfaces/schema-validation';
import {
  NONCANONICAL_CHANGE_ERROR_BRAND,
  SCHEMA_VALIDATION_ERROR_BRAND,
} from '../kernel/editor-kernel';

/**
 * Location carried by runtime schema walkers.
 *
 * @internal
 */
export type EditorSchemaValidationLocation = Readonly<{
  ancestorTypes?: readonly string[];
  nodeType?: string;
  parentType?: string;
  path: readonly number[];
  root: string | null;
}>;

/**
 * Minimal compiled property provenance required by diagnostics.
 *
 * @internal
 */
type EditorSchemaValidationPropertyCandidate = Readonly<{
  id: string;
  owner: string;
  target: SchemaTarget | null;
}>;

/**
 * Property context carried by runtime schema walkers.
 *
 * @internal
 */
type EditorSchemaValidationPropertyInput = Readonly<{
  candidates: readonly EditorSchemaValidationPropertyCandidate[];
  key: string;
  placement: 'element' | 'text';
}>;

const freezeTarget = (target: SchemaTarget): SchemaTarget => {
  switch (target.kind) {
    case 'and':
    case 'or': {
      return Object.freeze({
        ...target,
        targets: Object.freeze(target.targets.map(freezeTarget)),
      });
    }
    case 'not':
    case 'parent': {
      return Object.freeze({ ...target, target: freezeTarget(target.target) });
    }
    case 'types': {
      return Object.freeze({
        ...target,
        types: Object.freeze([...target.types]),
      });
    }
    default: {
      return Object.freeze({ ...target });
    }
  }
};

const freezePropertyContext = (
  property: EditorSchemaValidationPropertyContext
): EditorSchemaValidationPropertyContext =>
  Object.freeze({
    plugins: Object.freeze([...new Set(property.plugins)].sort()),
    ids: Object.freeze([...property.ids]),
    key: property.key,
    placement: property.placement,
    targets: Object.freeze(
      property.targets.map((target) =>
        target === null ? null : freezeTarget(target)
      )
    ),
  });

const freezeDiagnostic = (
  diagnostic: EditorSchemaValidationDiagnostic
): EditorSchemaValidationDiagnostic =>
  Object.freeze({
    ...(diagnostic.ancestorTypes
      ? {
          ancestorTypes: Object.freeze([...diagnostic.ancestorTypes]),
        }
      : {}),
    code: diagnostic.code,
    message: diagnostic.message,
    ...(diagnostic.nodeType === undefined
      ? {}
      : { nodeType: diagnostic.nodeType }),
    ...(diagnostic.parentType === undefined
      ? {}
      : { parentType: diagnostic.parentType }),
    path: Object.freeze([...diagnostic.path]),
    ...(diagnostic.property
      ? { property: freezePropertyContext(diagnostic.property) }
      : {}),
    root: diagnostic.root === 'main' ? null : diagnostic.root,
  });

/** Runtime document/fragment validation error with immutable diagnostics. */
export class EditorSchemaValidationError extends Error {
  readonly [SCHEMA_VALIDATION_ERROR_BRAND] = true;
  readonly diagnostics: readonly EditorSchemaValidationDiagnostic[];

  constructor(
    diagnostics:
      | EditorSchemaValidationDiagnostic
      | readonly EditorSchemaValidationDiagnostic[]
      | string,
    options: Readonly<{ cause?: unknown }> = {}
  ) {
    const input =
      typeof diagnostics === 'string'
        ? [
            {
              code: 'invalid-document' as const,
              message: diagnostics,
              path: [],
              root: null,
            },
          ]
        : Array.isArray(diagnostics)
          ? diagnostics
          : [diagnostics];
    const frozen = Object.freeze(input.map(freezeDiagnostic));

    super(frozen.map(({ message }) => message).join('\n'), options);
    this.name = 'EditorSchemaValidationError';
    this.diagnostics = frozen;
  }
}

/** @internal */
export class EditorNoncanonicalChangeError extends EditorSchemaValidationError {
  readonly [NONCANONICAL_CHANGE_ERROR_BRAND] = true;
  constructor() {
    super('Document changes must already use canonical editor representation.');
    this.name = 'EditorNoncanonicalChangeError';
  }
}

type LegacyElementTypeAlias = Readonly<{
  detail?: string;
  target: string;
}>;

const LEGACY_ELEMENT_TYPE_ALIASES: Readonly<
  Record<string, LegacyElementTypeAlias>
> = {
  a: { target: 'link' },
  code_block: { target: 'codeBlock' },
  column_group: { target: 'columnGroup' },
  h1: { detail: 'with level: 1', target: 'heading' },
  h2: { detail: 'with level: 2', target: 'heading' },
  h3: { detail: 'with level: 3', target: 'heading' },
  h4: { detail: 'with level: 4', target: 'heading' },
  h5: { detail: 'with level: 5', target: 'heading' },
  h6: { detail: 'with level: 6', target: 'heading' },
  hr: { target: 'horizontalRule' },
  img: { target: 'image' },
  inline_equation: { target: 'inlineEquation' },
  td: { target: 'tableCell' },
  th: { detail: 'with header: true', target: 'tableCell' },
  tr: { target: 'tableRow' },
};

/**
 * Format a deterministic unknown-element diagnostic message with targeted
 * remediation hints for renamed v53 types and missing paragraph registration.
 *
 * @internal
 */
export const formatUnknownElementTypeMessage = (
  type: string | null | undefined,
  registeredTypes: ReadonlyMap<string, unknown> | ReadonlySet<string>,
  path?: readonly number[]
): string => {
  const base =
    path === undefined
      ? `Unknown editor element type "${type ?? 'missing'}".`
      : `Unknown editor element type "${type ?? 'missing'}" at [${path}].`;

  if (!type) return base;

  if (type === 'p') {
    return registeredTypes.has('paragraph')
      ? `${base} Use "paragraph" instead of "p" (renamed in v54; migrate legacy values with migrateV54).`
      : `${base} Use "paragraph" instead of "p" (renamed in v54) and ensure ParagraphPlugin (or a "paragraph" element) is registered in the editor schema.`;
  }

  if (type === 'paragraph') {
    return `${base} Ensure ParagraphPlugin (or a "paragraph" element) is registered in the editor schema.`;
  }

  if (Object.hasOwn(LEGACY_ELEMENT_TYPE_ALIASES, type)) {
    const alias = LEGACY_ELEMENT_TYPE_ALIASES[type];

    if (registeredTypes.has(alias.target)) {
      const target = alias.detail
        ? `"${alias.target}" (${alias.detail})`
        : `"${alias.target}"`;

      return `${base} Use ${target} instead of "${type}" (renamed in v54; migrate legacy values with migrateV54).`;
    }
  }

  return base;
};

/**
 * Build one deterministic path-aware runtime schema error.
 *
 * @internal
 */
export const createEditorSchemaValidationError = (
  code: EditorSchemaValidationCode,
  message: string,
  location: EditorSchemaValidationLocation,
  options: Readonly<{
    cause?: unknown;
    property?: EditorSchemaValidationPropertyInput;
  }> = {}
) => {
  const candidates = options.property
    ? [...options.property.candidates].sort((left, right) =>
        left.id.localeCompare(right.id)
      )
    : [];

  return new EditorSchemaValidationError(
    {
      ...(location.ancestorTypes
        ? { ancestorTypes: location.ancestorTypes }
        : {}),
      code,
      message,
      ...(location.nodeType === undefined
        ? {}
        : { nodeType: location.nodeType }),
      ...(location.parentType === undefined
        ? {}
        : { parentType: location.parentType }),
      path: location.path,
      ...(options.property
        ? {
            property: {
              plugins: candidates.map(({ owner }) => owner),
              ids: candidates.map(({ id }) => id),
              key: options.property.key,
              placement: options.property.placement,
              targets: candidates.map(({ target }) => target),
            },
          }
        : {}),
      root: location.root,
    },
    { cause: options.cause }
  );
};
