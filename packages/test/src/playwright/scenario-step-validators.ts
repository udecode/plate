export type ValueValidator = (value: unknown) => boolean;

export const isRecord = (value: unknown): value is Record<string, unknown> =>
  value !== null &&
  typeof value === 'object' &&
  !Array.isArray(value) &&
  (Object.getPrototypeOf(value) === Object.prototype ||
    Object.getPrototypeOf(value) === null);

export const readJsonArrayValues = (value: unknown[]): unknown[] | null => {
  if (
    Object.keys(value).length !== value.length ||
    Reflect.ownKeys(value).length !== value.length + 1
  ) {
    return null;
  }

  const values: unknown[] = [];

  for (let index = 0; index < value.length; index++) {
    const descriptor = Object.getOwnPropertyDescriptor(value, index);

    if (!descriptor?.enumerable || !('value' in descriptor)) return null;

    values.push(descriptor.value);
  }

  return values;
};

export const readJsonObjectEntries = (
  value: Record<string, unknown>
): Array<[string, unknown]> | null => {
  const keys = Object.keys(value);

  if (Reflect.ownKeys(value).length !== keys.length) return null;

  const entries: Array<[string, unknown]> = [];

  for (const key of keys) {
    const descriptor = Object.getOwnPropertyDescriptor(value, key);

    if (!descriptor?.enumerable || !('value' in descriptor)) return null;

    entries.push([key, descriptor.value]);
  }

  return entries;
};

const isJsonValue = (
  value: unknown,
  ancestors = new Set<object>()
): boolean => {
  if (
    value === null ||
    typeof value === 'boolean' ||
    typeof value === 'string'
  ) {
    return true;
  }

  if (typeof value === 'number') return Number.isFinite(value);
  if (!value || typeof value !== 'object' || ancestors.has(value)) return false;

  const entries = Array.isArray(value)
    ? readJsonArrayValues(value)
    : isRecord(value)
      ? readJsonObjectEntries(value)?.map(([, entry]) => entry)
      : null;

  if (!entries) return false;

  ancestors.add(value);
  const valid = entries.every((entry) => isJsonValue(entry, ancestors));
  ancestors.delete(value);

  return valid;
};

export const isJsonRecord = (
  value: unknown
): value is Record<string, unknown> => isRecord(value) && isJsonValue(value);

export const isBoolean = (value: unknown): value is boolean =>
  typeof value === 'boolean';
export const isNumber = (value: unknown): value is number =>
  typeof value === 'number' && Number.isFinite(value);
export const isNonnegativeNumber = (value: unknown): value is number =>
  isNumber(value) && value >= 0;
export const isNonnegativeInteger = (value: unknown): value is number =>
  typeof value === 'number' && Number.isInteger(value) && value >= 0;
export const isString = (value: unknown): value is string =>
  typeof value === 'string';
export const isNonemptyString: ValueValidator = (value) =>
  isString(value) && value.length > 0;
export const isStringArray = (value: unknown): value is string[] =>
  Array.isArray(value) && value.every(isString);
export const isNonemptyStringArray: ValueValidator = (value) =>
  isStringArray(value) && value.length > 0;
export const isPath = (value: unknown): value is number[] =>
  Array.isArray(value) && value.every(isNonnegativeInteger);
export const isPathOrNull: ValueValidator = (value) =>
  value === null || isPath(value);
export const isStringOrStringArray: ValueValidator = (value) =>
  isString(value) || isStringArray(value);
export const isOneOf =
  (...values: readonly string[]): ValueValidator =>
  (value) =>
    typeof value === 'string' && values.includes(value);

const isOffsetExpectation: ValueValidator = (value) =>
  isNonnegativeInteger(value) ||
  (Array.isArray(value) &&
    value.length === 2 &&
    value.every((entry) => isNonnegativeInteger(entry)) &&
    value[0] <= value[1]);
const isSelectionPoint = (value: unknown, validateOffset: ValueValidator) =>
  isRecord(value) &&
  isPath(value.path) &&
  validateOffset(value.offset) &&
  Object.keys(value).every((key) => key === 'offset' || key === 'path');
const isSelection = (value: unknown, validateOffset: ValueValidator): boolean =>
  isRecord(value) &&
  isSelectionPoint(value.anchor, validateOffset) &&
  isSelectionPoint(value.focus, validateOffset) &&
  Object.keys(value).every((key) => key === 'anchor' || key === 'focus');

export const isSelectionSnapshot: ValueValidator = (value) =>
  isSelection(value, isNonnegativeInteger);
export const isSelectionExpectation: ValueValidator = (value) =>
  isSelection(value, isOffsetExpectation);
export const isDOMSelectionExpectation: ValueValidator = (value) =>
  isRecord(value) &&
  (value.anchorNodeText === null || isString(value.anchorNodeText)) &&
  isOffsetExpectation(value.anchorOffset) &&
  (value.focusNodeText === null || isString(value.focusNodeText)) &&
  isOffsetExpectation(value.focusOffset) &&
  Object.keys(value).every((key) =>
    ['anchorNodeText', 'anchorOffset', 'focusNodeText', 'focusOffset'].includes(
      key
    )
  );
export const isCaretExpectation: ValueValidator = (value) =>
  isRecord(value) &&
  isNonnegativeInteger(value.offset) &&
  isString(value.text) &&
  Object.keys(value).every((key) => key === 'offset' || key === 'text');

export const isValidatedRecord = (
  value: unknown,
  fields: Record<string, ValueValidator>,
  requireOne = false
): value is Record<string, unknown> => {
  if (!isRecord(value)) return false;

  const keys = Object.keys(value);

  return (
    (!requireOne || keys.length > 0) &&
    keys.every((key) => fields[key]?.(value[key]))
  );
};

export const hasOrderedNumberBounds = (value: Record<string, unknown>) =>
  !Object.hasOwn(value, 'min') ||
  !Object.hasOwn(value, 'max') ||
  (isNumber(value.min) && isNumber(value.max) && value.min <= value.max);

export const isNullable =
  (validate: ValueValidator): ValueValidator =>
  (value) =>
    value === null || validate(value);

export const isDOMSelectionLocationExpectation: ValueValidator = (value) =>
  isValidatedRecord(
    value,
    {
      anchorOffset: isNullable(isNonnegativeInteger),
      anchorPath: isPathOrNull,
      anchorText: isNullable(isString),
      isCollapsed: isNullable(isBoolean),
    },
    true
  );

const isNonnegativeIntegerRange: ValueValidator = (value) =>
  isValidatedRecord(
    value,
    { max: isNonnegativeInteger, min: isNonnegativeInteger },
    true
  ) && hasOrderedNumberBounds(value);
const isNumberBudget: ValueValidator = (value) => {
  if (isNonnegativeInteger(value)) return true;
  if (
    !isValidatedRecord(
      value,
      {
        exact: isNonnegativeInteger,
        max: isNonnegativeInteger,
        min: isNonnegativeInteger,
      },
      true
    )
  ) {
    return false;
  }

  const hasExact = Object.hasOwn(value, 'exact');
  const hasRange = Object.hasOwn(value, 'max') || Object.hasOwn(value, 'min');

  return hasExact ? !hasRange : hasRange && hasOrderedNumberBounds(value);
};

const renderKinds = [
  'core-time',
  'dom-text-sync',
  'editable',
  'element',
  'leaf',
  'root-plan',
  'runtime-time',
  'selector',
  'spacer',
  'text',
  'void',
] as const;

const isRenderKindBudget: ValueValidator = (value) =>
  isValidatedRecord(
    value,
    Object.fromEntries(renderKinds.map((kind) => [kind, isNumberBudget])),
    true
  );

export const isRenderBudget: ValueValidator = (value) =>
  isValidatedRecord(
    value,
    { byKind: isRenderKindBudget, total: isNumberBudget },
    true
  );

export const isRenderedDOMShapeExpectation: ValueValidator = (value) =>
  isValidatedRecord(value, {
    blockIndex: isNonnegativeInteger,
    domSelectionTarget: isDOMSelectionLocationExpectation,
    innerText: isString,
    lineBoxCount: (entry) =>
      isNonnegativeInteger(entry) || isNonnegativeIntegerRange(entry),
    noUnexpectedZeroWidthBreaks: (entry) => entry === true,
    textContent: isString,
    zeroWidthBreakCount: isNonnegativeInteger,
    zeroWidthCount: isNonnegativeInteger,
  }) && Object.keys(value).some((key) => key !== 'blockIndex');

export const isSelectionContractExpectation: ValueValidator = (value) =>
  isValidatedRecord(
    value,
    {
      domSelection: isDOMSelectionExpectation,
      domSelectionTarget: isDOMSelectionLocationExpectation,
      hasVisibleEditorSelection: isBoolean,
      hasVisibleSelection: isBoolean,
      noDoubleSelectionHighlight: (entry) => entry === true,
      selectedText: isString,
      selection: isSelectionExpectation,
    },
    true
  );
