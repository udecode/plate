import { isSafeObjectKey } from '../core/clone';
import type { Descendant } from '../core/types';
import {
  IMPORT_META,
  hasRawNonEmptyChildren,
  incrementNodeCount,
  isElementNode,
  isRecord,
  isTextNode,
  recordDiagnostic,
  throwLimitExceeded,
  warnUnsafeKey,
} from './import-core.internal';
import type {
  ImportDiagnostic,
  ImportMetaTuple,
  ImportState,
  UnknownRecord,
} from './import-types.internal';

const KNOWN_BLOCK_RE =
  /^(?:audio|blockquote|callout|codeBlock|details|equation|file|heading|horizontalRule|image|mediaEmbed|paragraph|summary|table|tableCell|tableRow|toc|video)$/u;
const RESERVED_MARK_KEYS =
  /*#__PURE__*/
  new Set(['children', 'text', 'type']);
const ROOT_META_KEYS =
  /*#__PURE__*/
  new Set(['id', 'type', 'version']);

const isEmptyFieldValue = (
  value: unknown,
  isChildrenSlot: boolean
): boolean => {
  if (value == null || value === '' || value === false || value === 0) {
    return true;
  }
  if (Array.isArray(value)) {
    return (
      value.length === 0 || (isChildrenSlot && !hasRawNonEmptyChildren(value))
    );
  }
  if (isRecord(value)) {
    for (const key in value) {
      if (
        Object.hasOwn(value, key) &&
        isSafeObjectKey(key) &&
        !isEmptyFieldValue(value[key], false)
      ) {
        return false;
      }
    }
    return true;
  }
  return false;
};

const runCustomMapper = (
  state: ImportState,
  isMark: boolean,
  sourceType: string,
  raw: Readonly<UnknownRecord>,
  path: string,
  convertChildren?: (nodes: readonly unknown[]) => readonly Descendant[],
  inlineContext?: boolean
): unknown => {
  const registry = isMark
    ? state.options?.customMarks
    : state.options?.customNodes;
  const mapper =
    registry &&
    isSafeObjectKey(sourceType) &&
    Object.hasOwn(registry, sourceType)
      ? registry[sourceType]
      : undefined;
  if (typeof mapper !== 'function') return undefined;

  let warned = false;
  const code = isMark ? 'custom-mark' : 'custom-node';
  const report = (targetPath: string, message?: string) =>
    recordDiagnostic(state, code, targetPath, sourceType, 'lossy', message);

  const readKeys = new WeakMap<object, Set<PropertyKey>>();
  const proxyToRaw = new WeakMap<object, object>();
  const rawToProxy = new WeakMap<object, object>();
  const consumedSubtrees = new WeakSet<object>();

  const unwrapProxy = <T>(val: T): T =>
    val && typeof val === 'object' ? ((proxyToRaw.get(val) ?? val) as T) : val;

  const markRead = (obj: object, prop: PropertyKey) => {
    let keys = readKeys.get(obj);
    if (!keys) {
      keys = new Set();
      readKeys.set(obj, keys);
    }
    keys.add(prop);
  };

  const trackObject = <T extends object>(target: T): T => {
    const existing = rawToProxy.get(target);
    if (existing) return existing as T;
    const isArr = Array.isArray(target);
    const view: object = isArr ? new Array<unknown>(target.length) : {};
    rawToProxy.set(target, view);
    proxyToRaw.set(view, target);
    const defineTracked = (prop: string | number, keyLabel: string) => {
      Object.defineProperty(view, prop, {
        configurable: true,
        enumerable: true,
        get() {
          markRead(target, keyLabel);
          const value = (target as Record<PropertyKey, unknown>)[prop];
          return value &&
            typeof value === 'object' &&
            (Array.isArray(value) || isRecord(value))
            ? trackObject(value)
            : value;
        },
      });
    };
    if (isArr) {
      for (let i = 0; i < target.length; i += 1) defineTracked(i, String(i));
    } else {
      for (const k of Object.keys(target)) defineTracked(k, k);
    }
    return view as T;
  };

  const context: UnknownRecord = {
    path,
    warn: (entry: Omit<ImportDiagnostic, 'path'>) => {
      warned = true;
      recordDiagnostic(
        state,
        entry.code,
        path,
        entry.sourceType,
        entry.impact,
        entry.message
      );
    },
  };
  if (!isMark && convertChildren) {
    context.convertChildren = (nodes: readonly unknown[]) => {
      const unwrappedList = unwrapProxy(nodes);
      if (unwrappedList && typeof unwrappedList === 'object') {
        consumedSubtrees.add(unwrappedList);
      }
      if (Array.isArray(unwrappedList)) {
        const cleanNodes = unwrappedList.map((entry) => {
          const clean = unwrapProxy(entry);
          if (clean && typeof clean === 'object') {
            consumedSubtrees.add(clean as object);
          }
          return clean;
        });
        // Preserve identity when elements were not proxied (e.g. BlockNote rawBlock.content check).
        const same = cleanNodes.every((v, i) => v === unwrappedList[i]);
        return convertChildren(same ? unwrappedList : cleanNodes);
      }
      return convertChildren(unwrappedList);
    };
  }

  const trackedRaw = isMark ? raw : trackObject(raw as object);
  const result = (
    mapper as (node: Readonly<UnknownRecord>, ctx: unknown) => unknown
  )(trackedRaw as Readonly<UnknownRecord>, context);
  if (result === undefined) return undefined;
  if (result === null) {
    if (!warned) report(path);
    return isMark ? {} : [];
  }
  if (isMark) {
    if (!isRecord(result)) {
      report(path, 'Invalid custom mark mapper result');
      return {};
    }
    const mapped: UnknownRecord = { [IMPORT_META]: [path, sourceType] };
    let appliedCount = 0;
    let hadDiagnostic = warned;
    for (const key in result) {
      if (!Object.hasOwn(result, key)) continue;
      if (!isSafeObjectKey(key)) {
        hadDiagnostic = true;
        warnUnsafeKey(state, `${path}.${key}`, sourceType, key);
      } else if (RESERVED_MARK_KEYS.has(key)) {
        hadDiagnostic = true;
        report(
          `${path}.${key}`,
          `Reserved key "${key}" stripped from custom mark`
        );
      } else if (result[key] !== undefined && result[key] !== false) {
        mapped[key] = result[key];
        appliedCount += 1;
      }
    }
    if (appliedCount === 0 && !hadDiagnostic) {
      report(path, 'Custom mark mapper returned no mark fields');
    }
    return mapped;
  }

  const seenImported = new WeakSet<object>();
  const activeResultAncestors = new WeakSet<object>();

  const unwrapReturnedValue = (val: unknown, depth: number): unknown => {
    if (!val || typeof val !== 'object') return val;
    if (depth > state.maxDepth + 4 || activeResultAncestors.has(val)) {
      throwLimitExceeded(state, path, sourceType);
    }
    const rawTarget = proxyToRaw.get(val);
    if (rawTarget) {
      consumedSubtrees.add(rawTarget);
      return rawTarget;
    }
    activeResultAncestors.add(val);
    try {
      if (Array.isArray(val)) {
        return val.map((e) => unwrapReturnedValue(e, depth + 1));
      }
      if (isRecord(val)) {
        let changed = false;
        const copy: UnknownRecord = {};
        for (const key in val) {
          if (!Object.hasOwn(val, key)) continue;
          const nextVal = unwrapReturnedValue(val[key], depth + 1);
          if (nextVal !== val[key]) changed = true;
          copy[key] = nextVal;
        }
        return changed ? copy : val;
      }
      return val;
    } finally {
      activeResultAncestors.delete(val);
    }
  };

  const prepareMapperNodes = (
    items: readonly unknown[],
    depth: number,
    isTopLevel: boolean
  ): Descendant[] => {
    if (depth > state.maxDepth + 4) throwLimitExceeded(state, path, sourceType);
    const prepared: Descendant[] = [];
    for (const rawItem of items) {
      const item = unwrapProxy(rawItem);
      if (!isTextNode(item) && !isElementNode(item)) {
        report(path, 'Invalid custom node mapper result');
        continue;
      }
      if (activeResultAncestors.has(item)) {
        throwLimitExceeded(state, path, sourceType);
      }
      const existingMeta = (item as unknown as Record<PropertyKey, unknown>)[
        IMPORT_META
      ] as ImportMetaTuple | undefined;
      if (existingMeta && !seenImported.has(item)) {
        seenImported.add(item);
        prepared.push(item);
        continue;
      }
      incrementNodeCount(state, path, sourceType);
      activeResultAncestors.add(item);
      try {
        const isElem = isElementNode(item);
        const nextChildren = isElem
          ? prepareMapperNodes(item.children, depth + 1, false)
          : undefined;
        const cloned: UnknownRecord = {
          [IMPORT_META]: existingMeta ?? [path, sourceType],
        };
        for (const key in item) {
          if (!Object.hasOwn(item, key)) continue;
          cloned[key] =
            isElem && key === 'children'
              ? nextChildren
              : unwrapReturnedValue((item as UnknownRecord)[key], depth + 1);
        }
        if (
          isElem &&
          isTopLevel &&
          inlineContext &&
          !state.options?.schema &&
          !KNOWN_BLOCK_RE.test(item.type)
        ) {
          state.inlineNodes.add(cloned);
        }
        prepared.push(cloned as unknown as Descendant);
      } finally {
        activeResultAncestors.delete(item);
      }
    }
    return prepared;
  };

  const validNodes = prepareMapperNodes(
    Array.isArray(result) ? result : [result],
    0,
    true
  );

  if (!warned) {
    const isEntryRead = (
      accessed: Set<PropertyKey> | undefined,
      entry: unknown,
      idx: number
    ) =>
      Boolean(
        accessed?.has(String(idx)) ||
        (entry && typeof entry === 'object' && readKeys.has(entry))
      );

    const checkUnread = (
      obj: unknown,
      curPath: string,
      isRoot: boolean,
      depth: number
    ): void => {
      if (
        !obj ||
        typeof obj !== 'object' ||
        depth > 32 ||
        consumedSubtrees.has(obj)
      ) {
        return;
      }
      if (Array.isArray(obj)) {
        if (obj.length === 0) return;
        const accessed = readKeys.get(obj);
        if (!obj.some((entry, i) => isEntryRead(accessed, entry, i))) {
          report(curPath, 'Unconsumed children');
          return;
        }
        for (let i = 0; i < obj.length; i += 1) {
          const entry = obj[i];
          if (isEmptyFieldValue(entry, false)) continue;
          const entryPath = `${curPath}[${i}]`;
          if (!isEntryRead(accessed, entry, i)) {
            report(entryPath, 'Unread item');
          } else if (entry && typeof entry === 'object') {
            checkUnread(entry, entryPath, false, depth + 1);
          }
        }
        return;
      }
      if (!isRecord(obj)) return;
      const accessed = readKeys.get(obj);
      for (const key in obj) {
        if (!Object.hasOwn(obj, key) || !isSafeObjectKey(key)) continue;
        if (isRoot && ROOT_META_KEYS.has(key)) continue;
        const val = obj[key];
        if (isEmptyFieldValue(val, isRoot && key === 'children')) continue;
        const fieldPath = `${curPath}.${key}`;
        if (!accessed?.has(key)) {
          let reportedChild = false;
          if (isRecord(val)) {
            for (const subKey in val) {
              if (
                Object.hasOwn(val, subKey) &&
                isSafeObjectKey(subKey) &&
                !isEmptyFieldValue(val[subKey], false)
              ) {
                reportedChild = true;
                report(`${fieldPath}.${subKey}`, `Unread field "${subKey}"`);
              }
            }
          }
          if (!reportedChild) report(fieldPath, `Unread field "${key}"`);
        } else if (val && typeof val === 'object') {
          checkUnread(val, fieldPath, false, depth + 1);
        }
      }
    };
    checkUnread(raw, path, true, 0);
  }

  return validNodes;
};

export const applyCustomMarkMapper = (
  s: ImportState,
  t: string,
  rawMark: Readonly<UnknownRecord>,
  p: string
) => runCustomMapper(s, true, t, rawMark, p) as UnknownRecord | undefined;

export const applyCustomNodeMapper = (
  s: ImportState,
  t: string,
  rawNode: Readonly<UnknownRecord>,
  p: string,
  convertChildren: (nodes: readonly unknown[]) => readonly Descendant[],
  inlineContext?: boolean
) =>
  runCustomMapper(s, false, t, rawNode, p, convertChildren, inlineContext) as
    | Descendant[]
    | undefined;

export const dispatchTypedNode = (
  s: ImportState,
  raw: unknown,
  p: string,
  convertChildren: (
    nodes: readonly unknown[],
    rec: UnknownRecord,
    t: string
  ) => readonly Descendant[],
  handleBuiltIn: (rec: UnknownRecord, t: string) => Descendant[],
  opts?: Readonly<{
    defaultType?: string;
    inlineContext?: boolean;
    requireChildrenArray?: boolean;
    unknownType?: string;
  }>
): Descendant[] => {
  if (
    !isRecord(raw) ||
    (opts?.requireChildrenArray
      ? !Array.isArray(raw.children)
      : opts?.defaultType === undefined && typeof raw.type !== 'string')
  ) {
    const fb =
      opts?.unknownType ??
      (isRecord(raw) && typeof raw.type === 'string' ? raw.type : 'unknown');
    recordDiagnostic(s, 'unsupported-node', p, fb);
    return [];
  }
  const t =
    typeof raw.type === 'string' ? raw.type : (opts?.defaultType as string);
  incrementNodeCount(s, p, t);
  const custom = applyCustomNodeMapper(
    s,
    t,
    raw,
    p,
    (nodes) => convertChildren(nodes, raw, t),
    opts?.inlineContext
  );
  return custom ?? handleBuiltIn(raw, t);
};
