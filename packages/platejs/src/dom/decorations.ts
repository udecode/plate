import * as C from '../core';
import {
  type LeafDecorationSpan,
  resolveInlineReplaceWinners,
} from '../core/dom-html-shared';
import * as PU from '../core/plugin-utils';
import * as RS from '../core/render-spec';
import { getFlatTreeParentElement } from './clip-rect';
import { isComposingKeyEvent } from './composing-key';
import { applyAttrs, createEmptyZeroWidthSpan } from './create-leaf';
import {
  type DecorationPortalHost,
  hasEditableBlockDecoration,
  publishDecorationPortals,
  registerEditableDecorationEngine,
  unregisterEditableDecorationEngine,
  viewRangeDecorations,
} from './deco-portals';
import * as DT from './dom-tree';
import { collectShadowRoots } from './foreign-surface';
import {
  codePointStep,
  comparePoints,
  isCollapsedSelection,
  orderedSelectionPoints,
} from './input-helpers';
import { eraseRange } from './input/commands';
import * as PT from './input/points';
import { wordDeleteOffset } from './motion';
import { getComposedEventTarget } from './observer';
import { descendDomPath, getContentContainer } from './render/dom-queries';
import { isEventOwnedByEditable } from './roots/state';
import type {
  DecorationDriver,
  DOMSpec,
  EditorDomElement,
  HighlightHitResult,
  HighlightRange,
  MountedBlockSlotView,
} from './types';

export type ExternalTextDecoration = {
  readonly attributes?: Readonly<Record<string, unknown>>;
  readonly end: number;
  readonly key?: string;
  readonly start: number;
};

export interface DecorationSourceLike {
  readonly attributes?: unknown;
  readonly highlights?: (ctx: {
    readonly editor: C.Editor;
    readonly root?: string;
  }) => readonly HighlightRange[];
  readonly id?: string;
  readonly kinds?: readonly string[];
  readonly observe?: (ctx: Record<string, unknown>) => (() => void) | void;
  readonly read?: (ctx: Record<string, unknown>) => readonly unknown[] | void;
  readonly static?: boolean;
  readonly subscribe?: (
    refresh: (hint?: unknown) => void
  ) => (() => void) | void;
}

export { hasEditableBlockDecoration, viewRangeDecorations };

export interface MountDecorationEngine {
  readonly attachHandlers: (
    editable: HTMLElement,
    isReadOnly: () => boolean
  ) => () => void;
  readonly decorateTextLeaf: NonNullable<DOMSpec['decorateTextLeaf']> & {
    isActive: () => boolean;
  };
  readonly destroy: () => void;
  readonly highlightsAtPoint: (
    x: number,
    y: number
  ) => readonly HighlightHitResult[];
  readonly observe: (
    refresh: (opts?: { readonly blockIndices?: readonly number[] }) => void
  ) => () => void;
  readonly renderDecoratedLeaf: typeof renderDecoratedLeaf;
  readonly resolveRefreshBlocks: (opts?: unknown) => readonly number[] | null;
  readonly syncBlocks: (
    dirty?: Iterable<number> | readonly C.ChunkDiffSpan[] | null
  ) => void;
  readonly syncHighlights: () => void;
  readonly syncPortals: () => void;
  readonly updateDecorations: (
    next:
      | ((editor: C.Editor) => readonly HighlightRange[])
      | readonly DecorationSourceLike[]
      | undefined
  ) => void;
}

type RuntimeEntry = { decorate: unknown; pluginKey?: string };
type HLType = 'grammar-error' | 'highlight' | 'spelling-error';
type HLLike = {
  add?: (r: StaticRange) => void;
  priority?: number;
  type?: HLType;
};
type HLGroup = { priority: number; ranges: StaticRange[]; type?: HLType };
type DecoSpan = LeafDecorationSpan & {
  destroy?: (dom: Node) => void;
  toDOM?: (doc: Document) => Node | null | undefined;
};
type SrcCache = {
  hasObserve: boolean;
  values: WeakMap<
    C.Descendant,
    WeakMap<C.Descendant, Map<string, readonly unknown[]>>
  >;
  version: number;
};
type RepIv = { atomic: boolean; end: number; start: number };
type Fold = {
  copyPolicy: 'exclude' | 'model';
  fromIndex: number;
  item: Record<string, unknown>;
  key: string;
  toIndex: number;
};
type BWidget = {
  blockIndex: number;
  item: Record<string, unknown>;
  key: string;
  side: number;
};

const GLOBALS_KEY =
  /*#__PURE__*/
  Symbol.for('platejs.vnext.highlightGlobals');
const DECO_SEL = `[${DT.ATTR_LEAF_SLICE}],[${DT.ATTR_DECORATION_REPLACE}],[${DT.ATTR_DECORATION_WIDGET}]`;
const DECO_PORTAL_ATTR = 'data-editor-deco-portal';
const COMMENT_RE = /^data-comment(?:-ids?|-active)?$/;
const AUTHORED_SEM_RE =
  /^data-(editor-(node$|inactive-selection$|authored-)|authored(-|$))/;
const AUTHORED_MERGE_RE =
  /^data-(editor-authored-(kind|groups|author|change)|authored-changes)$/;
const BLOCK_OR_HIDDEN_RE = /(?:^|;)\s*display\s*:\s*(?:block|none)\b/i;
const BLANK_GIF =
  'data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7';
const INACTIVE_SEL = 'editor-inactive-selection';
const INACTIVE_HL_STYLE_ATTR = 'data-editor-inactive-selection-style';

const DECO_NODE_CLEANUPS =
  /*#__PURE__*/
  new WeakMap<Node, () => void>();

/** Registers an explicit cleanup callback for a DOM node returned by a decoration's `toDOM`. */
export const registerDecorationCleanup = (
  node: Node,
  cleanup: () => void
): void => {
  DECO_NODE_CLEANUPS.set(node, cleanup);
};

const INACTIVE_HL_STYLE_ROOTS =
  /*#__PURE__*/
  new WeakSet<Node>();

const ensureInactiveHighlightStyle = (editable: HTMLElement): void => {
  const rootNode = editable.getRootNode?.() ?? editable.ownerDocument;
  if (!rootNode || INACTIVE_HL_STYLE_ROOTS.has(rootNode)) return;
  INACTIVE_HL_STYLE_ROOTS.add(rootNode);
  const doc = editable.ownerDocument;
  const target =
    typeof ShadowRoot !== 'undefined' && rootNode instanceof ShadowRoot
      ? rootNode
      : doc.head;
  if (!target || target.querySelector?.(`[${INACTIVE_HL_STYLE_ATTR}]`)) return;
  const style = doc.createElement('style');
  style.setAttribute(INACTIVE_HL_STYLE_ATTR, 'true');
  style.textContent = `::highlight(${INACTIVE_SEL}){background-color:rgba(59,130,246,0.22);background-color:color-mix(in oklab,var(--editor-primary,var(--primary,Highlight)) 22%,transparent);}`;
  target.appendChild(style);
};

interface InactiveDocHubEntry {
  readonly el: HTMLElement;
  readonly isInactive: () => boolean;
  readonly keeps: (t: EventTarget | null) => boolean;
  readonly setInactive: (v: boolean) => void;
}

interface InactiveDocHub {
  cleanup: (() => void) | null;
  readonly entries: Set<InactiveDocHubEntry>;
  lastMarkedPointerDownAt: number;
  winBlurCleanup: (() => void) | null;
}

const INACTIVE_DOC_HUBS =
  /*#__PURE__*/
  new WeakMap<Document, InactiveDocHub>();

const syncHubWindowBlur = (doc: Document, hub: InactiveDocHub): void => {
  let anyActive = false;
  for (const e of hub.entries) {
    if (e.isInactive()) {
      anyActive = true;
      break;
    }
  }
  if (anyActive) {
    if (!hub.winBlurCleanup && doc.defaultView) {
      const win = doc.defaultView;
      const onBlur = () => {
        for (const e of [...hub.entries]) {
          if (e.isInactive()) e.setInactive(false);
        }
      };
      win.addEventListener('blur', onBlur);
      hub.winBlurCleanup = () => win.removeEventListener('blur', onBlur);
    }
  } else if (hub.winBlurCleanup) {
    hub.winBlurCleanup();
    hub.winBlurCleanup = null;
  }
};

const registerInactiveDocEntry = (
  doc: Document,
  entry: InactiveDocHubEntry
): {
  readonly getLastMarkedAt: () => number;
  readonly syncActive: () => void;
  readonly unregister: () => void;
} => {
  const hub = PU.getOrInit(INACTIVE_DOC_HUBS, doc, (): InactiveDocHub => ({
    cleanup: null,
    entries: new Set(),
    lastMarkedPointerDownAt: 0,
    winBlurCleanup: null,
  }));
  hub.entries.add(entry);
  if (!hub.cleanup) {
    const onPointerDown = (ev: Event) => {
      const target = getComposedEventTarget(ev);
      let keptAny = false;
      for (const e of [...hub.entries]) {
        if (e.keeps(target)) {
          keptAny = true;
          continue;
        }
        if (!e.isInactive()) continue;
        if (target instanceof Node && e.el.contains(target)) continue;
        e.setInactive(false);
      }
      if (keptAny) hub.lastMarkedPointerDownAt = Date.now();
    };
    const onFocusIn = (ev: Event) => {
      const target = getComposedEventTarget(ev);
      for (const e of [...hub.entries]) {
        if (!e.isInactive() || e.keeps(target)) continue;
        e.setInactive(false);
      }
    };
    doc.addEventListener('pointerdown', onPointerDown, true);
    doc.addEventListener('focusin', onFocusIn, true);
    hub.cleanup = () => {
      doc.removeEventListener('pointerdown', onPointerDown, true);
      doc.removeEventListener('focusin', onFocusIn, true);
    };
  }
  return {
    getLastMarkedAt: () => hub.lastMarkedPointerDownAt,
    syncActive: () => syncHubWindowBlur(doc, hub),
    unregister: () => {
      hub.entries.delete(entry);
      if (!hub.entries.size) {
        hub.winBlurCleanup?.();
        hub.winBlurCleanup = null;
        hub.cleanup?.();
        hub.cleanup = null;
        INACTIVE_DOC_HUBS.delete(doc);
      } else {
        syncHubWindowBlur(doc, hub);
      }
    },
  };
};

let inlineRenderVer = 0;

const sourceCaches = new WeakMap<C.Editor, WeakMap<object, SrcCache>>();
const findActiveVers = new WeakMap<C.Editor, WeakMap<object, number>>();

const orderPts = (a: C.Point, b: C.Point): readonly [C.Point, C.Point] =>
  comparePoints(a, b) <= 0 ? [a, b] : [b, a];

const hlGlobals = () =>
  ((
    globalThis as Record<
      symbol,
      | {
          byObj: WeakMap<object, string>;
          docs: WeakSet<Document>;
          owners: Map<string, Map<symbol, HLGroup>>;
        }
      | undefined
    >
  )[GLOBALS_KEY] ??= {
    byObj: new WeakMap(),
    docs: new WeakSet(),
    owners: new Map(),
  });

const hlEnv = () =>
  globalThis as {
    CSS?: {
      highlights?: {
        delete: (n: string) => void;
        highlightsFromPoint?: (
          x: number,
          y: number,
          o?: { shadowRoots?: readonly ShadowRoot[] }
        ) => ReadonlyArray<{
          highlight: unknown;
          ranges: readonly AbstractRange[];
        }>;
        set: (n: string, h: unknown) => void;
      };
    };
    Highlight?: new (...r: StaticRange[]) => HLLike;
    StaticRange?: new (init: {
      endContainer: Node;
      endOffset: number;
      startContainer: Node;
      startOffset: number;
    }) => StaticRange;
  };

const hasNativeHL = (): boolean => {
  const g = hlEnv();
  return Boolean(
    g.CSS?.highlights &&
    typeof g.Highlight === 'function' &&
    typeof g.StaticRange === 'function'
  );
};

function flushHL(name: string): void {
  const { CSS, Highlight: Ctor } = hlEnv();
  const reg = CSS?.highlights;
  if (!reg) return;
  const { byObj, owners: all } = hlGlobals();
  const map = all.get(name);
  const clear = () => {
    all.delete(name);
    reg.delete(name);
  };
  if (!map?.size) {
    clear();
    return;
  }
  if (!Ctor) return;
  const merged: StaticRange[] = [];
  let maxP = 0;
  let type: HLType | undefined;
  for (const [id, e] of [...map]) {
    const live = e.ranges.filter(
      (r: StaticRange) =>
        (r.startContainer as { isConnected?: boolean } | null)?.isConnected !==
          false &&
        (r.endContainer as { isConnected?: boolean } | null)?.isConnected !==
          false
    );
    if (!live.length) {
      map.delete(id);
      continue;
    }
    merged.push(...live);
    if (e.priority > maxP) maxP = e.priority;
    type ??= e.type;
  }
  if (!merged.length) {
    clear();
    return;
  }
  let hl: HLLike;
  try {
    hl = new Ctor();
    if (typeof hl.add === 'function') for (const r of merged) hl.add(r);
    else hl = new Ctor(...merged);
  } catch {
    hl = new Ctor(...merged);
  }
  if (maxP) hl.priority = maxP;
  if (type) hl.type = type;
  if (typeof hl === 'object' && hl !== null) byObj.set(hl, name);
  reg.set(name, hl);
}

/** Paint-only decorations via `CSS.highlights` (`StaticRange`) with multi-editor isolation. */
export function createHighlightDecorationDriver(): DecorationDriver {
  const id = Symbol('hl');
  const active = new Set<string>();
  const local = new Map<string, readonly StaticRange[]>();
  let lastEl: HTMLElement | null = null;
  const drop = (n: string) => {
    hlGlobals().owners.get(n)?.delete(id);
    flushHL(n);
    active.delete(n);
    local.delete(n);
  };
  return {
    destroy: () => {
      for (const n of [...active]) drop(n);
      lastEl = null;
    },
    highlightsAtPoint: (x, y) => {
      const reg = hlEnv().CSS?.highlights;
      const out: HighlightHitResult[] = [];
      if (typeof reg?.highlightsFromPoint === 'function') {
        const sr = lastEl ? collectShadowRoots(lastEl) : [];
        const { byObj } = hlGlobals();
        for (const h of reg.highlightsFromPoint(
          x,
          y,
          sr.length ? { shadowRoots: sr } : undefined
        )) {
          const name =
            typeof h.highlight === 'object' && h.highlight !== null
              ? byObj.get(h.highlight)
              : undefined;
          if (!name || !active.has(name)) continue;
          const own = new Set<AbstractRange>(local.get(name));
          for (const range of h.ranges) {
            if (
              own.has(range) ||
              (lastEl &&
                range.startContainer &&
                lastEl.contains(range.startContainer))
            ) {
              out.push({ name, range });
            }
          }
        }
        return out;
      }
      for (const [name, ranges] of local) {
        for (const sr of ranges) {
          try {
            const live = sr.startContainer.ownerDocument?.createRange();
            if (!live) continue;
            live.setStart(sr.startContainer, sr.startOffset);
            live.setEnd(sr.endContainer, sr.endOffset);
            if (
              [...(live.getClientRects?.() ?? [])].some(
                (rc) =>
                  x >= rc.left && x <= rc.right && y >= rc.top && y <= rc.bottom
              )
            ) {
              out.push({ name, range: sr });
            }
          } catch {
            continue;
          }
        }
      }
      return out;
    },
    sync: (el, ranges, toDOMPoint) => {
      lastEl = el;
      const { docs, owners: all } = hlGlobals();
      const doc = el.ownerDocument;
      if (!docs.has(doc)) {
        docs.add(doc);
        const css = (
          doc.defaultView as {
            CSS?: { registerProperty?: (d: unknown) => void };
          } | null
        )?.CSS;
        if (typeof css?.registerProperty === 'function') {
          for (const k of ['search', 'current', 'selection', 'comment']) {
            try {
              css.registerProperty({
                inherits: true,
                initialValue: 'transparent',
                name: `--editor-highlight-${k}-bg`,
                syntax: '<color>',
              });
            } catch {
              continue;
            }
          }
        }
      }
      const { CSS, Highlight: HLCtor, StaticRange: SRCtor } = hlEnv();
      if (!CSS?.highlights || !HLCtor || !SRCtor) {
        if (ranges.length) {
          el.setAttribute('data-highlight-count', String(ranges.length));
        } else el.removeAttribute('data-highlight-count');
        return;
      }
      const byName = new Map<string, HLGroup>();
      for (const r of ranges) {
        const a = toDOMPoint(r.anchor);
        const b = toDOMPoint(r.focus);
        if (!a || !b) continue;
        const swap =
          a[0] === b[0]
            ? a[1] > b[1]
            : Boolean(a[0].compareDocumentPosition?.(b[0]) & 2);
        const [s, e] = swap ? [b, a] : [a, b];
        const g = PU.getOrInit(byName, r.name, () => ({
          priority: r.priority ?? 0,
          ranges: [],
          type: r.type,
        }));
        g.priority = Math.max(g.priority, r.priority ?? 0);
        g.type ??= r.type;
        g.ranges.push(
          new SRCtor({
            endContainer: e[0],
            endOffset: e[1],
            startContainer: s[0],
            startOffset: s[1],
          })
        );
      }
      for (const p of [...active]) if (!byName.has(p)) drop(p);
      for (const [n, g] of byName) {
        const map = PU.getOrInit(all, n, () => new Map());
        const prev = map.get(id);
        map.set(id, g);
        try {
          flushHL(n);
          local.set(n, g.ranges);
          active.add(n);
        } catch (error) {
          if (prev) map.set(id, prev);
          else {
            map.delete(id);
            if (!map.size) all.delete(n);
          }
          throw error;
        }
      }
    },
  };
}

const findStore = (ed: C.Editor) =>
  C.hasPlugin(ed, 'find')
    ? (C.getPluginStore(ed, 'find').get() as
        | { count?: number; query?: string; version?: number }
        | undefined)
    : undefined;

const isIdleFind = (ed: C.Editor, e: RuntimeEntry): boolean => {
  if (e.pluginKey !== 'find' || !e.decorate) return false;
  const st = findStore(ed);
  if (!st) return true;
  const vers = findActiveVers.get(ed);
  const at = vers?.get(e.decorate);
  if (at === undefined) return !st.count && !st.query;
  if (st.version !== at && !st.count && !st.query) {
    vers?.delete(e.decorate);
    return true;
  }
  return false;
};

const hasObs = (d: unknown) => {
  const o = PU.asObject(d);
  return typeof o?.observe === 'function' || typeof o?.subscribe === 'function';
};
const isPaintHL = (e: RuntimeEntry) =>
  hasNativeHL() && typeof PU.asObject(e.decorate)?.highlights === 'function';
const hasKind = (d: unknown, k: string) => {
  const ks = PU.asObject(d)?.kinds;
  return !Array.isArray(ks) || ks.includes(k);
};
const pluginCtx = (ed: C.Editor, pk?: string): Record<string, unknown> => {
  if (!pk || !C.hasPlugin(ed, pk)) return {};
  try {
    return {
      options: C.pluginOptions(ed, pk),
      store: C.getPluginStore(ed, pk),
      viewStore: C.getPluginViewStore(ed, pk),
    };
  } catch {
    return {};
  }
};

function resolveDecoratorRefreshBlocks(
  ed: C.Editor,
  root: string | undefined,
  opts: unknown
): readonly number[] | null {
  if (!PU.isObj(opts)) return null;
  const r = opts as {
    blockIndices?: readonly number[];
    clear?: boolean;
    keys?: ReadonlyArray<string | number>;
    nodeKeys?: 'all' | ReadonlyArray<string | number>;
  };
  if (r.clear || r.nodeKeys === 'all') return null;
  if (Array.isArray(r.blockIndices)) {
    return [
      ...new Set(r.blockIndices.filter((i) => typeof i === 'number' && i >= 0)),
    ];
  }
  const ks = Array.isArray(r.nodeKeys)
    ? r.nodeKeys
    : Array.isArray(r.keys)
      ? r.keys
      : null;
  if (!ks) return null;
  const out = new Set<number>();
  const tr = root ?? ed.state.root ?? 'main';
  for (const k of ks) {
    const p = C.nodesPath(ed, k as C.NodeKey, tr);
    if (p && typeof p[0] === 'number') out.add(p[0]);
  }
  return [...out];
}

function readSource(
  ed: C.Editor,
  e: RuntimeEntry,
  node: C.Descendant,
  path: C.Path,
  root?: string
): readonly unknown[] {
  const { decorate: d, pluginKey: pk } = e;
  if (!d || (typeof d !== 'object' && typeof d !== 'function')) return [];
  const { version } = ed.state;
  const srcs = PU.getOrInit(sourceCaches, ed, () => new WeakMap());
  let sc = srcs.get(d);
  if (!sc || (!sc.hasObserve && sc.version !== version)) {
    sc = { hasObserve: sc ? false : hasObs(d), values: new WeakMap(), version };
    srcs.set(d, sc);
  }
  const bk =
    path.length === 1
      ? node
      : (C.blockAt(ed, path[0], root ?? ed.state.root) ?? node);
  const paths = PU.getOrInit(
    PU.getOrInit(sc.values, bk, () => new WeakMap()),
    node,
    () => new Map()
  );
  const k = `${pk ?? ''}:${path.join(',')}`;
  const hit = paths.get(k);
  if (hit) return hit;
  try {
    const ctx = { ...pluginCtx(ed, pk), editor: ed };
    const raw =
      typeof d === 'function'
        ? (d as (...a: unknown[]) => unknown)(node, path, ctx)
        : (d as DecorationSourceLike).read?.({ ...ctx, entry: [node, path] });
    const res = Array.isArray(raw) ? raw : [];
    paths.set(k, res);
    return res;
  } catch {
    return [];
  }
}

const attrVal = (k: string, v: unknown) =>
  k === 'style' && PU.isObj(v)
    ? RS.serializeStyle(v) || undefined
    : PU.isObj(v) || typeof v === 'function'
      ? JSON.stringify(v)
      : String(v);

const mergeRec = (
  a?: Record<string, unknown>,
  b?: Record<string, unknown>
): Record<string, unknown> | undefined => {
  if (!a) return b ? { ...b } : undefined;
  if (!b) return { ...a };
  const m: Record<string, unknown> = { ...a, ...b };
  const cn = [PU.nonEmptyString(a.className), PU.nonEmptyString(b.className)]
    .filter(Boolean)
    .join(' ');
  if (cn) m.className = cn;
  if (PU.isObj(a.style) && PU.isObj(b.style)) {
    m.style = { ...a.style, ...b.style };
  }
  return m;
};

function flattenAttrs(
  specs: readonly unknown[],
  item: Record<string, unknown>,
  range?: { anchor: C.Point; focus: C.Point }
) {
  let def: Record<string, unknown> | undefined;
  for (const s of specs) {
    let n: Record<string, unknown> | undefined;
    if (typeof s === 'function') {
      try {
        n = PU.asObject(s({ decoration: range ? { ...item, range } : item }));
      } catch {
        continue;
      }
    } else n = PU.asObject(s);
    if (n) def = mergeRec(def, n);
  }
  const props = PU.asObject(item.attributes ?? item.attrs);
  const ec = PU.nonEmptyString(item.className);
  const merged = mergeRec(def, ec ? { ...props, className: ec } : props);
  let attrs: Record<string, string> | undefined;
  for (const [k, v] of Object.entries(merged ?? {})) {
    if (k === 'className' || v === undefined) continue;
    const s = attrVal(k, v);
    if (s !== undefined) (attrs ??= {})[k] = s;
  }
  return { attrs, className: PU.nonEmptyString(merged?.className) };
}

const rangePts = (item: Record<string, unknown>) => {
  const r = PU.asObject(item.range ?? item);
  const anchor = PU.asObject(r?.anchor) as C.Point | undefined;
  const focus = PU.asObject(r?.focus) as C.Point | undefined;
  return typeof anchor?.offset === 'number' && typeof focus?.offset === 'number'
    ? { anchor, focus }
    : null;
};

const sliceLeaf = (
  path: C.Path,
  len: number,
  s: C.Point,
  e: C.Point
): readonly [number, number] | null => {
  if (C.pathCompare(path, s.path) < 0 || C.pathCompare(path, e.path) > 0) {
    return null;
  }
  const a = C.pathEquals(path, s.path) ? DT.clampOffset(s.offset, len) : 0;
  const b = C.pathEquals(path, e.path) ? DT.clampOffset(e.offset, len) : len;
  return b > a ? [a, b] : null;
};

function materializeDomValue(
  doc: Document,
  val: unknown,
  depth = 0
): Node | null {
  if (val == null || typeof val === 'boolean' || depth > 24) return null;
  if (typeof val === 'string' || typeof val === 'number') {
    return doc.createTextNode(String(val));
  }
  if (typeof Node !== 'undefined' && val instanceof Node) return val;
  if (Array.isArray(val)) {
    const f = doc.createDocumentFragment();
    for (const x of val) {
      const ch = materializeDomValue(doc, x, depth + 1);
      if (ch) f.append(ch);
    }
    return f.childNodes.length ? f : null;
  }
  return null;
}

function mountDomContent(
  doc: Document,
  host: HTMLElement,
  toDOM?: (d: Document) => Node | null | undefined,
  destroy?: (dom: Node) => void
): (() => void) | null {
  if (typeof toDOM !== 'function') return null;
  try {
    const raw = toDOM(doc);
    const node = raw ? materializeDomValue(doc, raw) : null;
    if (!node) return null;
    host.append(node);
    const regCleanup = DECO_NODE_CLEANUPS.get(node);
    if (!regCleanup && typeof destroy !== 'function') return null;
    let disposed = false;
    return () => {
      if (disposed) return;
      disposed = true;
      DECO_NODE_CLEANUPS.delete(node);
      try {
        regCleanup?.();
      } catch {
        // ignore cleanup error
      }
      try {
        destroy?.(node);
      } catch {
        // ignore destroy error
      }
    };
  } catch {
    // ignore user decoration render errors
    return null;
  }
}

const leafHostsIn = (c: HTMLElement): HTMLElement[] => {
  const out: HTMLElement[] = [];
  const walk = (el: HTMLElement) => {
    for (const ch of el.children as Iterable<HTMLElement>) {
      if (DT.isTextHost(ch)) out.push(ch);
      else if (!PT.isElOrWidgetDom(ch)) walk(ch);
    }
  };
  walk(c);
  return out;
};

const textHostAt = (
  c: HTMLElement,
  kids: readonly C.Descendant[],
  idx: number
) => {
  let ord = 0;
  for (let i = 0; i < idx && i < kids.length; i += 1) {
    if (!C.isElementNode(kids[i])) ord += 1;
  }
  return leafHostsIn(c)[ord];
};
const numAttr = (el: Element, n: string): number => {
  const r = DT.getAttr(el, n);
  const v = r === null ? Number.NaN : Number(r);
  return Number.isFinite(v) ? v : -1;
};
const attrSpan = (
  el: Element,
  k: 'replace' | 'slice'
): readonly [number, number] => [
  numAttr(el, `data-editor-${k}-start`),
  numAttr(el, `data-editor-${k}-end`),
];
const isCellWrap = (n: Node): n is Element =>
  n.nodeType === 1 &&
  DT.hasAttr(n as Element, 'data-live-markdown-cell') &&
  !DT.hasAttr(n as Element, DT.ATTR_DECORATION_WIDGET);

function subtreeDomPt(
  c: HTMLElement,
  off: number,
  after: boolean,
  emptyToLen = false
): readonly [Node, number] | null {
  const ts: globalThis.Text[] = [];
  DT.collectTextNodesInSubtree(c, ts);
  if (!ts.length) return null;
  let rem = off;
  for (let i = 0; i < ts.length; i += 1) {
    const t = ts[i];
    const len = PT.domTextLength(t);
    if (rem < len || (rem === len && (!after || i === ts.length - 1))) {
      return [t, emptyToLen && !len ? t.length : Math.min(rem, t.length)];
    }
    rem -= len;
  }
  const last = ts.at(-1);
  return last ? [last, last.length] : null;
}

function subtreeTextOff(
  c: HTMLElement,
  target: globalThis.Text,
  off: number,
  zeroEmpty: boolean
): number | null {
  const ts: globalThis.Text[] = [];
  DT.collectTextNodesInSubtree(c, ts);
  let acc = 0;
  for (const t of ts) {
    if (t === target) {
      return acc + (zeroEmpty && !PT.domTextLength(t) ? 0 : off);
    }
    acc += PT.domTextLength(t);
  }
  return null;
}

function partOffset(part: Element, atEnd: boolean): number {
  const buf = numAttr(part, 'data-editor-slice-offset');
  if (buf >= 0) return buf;
  if (DT.hasAttr(part, DT.ATTR_LEAF_SLICE)) {
    return numAttr(
      part,
      atEnd ? 'data-editor-slice-end' : 'data-editor-slice-start'
    );
  }
  if (DT.hasAttr(part, DT.ATTR_DECORATION_REPLACE)) {
    return numAttr(
      part,
      atEnd ? 'data-editor-replace-end' : 'data-editor-replace-start'
    );
  }
  if (DT.hasAttr(part, DT.ATTR_DECORATION_WIDGET)) {
    return numAttr(part, 'data-editor-widget-offset');
  }
  if (DT.hasAttr(part, 'data-live-markdown-cell')) {
    const ks = part.childNodes;
    for (
      let i = atEnd ? ks.length - 1 : 0;
      atEnd ? i >= 0 : i < ks.length;
      i += atEnd ? -1 : 1
    ) {
      if (ks[i].nodeType === 1) {
        const v = partOffset(ks[i] as Element, atEnd);
        if (v >= 0) return v;
      }
    }
  }
  return DT.isZeroWidth(part) ? 0 : -1;
}

function fromSliceHost(
  host: HTMLElement,
  node: Node,
  off: number
): number | null {
  if (node === host || (isCellWrap(node) && host.contains(node))) {
    const ks = node.childNodes;
    if (!ks.length) return 0;
    const at = off < ks.length ? ks[off] : null;
    if (at?.nodeType === 1) {
      const v = partOffset(at as Element, false);
      if (v >= 0) return v;
    }
    const prev = off > 0 ? ks[Math.min(off, ks.length) - 1] : null;
    return Math.max(
      prev?.nodeType === 1 ? partOffset(prev as Element, true) : -1,
      0
    );
  }
  const part = DT.elOf(node)?.closest<HTMLElement>(DECO_SEL);
  if (!part || !host.contains(part)) return null;
  if (DT.hasAttr(part, DT.ATTR_LEAF_SLICE)) {
    const [s, e] = attrSpan(part, 'slice');
    if (s < 0 || e < 0) return null;
    return DT.isTextDOM(node)
      ? Math.max(
          s,
          Math.min(e, s + (subtreeTextOff(part, node, off, false) ?? off))
        )
      : off > 0
        ? e
        : s;
  }
  const v = partOffset(part, off > 0);
  return v >= 0 ? v : null;
}

function toSliceHost(
  host: HTMLElement,
  off: number,
  after: boolean
): readonly [Node, number] | null {
  const kids: ChildNode[] = [];
  for (const ch of host.childNodes) {
    if (isCellWrap(ch)) kids.push(...ch.childNodes);
    else kids.push(ch);
  }
  let bestPt: readonly [Node, number] | null = null;
  let bestD = Number.POSITIVE_INFINITY;
  const note = (d: number, pt: readonly [Node, number]) => {
    if (d < bestD) {
      bestD = d;
      bestPt = pt;
    }
  };
  const edge = (el: Element, isAfter: boolean): readonly [Node, number] => {
    const p = el.parentNode ?? host;
    const i = DT.childIndex(p, el);
    return [p, isAfter ? i + 1 : i];
  };
  const sliceAt = (n: ChildNode | undefined, s: number) =>
    Boolean(
      n?.nodeType === 1 &&
      DT.hasAttr(n as Element, DT.ATTR_LEAF_SLICE) &&
      numAttr(n as Element, 'data-editor-slice-start') === s
    );
  for (let i = 0; i < kids.length; i += 1) {
    if (kids[i].nodeType !== 1) continue;
    const el = kids[i] as HTMLElement;
    const buf = DT.getAttr(el, 'data-editor-deco-buffer');
    if (buf) {
      const bo = numAttr(el, 'data-editor-slice-offset');
      if (bo >= 0) {
        const pt = edge(el, buf === 'after');
        if (
          off === bo &&
          !(after && buf === 'before' && sliceAt(kids[i + 1], bo))
        ) {
          return pt;
        }
        note(Math.abs(off - bo), pt);
      }
    } else if (DT.hasAttr(el, DT.ATTR_LEAF_SLICE)) {
      const [s, e] = attrSpan(el, 'slice');
      if (s < 0 || e < 0) continue;
      const pt = (l: number): readonly [Node, number] =>
        subtreeDomPt(el, l, after) ?? [el, 0];
      if (off >= s && off <= e) {
        if (
          after &&
          off === e &&
          kids.slice(i + 1).some((k) => sliceAt(k, e))
        ) {
          continue;
        }
        return pt(off - s);
      }
      note(off < s ? s - off : off - e, pt(off < s ? 0 : e - s));
    } else if (DT.hasAttr(el, DT.ATTR_DECORATION_REPLACE)) {
      const [rs, re] = attrSpan(el, 'replace');
      if (rs >= 0 && re >= 0) {
        note(off < rs ? rs - off : off > re ? off - re : 0, edge(el, off > rs));
      }
    } else if (DT.isZeroWidth(el)) {
      const zw = DT.resolveTextHostPoint(el, 0);
      if (zw) return zw;
    }
  }
  return bestPt ?? [host, 0];
}

function readReplaces(
  bEl: HTMLElement | null,
  bMod: C.Descendant | null,
  path: C.Path
): { intervals: RepIv[]; text: string } | null {
  if (!bEl || !bMod || path.length < 2) return null;
  const rel = path.slice(1);
  const desc = descendDomPath(bEl, bMod, rel, false);
  const idx = rel.at(-1) ?? 0;
  const leaf =
    desc && C.isElementNode(desc.model) ? desc.model.children[idx] : null;
  if (!desc || !C.isElementNode(desc.model) || !leaf || !C.isTextNode(leaf)) {
    return null;
  }
  const els = textHostAt(
    getContentContainer(desc.dom),
    desc.model.children,
    idx
  )?.querySelectorAll<HTMLElement>(`[${DT.ATTR_DECORATION_REPLACE}="true"]`);
  if (!els?.length) return null;
  const intervals: RepIv[] = [];
  for (const el of els) {
    const [start, end] = attrSpan(el, 'replace');
    if (start >= 0 && end > start) {
      intervals.push({
        atomic: DT.getAttr(el, 'data-editor-replace-atomic') !== 'false',
        end,
        start,
      });
    }
  }
  return intervals.length ? { intervals, text: leaf.text } : null;
}

const clampWord = (
  t: string,
  o: number,
  fwd: boolean,
  ivs: readonly RepIv[]
) => {
  let out = wordDeleteOffset(t, o, fwd);
  for (const iv of ivs) {
    if (iv.atomic && out > iv.start && out < iv.end) {
      out = fwd ? iv.end : iv.start;
    }
  }
  return out;
};

const atomicHit = (ivs: readonly RepIv[], o: number, fwd: boolean) =>
  ivs.find(
    (iv) =>
      iv.atomic &&
      (fwd ? o >= iv.start && o < iv.end : o > iv.start && o <= iv.end)
  );

const inlineDecoOps: PT.InlineDecoOps = {
  del(getEl, getMod, sel, fwd, word) {
    const read = (p: C.Path) => readReplaces(getEl(p[0]), getMod(p[0]), p);
    if (
      !C.pathEquals(sel.anchor.path, sel.focus.path) ||
      sel.anchor.offset !== sel.focus.offset
    ) {
      const [from, to] = orderPts(sel.anchor, sel.focus);
      const exp = (pt: C.Point, end: boolean) => {
        const h = read(pt.path)?.intervals.find(
          (iv) => iv.atomic && pt.offset > iv.start && pt.offset < iv.end
        );
        return h ? { offset: end ? h.end : h.start, path: pt.path } : pt;
      };
      const [nf, nt] = [exp(from, false), exp(to, true)];
      return nf !== from || nt !== to
        ? { anchor: nf, focus: nt, kind: 'text' }
        : null;
    }
    const p = sel.focus;
    const d = read(p.path);
    if (!d) return null;
    if (word) {
      const t = clampWord(d.text, p.offset, fwd, d.intervals);
      if (t === p.offset) return null;
      const tp = { offset: t, path: p.path };
      return { anchor: fwd ? p : tp, focus: fwd ? tp : p, kind: 'text' };
    }
    const iv = atomicHit(d.intervals, p.offset, fwd);
    return iv
      ? {
          anchor: { offset: iv.start, path: p.path },
          focus: { offset: iv.end, path: p.path },
          kind: 'text',
        }
      : null;
  },
  fromDOM(bEl, node, off, resolveChain) {
    const host = DT.elOf(node)?.closest<HTMLElement>(
      '[data-editor-node="text"]'
    );
    if (!host || !bEl.contains(host)) return null;
    const owner = resolveChain(host.parentElement);
    if (!owner) return null;
    const ord = leafHostsIn(getContentContainer(owner.domEl)).indexOf(host);
    if (ord === -1) return null;
    let idx = -1;
    for (let i = 0, r = ord; i < owner.model.children.length; i += 1) {
      if (!C.isElementNode(owner.model.children[i])) {
        if (r === 0) {
          idx = i;
          break;
        }
        r -= 1;
      }
    }
    const leaf = idx >= 0 ? owner.model.children[idx] : null;
    if (!leaf || !C.isTextNode(leaf)) return null;
    const res = host.querySelector(DECO_SEL)
      ? fromSliceHost(host, node, off)
      : DT.isTextDOM(node)
        ? subtreeTextOff(host, node, off, true)
        : null;
    return res !== null
      ? {
          offset: DT.clampOffset(res, leaf.text.length),
          path: [...owner.path, idx],
        }
      : null;
  },
  slice(node) {
    const sl = node?.parentElement?.closest<HTMLElement>(
      `[${DT.ATTR_LEAF_SLICE}]`
    );
    if (!sl) return null;
    const [s, e] = attrSpan(sl, 'slice');
    return [Math.max(s, 0), e >= 0 ? e : undefined];
  },
  step(bEl, bMod, p, fwd, word) {
    const d = readReplaces(bEl, bMod, p.path);
    if (!d) return null;
    if (word) {
      const t = clampWord(d.text, p.offset, fwd, d.intervals);
      return t === p.offset ? null : { offset: t, path: p.path };
    }
    const a = atomicHit(d.intervals, p.offset, fwd);
    if (a) return { offset: fwd ? a.end : a.start, path: p.path };
    const na = d.intervals.find(
      (iv) =>
        !iv.atomic &&
        p.offset >= iv.start &&
        p.offset <= iv.end &&
        (fwd ? p.offset < d.text.length : p.offset > 0)
    );
    if (!na) return null;
    const delta = codePointStep(d.text, p.offset, fwd);
    return { offset: p.offset + (fwd ? delta : -delta), path: p.path };
  },
  toDOM(c, mod, idx, off, after) {
    const leaf = mod.children[idx];
    if (!leaf || !C.isTextNode(leaf)) return null;
    const host = textHostAt(c, mod.children, idx);
    if (!host) return null;
    const cl = DT.clampOffset(off, leaf.text.length);
    return (
      (host.querySelector(DECO_SEL) && toSliceHost(host, cl, after)) ||
      subtreeDomPt(host, cl, after, true)
    );
  },
};

function makeInlineHost(
  doc: Document,
  span: DecoSpan,
  key: string,
  extra: Record<string, string | undefined>,
  onHost?: {
    readonly onPortal?: () => void;
    readonly onToDomCleanup?: (el: HTMLElement, cleanup: () => void) => void;
  }
): EditorDomElement {
  const el = doc.createElement('span') as EditorDomElement;
  const sem: Record<string, string | undefined> = {
    contenteditable: 'false',
    'data-editor-decoration': 'true',
    'data-editor-decoration-key': key,
    ...extra,
  };
  const hasToDom = typeof span.toDOM === 'function';
  const hasRender = !hasToDom && typeof span.render === 'function';
  const fn = hasToDom ? span.toDOM : hasRender ? span.render : undefined;
  if (typeof fn === 'function') {
    sem['data-foreign-surface'] = 'foreign-widget';
    el.__edKey = key;
    el.__edDr = fn as () => unknown;
    if (hasRender) {
      sem[DECO_PORTAL_ATTR] = 'true';
      inlineRenderVer += 1;
      el.__edDrVer = inlineRenderVer;
      onHost?.onPortal?.();
    }
  }
  applyAttrs(el, { attrs: span.attrs, className: span.className }, sem);
  if (hasToDom) {
    const cleanup = mountDomContent(doc, el, span.toDOM, span.destroy);
    if (cleanup) onHost?.onToDomCleanup?.(el, cleanup);
  }
  return el;
}

/** Renders mark, widget, and replace decoration spans inside a text leaf into a DOM fragment. */
function renderDecoratedLeaf(
  doc: Document,
  text: string,
  spans: readonly LeafDecorationSpan[],
  ids: Set<string>,
  emptyBlock = false
): DocumentFragment {
  return renderDecoratedLeafWithHooks(doc, text, spans, ids, emptyBlock);
}

function renderDecoratedLeafWithHooks(
  doc: Document,
  text: string,
  spans: readonly LeafDecorationSpan[],
  ids: Set<string>,
  emptyBlock = false,
  onHost?: {
    readonly onPortal?: () => void;
    readonly onToDomCleanup?: (el: HTMLElement, cleanup: () => void) => void;
  }
): DocumentFragment {
  PT.setDeco(inlineDecoOps);
  const frag = doc.createDocumentFragment();
  const marks: LeafDecorationSpan[] = [];
  const rawReps: Array<{
    end: number;
    key: string;
    span: DecoSpan;
    start: number;
  }> = [];
  const rawWids: Array<{
    key: string;
    offset: number;
    side: number;
    span: DecoSpan;
  }> = [];
  const clamp = (s: LeafDecorationSpan) =>
    [
      DT.clampOffset(Math.min(s.anchorOffset, s.focusOffset), text.length),
      DT.clampOffset(Math.max(s.anchorOffset, s.focusOffset), text.length),
    ] as const;
  let kSeq = 0;
  for (const s of spans as readonly DecoSpan[]) {
    if (s.kind === 'replace') {
      const [start, end] = clamp(s);
      if (end > start) {
        rawReps.push({
          end,
          key: s.key ?? `ir-${start}-${end}-${(kSeq += 1)}`,
          span: s,
          start,
        });
      }
    } else if (s.kind === 'widget') {
      const offset = DT.clampOffset(s.anchorOffset, text.length);
      rawWids.push({
        key: s.key ?? `iw-${offset}-${(kSeq += 1)}`,
        offset,
        side: typeof s.side === 'number' ? s.side : 1,
        span: s,
      });
    } else marks.push(s);
  }
  const reps = resolveInlineReplaceWinners(rawReps);
  const hasInline = reps.length > 0 || rawWids.length > 0;
  const wids = hasInline
    ? rawWids
        .filter(
          (w) =>
            !reps.some(
              (r) =>
                (w.offset > r.start && w.offset < r.end) ||
                (w.offset === r.start && w.side > 0) ||
                (w.offset === r.end && w.side < 0)
            )
        )
        .sort((a, b) => a.offset - b.offset || a.side - b.side)
    : [];
  const mkW = (w: (typeof wids)[number]) =>
    makeInlineHost(
      doc,
      w.span,
      w.key,
      {
        'data-editor-decoration-side': String(w.side),
        'data-editor-decoration-widget': 'true',
        'data-editor-widget-offset': String(w.offset),
      },
      onHost
    );
  const mkR = (r: (typeof reps)[number]) =>
    makeInlineHost(
      doc,
      r.span,
      r.key,
      {
        'data-editor-decoration-replace': 'true',
        'data-editor-replace-atomic':
          r.span.atomic === false ? 'false' : 'true',
        'data-editor-replace-end': String(r.end),
        'data-editor-replace-start': String(r.start),
      },
      onHost
    );
  if (!text) {
    for (const w of wids) if (w.side < 0) frag.append(mkW(w));
    frag.append(createEmptyZeroWidthSpan(doc, emptyBlock));
    for (const w of wids) if (w.side >= 0) frag.append(mkW(w));
    return frag;
  }
  const mRanges = marks
    .flatMap((span, order) => {
      const [start, end] = clamp(span);
      if (end <= start) return [];
      const comments =
        span.attrs?.['data-comment-id']?.split(/\s+/).filter(Boolean) ?? [];
      for (const id of comments) ids.add(id);
      return [{ comments, end, order, span, start }];
    })
    .sort((a, b) => a.start - b.start);

  const emitMarks = (s0: number, e0: number, slice: boolean) => {
    if (e0 <= s0) return;
    const cuts = new Set([s0, e0]);
    for (const r of mRanges) {
      if (r.end > s0 && r.start < e0) {
        cuts.add(Math.max(s0, r.start));
        cuts.add(Math.min(e0, r.end));
      }
    }
    let start = s0;
    for (const end of [...cuts].sort((a, b) => a - b)) {
      if (end <= start) continue;
      const layers = new Map<
        string,
        {
          attrs: Record<string, string | undefined>;
          cls: string[];
          sem: Record<string, string | undefined>;
        }
      >();
      for (const { comments, span } of mRanges
        .filter((r) => r.start <= start && r.end >= end)
        .sort((a, b) => a.order - b.order)) {
        for (const id of comments.length ? comments : ['']) {
          const l = PU.getOrInit(layers, id, () => ({
            attrs: {},
            cls: [],
            sem: id
              ? {
                  'data-comment': 'true',
                  'data-comment-id': id,
                  'data-editor-decoration': 'true',
                }
              : { 'data-editor-decoration': 'true' },
          }));
          if (span.className) l.cls.push(span.className);
          for (const [k, v] of Object.entries(span.attrs ?? {})) {
            if (v === undefined) continue;
            if (id && COMMENT_RE.test(k)) {
              if (k === 'data-comment-active' && (v === 'true' || v === '')) {
                l.sem[k] = 'true';
              }
            } else if (COMMENT_RE.test(k) || AUTHORED_SEM_RE.test(k)) {
              const prev = l.sem[k];
              l.sem[k] =
                !id && prev && AUTHORED_MERGE_RE.test(k)
                  ? [
                      ...new Set(`${prev} ${v}`.split(' ').filter(Boolean)),
                    ].join(' ')
                  : v;
            } else l.attrs[k] = v;
          }
        }
      }
      let chunk: Node = doc.createTextNode(text.slice(start, end));
      const wrap = (id: string) => {
        const l = layers.get(id);
        if (!l) return;
        const s = doc.createElement('span');
        applyAttrs(s, { attrs: l.attrs, className: l.cls.join(' ') }, l.sem);
        s.append(chunk);
        chunk = s;
      };
      wrap('');
      for (const id of [...layers.keys()].reverse()) if (id) wrap(id);
      if (slice) {
        const el =
          chunk.nodeType === 1
            ? (chunk as HTMLElement)
            : doc.createElement('span');
        if (el !== chunk) el.append(chunk);
        el.setAttribute('data-editor-leaf-slice', 'true');
        el.setAttribute('data-editor-slice-start', String(start));
        el.setAttribute('data-editor-slice-end', String(end));
        chunk = el;
      }
      frag.append(chunk);
      start = end;
    }
  };

  const groupCells = (src: DocumentFragment): DocumentFragment => {
    const cSpans = mRanges.filter(
      (r) => r.span.attrs?.['data-live-markdown-cell'] !== undefined
    );
    if (!cSpans.length) return src;
    const out = doc.createDocumentFragment();
    const cells = new Map<string, HTMLElement>();
    for (const ch of [...src.childNodes]) {
      let key: string | undefined;
      let align: string | null = null;
      if (ch.nodeType === 1) {
        const el = ch as HTMLElement;
        const dir = DT.getAttr(el, 'data-live-markdown-cell');
        if (dir !== null) {
          key = dir;
          align = el.getAttribute('data-live-markdown-align');
          el.removeAttribute('data-live-markdown-cell');
          if (align) el.removeAttribute('data-live-markdown-align');
          if (DT.getAttr(el, 'data-live-markdown') === 'table-cell') {
            el.removeAttribute('data-live-markdown');
          }
        } else {
          const s =
            DT.getAttr(el, 'data-editor-slice-start') ??
            DT.getAttr(el, 'data-editor-replace-start');
          const e =
            DT.getAttr(el, 'data-editor-slice-end') ??
            DT.getAttr(el, 'data-editor-replace-end');
          if (s !== null && e !== null) {
            const hit = cSpans.find(
              (c) => Number(s) >= c.start && Number(e) <= c.end
            );
            key = hit?.span.attrs?.['data-live-markdown-cell'];
            align = hit?.span.attrs?.['data-live-markdown-align'] ?? null;
          }
        }
      }
      if (key === undefined) {
        out.append(ch);
        continue;
      }
      const cellEl = PU.getOrInit(cells, key, () => {
        const s = doc.createElement('span');
        s.setAttribute('data-editor-decoration', 'true');
        s.setAttribute('data-live-markdown', 'table-cell');
        s.setAttribute('data-live-markdown-cell', key);
        if (align) s.setAttribute('data-live-markdown-align', align);
        out.append(s);
        return s;
      });
      cellEl.append(ch);
    }
    return out;
  };

  if (!hasInline) {
    emitMarks(0, text.length, false);
    return groupCells(frag);
  }
  const edgeBuf = (side: 'after' | 'before', o: number) => {
    const img = doc.createElement('img');
    img.setAttribute('data-editor-deco-buffer', side);
    img.setAttribute('data-editor-slice-offset', String(o));
    img.setAttribute('aria-hidden', 'true');
    img.setAttribute('alt', '');
    img.src = BLANK_GIF;
    img.style.cssText =
      'display:inline;width:0;height:0;vertical-align:top;pointer-events:none';
    return img;
  };
  const byOff = new Map<number, Array<(typeof wids)[number]>>();
  for (const w of wids) PU.getOrInit(byOff, w.offset, () => []).push(w);
  const emitW = (o: number, pred: (s: number) => boolean) => {
    for (const w of byOff.get(o) ?? []) if (pred(w.side)) frag.append(mkW(w));
  };
  const emitGap = (gs: number, ge: number) => {
    if (ge <= gs) return;
    const cuts = new Set([gs, ge]);
    for (const w of wids) {
      if (w.offset > gs && w.offset < ge) cuts.add(w.offset);
    }
    const sorted = [...cuts].sort((a, b) => a - b);
    for (let i = 0; i < sorted.length - 1; i += 1) {
      if (i > 0) emitW(sorted[i], () => true);
      emitMarks(sorted[i], sorted[i + 1], true);
    }
  };
  let cur = 0;
  let prevR = false;
  for (const r of reps) {
    if (r.start > cur) {
      if (cur === 0) emitW(0, () => true);
      emitGap(cur, r.start);
      prevR = false;
    }
    emitW(r.start, (s) => (cur === 0 && r.start === 0 ? true : s < 0));
    const bh = BLOCK_OR_HIDDEN_RE.test(r.span.attrs?.style ?? '');
    if (!bh && (r.start === 0 || prevR)) {
      frag.append(edgeBuf('before', r.start));
    }
    frag.append(mkR(r));
    if (!bh && r.end === text.length) frag.append(edgeBuf('after', r.end));
    emitW(r.end, (s) => (r.end === text.length ? true : s >= 0));
    cur = r.end;
    prevR = true;
  }
  if (cur < text.length) {
    if (cur === 0) emitW(0, () => true);
    emitGap(cur, text.length);
    emitW(text.length, () => true);
  }
  return groupCells(frag);
}

function collectLeafSpans(
  ed: C.Editor,
  entries: readonly RuntimeEntry[],
  leaf: C.TextNode,
  path: C.Path,
  root: string | undefined,
  useHL: boolean
): DecoSpan[] {
  const spans: DecoSpan[] = [];
  const accReps: Array<{ end: C.Point; start: C.Point }> = [];
  let ancs: Array<readonly [C.ElementNode, C.Path]> | null = null;
  let seq = 0;
  for (const e of entries) {
    if (!e || isIdleFind(ed, e) || (useHL && isPaintHL(e))) continue;
    const batches: Array<readonly unknown[]> = [];
    const add = (n: C.Descendant, p: C.Path) => {
      const xs = readSource(ed, e, n, p, root);
      if (xs.length) batches.push(xs);
    };
    add(leaf, path);
    if (e.pluginKey !== 'code-highlight' && path.length > 1) {
      if (!ancs) {
        ancs = [];
        for (let l = 1; l < path.length; l += 1) {
          const p = path.slice(0, l);
          const n = C.nodeGet(ed, p, root);
          if (n && C.isElementNode(n)) ancs.push([n, p]);
        }
      }
      for (const [n, p] of ancs) add(n, p);
    }
    if (!batches.length) continue;
    const specs: unknown[] = [];
    const addSpec = (raw: unknown) => {
      if (
        (typeof raw === 'function' || PU.isObj(raw)) &&
        !specs.includes(raw)
      ) {
        specs.push(raw);
      }
    };
    if (e.pluginKey) {
      for (const d of entries) {
        if (d.pluginKey === e.pluginKey) {
          addSpec(PU.asObject(d.decorate)?.attributes);
        }
      }
      addSpec(
        PU.asObject(PU.asObject(C.pluginOptions(ed, e.pluginKey))?.decorate)
          ?.attributes
      );
    }
    addSpec(PU.asObject(e.decorate)?.attributes);
    const seen = batches.length > 1 ? new Set<string>() : null;
    const push = (
      item: Record<string, unknown>,
      a: number,
      f: number,
      kind: 'mark' | 'replace' | 'widget',
      dk: string | null,
      extra?: Partial<DecoSpan>,
      range?: { anchor: C.Point; focus: C.Point }
    ) => {
      const { attrs, className } = flattenAttrs(specs, item, range);
      const k =
        dk ??
        (typeof item.key === 'string'
          ? `m:${item.key}:${a}:${f}`
          : `m:${a}:${f}:${className ?? ''}:${attrs ? JSON.stringify(attrs) : ''}`);
      if (seen) {
        if (seen.has(k)) return;
        seen.add(k);
      }
      spans.push({
        anchorOffset: a,
        ...(attrs && { attrs }),
        ...(className && { className }),
        focusOffset: f,
        kind,
        ...extra,
      });
    };
    for (const batch of batches) {
      for (const item of batch) {
        if (!PU.isObj(item) || item.block === true || item.kind === 'node') {
          continue;
        }
        const { kind } = item;
        const domOpts: Partial<DecoSpan> = {
          ...(typeof item.render === 'function' && {
            render: item.render as () => unknown,
          }),
          ...(typeof item.toDOM === 'function' && {
            toDOM: item.toDOM as (d: Document) => Node | null | undefined,
          }),
        };
        if (kind === 'widget') {
          const at =
            PU.isObj(item.at) && 'path' in item.at
              ? (item.at as unknown as C.Point)
              : (PU.asObject(item.range)?.anchor as C.Point | undefined);
          if (
            !at ||
            !Array.isArray(at.path) ||
            typeof at.offset !== 'number' ||
            !C.pathEquals(at.path, path)
          ) {
            continue;
          }
          const key =
            typeof item.key === 'string'
              ? item.key
              : `iw:${e.pluginKey ?? ''}:${path.join('.')}:${at.offset}:${(seq += 1)}`;
          push(item, at.offset, at.offset, 'widget', `w:${key}`, {
            key,
            ...domOpts,
            side: typeof item.side === 'number' ? item.side : 1,
          });
          continue;
        }
        if (kind !== undefined && kind !== 'mark' && kind !== 'replace') {
          continue;
        }
        const pts = rangePts(item);
        if (!pts) continue;
        if (kind === 'replace') {
          const [s, en] = orderPts(
            Array.isArray(pts.anchor.path)
              ? pts.anchor
              : { offset: pts.anchor.offset, path },
            Array.isArray(pts.focus.path)
              ? pts.focus
              : { offset: pts.focus.offset, path }
          );
          if (
            comparePoints(s, en) >= 0 ||
            accReps.some(
              (p) =>
                comparePoints(s, p.end) < 0 && comparePoints(en, p.start) > 0
            )
          ) {
            continue;
          }
          accReps.push({ end: en, start: s });
          const sl = sliceLeaf(path, leaf.text.length, s, en);
          if (!sl) continue;
          const key =
            typeof item.key === 'string'
              ? item.key
              : `ir:${e.pluginKey ?? ''}:${path.join('.')}:${sl[0]}-${sl[1]}:${(seq += 1)}`;
          push(
            item,
            sl[0],
            sl[1],
            'replace',
            `r:${key}`,
            { atomic: item.atomic !== false, key, ...domOpts },
            { anchor: s, focus: en }
          );
          continue;
        }
        let [a, f] = [pts.anchor.offset, pts.focus.offset];
        let oRange: { anchor: C.Point; focus: C.Point } | undefined;
        if (Array.isArray(pts.anchor.path) && Array.isArray(pts.focus.path)) {
          const [s, en] = orderPts(pts.anchor, pts.focus);
          oRange = { anchor: s, focus: en };
          const sl = sliceLeaf(path, leaf.text.length, s, en);
          if (!sl) continue;
          [a, f] = sl;
        }
        push(
          item,
          a,
          f,
          'mark',
          null,
          typeof item.key === 'string' ? { key: item.key } : undefined,
          oRange
        );
      }
    }
  }
  return spans;
}

/** Builds a `decorateTextLeaf` callback for SSR or standalone callers from installed `decorationFacet` plugins. */
export function createRuntimeDecorateTextLeaf(
  ed: C.Editor,
  root?: string,
  useHL = false
): DOMSpec['decorateTextLeaf'] {
  const entries = C.facet(ed, C.decorationFacet);
  if (!entries.length) return undefined;
  return Object.assign(
    (leaf: C.TextNode, path: C.Path) =>
      collectLeafSpans(ed, entries, leaf, path, root, useHL),
    {
      isActive: () =>
        entries.some(
          (e) => e && !isIdleFind(ed, e) && !(useHL && isPaintHL(e))
        ),
    }
  );
}

/** Reads text decorations for external-text hosts (such as CodeMirror code blocks). */
export function createExternalRuntimeDecorationReader(
  ed: C.Editor,
  root?: string,
  extra?: readonly DecorationSourceLike[]
) {
  return (
    node: C.TextNode,
    path: C.Path
  ): readonly ExternalTextDecoration[] => {
    const entries: RuntimeEntry[] = [
      ...C.facet(ed, C.decorationFacet),
      ...(extra?.map((s) => ({ decorate: s, pluginKey: s.id })) ?? []),
    ];
    if (!entries.length) return [];
    const out: ExternalTextDecoration[] = [];
    for (const s of collectLeafSpans(ed, entries, node, path, root, false)) {
      if (s.kind !== 'mark' && s.kind !== undefined) continue;
      const start = Math.max(0, Math.min(s.anchorOffset, s.focusOffset));
      const end = Math.min(
        node.text.length,
        Math.max(s.anchorOffset, s.focusOffset)
      );
      if (end <= start) continue;
      const attributes: Record<string, unknown> = { ...s.attrs };
      if (s.className) attributes.className = s.className;
      out.push({
        ...(Object.keys(attributes).length ? { attributes } : {}),
        end,
        ...(s.key ? { key: s.key } : {}),
        start,
      });
    }
    return out;
  };
}

const edgePt = (
  ed: C.Editor,
  i: number,
  root: string | undefined,
  end: boolean
): C.Point | null => {
  const b = C.blockAt(ed, i, root);
  if (!b) return null;
  let last: C.Point | null = null;
  for (const [leaf, rel] of C.nodeTexts([b])) {
    const pt: C.Point = {
      offset: end ? leaf.text.length : 0,
      path: [i, ...rel.slice(1)],
    };
    if (!end) return pt;
    last = pt;
  }
  return last;
};

export function createMountDecorationEngine(ctx: {
  readonly editable: HTMLElement;
  readonly editor: C.Editor;
  readonly getSlotView: () => MountedBlockSlotView;
  readonly highlightsFactory?: () => DecorationDriver;
  readonly refreshWidgetDecorations?: () => void;
  readonly initialDecorations?:
    | ((editor: C.Editor) => readonly HighlightRange[])
    | readonly DecorationSourceLike[];
  readonly resolveDomPoint: (
    pt: C.Point,
    preferAfter?: boolean
  ) => readonly [Node, number] | null;
  readonly root: string | undefined;
}): MountDecorationEngine {
  const { editable, editor, getSlotView, resolveDomPoint, root } = ctx;
  const doc = editable.ownerDocument;
  let explicitFn =
    typeof ctx.initialDecorations === 'function'
      ? ctx.initialDecorations
      : undefined;
  let explicitSources: readonly DecorationSourceLike[] = Array.isArray(
    ctx.initialDecorations
  )
    ? ctx.initialDecorations
    : [];
  let driver: DecorationDriver | null = null;
  let inactiveVis = false;
  let stopSources: (() => void) | null = null;
  let refreshRef:
    | ((o?: { readonly blockIndices?: readonly number[] }) => void)
    | null = null;

  const nodeAttrs = new Map<HTMLElement, Map<string, string>>();
  const bWidgets = new Map<string, HTMLElement>();
  const bWidgetBlock = new Map<string, number>();
  const fPlaceholders = new Map<string, HTMLElement>();
  const folded = new Map<
    HTMLElement,
    { frag: DocumentFragment; prevDisplay: string }
  >();
  const toDomCleanups = new Map<HTMLElement, () => void>();
  const blockPortals = new Map<HTMLElement, DecorationPortalHost>();
  const inlinePortals = new Map<
    HTMLElement,
    DecorationPortalHost & { readonly rawVer?: number }
  >();
  let foldByIdx = new Map<number, Fold>();
  let portalVer = 0;
  let hasInlinePortals = false;
  let pendingPortalFlush = false;
  let pendingCleanupFlush = false;
  let readLastMarkedAt = () => 0;
  let syncInactiveWinBlur = () => {};

  const disposeToDomHost = (el: HTMLElement) => {
    const fn = toDomCleanups.get(el);
    if (!fn) return;
    toDomCleanups.delete(el);
    fn();
  };

  const pruneToDomCleanups = (forceAll = false) => {
    for (const [el, fn] of [...toDomCleanups]) {
      if (forceAll || !el.isConnected) {
        toDomCleanups.delete(el);
        fn();
      }
    }
  };

  const publishPortals = () => {
    publishDecorationPortals(editable, [
      ...blockPortals.values(),
      ...inlinePortals.values(),
    ]);
  };

  const syncPortals = () => {
    pruneToDomCleanups(false);
    if (hasInlinePortals || inlinePortals.size > 0) {
      const live = editable.querySelectorAll<EditorDomElement>(
        `[${DECO_PORTAL_ATTR}="true"]`
      );
      const seen = new Set<HTMLElement>();
      for (const el of live) {
        if (typeof el.__edDr !== 'function') continue;
        seen.add(el);
        const key = String(
          el.__edKey ?? el.getAttribute('data-editor-decoration-key') ?? ''
        );
        const prev = inlinePortals.get(el);
        if (
          !prev ||
          prev.key !== key ||
          prev.render !== el.__edDr ||
          prev.rawVer !== el.__edDrVer
        ) {
          inlinePortals.set(el, {
            host: el,
            key,
            rawVer: el.__edDrVer,
            render: el.__edDr,
            version: (portalVer += 1),
          });
        }
      }
      for (const el of [...inlinePortals.keys()]) {
        if (!seen.has(el) || !el.isConnected) inlinePortals.delete(el);
      }
      hasInlinePortals = inlinePortals.size > 0;
    }
    for (const el of [...blockPortals.keys()]) {
      if (!el.isConnected) blockPortals.delete(el);
    }
    publishPortals();
  };

  const schedulePortalSync = () => {
    if (pendingPortalFlush) return;
    pendingPortalFlush = true;
    queueMicrotask(() => {
      pendingPortalFlush = false;
      syncPortals();
    });
  };

  const scheduleCleanupPrune = () => {
    if (pendingCleanupFlush) return;
    pendingCleanupFlush = true;
    queueMicrotask(() => {
      pendingCleanupFlush = false;
      pruneToDomCleanups(false);
    });
  };

  const boundRenderDecoratedLeaf: typeof renderDecoratedLeaf = (
    d,
    text,
    spans,
    ids,
    emptyBlock = false
  ) =>
    renderDecoratedLeafWithHooks(d, text, spans, ids, emptyBlock, {
      onPortal: () => {
        hasInlinePortals = true;
        schedulePortalSync();
      },
      onToDomCleanup: (el, cleanup) => {
        toDomCleanups.set(el, cleanup);
        scheduleCleanupPrune();
      },
    });

  const allEntries = (): readonly RuntimeEntry[] => {
    const base = C.facet(editor, C.decorationFacet);
    return explicitSources.length
      ? [
          ...base,
          ...explicitSources.map((s) => ({ decorate: s, pluginKey: s.id })),
        ]
      : base;
  };
  const inactiveRange = () => {
    if (!inactiveVis) return null;
    const s = C.selectionGet(editor);
    return s?.kind === 'text' &&
      (s.root === 'main' ? undefined : s.root) === root &&
      !isCollapsedSelection(s)
      ? { anchor: s.anchor, focus: s.focus }
      : null;
  };

  const decorateTextLeaf = Object.assign(
    (leaf: C.TextNode, path: C.Path): readonly LeafDecorationSpan[] => {
      const es = allEntries();
      const spans = es.length
        ? collectLeafSpans(editor, es, leaf, path, root, true)
        : [];
      const tr = viewRangeDecorations.get(editor)?.(leaf, path);
      if (tr?.length) spans.push(...tr);
      const ina = !hasNativeHL() ? inactiveRange() : null;
      if (ina) {
        const [s, e] = orderPts(ina.anchor, ina.focus);
        const sl = sliceLeaf(path, leaf.text.length, s, e);
        if (sl) {
          spans.push({
            anchorOffset: sl[0],
            attrs: { 'data-editor-inactive-selection': 'true' },
            focusOffset: sl[1],
            key: INACTIVE_SEL,
            kind: 'mark',
          });
        }
      }
      return spans;
    },
    {
      isActive: () =>
        viewRangeDecorations.has(editor) ||
        Boolean(!hasNativeHL() && inactiveRange()) ||
        allEntries().some((e) => e && !isIdleFind(editor, e) && !isPaintHL(e)),
    }
  );

  const syncHighlights = () => {
    const out: HighlightRange[] = [];
    if (explicitFn) {
      try {
        out.push(...explicitFn(editor));
      } catch {
        // ignore user decoration callback errors
      }
    }
    if (hasNativeHL()) {
      for (const e of allEntries()) {
        if (!e || isIdleFind(editor, e)) continue;
        const hl = PU.asObject(e.decorate)?.highlights;
        if (typeof hl !== 'function') continue;
        try {
          const items = (
            hl as (c: {
              editor: C.Editor;
              root?: string;
            }) => readonly HighlightRange[]
          )({ editor, root });
          if (Array.isArray(items)) out.push(...items);
        } catch {
          continue;
        }
      }
      const ina = inactiveRange();
      if (ina) {
        ensureInactiveHighlightStyle(editable);
        out.push({
          anchor: ina.anchor,
          focus: ina.focus,
          name: INACTIVE_SEL,
          priority: 1,
        });
      }
    }
    if (!out.length && !driver) return;
    driver ??= (ctx.highlightsFactory ?? createHighlightDecorationDriver)();
    driver.sync(editable, out, resolveDomPoint);
  };

  const placeChrome = (
    map: Map<string, HTMLElement>,
    key: string,
    item: Record<string, unknown>,
    anchor: HTMLElement,
    before: boolean,
    extra: Record<string, string | undefined>
  ) => {
    const toDOM =
      typeof item.toDOM === 'function'
        ? (item.toDOM as (d: Document) => Node | null | undefined)
        : undefined;
    const destroy =
      typeof item.destroy === 'function'
        ? (item.destroy as (dom: Node) => void)
        : undefined;
    const render =
      !toDOM && typeof item.render === 'function'
        ? (item.render as () => unknown)
        : undefined;
    const prev = map.get(key);
    const created = !prev || !prev.isConnected;
    let el: HTMLElement;
    if (created) {
      if (prev) {
        disposeToDomHost(prev);
        blockPortals.delete(prev);
        prev.remove();
      }
      el = doc.createElement('div');
      applyAttrs(el, flattenAttrs([], item), {
        contenteditable: 'false',
        'data-editor-decoration': 'true',
        'data-editor-decoration-key': key,
        ...(render ? { [DECO_PORTAL_ATTR]: 'true' } : {}),
        'data-editor-root-chrome-ignore': 'true',
        'data-foreign-surface': 'foreign-widget',
        ...extra,
      });
      if (toDOM) {
        const cleanup = mountDomContent(doc, el, toDOM, destroy);
        if (cleanup) toDomCleanups.set(el, cleanup);
      }
      map.set(key, el);
    } else {
      el = prev;
      applyAttrs(el, flattenAttrs([], item), {
        contenteditable: 'false',
        'data-editor-decoration': 'true',
        'data-editor-decoration-key': key,
        ...(render ? { [DECO_PORTAL_ATTR]: 'true' } : {}),
        'data-editor-root-chrome-ignore': 'true',
        'data-foreign-surface': 'foreign-widget',
        ...extra,
      });
    }
    if (before) {
      if (el.nextSibling !== anchor) anchor.before(el);
    } else if (anchor.nextSibling !== el) anchor.after(el);
    if (render) {
      blockPortals.set(el, {
        host: el,
        key,
        render,
        version: (portalVer += 1),
      });
    } else {
      blockPortals.delete(el);
    }
  };

  const prune = (
    map: Map<string, HTMLElement>,
    keep?: Set<string>,
    shouldRemove?: (key: string, el: HTMLElement) => boolean
  ) => {
    for (const [k, el] of [...map]) {
      const remove = shouldRemove ? shouldRemove(k, el) : !keep?.has(k);
      if (remove) {
        disposeToDomHost(el);
        blockPortals.delete(el);
        el.remove();
        map.delete(k);
        if (map === bWidgets) bWidgetBlock.delete(k);
      }
    }
  };

  const restoreFold = (el: HTMLElement) => {
    const s = folded.get(el);
    if (!s) return;
    folded.delete(el);
    if (s.frag.childNodes.length && !el.childNodes.length) el.append(s.frag);
    el.style.display = s.prevDisplay;
    el.removeAttribute('data-editor-folded');
  };

  const clearBlocks = (stripAttrs: boolean) => {
    if (stripAttrs) {
      for (const [el, prev] of nodeAttrs) {
        for (const k of prev.keys()) el.removeAttribute(k);
      }
    }
    nodeAttrs.clear();
    prune(bWidgets);
    bWidgetBlock.clear();
    prune(fPlaceholders);
    for (const el of [...folded.keys()]) restoreFold(el);
    foldByIdx.clear();
    PT.setExcludedCopyBlocks(editor, root, null);
    syncPortals();
  };

  const syncBlocks = (
    dirty?: Iterable<number> | readonly C.ChunkDiffSpan[] | null
  ) => {
    const es = allEntries();
    const nEs = es.filter(
      (e) => e.pluginKey !== 'find' && hasKind(e.decorate, 'node')
    );
    const bEs = es.filter(
      (e) =>
        e.pluginKey !== 'find' &&
        (hasKind(e.decorate, 'widget') || hasKind(e.decorate, 'replace'))
    );
    if (!nEs.length && !bEs.length) {
      clearBlocks(true);
      return;
    }

    const sv = getSlotView();
    let dIdx: Iterable<number> | null = null;
    if (dirty) {
      if (!Array.isArray(dirty)) dIdx = dirty as Iterable<number>;
      else if (!dirty.length || typeof dirty[0] !== 'object') {
        dIdx = dirty as readonly number[];
      } else {
        const list: number[] = [];
        let ok = true;
        for (const s of dirty as readonly C.ChunkDiffSpan[]) {
          if (s.prevEnd - s.prevStart !== s.nextEnd - s.nextStart) {
            ok = false;
            break;
          }
          for (let i = s.nextStart; i < s.nextEnd; i += 1) list.push(i);
          if (list.length > 64) {
            ok = false;
            break;
          }
        }
        if (ok) dIdx = list;
      }
    }
    const total = C.blockCount(editor, root);

    if (nEs.length) {
      if (dIdx) {
        for (const el of [...nodeAttrs.keys()]) {
          if (!el.isConnected) nodeAttrs.delete(el);
        }
      }
      const desired = new Map<HTMLElement, Map<string, string>>();
      const touched = new Set<HTMLElement>(dIdx ? undefined : nodeAttrs.keys());
      const kids = dIdx ? null : C.childrenGet(editor, root);
      const idxs =
        dIdx ??
        (sv.isVirtualized && sv.getMountedBlockIndices
          ? sv.getMountedBlockIndices()
          : (kids?.keys() ?? []));
      for (const i of idxs) {
        const el = sv.getBlockElement(i);
        if (dIdx && el) touched.add(el);
        const blk = kids ? kids[i] : C.blockAt(editor, i, root);
        if (!blk) continue;
        for (const e of nEs) {
          for (const it of readSource(editor, e, blk, [i], root)) {
            if (
              !PU.isObj(it) ||
              it.kind !== 'node' ||
              !PU.isObj(it.attributes)
            ) {
              continue;
            }
            const { at } = it;
            if (
              at !== undefined &&
              (!Array.isArray(at) ||
                at.length !== 1 ||
                typeof at[0] !== 'number')
            ) {
              continue;
            }
            const tEl = sv.getBlockElement(at?.[0] ?? i);
            if (!tEl) continue;
            const raw: Record<string, string | undefined> = {};
            for (const [k, v] of Object.entries(it.attributes)) {
              const low = k.toLowerCase();
              if (
                v == null ||
                v === false ||
                k === 'className' ||
                low === 'class' ||
                low === 'role'
              ) {
                continue;
              }
              const s = v === true ? '' : attrVal(k, v);
              if (s !== undefined) raw[k] = s;
            }
            const san = RS.resolveSanitizedAttrs(raw);
            if (san.attrs.size || san.style) {
              const m = PU.getOrInit(desired, tEl, () => new Map());
              for (const { name, value } of san.attrs.values()) {
                m.set(name, value);
              }
              if (san.style) {
                m.set('style', `${m.get('style') ?? ''}${san.style}`);
              }
            }
          }
        }
      }
      for (const el of desired.keys()) touched.add(el);
      for (const el of touched) {
        const prev = nodeAttrs.get(el);
        const next = desired.get(el);
        for (const k of prev?.keys() ?? []) {
          if (!next?.has(k)) el.removeAttribute(k);
        }
        if (next?.size) {
          for (const [k, v] of next) DT.syncAttr(el, k, v);
          nodeAttrs.set(el, next);
        } else nodeAttrs.delete(el);
      }
    }

    const nextW: BWidget[] = [];
    const nextF = new Map<number, Fold>();
    const excl = new Set<number>();
    const seen = new Set<string>();
    const dirtyBlockSet = dIdx ? new Set<number>(dIdx) : null;
    const scanAllBlocks = !dirtyBlockSet || foldByIdx.size > 0;
    if (bEs.length) {
      const kids = scanAllBlocks ? C.childrenGet(editor, root) : null;
      for (const i of scanAllBlocks ? (kids?.keys() ?? []) : dirtyBlockSet) {
        const blk = kids ? kids[i] : C.blockAt(editor, i, root);
        if (!blk) continue;
        for (const e of bEs) {
          for (const it of readSource(editor, e, blk, [i], root)) {
            if (!PU.isObj(it) || it.block !== true) continue;
            if (it.kind === 'widget') {
              const bIdx =
                Array.isArray(it.at) && typeof it.at[0] === 'number'
                  ? it.at[0]
                  : i;
              const side = typeof it.side === 'number' ? it.side : 1;
              const key =
                typeof it.key === 'string'
                  ? it.key
                  : `bw:${e.pluginKey ?? ''}:${bIdx}:${side}`;
              if (!seen.has(`w:${key}`)) {
                seen.add(`w:${key}`);
                nextW.push({ blockIndex: bIdx, item: it, key, side });
              }
            } else if (it.kind === 'replace') {
              const f0 = Math.max(
                0,
                Math.min(
                  total - 1,
                  Array.isArray(it.from) && typeof it.from[0] === 'number'
                    ? it.from[0]
                    : i
                )
              );
              const t0 = Math.max(
                f0,
                Math.min(
                  total - 1,
                  Array.isArray(it.to) && typeof it.to[0] === 'number'
                    ? it.to[0]
                    : f0
                )
              );
              const key =
                typeof it.key === 'string'
                  ? it.key
                  : `bf:${e.pluginKey ?? ''}:${f0}-${t0}`;
              if (seen.has(`f:${key}`)) continue;
              let ov = false;
              for (let b = f0; b <= t0; b += 1) if (nextF.has(b)) ov = true;
              if (ov) continue;
              seen.add(`f:${key}`);
              const fold: Fold = {
                copyPolicy: it.copyPolicy === 'exclude' ? 'exclude' : 'model',
                fromIndex: f0,
                item: it,
                key,
                toIndex: t0,
              };
              for (let b = f0; b <= t0; b += 1) {
                nextF.set(b, fold);
                if (fold.copyPolicy === 'exclude') excl.add(b);
              }
            }
          }
        }
      }
      if (!scanAllBlocks && !nextW.length && !nextF.size && !bWidgets.size) {
        syncPortals();
        return;
      }
    }

    foldByIdx = nextF;
    PT.setExcludedCopyBlocks(editor, root, excl.size ? excl : null);
    const keepF = new Set<HTMLElement>();
    const keepFK = new Set<string>();
    for (const [bIdx, fold] of nextF) {
      const bEl = sv.getBlockElement(bIdx);
      if (!bEl) continue;
      keepF.add(bEl);
      let saved = folded.get(bEl);
      if (!saved) {
        const frag = doc.createDocumentFragment();
        while (bEl.firstChild) frag.append(bEl.firstChild);
        saved = { frag, prevDisplay: bEl.style.display };
        folded.set(bEl, saved);
        bEl.style.display = 'none';
        bEl.setAttribute('data-editor-folded', 'true');
      } else if (bEl.firstChild) {
        saved.frag.replaceChildren();
        while (bEl.firstChild) saved.frag.append(bEl.firstChild);
        bEl.style.display = 'none';
      }
      if (bIdx === fold.fromIndex) {
        keepFK.add(fold.key);
        placeChrome(fPlaceholders, fold.key, fold.item, bEl, true, {
          'data-editor-decoration-replace': 'true',
        });
      }
    }
    prune(fPlaceholders, keepFK);
    for (const el of [...folded.keys()]) if (!keepF.has(el)) restoreFold(el);

    const keepWK = new Set<string>();
    for (const w of nextW) {
      const bEl = sv.getBlockElement(w.blockIndex);
      if (!bEl) continue;
      keepWK.add(w.key);
      bWidgetBlock.set(w.key, w.blockIndex);
      placeChrome(bWidgets, w.key, w.item, bEl, w.side < 0, {
        'data-editor-decoration-side': String(w.side),
        'data-editor-decoration-widget': 'true',
      });
    }
    if (scanAllBlocks) {
      prune(bWidgets, keepWK);
    } else if (dirtyBlockSet) {
      prune(bWidgets, keepWK, (key, el) => {
        if (!el.isConnected) return true;
        const ownerIdx = bWidgetBlock.get(key);
        return (
          ownerIdx !== undefined &&
          dirtyBlockSet.has(ownerIdx) &&
          !keepWK.has(key)
        );
      });
    }
    syncPortals();
  };

  const setInactive = (v: boolean) => {
    if (inactiveVis === v) return;
    inactiveVis = v;
    syncInactiveWinBlur();
    if (hasNativeHL()) syncHighlights();
    else refreshRef?.();
  };

  const keepsSelectionVisible = (t: EventTarget | null): boolean => {
    for (
      let el: Element | null = DT.elOf(t);
      el;
      el = getFlatTreeParentElement(el)
    ) {
      if (el.hasAttribute('data-editor-keep-selection-visible')) return true;
      if (!editable.contains(el) && el.getAttribute('data-editor') === 'true') {
        return false;
      }
    }
    return false;
  };

  const onBlur = (t: EventTarget | null) => {
    const keep =
      keepsSelectionVisible(t) || (!t && Date.now() - readLastMarkedAt() < 400);
    if (!keep) {
      setInactive(false);
      return;
    }
    const s = C.selectionGet(editor);
    setInactive(
      Boolean(
        s?.kind === 'text' &&
        (s.root === 'main' ? undefined : s.root) === root &&
        !isCollapsedSelection(s)
      )
    );
  };

  registerEditableDecorationEngine(editable, {
    hasBlock: (i) => foldByIdx.has(i),
    onBlur,
    setInactive,
  });

  const attachHandlers = (
    el: HTMLElement,
    isRO: () => boolean
  ): (() => void) => {
    const ac = new AbortController();
    const cap = { capture: true, signal: ac.signal };
    const caret = (pt: C.Point): C.TextSelection => ({
      anchor: pt,
      focus: pt,
      kind: 'text',
      ...(root !== undefined ? { root } : {}),
    });

    el.addEventListener(
      'keydown',
      (ev: KeyboardEvent) => {
        if (
          !foldByIdx.size ||
          ev.defaultPrevented ||
          isComposingKeyEvent(ev) ||
          ev.metaKey ||
          ev.ctrlKey ||
          ev.altKey ||
          ev.shiftKey ||
          !isEventOwnedByEditable(el, ev.target) ||
          (ev.target instanceof Element &&
            ev.target.closest('[data-foreign-surface]'))
        ) {
          return;
        }
        const s = C.selectionGet(editor);
        if (
          s?.kind !== 'text' ||
          (s.root === 'main' ? undefined : s.root) !== root ||
          !isCollapsedSelection(s)
        ) {
          return;
        }
        const pt = s.focus;
        const bi = pt.path[0] ?? 0;
        if (ev.key === 'ArrowUp' || ev.key === 'ArrowDown') {
          const dn = ev.key === 'ArrowDown';
          const step = dn ? 1 : -1;
          let idx = bi + step;
          let f = foldByIdx.get(idx);
          if (!f) return;
          while (f) {
            idx = (dn ? f.toIndex : f.fromIndex) + step;
            f = foldByIdx.get(idx);
          }
          if (idx < 0 || idx >= C.blockCount(editor, root)) return;
          // native-override: skip folded hidden blocks cleanly during vertical caret motion
          ev.preventDefault();
          editor.tx(
            (tx) =>
              tx.setSelection(
                caret(
                  edgePt(editor, idx, root, !dn) ?? {
                    offset: 0,
                    path: [idx, 0],
                  }
                )
              ),
            {
              origin: dn ? 'input:decoArrowDownFold' : 'input:decoArrowUpFold',
              save: false,
            }
          );
          return;
        }
        if (isRO() || ev.key !== 'Backspace' || pt.offset !== 0 || bi <= 0) {
          return;
        }
        const f = foldByIdx.get(bi - 1);
        const first = f && edgePt(editor, bi, root, false)?.path;
        if (!f || !first || !C.pathEquals(first, pt.path)) return;
        // native-override: remove entire preceding folded block range atomically on Backspace
        ev.preventDefault();
        editor.tx(
          (tx) => {
            tx.removeNodes([], f.fromIndex, f.toIndex - f.fromIndex + 1, root);
            tx.setSelection(
              caret({ offset: 0, path: [f.fromIndex, ...pt.path.slice(1)] })
            );
          },
          { origin: 'input:decoBackspaceFold' }
        );
      },
      cap
    );

    const onCopyCut = (rawEv: Event) => {
      const ev = rawEv as ClipboardEvent;
      if (
        ev.defaultPrevented ||
        !ev.clipboardData ||
        !isEventOwnedByEditable(el, ev.target) ||
        C.hasPlugin(editor, 'html') ||
        !foldByIdx.size
      ) {
        return;
      }
      const s = C.selectionGet(editor);
      if (
        s?.kind !== 'text' ||
        (s.root === 'main' ? undefined : s.root) !== root ||
        isCollapsedSelection(s)
      ) {
        return;
      }
      const [from, to] = orderedSelectionPoints(s);
      const [b0, b1] = [from.path[0] ?? 0, to.path[0] ?? 0];
      const runs: Array<readonly [C.Point, C.Point]> = [];
      let anyEx = false;
      let rs = -1;
      const flush = (re: number) => {
        if (rs < 0) return;
        runs.push([
          rs === b0
            ? from
            : (edgePt(editor, rs, root, false) ?? { offset: 0, path: [rs, 0] }),
          re === b1
            ? to
            : (edgePt(editor, re, root, true) ?? { offset: 0, path: [re, 0] }),
        ]);
        rs = -1;
      };
      for (let i = b0; i <= b1; i += 1) {
        if (foldByIdx.get(i)?.copyPolicy === 'exclude') {
          anyEx = true;
          flush(i - 1);
        } else if (rs < 0) rs = i;
      }
      flush(b1);
      if (!anyEx) return;
      // native-override: omit copyPolicy=exclude folded blocks from clipboard copy and cut
      ev.preventDefault();
      const blocks = C.childrenGet(editor, root);
      if (runs.length) {
        const lines: string[] = [];
        for (const [ra, rb] of runs) {
          for (let b = ra.path[0]; b <= rb.path[0]; b += 1) {
            const blk = blocks[b];
            if (!blk) continue;
            let line = '';
            for (const [leaf, rel] of C.nodeTexts([blk])) {
              const p = [b, ...rel.slice(1)];
              if (
                comparePoints({ offset: 0, path: p }, ra) < 0 &&
                !C.pathEquals(p, ra.path)
              ) {
                continue;
              }
              if (comparePoints({ offset: 0, path: p }, rb) > 0) break;
              line += leaf.text.slice(
                C.pathEquals(p, ra.path) ? ra.offset : 0,
                C.pathEquals(p, rb.path) ? rb.offset : undefined
              );
            }
            lines.push(line);
          }
        }
        ev.clipboardData.setData('text/plain', lines.join('\n'));
      }
      if (ev.type === 'cut' && !isRO() && runs.length) {
        editor.tx(
          (tx) => {
            let landed: C.Point | null = null;
            for (let i = runs.length - 1; i >= 0; i -= 1) {
              const [ra, rb] = runs[i];
              const pt = eraseRange(
                editor,
                root,
                getSlotView(),
                () => {},
                tx,
                {
                  anchor: ra,
                  focus: rb,
                  kind: 'text',
                  ...(root ? { root } : {}),
                },
                'delete'
              );
              if (i === 0) landed = pt;
            }
            if (landed) tx.setSelection(caret(landed));
          },
          { origin: 'clipboard:cut' }
        );
      }
    };
    el.addEventListener('copy', onCopyCut, cap);
    el.addEventListener('cut', onCopyCut, cap);
    el.addEventListener('focusin', () => setInactive(false), cap);
    el.addEventListener(
      'focusout',
      (ev: FocusEvent) => {
        if (!el.contains(ev.relatedTarget as Node | null)) {
          onBlur(ev.relatedTarget);
        }
      },
      cap
    );
    const docHub = registerInactiveDocEntry(doc, {
      el,
      isInactive: () => inactiveVis,
      keeps: keepsSelectionVisible,
      setInactive,
    });
    readLastMarkedAt = docHub.getLastMarkedAt;
    syncInactiveWinBlur = docHub.syncActive;
    syncInactiveWinBlur();
    return () => {
      ac.abort();
      docHub.unregister();
      readLastMarkedAt = () => 0;
      syncInactiveWinBlur = () => {};
    };
  };

  const observeSources = (
    refresh: (o?: { readonly blockIndices?: readonly number[] }) => void
  ): (() => void) => {
    refreshRef = refresh;
    const cleanups: Array<() => void> = [];
    for (const e of allEntries()) {
      const dec = PU.asObject(e.decorate) as DecorationSourceLike | undefined;
      if (!dec || !hasObs(dec)) continue;
      const paintOnly = isPaintHL(e);
      const notify = (opts?: unknown) => {
        if (e.pluginKey === 'find') {
          PU.getOrInit(findActiveVers, editor, () => new WeakMap()).set(
            dec,
            findStore(editor)?.version ?? 0
          );
        }
        if (paintOnly) {
          ctx.refreshWidgetDecorations?.();
          syncHighlights();
          return;
        }
        const byD = sourceCaches.get(editor);
        const sc = byD?.get(dec);
        const dirty = resolveDecoratorRefreshBlocks(editor, root, opts);
        if (byD && sc) {
          const rec = PU.asObject(opts);
          const hadK =
            (Array.isArray(rec?.nodeKeys) && rec.nodeKeys.length > 0) ||
            (Array.isArray(rec?.keys) && rec.keys.length > 0);
          if (dirty === null || (!dirty.length && hadK)) byD.delete(dec);
          else {
            for (const i of dirty) {
              const b = C.blockAt(editor, i, root);
              if (b) sc.values.delete(b);
            }
          }
        }
        ctx.refreshWidgetDecorations?.();
        if (dirty === null) refresh();
        else if (dirty.length) refresh({ blockIndices: dirty });
      };
      try {
        const u = dec.observe?.({
          ...pluginCtx(editor, e.pluginKey),
          editor,
          refresh: notify,
        });
        if (typeof u === 'function') cleanups.push(u);
      } catch {
        // ignore observer setup errors
      }
      try {
        const u = dec.subscribe?.(notify);
        if (typeof u === 'function') cleanups.push(u);
      } catch {
        // ignore subscribe setup errors
      }
    }
    return () => {
      for (const fn of cleanups.splice(0)) {
        try {
          fn();
        } catch {
          continue;
        }
      }
    };
  };

  return {
    attachHandlers,
    decorateTextLeaf,
    destroy: () => {
      stopSources?.();
      stopSources = null;
      unregisterEditableDecorationEngine(editable);
      clearBlocks(false);
      pruneToDomCleanups(true);
      inlinePortals.clear();
      blockPortals.clear();
      publishPortals();
      driver?.destroy();
      driver = null;
    },
    highlightsAtPoint: (x, y) => driver?.highlightsAtPoint?.(x, y) ?? [],
    observe: (refresh) => {
      stopSources?.();
      stopSources = observeSources(refresh);
      return () => {
        stopSources?.();
        stopSources = null;
      };
    },
    renderDecoratedLeaf: boundRenderDecoratedLeaf,
    resolveRefreshBlocks: (opts) =>
      resolveDecoratorRefreshBlocks(editor, root, opts),
    syncBlocks,
    syncHighlights,
    syncPortals,
    updateDecorations: (next) => {
      const nextSrc = Array.isArray(next) ? next : [];
      const changed =
        nextSrc.length !== explicitSources.length ||
        nextSrc.some((s, i) => s !== explicitSources[i]);
      explicitFn = typeof next === 'function' ? next : undefined;
      explicitSources = nextSrc;
      if (changed && refreshRef) {
        stopSources?.();
        stopSources = observeSources(refreshRef);
        refreshRef();
      }
      syncHighlights();
      syncPortals();
    },
  };
}
