export type EditorRecordIssue =
  | Readonly<{ kind: 'json' | 'record' }>
  | Readonly<{ kind: 'field' | 'missing'; field: string }>;

export type EditorDocumentShapeIssue =
  | EditorRecordIssue
  | Readonly<{
      kind:
        | 'children'
        | 'meta'
        | 'meta-key'
        | 'primary-root'
        | 'records'
        | 'roots';
    }>
  | Readonly<{ kind: 'root' | 'root-key'; root: string }>;

const keysEveryObjectInherits = new Set(
  Object.getOwnPropertyNames(Object.prototype)
);

export const readEditorOptions = <TOptions extends object>(
  options: TOptions,
  keys: Readonly<Record<string, true>>,
  config?: Readonly<{
    omit?: Readonly<Record<string, true>>;
    pick?: Readonly<Record<string, true>>;
    validated?: boolean;
  }>
): Partial<TOptions> => {
  if (!config?.validated) {
    for (
      let object: object | null = options;
      object !== null && object !== Object.prototype;
      object = Object.getPrototypeOf(object)
    ) {
      for (const key of Object.getOwnPropertyNames(object)) {
        if (Object.hasOwn(keys, key)) continue;
        if (object !== options && keysEveryObjectInherits.has(key)) continue;

        throw new TypeError(
          key === 'value'
            ? 'Unknown editor option "value". Use "initialValue" to set the document.'
            : `Unknown editor option "${key}".`
        );
      }
    }
  }

  const read: Partial<TOptions> = {};
  const keysToRead = config?.pick ?? keys;
  const omit = config?.omit;

  for (const key of Object.keys(keysToRead) as Array<keyof TOptions & string>) {
    if (omit && Object.hasOwn(omit, key)) continue;

    const value = options[key];

    if (value !== undefined || key in options) read[key] = value;
  }

  return read;
};

export const getEditorDocumentShapeIssueMessage = (
  issue: EditorDocumentShapeIssue
): string => {
  switch (issue.kind) {
    case 'record':
    case 'children':
    case 'missing': {
      return 'Editor document value must be an object with a children array.';
    }
    case 'json': {
      return 'Editor document value must encode to JSON-compatible data.';
    }
    case 'field': {
      return `Editor document field "${issue.field}" is not supported. Store application data in meta.`;
    }
    case 'meta': {
      return 'Editor document metadata must be an object.';
    }
    case 'meta-key': {
      return 'Editor document metadata cannot hold the key "__proto__".';
    }
    case 'records': {
      return 'Editor document records must map each record set to an object of record objects.';
    }
    case 'roots': {
      return 'Editor document roots must be an object.';
    }
    case 'primary-root': {
      return 'Editor document roots cannot redefine the primary root; use children.';
    }
    case 'root': {
      return `Editor document root "${issue.root}" must be an array.`;
    }
    case 'root-key': {
      return `Invalid document root key ${issue.root}.`;
    }
  }

  throw new Error('Unknown editor document shape issue.');
};

export const rejectFacadeRecordIssue =
  (label: string) =>
  (issue: EditorRecordIssue): never => {
    switch (issue.kind) {
      case 'field': {
        throw new TypeError(
          `${label} field "${issue.field}" is not supported.`
        );
      }
      case 'missing': {
        throw new TypeError(`${label} field "${issue.field}" is required.`);
      }
      case 'json':
      case 'record': {
        throw new TypeError(`${label} must be a plain data object.`);
      }
    }

    throw new Error('Unknown editor record issue.');
  };

export const cloneEditorJsonValue = <T>(value: T): T => {
  if (value === null || typeof value !== 'object') return value;

  const seen = new WeakMap<object, unknown>();
  const clonePlain = (input: unknown): unknown => {
    if (input === null || typeof input !== 'object') return input;
    if (seen.has(input)) return seen.get(input);
    if (input instanceof Date) return new Date(input);
    if (input instanceof RegExp) return new RegExp(input.source, input.flags);
    if (input instanceof ArrayBuffer) return input.slice(0);
    if (ArrayBuffer.isView(input)) {
      const bytes = new Uint8Array(input.byteLength);
      bytes.set(
        new Uint8Array(input.buffer, input.byteOffset, input.byteLength)
      );
      if (input instanceof DataView) return new DataView(bytes.buffer);
      if (input instanceof Uint8Array) return bytes;
      const Ctor = input.constructor as new (
        buffer: ArrayBuffer
      ) => ArrayBufferView<ArrayBuffer>;
      return new Ctor(bytes.buffer);
    }
    if (Array.isArray(input)) {
      const copy: unknown[] = [];
      seen.set(input, copy);
      for (const item of input) copy.push(clonePlain(item));
      return copy;
    }
    if (input instanceof Map) {
      const copy = new Map();
      seen.set(input, copy);
      for (const [key, item] of input.entries()) {
        copy.set(clonePlain(key), clonePlain(item));
      }
      return copy;
    }
    if (input instanceof Set) {
      const copy = new Set();
      seen.set(input, copy);
      for (const item of input.values()) copy.add(clonePlain(item));
      return copy;
    }

    const copy: Record<string, unknown> =
      Object.getPrototypeOf(input) === null ? Object.create(null) : {};
    seen.set(input, copy);

    for (const [key, item] of Object.entries(input)) {
      copy[key] = clonePlain(item);
    }

    return copy;
  };

  return clonePlain(value) as T;
};

const isJsonRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

export function assertEditorDocumentContainers(
  input: unknown,
  reject: (issue: EditorDocumentShapeIssue) => never
): asserts input is Readonly<{
  children: readonly unknown[];
  meta?: Readonly<Record<string, unknown>>;
  records?: Readonly<Record<string, Readonly<Record<string, unknown>>>>;
  roots?: Readonly<Record<string, readonly unknown[]>>;
}> {
  if (!isJsonRecord(input)) reject({ kind: 'record' });
  if (!Object.hasOwn(input, 'children') || !Array.isArray(input.children)) {
    reject({ kind: 'children' });
  }
  if (input.meta !== undefined && !isJsonRecord(input.meta)) {
    reject({ kind: 'meta' });
  }
  if (
    input.records !== undefined &&
    (!isJsonRecord(input.records) ||
      !Object.values(input.records).every(isJsonRecord))
  ) {
    reject({ kind: 'records' });
  }
  if (input.roots === undefined) return;
  if (!isJsonRecord(input.roots)) reject({ kind: 'roots' });
  if (Object.hasOwn(input.roots, 'main')) reject({ kind: 'primary-root' });

  for (const [root, children] of Object.entries(input.roots)) {
    if (!Array.isArray(children)) reject({ kind: 'root', root });
  }
}

const jsonValuesEqual = (left: unknown, right: unknown): boolean => {
  if (Object.is(left, right)) return true;

  if (Array.isArray(left) || Array.isArray(right)) {
    return (
      Array.isArray(left) &&
      Array.isArray(right) &&
      left.length === right.length &&
      left.every((value, index) => jsonValuesEqual(value, right[index]))
    );
  }

  if (!isJsonRecord(left) || !isJsonRecord(right)) return false;

  const keys = Object.keys(left);

  return (
    keys.length === Object.keys(right).length &&
    keys.every(
      (key) =>
        Object.hasOwn(right, key) && jsonValuesEqual(left[key], right[key])
    )
  );
};

const isAllowedAuthoredFormatMark = (
  entry: unknown,
  allowedKeys: readonly string[]
): boolean => {
  if (typeof entry !== 'object' || entry === null) return false;

  const record = entry as Record<string, unknown>;

  return (
    record.kind === 'format' &&
    typeof record.key === 'string' &&
    allowedKeys.includes(record.key)
  );
};

export const isAuthoredFormatOnlyPropertyWrite = (
  element: object,
  modification: Readonly<{
    key: string;
    type: string;
    value?: unknown;
    values?: readonly unknown[];
  }>,
  allowedKeys: readonly string[]
): boolean => {
  if (modification.key !== 'authored') return false;

  if (modification.type === 'add' || modification.type === 'remove') {
    return (
      Array.isArray(modification.values) &&
      modification.values.every((entry) =>
        isAllowedAuthoredFormatMark(entry, allowedKeys)
      )
    );
  }

  const beforeRaw = (element as Record<string, unknown>).authored;
  const before = Array.isArray(beforeRaw) ? beforeRaw : [];
  const after =
    modification.type === 'set' && Array.isArray(modification.value)
      ? modification.value
      : modification.type === 'unset'
        ? []
        : null;

  if (after === null) return false;

  const beforeRest = before.filter(
    (entry) => !isAllowedAuthoredFormatMark(entry, allowedKeys)
  );
  const afterRest = after.filter(
    (entry) => !isAllowedAuthoredFormatMark(entry, allowedKeys)
  );

  return (
    beforeRest.length === afterRest.length &&
    beforeRest.every((entry, index) => jsonValuesEqual(entry, afterRest[index]))
  );
};
