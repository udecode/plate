import { isSafeObjectKey } from '../core/clone';
import type { Descendant } from '../core/types';
import * as C from './import-core.internal';
import type {
  Fields,
  ImportDiagnostic,
  ImportMetaTuple,
  ImportState,
} from './import-types.internal';

const KNOWN_BLOCK_RE =
  /^(?:audio|blockquote|callout|codeBlock|details|equation|file|heading|horizontalRule|image|mediaEmbed|paragraph|summary|table|tableCell|tableRow|toc|video)$/u;
const RESERVED_MARK_RE = /^(?:children|text|type)$/u;
const ROOT_META_RE = /^(?:id|type|version)$/u;

const isEmptyField = (v: unknown, isKids: boolean): boolean => {
  if (v == null || v === '' || v === false || v === 0) return true;
  if (Array.isArray(v)) {
    return !v.length || (isKids && !C.hasRawNonEmptyChildren(v));
  }
  if (!C.isRecord(v)) return false;
  return Object.keys(v).every(
    (k) => !isSafeObjectKey(k) || isEmptyField(v[k], false)
  );
};

const runCustomMapper = (
  s: ImportState,
  isMark: boolean,
  sourceType: string,
  raw: Readonly<Fields>,
  path: string,
  convertChildren?: (nodes: readonly unknown[]) => readonly Descendant[],
  inlineContext?: boolean
): unknown => {
  const reg = isMark ? s.options?.customMarks : s.options?.customNodes;
  const mapper =
    reg && isSafeObjectKey(sourceType) && Object.hasOwn(reg, sourceType)
      ? reg[sourceType]
      : undefined;
  if (typeof mapper !== 'function') return undefined;

  let warned = false;
  const report = (tp: string, msg?: string) =>
    C.diagnose(
      s,
      isMark ? 'custom-mark' : 'custom-node',
      tp,
      sourceType,
      'lossy',
      msg
    );
  const readKeys = new WeakMap<object, Set<PropertyKey>>();
  const proxyToRaw = new WeakMap<object, object>();
  const rawToProxy = new WeakMap<object, object>();
  const consumed = new WeakSet<object>();
  const unwrap = <T>(v: T): T =>
    v && typeof v === 'object' ? ((proxyToRaw.get(v) ?? v) as T) : v;

  const track = <T extends object>(target: T): T => {
    const existing = rawToProxy.get(target);
    if (existing) return existing as T;
    const isArr = Array.isArray(target);
    const view: object = isArr ? new Array<unknown>(target.length) : {};
    rawToProxy.set(target, view);
    proxyToRaw.set(view, target);
    const def = (prop: number | string) => {
      const label = String(prop);
      Object.defineProperty(view, prop, {
        configurable: true,
        enumerable: true,
        get() {
          let keys = readKeys.get(target);
          if (!keys) readKeys.set(target, (keys = new Set()));
          keys.add(label);
          const v = (target as Record<PropertyKey, unknown>)[prop];
          return Array.isArray(v) || C.isRecord(v) ? track(v) : v;
        },
      });
    };
    if (isArr) {
      for (let i = 0; i < target.length; i += 1) def(i);
    } else {
      for (const k of Object.keys(target)) def(k);
    }
    return view as T;
  };

  const ctx: Fields = {
    path,
    warn: (e: Omit<ImportDiagnostic, 'path'>) => {
      warned = true;
      C.diagnose(s, e.code, path, e.sourceType, e.impact, e.message);
    },
  };
  if (!isMark && convertChildren) {
    ctx.convertChildren = (nodes: readonly unknown[]) => {
      const list = unwrap(nodes);
      if (list && typeof list === 'object') consumed.add(list);
      if (!Array.isArray(list)) return convertChildren(list);
      let same = true;
      const clean = list.map((e) => {
        const c = unwrap(e);
        if (c && typeof c === 'object') consumed.add(c);
        if (c !== e) same = false;
        return c;
      });
      return convertChildren(same ? list : clean);
    };
  }

  const result = (mapper as (n: Readonly<Fields>, c: unknown) => unknown)(
    isMark ? raw : track(raw),
    ctx
  );
  if (result === undefined) return undefined;
  if (result === null) {
    if (!warned) report(path);
    return isMark ? {} : [];
  }

  if (isMark) {
    if (!C.isRecord(result)) {
      report(path, 'Invalid custom mark mapper result');
      return {};
    }
    const mapped: Fields = { [C.IMPORT_META]: [path, sourceType] };
    let applied = 0;
    let hadDiag = warned;
    for (const k of Object.keys(result)) {
      if (!isSafeObjectKey(k)) {
        hadDiag = true;
        C.warnUnsafeKey(s, `${path}.${k}`, sourceType, k);
      } else if (RESERVED_MARK_RE.test(k)) {
        hadDiag = true;
        report(`${path}.${k}`, `Reserved key "${k}" stripped from custom mark`);
      } else if (result[k] !== undefined && result[k] !== false) {
        mapped[k] = result[k];
        applied += 1;
      }
    }
    if (!applied && !hadDiag) {
      report(path, 'Custom mark mapper returned no mark fields');
    }
    return mapped;
  }

  const seen = new WeakSet<object>();
  const active = new WeakSet<object>();
  const unwrapDeep = (val: unknown, d: number): unknown => {
    if (!val || typeof val !== 'object') return val;
    if (d > s.maxDepth + 4 || active.has(val)) {
      C.throwLimitExceeded(s, path, sourceType);
    }
    const rt = proxyToRaw.get(val);
    if (rt) {
      consumed.add(rt);
      return rt;
    }
    active.add(val);
    try {
      if (Array.isArray(val)) return val.map((e) => unwrapDeep(e, d + 1));
      if (!C.isRecord(val)) return val;
      let changed = false;
      const copy: Fields = {};
      for (const k of Object.keys(val)) {
        const nv = unwrapDeep(val[k], d + 1);
        if (nv !== val[k]) changed = true;
        copy[k] = nv;
      }
      return changed ? copy : val;
    } finally {
      active.delete(val);
    }
  };

  const prepare = (
    items: readonly unknown[],
    d: number,
    top: boolean
  ): Descendant[] => {
    if (d > s.maxDepth + 4) C.throwLimitExceeded(s, path, sourceType);
    const out: Descendant[] = [];
    for (const rawItem of items) {
      const item = unwrap(rawItem);
      if (!C.isTextNode(item) && !C.isElementNode(item)) {
        report(path, 'Invalid custom node mapper result');
        continue;
      }
      if (active.has(item)) C.throwLimitExceeded(s, path, sourceType);
      const meta = (item as unknown as Record<PropertyKey, unknown>)[
        C.IMPORT_META
      ] as ImportMetaTuple | undefined;
      if (meta && !seen.has(item)) {
        seen.add(item);
        out.push(item);
        continue;
      }
      C.countNode(s, path, sourceType);
      active.add(item);
      try {
        const isEl = C.isElementNode(item);
        const kids = isEl ? prepare(item.children, d + 1, false) : undefined;
        const cloned: Fields = { [C.IMPORT_META]: meta ?? [path, sourceType] };
        for (const k of Object.keys(item)) {
          cloned[k] =
            isEl && k === 'children'
              ? kids
              : unwrapDeep((item as Fields)[k], d + 1);
        }
        if (
          isEl &&
          top &&
          inlineContext &&
          !s.options?.schema &&
          !KNOWN_BLOCK_RE.test(item.type)
        ) {
          s.inlineNodes.add(cloned);
        }
        out.push(cloned as unknown as Descendant);
      } finally {
        active.delete(item);
      }
    }
    return out;
  };

  const valid = prepare(Array.isArray(result) ? result : [result], 0, true);
  if (!warned) {
    const isRead = (acc: Set<PropertyKey> | undefined, e: unknown, i: number) =>
      Boolean(
        acc?.has(String(i)) || (e && typeof e === 'object' && readKeys.has(e))
      );
    const checkUnread = (
      obj: unknown,
      cp: string,
      isRoot: boolean,
      d: number
    ): void => {
      if (!obj || typeof obj !== 'object' || d > 32 || consumed.has(obj)) {
        return;
      }
      const acc = readKeys.get(obj);
      if (Array.isArray(obj)) {
        if (!obj.length) return;
        if (!obj.some((e, i) => isRead(acc, e, i))) {
          report(cp, 'Unconsumed children');
          return;
        }
        obj.forEach((e, i) => {
          if (isEmptyField(e, false)) return;
          if (!isRead(acc, e, i)) report(`${cp}[${i}]`, 'Unread item');
          else if (e && typeof e === 'object') {
            checkUnread(e, `${cp}[${i}]`, false, d + 1);
          }
        });
        return;
      }
      if (!C.isRecord(obj)) return;
      for (const k of Object.keys(obj)) {
        if (!isSafeObjectKey(k) || (isRoot && ROOT_META_RE.test(k))) continue;
        const v = obj[k];
        if (isEmptyField(v, isRoot && k === 'children')) continue;
        const fp = `${cp}.${k}`;
        if (!acc?.has(k)) {
          let sub = false;
          if (C.isRecord(v)) {
            for (const sk of Object.keys(v)) {
              if (isSafeObjectKey(sk) && !isEmptyField(v[sk], false)) {
                sub = true;
                report(`${fp}.${sk}`, `Unread field "${sk}"`);
              }
            }
          }
          if (!sub) report(fp, `Unread field "${k}"`);
        } else if (v && typeof v === 'object') checkUnread(v, fp, false, d + 1);
      }
    };
    checkUnread(raw, path, true, 0);
  }
  return valid;
};

export const customMarkFor = (
  s: ImportState,
  t: string,
  mark: Readonly<Fields>,
  p: string
) => runCustomMapper(s, true, t, mark, p) as Fields | undefined;

export const customNodeFor = (
  s: ImportState,
  t: string,
  rawNode: Readonly<Fields>,
  p: string,
  convertChildren: (nodes: readonly unknown[]) => readonly Descendant[],
  inlineContext?: boolean
) =>
  runCustomMapper(s, false, t, rawNode, p, convertChildren, inlineContext) as
    | Descendant[]
    | undefined;

export const dispatchNode = (
  s: ImportState,
  raw: unknown,
  p: string,
  convertChildren: (
    nodes: readonly unknown[],
    rec: Fields,
    t: string
  ) => readonly Descendant[],
  handleBuiltIn: (rec: Fields, t: string) => Descendant[],
  opts?: Readonly<{
    defaultType?: string;
    inlineContext?: boolean;
    requireChildrenArray?: boolean;
    unknownType?: string;
  }>
): Descendant[] => {
  if (
    !C.isRecord(raw) ||
    (opts?.requireChildrenArray
      ? !Array.isArray(raw.children)
      : opts?.defaultType === undefined && typeof raw.type !== 'string')
  ) {
    C.diagnose(
      s,
      'unsupported-node',
      p,
      opts?.unknownType ??
        (C.isRecord(raw) && typeof raw.type === 'string' ? raw.type : 'unknown')
    );
    return [];
  }
  const t =
    typeof raw.type === 'string' ? raw.type : (opts?.defaultType as string);
  C.countNode(s, p, t);
  return (
    customNodeFor(
      s,
      t,
      raw,
      p,
      (nodes) => convertChildren(nodes, raw, t),
      opts?.inlineContext
    ) ?? handleBuiltIn(raw, t)
  );
};
