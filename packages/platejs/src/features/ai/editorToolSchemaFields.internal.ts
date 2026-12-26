import { isPlainObj as isPlainRecord } from '../../core/plugin-utils';
import type { ShortToolName } from './editorAgentDispatcher.internal';
import type {
  EditorAgentAccess,
  EditorBlockToolSchema,
  EditorToolAnnotation,
} from './editorAgentTypes.internal';

export const DEFAULT_PREFIX = 'editor';
export const MAX_TOOL_NAME_LENGTH = 64;
export const MAX_BATCH_EDITS = 50;
export const MIN_INK_MAX_SIDE = 256;
export const MAX_INK_MAX_SIDE = 2048;

const PREFIX_RE = /^[A-Za-z0-9_-]+$/;
const MAX_BLOCK_INPUT_DEPTH = 24;
const MAX_BLOCK_INPUT_BYTES = 131_072;

export const RESERVED_STRUCTURED_BLOCK_KEYS = new Set([
  '__proto__',
  'authored',
  'children',
  'constructor',
  'id',
  'locked',
  'prototype',
  'type',
]);

export const EDIT_DELIVERIES = Object.freeze(['direct', 'suggest'] as const);
export type SuggestEditMode =
  | 'delete'
  | 'insert_after'
  | 'insert_before'
  | 'replace';
const SUGGEST_EDIT_MODES = Object.freeze([
  'replace',
  'insert_before',
  'insert_after',
  'delete',
] as const);

export const COMMENT_STATUSES = Object.freeze([
  'all',
  'open',
  'resolved',
] as const);
export const COMMENT_KINDS = Object.freeze([
  'answer',
  'note',
  'question',
] as const);
export const COMMENT_ACTIONS = Object.freeze([
  'create',
  'reply',
  'edit',
  'delete',
  'resolve',
  'reopen',
] as const);

export const READ_ANNOTATION: EditorToolAnnotation = Object.freeze({
  consequentialHint: false,
  readOnlyHint: true,
  untrustedContentHint: true,
});

export const WRITE_ANNOTATION: EditorToolAnnotation = Object.freeze({
  consequentialHint: true,
  readOnlyHint: false,
  untrustedContentHint: true,
});

export { isPlainRecord };

const isPositiveInteger = (value: unknown): value is number =>
  typeof value === 'number' && Number.isInteger(value) && value >= 1;

export const parseCursorIndex = (cursor: unknown): number | null => {
  if (cursor === undefined) return 0;
  if (typeof cursor !== 'string' || !/^\d+$/.test(cursor)) return null;

  const parsed = Number.parseInt(cursor, 10);

  return Number.isSafeInteger(parsed) && parsed >= 0 ? parsed : null;
};

export const isSuggestEditMode = (value: unknown): value is SuggestEditMode =>
  value === 'replace' ||
  value === 'insert_before' ||
  value === 'insert_after' ||
  value === 'delete';

export const validateAccess = (access: unknown): EditorAgentAccess => {
  if (access === undefined) return 'suggest';
  if (access === 'edit' || access === 'suggest') return access;

  const formatted = typeof access === 'string' ? `"${access}"` : typeof access;

  throw new TypeError(
    `Invalid editor agent access (${formatted}). Expected "suggest" or "edit".`
  );
};

export const validatePrefix = (prefix: string): string => {
  if (!prefix || !PREFIX_RE.test(prefix)) {
    throw new TypeError(
      `Invalid editor tool prefix "${prefix}". Prefix must match /^[A-Za-z0-9_-]+$/.`
    );
  }

  return prefix;
};

export type FieldDef = Readonly<{
  schema: Readonly<Record<string, unknown>>;
  validate: (value: unknown, field: string) => string | null;
}>;

const formatQuotedList = (values: readonly string[]): string =>
  values.length === 2
    ? `"${values[0]}" or "${values[1]}"`
    : `${values
        .slice(0, -1)
        .map((v) => `"${v}"`)
        .join(', ')}, or "${values.at(-1)}"`;

export const sStr = (
  opts: Readonly<{
    cursor?: boolean;
    description?: string;
    minLength?: number;
    trimNonEmpty?: boolean;
  }> = {}
): FieldDef => ({
  schema: Object.freeze({
    ...(opts.description ? { description: opts.description } : {}),
    ...(opts.minLength !== undefined ? { minLength: opts.minLength } : {}),
    type: 'string',
  }),
  validate: (value, field) => {
    if (opts.cursor) {
      return parseCursorIndex(value) === null
        ? `${field} must be a non-negative integer string.`
        : null;
    }
    if (opts.trimNonEmpty) {
      return typeof value !== 'string' || value.trim().length === 0
        ? `${field} must be a non-empty string.`
        : null;
    }
    if (opts.minLength !== undefined && opts.minLength >= 1) {
      return typeof value !== 'string' || value.length < opts.minLength
        ? `${field} must be a non-empty string.`
        : null;
    }

    return typeof value !== 'string' ? `${field} must be a string.` : null;
  },
});

export const sInt = (
  opts: Readonly<{ max?: number; min: number }>
): FieldDef => ({
  schema: Object.freeze({
    ...(opts.max !== undefined ? { maximum: opts.max } : {}),
    minimum: opts.min,
    type: 'integer',
  }),
  validate: (value, field) => {
    if (
      typeof value !== 'number' ||
      !Number.isInteger(value) ||
      value < opts.min ||
      (opts.max !== undefined && value > opts.max)
    ) {
      if (opts.max !== undefined) {
        return `${field} must be an integer between ${opts.min} and ${opts.max}.`;
      }

      return opts.min === 1
        ? `${field} must be a positive integer.`
        : `${field} must be a non-negative integer.`;
    }

    return null;
  },
});

export const sBool = (): FieldDef => ({
  schema: Object.freeze({ type: 'boolean' }),
  validate: (value, field) =>
    typeof value !== 'boolean' ? `${field} must be a boolean.` : null,
});

export const sEnum = (values: readonly string[]): FieldDef => ({
  schema: Object.freeze({ enum: values, type: 'string' }),
  validate: (value, field) =>
    typeof value === 'string' && values.includes(value)
      ? null
      : `${field} must be ${formatQuotedList(values)}.`,
});

export const sStrArr = (
  opts: Readonly<{ itemMinLength?: number; minItems?: number }> = {}
): FieldDef => ({
  schema: Object.freeze({
    items: Object.freeze({
      ...(opts.itemMinLength !== undefined
        ? { minLength: opts.itemMinLength }
        : {}),
      type: 'string',
    }),
    ...(opts.minItems !== undefined ? { minItems: opts.minItems } : {}),
    type: 'array',
  }),
  validate: (value, field) => {
    if (
      !Array.isArray(value) ||
      (opts.minItems !== undefined && value.length < opts.minItems) ||
      value.some((id) => typeof id !== 'string' || id.length === 0)
    ) {
      return opts.minItems !== undefined && opts.minItems >= 1
        ? `${field} must be a non-empty array of strings.`
        : `${field} must be an array of non-empty strings.`;
    }

    return null;
  },
});

export const sStrRecord = (): FieldDef => ({
  schema: Object.freeze({
    additionalProperties: Object.freeze({ minLength: 1, type: 'string' }),
    type: 'object',
  }),
  validate: (value, field) => {
    if (!isPlainRecord(value)) {
      return `${field} must be an object mapping blockId to revision.`;
    }
    for (const [key, entry] of Object.entries(value)) {
      if (key.length === 0 || typeof entry !== 'string' || entry.length === 0) {
        return `${field} entries must map non-empty blockIds to non-empty revision strings.`;
      }
    }

    return null;
  },
});

export const EDITOR_ID_FIELD = sStr({
  description: 'Target editor identifier when multiple editors are registered.',
});

export type ToolSpec = Readonly<{
  check?: (
    input: Readonly<Record<string, unknown>>,
    blocks?: Readonly<Record<string, EditorBlockToolSchema>>
  ) => string | null;
  description: string;
  fields: Readonly<Record<string, FieldDef>>;
  required?: readonly string[];
  shortName: ShortToolName;
  title: string;
  writes: boolean;
}>;

export const buildSchemaFromFields = (
  fields: Readonly<Record<string, FieldDef>>,
  required?: readonly string[]
): Readonly<Record<string, unknown>> =>
  Object.freeze({
    additionalProperties: false,
    properties: Object.freeze(
      Object.fromEntries(
        Object.entries(fields).map(([key, def]) => [key, def.schema])
      )
    ),
    ...(required && required.length > 0
      ? { required: Object.freeze([...required]) }
      : {}),
    type: 'object',
  });

export const validateAllowedKeys = (
  input: Readonly<Record<string, unknown>>,
  allowed: Readonly<Record<string, unknown>> | ReadonlySet<string>,
  prefix = ''
): string | null => {
  for (const key of Object.keys(input)) {
    if (input[key] === undefined) continue;
    const ok =
      allowed instanceof Set ? allowed.has(key) : Object.hasOwn(allowed, key);
    if (!ok) {
      return `No step ran: unknown property "${prefix}${key}".`;
    }
  }

  return null;
};

export const validateFields = (
  spec: ToolSpec,
  input: Readonly<Record<string, unknown>>,
  blocks?: Readonly<Record<string, EditorBlockToolSchema>>
): string | null => {
  const unknownError = validateAllowedKeys(input, spec.fields);
  if (unknownError) return unknownError;

  const requiredSet = spec.required ? new Set(spec.required) : null;

  for (const [key, def] of Object.entries(spec.fields)) {
    if (key === 'editorId') continue;
    const value = input[key];

    if (value === undefined) {
      if (requiredSet?.has(key)) {
        const msg = def.validate(value, key);

        if (msg) return `No step ran: ${msg}`;
      }
      continue;
    }

    const msg = def.validate(value, key);

    if (msg) return `No step ran: ${msg}`;
  }

  return spec.check ? spec.check(input, blocks) : null;
};

const validateBoundedBlockValue = (
  value: unknown,
  label: string
): string | null => {
  const seen = new Set<object>();
  let bytes = 0;

  const addBytes = (delta: number): string | null => {
    bytes += delta;

    return bytes > MAX_BLOCK_INPUT_BYTES
      ? `No step ran: ${label}block.input exceeds ${MAX_BLOCK_INPUT_BYTES} bytes.`
      : null;
  };

  const visit = (current: unknown, depth: number): string | null => {
    if (depth > MAX_BLOCK_INPUT_DEPTH) {
      return `No step ran: ${label}block.input exceeds max depth ${MAX_BLOCK_INPUT_DEPTH}.`;
    }
    if (current === null || current === undefined) return addBytes(4);

    const kind = typeof current;

    if (kind === 'string') return addBytes((current as string).length + 2);
    if (kind === 'number') {
      if (!Number.isFinite(current)) {
        return `No step ran: ${label}block.input contains a non-finite number.`;
      }

      return addBytes(8);
    }
    if (kind === 'boolean') return addBytes(5);
    if (kind !== 'object') {
      return `No step ran: ${label}block.input must contain JSON-compatible values only.`;
    }
    if (seen.has(current)) {
      return `No step ran: ${label}block.input must not contain circular references.`;
    }
    seen.add(current);

    try {
      if (Array.isArray(current)) {
        bytes += 2;
        for (const item of current) {
          const err = visit(item, depth + 1);

          if (err) return err;
        }

        return null;
      }

      bytes += 2;
      for (const [key, entry] of Object.entries(current)) {
        const err = addBytes(key.length + 3) ?? visit(entry, depth + 1);

        if (err) return err;
      }

      return null;
    } finally {
      seen.delete(current);
    }
  };

  return visit(value, 0);
};

export const buildBlockPayloadSchema = (
  blocks?: Readonly<Record<string, EditorBlockToolSchema>>
): Readonly<Record<string, unknown>> | null => {
  if (!blocks) return null;

  const entries = Object.entries(blocks).toSorted(([left], [right]) =>
    left.localeCompare(right)
  );

  if (entries.length === 0) return null;

  const makeEntrySchema = (blockType: string, schema: EditorBlockToolSchema) =>
    Object.freeze({
      additionalProperties: false,
      ...(schema.description ? { description: schema.description } : {}),
      properties: Object.freeze({
        input: schema.inputSchema,
        type: Object.freeze({
          enum: Object.freeze([blockType]),
          type: 'string',
        }),
      }),
      required: Object.freeze(['type', 'input']),
      type: 'object',
    });

  if (entries.length === 1) {
    const first = entries[0];

    return first ? makeEntrySchema(first[0], first[1]) : null;
  }

  return Object.freeze({
    oneOf: Object.freeze(
      entries.map(([blockType, schema]) => makeEntrySchema(blockType, schema))
    ),
  });
};

export const EDIT_ITEM_SCHEMA = Object.freeze({
  additionalProperties: false,
  properties: Object.freeze({
    blockId: Object.freeze({ minLength: 1, type: 'string' }),
    expectedRevision: Object.freeze({ minLength: 1, type: 'string' }),
    markdown: Object.freeze({ type: 'string' }),
    mode: Object.freeze({ enum: SUGGEST_EDIT_MODES, type: 'string' }),
    newText: Object.freeze({ type: 'string' }),
    occurrence: Object.freeze({ minimum: 1, type: 'integer' }),
    oldText: Object.freeze({ type: 'string' }),
  }),
  required: Object.freeze(['blockId', 'expectedRevision']),
  type: 'object',
});

export const buildEditItemSchema = (
  blocks?: Readonly<Record<string, EditorBlockToolSchema>>
): Readonly<Record<string, unknown>> => {
  const blockSchema = buildBlockPayloadSchema(blocks);

  if (!blockSchema) return EDIT_ITEM_SCHEMA;

  return Object.freeze({
    additionalProperties: false,
    properties: Object.freeze({
      ...EDIT_ITEM_SCHEMA.properties,
      block: blockSchema,
    }),
    required: EDIT_ITEM_SCHEMA.required,
    type: 'object',
  });
};

const validateEditBlockPayload = (
  rawBlock: unknown,
  label: string,
  blocks?: Readonly<Record<string, EditorBlockToolSchema>>
): string | null => {
  if (!blocks || Object.keys(blocks).length === 0) {
    return `No step ran: ${label}block edits are not enabled on this editor agent.`;
  }
  if (!isPlainRecord(rawBlock)) {
    return `No step ran: ${label}block must be an object with type and input.`;
  }
  if (typeof rawBlock.type !== 'string' || rawBlock.type.length === 0) {
    return `No step ran: ${label}block.type must be a non-empty string.`;
  }
  if (!Object.hasOwn(blocks, rawBlock.type)) {
    return `No step ran: ${label}block.type "${rawBlock.type}" is not registered.`;
  }
  if (!Object.hasOwn(rawBlock, 'input') || rawBlock.input === undefined) {
    return `No step ran: ${label}block.input is required.`;
  }
  for (const key of Object.keys(rawBlock)) {
    if (key !== 'type' && key !== 'input') {
      return `No step ran: ${label}block contains unknown property "${key}".`;
    }
  }

  return validateBoundedBlockValue(rawBlock.input, label);
};

export const validateEditPayload = (
  item: Readonly<Record<string, unknown>>,
  label: string,
  blocks?: Readonly<Record<string, EditorBlockToolSchema>>
): string | null => {
  if (typeof item.blockId !== 'string' || item.blockId.length === 0) {
    return `No step ran: ${label}blockId must be a non-empty string.`;
  }
  if (
    typeof item.expectedRevision !== 'string' ||
    item.expectedRevision.length === 0
  ) {
    return `No step ran: ${label}expectedRevision must be a non-empty string.`;
  }

  const mode = item.mode ?? 'replace';

  if (!isSuggestEditMode(mode)) {
    return `No step ran: ${label}mode must be one of replace, insert_before, insert_after, delete.`;
  }

  const hasBlock = item.block !== undefined;
  const hasMarkdown = item.markdown !== undefined;
  const hasRange =
    item.oldText !== undefined ||
    item.newText !== undefined ||
    item.occurrence !== undefined;

  if (mode === 'delete') {
    return hasMarkdown || hasRange || hasBlock
      ? `No step ran: ${label}delete mode does not accept markdown, block, oldText, newText, or occurrence.`
      : null;
  }

  if (mode === 'insert_before' || mode === 'insert_after') {
    if (hasRange) {
      return `No step ran: ${label}${mode} mode does not accept oldText, newText, or occurrence.`;
    }
    if (hasMarkdown === hasBlock) {
      return `No step ran: ${label}${mode} mode requires either non-empty string markdown or block.`;
    }
    if (hasBlock) return validateEditBlockPayload(item.block, label, blocks);

    return typeof item.markdown !== 'string' ||
      item.markdown.trim().length === 0
      ? `No step ran: ${label}${mode} mode requires non-empty string markdown.`
      : null;
  }

  const hasReplaceRange =
    item.oldText !== undefined || item.newText !== undefined;
  const payloadCount =
    Number(hasMarkdown) + Number(hasReplaceRange) + Number(hasBlock);

  if (payloadCount !== 1) {
    return `No step ran: ${label}specify exactly one of markdown, oldText+newText, or block.`;
  }
  if (hasBlock) {
    return item.occurrence !== undefined
      ? `No step ran: ${label}occurrence is only valid with oldText+newText.`
      : validateEditBlockPayload(item.block, label, blocks);
  }
  if (hasMarkdown) {
    if (typeof item.markdown !== 'string') {
      return `No step ran: ${label}markdown must be a string.`;
    }

    return item.occurrence !== undefined
      ? `No step ran: ${label}occurrence is only valid with oldText+newText.`
      : null;
  }
  if (typeof item.oldText !== 'string' || item.oldText.length === 0) {
    return `No step ran: ${label}oldText must be a non-empty string.`;
  }
  if (typeof item.newText !== 'string') {
    return `No step ran: ${label}newText must be a string.`;
  }

  return item.occurrence !== undefined && !isPositiveInteger(item.occurrence)
    ? `No step ran: ${label}occurrence must be a positive integer.`
    : null;
};
