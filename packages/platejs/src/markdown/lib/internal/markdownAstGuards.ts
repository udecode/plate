import { resolvePositiveIntegerLimits } from '../../../interchange/conversion-laws';
import type { MarkdownAstDecodeLimits } from '../types';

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

export const assertPlainObject = (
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

export const readOwn = (obj: Record<string, unknown>, key: string): unknown => {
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

export const readBoundedDenseArray = (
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

export const requireString = (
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

export const readOptionalString = (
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

export const readOptionalBoolean = (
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

export const optionalReferenceType = (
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

export const cloneMdxAttributes = (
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

export const cloneTableNode = (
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
