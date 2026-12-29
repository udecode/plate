import { resolvePositiveIntegerLimits } from '../interchange/conversion-laws';
import type { Root } from './mdast';
import type { MarkdownAstDecodeLimits, MarkdownDiagnostic } from './types';

const SIMPLE_CONTAINERS = new Set([
  'blockquote',
  'delete',
  'emphasis',
  'paragraph',
  'root',
  'strong',
  'tableCell',
  'tableRow',
]);

const LITERAL_LEAVES = new Set([
  'html',
  'inlineCode',
  'inlineMath',
  'math',
  'text',
  'toml',
  'yaml',
]);

type UniformNodeSpec = Readonly<{
  hasChildren?: true;
  hasReferenceType?: true;
  optionalBooleans?: readonly string[];
  optionalNullableBooleans?: readonly string[];
  optionalNullableStrings?: readonly string[];
  optionalStrings?: readonly string[];
  requiredStrings?: readonly string[];
}>;

const UNIFORM_NODE_SPECS: Record<string, UniformNodeSpec> = {
  code: {
    optionalNullableStrings: ['lang', 'meta'],
    requiredStrings: ['value'],
  },
  definition: {
    optionalNullableStrings: ['label', 'title'],
    requiredStrings: ['identifier', 'url'],
  },
  footnoteDefinition: {
    hasChildren: true,
    optionalNullableStrings: ['label'],
    requiredStrings: ['identifier'],
  },
  footnoteReference: {
    optionalNullableStrings: ['label'],
    requiredStrings: ['identifier'],
  },
  image: {
    optionalNullableStrings: ['alt', 'title'],
    requiredStrings: ['url'],
  },
  imageReference: {
    hasReferenceType: true,
    optionalNullableStrings: ['alt', 'label'],
    requiredStrings: ['identifier'],
  },
  link: {
    hasChildren: true,
    optionalNullableStrings: ['title'],
    requiredStrings: ['url'],
  },
  linkReference: {
    hasChildren: true,
    hasReferenceType: true,
    optionalNullableStrings: ['label'],
    requiredStrings: ['identifier'],
  },
  listItem: {
    hasChildren: true,
    optionalNullableBooleans: ['checked', 'spread'],
  },
  wikilink: {
    optionalBooleans: ['embed'],
    optionalStrings: ['alias', 'blockId', 'heading'],
    requiredStrings: ['target'],
  },
};

type CloneFrame =
  | Readonly<{
      depth: number;
      expectedChildType?: string;
      kind: 'enter';
      parentChildren: unknown[];
      raw: unknown;
    }>
  | Readonly<{
      kind: 'exit';
      node: object;
    }>;

type ClonedMdastResult = Readonly<{
  characters: number;
  root: Root;
}>;

/** Replaces the lone surrogates in every string of a cloned tree. */
const makeWellFormed = (value: object): void => {
  const stack = [value as Record<string, unknown>];

  for (let next = stack.pop(); next; next = stack.pop()) {
    for (const [key, child] of Object.entries(next)) {
      if (typeof child === 'string') next[key] = child.toWellFormed();
      else if (child && typeof child === 'object') {
        stack.push(child as Record<string, unknown>);
      }
    }
  }
};

const cloneUniformNode = (
  obj: Record<string, unknown>,
  type: string,
  spec: UniformNodeSpec,
  checkNodes: (delta: number) => boolean,
  addChars: (value: string | null | undefined) => boolean
): Readonly<{
  cloned: Record<string, unknown>;
  rawChildren: unknown[] | null;
}> | null => {
  const cloned: Record<string, unknown> = { type };

  for (const key of spec.requiredStrings ?? []) {
    const value = requireString(obj, key, type);

    if (!addChars(value)) return null;
    cloned[key] = value;
  }
  for (const key of spec.optionalNullableStrings ?? []) {
    const value = readOptionalString(obj, key, type, true);

    if (!addChars(value)) return null;
    if (value !== undefined) cloned[key] = value;
  }
  for (const key of spec.optionalStrings ?? []) {
    const value = readOptionalString(obj, key, type, false);

    if (!addChars(value)) return null;
    if (value !== undefined) cloned[key] = value;
  }
  for (const key of spec.optionalNullableBooleans ?? []) {
    const value = readOptionalBoolean(obj, key, type, true);

    if (value !== undefined) cloned[key] = value;
  }
  for (const key of spec.optionalBooleans ?? []) {
    const value = readOptionalBoolean(obj, key, type, false);

    if (value !== undefined) cloned[key] = value;
  }
  if (spec.hasReferenceType) {
    const referenceType = optionalReferenceType(obj, type);

    if (referenceType !== undefined) cloned.referenceType = referenceType;
  }
  let rawChildren: unknown[] | null = null;

  if (spec.hasChildren) {
    rawChildren = readBoundedDenseArray(
      readOwn(obj, 'children'),
      `Markdown AST "${type}" children`,
      checkNodes
    );
    if (!rawChildren) return null;
    cloned.children = [];
  }

  return { cloned, rawChildren };
};

/**
 * Validate and deep-clone an untrusted `mdast.Root` iteratively into fresh
 * plain objects without mutating caller inputs. Strips `data` and `position`,
 * rejects non-plain objects, malformed per-kind shapes, getters, and cycles
 * with `TypeError`, and enforces `maxNodes` (including projected padded table
 * cells, attributes, and alignments), `maxDepth`, and `maxCharacters` with
 * `markdown-limit-exceeded` diagnostics.
 */
export const cloneValidatedMdast = (
  root: unknown,
  limits: MarkdownAstDecodeLimits,
  lossPolicy: 'allow' | 'reject',
  report: (diagnostic: MarkdownDiagnostic) => void
): ClonedMdastResult | null => {
  const rootObj = assertMdastRootShape(root);

  let totalNodes = 0;
  let totalCharacters = 0;
  let isMalformed = false;

  const checkNodes = (delta: number): boolean => {
    totalNodes += delta;
    if (totalNodes > limits.maxNodes) {
      report({
        actual: totalNodes,
        code: 'markdown-limit-exceeded',
        limit: 'maxNodes',
        maximum: limits.maxNodes,
        message: `Markdown AST exceeds ${limits.maxNodes} syntax nodes.`,
        severity: 'error',
      });

      return false;
    }

    return true;
  };

  const addChars = (value: string | null | undefined): boolean => {
    if (!value) return true;
    isMalformed ||= !value.isWellFormed();
    totalCharacters += value.length;
    if (totalCharacters > limits.maxCharacters) {
      report({
        actual: totalCharacters,
        code: 'markdown-limit-exceeded',
        limit: 'maxCharacters',
        maximum: limits.maxCharacters,
        message: `Markdown AST exceeds ${limits.maxCharacters} characters.`,
        severity: 'error',
      });

      return false;
    }

    return true;
  };

  if (!checkNodes(1)) return null;

  const ancestors = new Set<object>();
  const holder: unknown[] = [];
  const stack: CloneFrame[] = [
    { depth: 0, kind: 'enter', parentChildren: holder, raw: rootObj },
  ];

  while (stack.length > 0) {
    const frame = stack.pop();

    if (!frame) break;
    if (frame.kind === 'exit') {
      ancestors.delete(frame.node);
      continue;
    }

    const obj = assertPlainObject(frame.raw, 'Markdown AST node');

    if (ancestors.has(obj)) {
      throw new TypeError('Markdown AST cannot contain cycles.');
    }
    if (frame.depth > limits.maxDepth) {
      report({
        actual: frame.depth,
        code: 'markdown-limit-exceeded',
        limit: 'maxDepth',
        maximum: limits.maxDepth,
        message: `Markdown AST depth exceeds ${limits.maxDepth}.`,
        severity: 'error',
      });

      return null;
    }

    const type = readOwn(obj, 'type');

    if (typeof type !== 'string' || type.length === 0) {
      throw new TypeError(
        'Markdown AST node requires a non-empty string "type".'
      );
    }
    if (!addChars(type)) return null;
    if (frame.expectedChildType && type !== frame.expectedChildType) {
      throw new TypeError(
        `Markdown AST expected "${frame.expectedChildType}" child, got "${type}".`
      );
    }

    let cloned: Record<string, unknown>;
    let rawChildren: unknown[] | null = null;
    let nextExpectedChildType: string | undefined;

    if (SIMPLE_CONTAINERS.has(type)) {
      rawChildren = readBoundedDenseArray(
        readOwn(obj, 'children'),
        `Markdown AST "${type}" children`,
        checkNodes
      );
      if (!rawChildren) return null;
      cloned = { children: [], type };
    } else if (LITERAL_LEAVES.has(type)) {
      const value = requireString(obj, 'value', type);

      if (!addChars(value)) return null;
      cloned = { type, value };
    } else if (type === 'break' || type === 'thematicBreak') {
      cloned = { type };
    } else if (Object.hasOwn(UNIFORM_NODE_SPECS, type)) {
      const uniform = cloneUniformNode(
        obj,
        type,
        UNIFORM_NODE_SPECS[type],
        checkNodes,
        addChars
      );

      if (!uniform) return null;
      ({ cloned, rawChildren } = uniform);
    } else {
      switch (type) {
        case 'heading': {
          const depth = readOwn(obj, 'depth');

          if (
            typeof depth !== 'number' ||
            !Number.isInteger(depth) ||
            depth < 1 ||
            depth > 6
          ) {
            throw new TypeError(
              'Markdown AST "heading" node requires integer "depth" between 1 and 6.'
            );
          }
          rawChildren = readBoundedDenseArray(
            readOwn(obj, 'children'),
            'Markdown AST "heading" children',
            checkNodes
          );
          if (!rawChildren) return null;
          cloned = { children: [], depth, type };
          break;
        }
        case 'list': {
          const ordered = readOptionalBoolean(obj, 'ordered', type, true);
          const spread = readOptionalBoolean(obj, 'spread', type, true);
          const start = readOwn(obj, 'start');

          if (
            start !== undefined &&
            start !== null &&
            (typeof start !== 'number' || !Number.isSafeInteger(start))
          ) {
            throw new TypeError(
              'Markdown AST "list" node "start" must be a safe integer or null.'
            );
          }
          rawChildren = readBoundedDenseArray(
            readOwn(obj, 'children'),
            'Markdown AST "list" children',
            checkNodes
          );
          if (!rawChildren) return null;
          nextExpectedChildType = 'listItem';
          cloned = {
            children: [],
            ...(ordered === undefined ? {} : { ordered }),
            ...(spread === undefined ? {} : { spread }),
            ...(start === undefined ? {} : { start }),
            type,
          };
          break;
        }
        case 'mdxJsxFlowElement':
        case 'mdxJsxTextElement': {
          const name = readOptionalString(obj, 'name', type, true);

          if (name === undefined) {
            throw new TypeError(
              `Markdown AST "${type}" node requires string or null "name".`
            );
          }
          if (!addChars(name)) return null;
          const attributes = cloneMdxAttributes(
            readOwn(obj, 'attributes'),
            type,
            checkNodes,
            addChars
          );

          if (!attributes) return null;
          rawChildren = readBoundedDenseArray(
            readOwn(obj, 'children'),
            `Markdown AST "${type}" children`,
            checkNodes
          );
          if (!rawChildren) return null;
          cloned = { attributes, children: [], name, type };
          break;
        }
        case 'table': {
          const table = cloneTableNode(
            obj,
            limits,
            () => totalNodes,
            checkNodes
          );

          if (!table) return null;
          ({ cloned, rawChildren } = table);
          nextExpectedChildType = 'tableRow';
          break;
        }
        default: {
          // Unknown valid node kinds reduce to `{ type }` so untrusted fields
          // never reach decoders; `convertNodesDeserialize` reports them.
          const rawUnknownChildren = readOwn(obj, 'children');

          if (
            rawUnknownChildren !== undefined &&
            !readBoundedDenseArray(
              rawUnknownChildren,
              `Markdown AST "${type}" children`,
              checkNodes
            )
          ) {
            return null;
          }
          cloned = { type };
          break;
        }
      }
    }

    if (type === 'tableRow') {
      nextExpectedChildType = 'tableCell';
    }

    frame.parentChildren.push(cloned);

    if (rawChildren && rawChildren.length > 0) {
      ancestors.add(obj);
      stack.push({ kind: 'exit', node: obj });
      const targetChildren = cloned.children as unknown[];

      for (let index = rawChildren.length - 1; index >= 0; index--) {
        stack.push({
          depth: frame.depth + 1,
          expectedChildType: nextExpectedChildType,
          kind: 'enter',
          parentChildren: targetChildren,
          raw: rawChildren[index],
        });
      }
    }
  }

  if (isMalformed) {
    report({
      code: 'markdown-malformed-text',
      impact: 'lossy',
      message:
        'Markdown AST has a lone UTF-16 surrogate, which U+FFFD replaces.',
      severity: lossPolicy === 'allow' ? 'warning' : 'error',
    });
    makeWellFormed(holder);
  }

  return {
    characters: totalCharacters,
    root: (holder[0] as Root | undefined) ?? {
      children: [],
      type: 'root',
    },
  };
};

const MAX_MDAST_DECODE_DEPTH = 512;

const DEFAULT_MDAST_DECODE_LIMITS: MarkdownAstDecodeLimits = Object.freeze({
  maxCharacters: 5_000_000,
  maxDepth: 256,
  maxNodes: 100_000,
});

export const resolveMdastDecodeLimits = (
  overrides?: Partial<MarkdownAstDecodeLimits>
): MarkdownAstDecodeLimits => {
  const resolved = resolvePositiveIntegerLimits(
    DEFAULT_MDAST_DECODE_LIMITS,
    overrides,
    {
      invalidLimit: (key) =>
        `Markdown AST decode limit "${key}" must be a positive safe integer.`,
      notObject: 'Markdown AST decode limits must be an object.',
    }
  );

  if (resolved.maxDepth > MAX_MDAST_DECODE_DEPTH) {
    throw new TypeError(
      `Markdown AST decode limit "maxDepth" cannot exceed ${MAX_MDAST_DECODE_DEPTH}.`
    );
  }

  return resolved;
};

const VALID_TABLE_ALIGNS = new Set<string | null>([
  'center',
  'left',
  'right',
  null,
]);

const VALID_REFERENCE_TYPES = new Set(['collapsed', 'full', 'shortcut']);

const assertPlainObject = (
  value: unknown,
  label: string
): Record<string, unknown> => {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    throw new TypeError(`${label} must be a plain object.`);
  }
  const proto: unknown = Object.getPrototypeOf(value);

  if (proto !== null && Object.getPrototypeOf(proto) !== null) {
    throw new TypeError(`${label} must be a plain object.`);
  }
  const obj = value as Record<string, unknown>;

  for (const key of Object.keys(obj)) {
    const descriptor = Object.getOwnPropertyDescriptor(obj, key);

    if (descriptor && !('value' in descriptor)) {
      throw new TypeError(
        `${label} property "${key}" must be an own data property.`
      );
    }
  }

  return obj;
};

const readOwn = (obj: Record<string, unknown>, key: string): unknown => {
  const descriptor = Object.getOwnPropertyDescriptor(obj, key);

  if (!descriptor) return undefined;
  if (!('value' in descriptor)) {
    throw new TypeError(
      `Markdown AST property "${key}" must be an own data property.`
    );
  }

  return descriptor.value;
};

const copyDenseArray = (value: unknown, label: string): unknown[] => {
  if (!Array.isArray(value)) {
    throw new TypeError(`${label} must be an array.`);
  }
  const copied: unknown[] = [];

  for (let index = 0; index < value.length; index++) {
    const descriptor = Object.getOwnPropertyDescriptor(value, index);

    if (!descriptor || !('value' in descriptor)) {
      throw new TypeError(
        descriptor
          ? `${label} element at index ${index} must be an own data property.`
          : `${label} must be a dense array.`
      );
    }
    copied.push(descriptor.value);
  }

  return copied;
};

const readBoundedDenseArray = (
  value: unknown,
  label: string,
  checkNodes: (delta: number) => boolean
): unknown[] | null => {
  if (!Array.isArray(value)) {
    throw new TypeError(`${label} must be an array.`);
  }
  if (!checkNodes(value.length)) return null;

  return copyDenseArray(value, label);
};

const requireString = (
  obj: Record<string, unknown>,
  key: string,
  nodeType: string
): string => {
  const value = readOwn(obj, key);

  if (typeof value !== 'string') {
    throw new TypeError(
      `Markdown AST "${nodeType}" node requires string "${key}".`
    );
  }

  return value;
};

const readOptionalString = (
  obj: Record<string, unknown>,
  key: string,
  nodeType: string,
  nullable = false
): string | null | undefined => {
  const value = readOwn(obj, key);

  if (
    value === undefined ||
    typeof value === 'string' ||
    (nullable && value === null)
  ) {
    return value;
  }

  throw new TypeError(
    `Markdown AST "${nodeType}" node "${key}" must be a string${nullable ? ' or null' : ''}.`
  );
};

const readOptionalBoolean = (
  obj: Record<string, unknown>,
  key: string,
  nodeType: string,
  nullable = false
): boolean | null | undefined => {
  const value = readOwn(obj, key);

  if (
    value === undefined ||
    typeof value === 'boolean' ||
    (nullable && value === null)
  ) {
    return value;
  }

  throw new TypeError(
    `Markdown AST "${nodeType}" node "${key}" must be a boolean${nullable ? ' or null' : ''}.`
  );
};

const optionalReferenceType = (
  obj: Record<string, unknown>,
  nodeType: string
): 'collapsed' | 'full' | 'shortcut' | undefined => {
  const value = readOwn(obj, 'referenceType');

  if (value === undefined) return undefined;
  if (typeof value === 'string' && VALID_REFERENCE_TYPES.has(value)) {
    return value as 'collapsed' | 'full' | 'shortcut';
  }

  throw new TypeError(
    `Markdown AST "${nodeType}" node "referenceType" must be "shortcut", "collapsed", or "full".`
  );
};

const cloneMdxAttributes = (
  raw: unknown,
  nodeType: string,
  checkNodes: (delta: number) => boolean,
  addChars: (value: string) => boolean
): unknown[] | null => {
  const list = readBoundedDenseArray(
    raw,
    `Markdown AST "${nodeType}" node "attributes"`,
    checkNodes
  );

  if (!list) return null;
  const cloned: unknown[] = [];

  for (const entry of list) {
    const attr = assertPlainObject(
      entry,
      `Markdown AST "${nodeType}" attribute`
    );
    const attrType = readOwn(attr, 'type');

    if (attrType === 'mdxJsxExpressionAttribute') {
      const value = requireString(attr, 'value', attrType);

      if (!addChars(value)) return null;
      cloned.push({ type: 'mdxJsxExpressionAttribute', value });
      continue;
    }
    if (attrType !== 'mdxJsxAttribute') {
      throw new TypeError(
        `Markdown AST "${nodeType}" attribute must have type "mdxJsxAttribute" or "mdxJsxExpressionAttribute".`
      );
    }
    const name = requireString(attr, 'name', 'mdxJsxAttribute');

    if (!addChars(name)) return null;
    const rawValue = readOwn(attr, 'value');

    if (rawValue === undefined || rawValue === null) {
      cloned.push(
        rawValue === null
          ? { name, type: 'mdxJsxAttribute', value: null }
          : { name, type: 'mdxJsxAttribute' }
      );
      continue;
    }
    if (typeof rawValue === 'string') {
      if (!addChars(rawValue)) return null;
      cloned.push({ name, type: 'mdxJsxAttribute', value: rawValue });
      continue;
    }
    const expr = assertPlainObject(
      rawValue,
      `Markdown AST "${nodeType}" attribute value`
    );

    if (readOwn(expr, 'type') !== 'mdxJsxAttributeValueExpression') {
      throw new TypeError(
        `Markdown AST "${nodeType}" attribute "${name}" value must be a string, null, or mdxJsxAttributeValueExpression.`
      );
    }
    const exprValue = requireString(
      expr,
      'value',
      'mdxJsxAttributeValueExpression'
    );

    if (!addChars(exprValue)) return null;
    cloned.push({
      name,
      type: 'mdxJsxAttribute',
      value: { type: 'mdxJsxAttributeValueExpression', value: exprValue },
    });
  }

  return cloned;
};

export const assertMdastRootShape = (
  root: unknown
): Record<string, unknown> => {
  const rootObj = assertPlainObject(root, 'Markdown AST root');

  if (readOwn(rootObj, 'type') !== 'root') {
    throw new TypeError('Markdown AST root must have type "root".');
  }
  if (!Array.isArray(readOwn(rootObj, 'children'))) {
    throw new TypeError('Markdown AST root children must be an array.');
  }

  return rootObj;
};

const cloneTableNode = (
  obj: Record<string, unknown>,
  limits: MarkdownAstDecodeLimits,
  getTotalNodes: () => number,
  checkNodes: (delta: number) => boolean
): Readonly<{
  cloned: Record<string, unknown>;
  rawChildren: unknown[];
}> | null => {
  const rawAlign = readOwn(obj, 'align');
  let align: Array<'center' | 'left' | 'right' | null> | null | undefined;

  if (rawAlign !== undefined && rawAlign !== null) {
    const alignList = readBoundedDenseArray(
      rawAlign,
      'Markdown AST "table" align',
      checkNodes
    );

    if (!alignList) return null;
    align = alignList.map((entry) => {
      if (
        (typeof entry === 'string' || entry === null) &&
        VALID_TABLE_ALIGNS.has(entry)
      ) {
        return entry as 'center' | 'left' | 'right' | null;
      }
      throw new TypeError(
        'Markdown AST "table" align entries must be "left", "center", "right", or null.'
      );
    });
  } else {
    align = rawAlign;
  }
  const rawChildren = readBoundedDenseArray(
    readOwn(obj, 'children'),
    'Markdown AST "table" children',
    checkNodes
  );

  if (!rawChildren) return null;
  // Count projected padded cells before decoding so ragged tables
  // cannot bypass `maxNodes` during row padding in `BaseTablePlugin`.
  let maxRowWidth = 0;
  let actualCells = 0;

  for (const rawRow of rawChildren) {
    const rowObj = assertPlainObject(rawRow, 'Markdown AST "tableRow" node');

    if (readOwn(rowObj, 'type') !== 'tableRow') {
      throw new TypeError(
        `Markdown AST expected "tableRow" child, got "${String(readOwn(rowObj, 'type'))}".`
      );
    }
    const rawRowCells = readOwn(rowObj, 'children');

    if (!Array.isArray(rawRowCells)) {
      throw new TypeError('Markdown AST "tableRow" children must be an array.');
    }
    actualCells += rawRowCells.length;
    if (getTotalNodes() + actualCells > limits.maxNodes) {
      checkNodes(actualCells);

      return null;
    }
    if (rawRowCells.length > maxRowWidth) {
      maxRowWidth = rawRowCells.length;
    }
  }
  const extraPaddedCells = rawChildren.length * maxRowWidth - actualCells;

  if (extraPaddedCells > 0 && !checkNodes(extraPaddedCells)) {
    return null;
  }

  return {
    cloned: {
      ...(align === undefined ? {} : { align }),
      children: [],
      type: 'table',
    },
    rawChildren,
  };
};
