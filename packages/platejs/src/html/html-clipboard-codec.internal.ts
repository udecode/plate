import {
  childrenGet,
  type Descendant,
  type ElementNode,
  isElementNode,
  isSafeObjectKey,
  isTextNode,
  nodeKey,
} from '../core';
import { resolvePlainTextNodeEncoder } from '../core/clipboard';
import { isObj as isRecord } from '../core/plugin-utils';
import {
  embeddedFragment,
  parseFragment,
  readFragmentData,
} from '../core/transfer-formats';
import { isClipboardNode, parseClipboardHtmlDoc } from '../dom/html-clipboard';
import { isInlineTypeName } from '../dom/input-helpers';
import type { InputClipboardContext } from '../dom/input/clipboard-types';
import { FORM_CONTROL_TAGS } from '../dom/selection-writes';
import { listKind } from './list-shared';

const isSafeVal = (v: unknown, depth: number, node = false): boolean => {
  if (depth > 64) return false;
  if (Array.isArray(v)) return !node && v.every((x) => isSafeVal(x, depth + 1));
  if (!isRecord(v)) return !node;
  const text = node && Object.hasOwn(v, 'text');
  if (
    node &&
    (text
      ? typeof v.text !== 'string'
      : typeof v.type !== 'string' ||
        !v.type ||
        !isClipContent(v.children, depth + 1))
  ) {
    return false;
  }
  return Object.keys(v).every(
    (k) =>
      isSafeObjectKey(k) &&
      ((node && (text ? k === 'text' : k === 'type' || k === 'children')) ||
        isSafeVal(v[k], depth + 1))
  );
};

const isClipContent = (v: unknown, depth = 0): v is readonly Descendant[] =>
  Array.isArray(v) && v.length > 0 && v.every((c) => isSafeVal(c, depth, true));

export const decodeBuiltInClipboardSlicePayload = (raw: string) =>
  parseFragment(raw, (parsed) => {
    if (!isRecord(parsed) || !Object.keys(parsed).every(isSafeObjectKey)) {
      return null;
    }
    const rec = isRecord(parsed.slice) ? parsed.slice : parsed;
    if (rec !== parsed && !Object.keys(rec).every(isSafeObjectKey)) return null;
    const content = Array.isArray(rec.content) ? rec.content : rec.fragment;
    if (!isClipContent(content)) return null;
    const open = (v: unknown) =>
      typeof v === 'number' && Number.isSafeInteger(v) && v >= 0 ? v : 0;
    const { records, roots } = rec;
    if (
      (roots !== undefined &&
        (!isRecord(roots) ||
          !Object.entries(roots).every(
            ([k, ns]) => isSafeObjectKey(k) && isClipContent(ns)
          ))) ||
      (records !== undefined && (!isRecord(records) || !isSafeVal(records, 0)))
    ) {
      return null;
    }
    return {
      content,
      openEnd: open(rec.openEnd),
      openStart: open(rec.openStart),
      ...(records ? { records } : {}),
      ...(roots
        ? { roots: roots as Readonly<Record<string, readonly Descendant[]>> }
        : {}),
    };
  });

export const decodeBuiltInClipboardSlice = (
  dt: Pick<DataTransfer, 'getData'> | null | undefined,
  html?: string
) => {
  const data = typeof dt?.getData === 'function' ? dt : null;
  const raw = data && readFragmentData((t) => data.getData(t));
  const parsed = raw && decodeBuiltInClipboardSlicePayload(raw);
  if (parsed) return parsed;
  const htmlVal = html === undefined ? data?.getData('text/html') : html;
  const embedded = htmlVal ? embeddedFragment(htmlVal) : null;
  return embedded ? decodeBuiltInClipboardSlicePayload(embedded) : null;
};

export const isInlineOrText = (
  n: Descendant,
  isSchemaInline: InputClipboardContext['isSchemaInline']
) =>
  isTextNode(n) ||
  (isElementNode(n) && isInlineTypeName(n.type, isSchemaInline));

export const isSinglePlainPara = (
  content: readonly Descendant[],
  isSchemaInline: InputClipboardContext['isSchemaInline'],
  allowP = false
) => {
  const first = content.length === 1 ? content[0] : null;
  return Boolean(
    first &&
    isElementNode(first) &&
    (first.type === 'paragraph' || (allowP && first.type === 'p')) &&
    !first.listType &&
    !first.listStyleType &&
    !first.align &&
    first.indent === undefined &&
    first.children.length > 0 &&
    first.children.every((c) => isInlineOrText(c, isSchemaInline))
  );
};

export const collectReferencedRoots = (
  nodes: readonly Descendant[],
  allRoots: Readonly<Record<string, readonly Descendant[]>> | undefined
) => {
  if (!allRoots) return undefined;
  const out: Record<string, readonly Descendant[]> = {};
  const visit = (list: readonly Descendant[]) => {
    for (const n of list) {
      if (!isElementNode(n)) continue;
      const cr = (n as { readonly childRoots?: unknown }).childRoots;
      if (isRecord(cr)) {
        for (const k of Object.values(cr)) {
          if (
            typeof k === 'string' &&
            Object.hasOwn(allRoots, k) &&
            !Object.hasOwn(out, k)
          ) {
            out[k] = allRoots[k];
            visit(allRoots[k]);
          }
        }
      }
      if (n.children.length) visit(n.children);
    }
  };
  visit(nodes);
  return Object.keys(out).length ? out : undefined;
};

export const hasFormControlAncestor = (
  doc: Document,
  editable: Element,
  target: EventTarget,
  mode: 'foreign' | 'widget'
): boolean | null => {
  for (
    let cur: Node | null = isClipboardNode(doc, target) ? target : null;
    cur && cur !== editable;
    cur = cur.parentNode
  ) {
    if (cur.nodeType !== 1) continue;
    const el = cur as Element;
    if (FORM_CONTROL_TAGS.has(el.tagName)) return true;
    if (mode === 'widget') {
      if (el.getAttribute('data-editor') === 'true') return true;
    } else {
      if (el.hasAttribute('data-foreign-surface')) return true;
      if (el.getAttribute('data-editor-void') === 'true') return false;
    }
  }
  return null;
};

type ClipboardData = {
  insertData: DataTransfer;
  readSlice: Pick<DataTransfer, 'getData'> | null;
  writeSelection: Pick<DataTransfer, 'setData'>;
};

export type DomClipboardApi<
  K extends keyof ClipboardData = keyof ClipboardData,
> = {
  [P in K]?: (data?: ClipboardData[P]) => unknown;
};

type ClipboardHandlers<K extends keyof ClipboardData> = {
  readonly [P in K]: (
    data: ClipboardData[P] | undefined,
    fallback: ((data?: ClipboardData[P]) => unknown) | undefined
  ) => unknown;
};

export type DomClipboardViewReg = Pick<
  InputClipboardContext,
  'editable' | 'getLastInteractedEditable' | 'isDestroyed'
> &
  ClipboardHandlers<keyof ClipboardData>;

const DISPATCHERS = new WeakMap<
  DomClipboardApi,
  { readonly entries: DomClipboardViewReg[]; readonly restore: () => void }
>();

export function registerDomClipboardView(
  clipboard: DomClipboardApi,
  entry: DomClipboardViewReg
): () => void {
  let d = DISPATCHERS.get(clipboard);
  if (!d) {
    const restore: Array<() => void> = [];
    const entries: DomClipboardViewReg[] = [];
    const pick = () => {
      let connected: DomClipboardViewReg | null = null;
      let any: DomClipboardViewReg | null = null;
      for (let i = entries.length - 1; i >= 0; i -= 1) {
        const c = entries[i];
        if (c.isDestroyed()) continue;
        if (c.getLastInteractedEditable() === c.editable) return c;
        if (!connected && c.editable.isConnected) connected = c;
        any ??= c;
      }
      return connected ?? any;
    };
    const wrap = <K extends keyof ClipboardData>(key: K) => {
      const api = clipboard as DomClipboardApi<K>;
      const orig = api[key];
      if (key !== 'readSlice' && typeof orig !== 'function') return;
      const wrapped = (data?: ClipboardData[K]) => {
        const active = pick();
        if (active) {
          const handler = active[key] as (
            d?: ClipboardData[K],
            fb?: (d?: ClipboardData[K]) => unknown
          ) => unknown;
          return handler(data, orig);
        }
        return typeof orig === 'function'
          ? orig(data)
          : key === 'readSlice'
            ? { kind: 'empty' }
            : undefined;
      };
      api[key] = wrapped;
      restore.push(() => {
        if (api[key] === wrapped) api[key] = orig;
      });
    };
    wrap('writeSelection');
    wrap('insertData');
    wrap('readSlice');
    d = { entries, restore: () => restore.forEach((fn) => fn()) };
    DISPATCHERS.set(clipboard, d);
  }
  d.entries.push(entry);
  let removed = false;
  return () => {
    if (removed) return;
    removed = true;
    const cur = DISPATCHERS.get(clipboard);
    const idx = cur?.entries.indexOf(entry) ?? -1;
    if (cur && idx !== -1) cur.entries.splice(idx, 1);
    if (cur && !cur.entries.length) {
      cur.restore();
      DISPATCHERS.delete(clipboard);
    }
  };
}

export function enrichVoidForClipboard(
  ctx: InputClipboardContext,
  node: Descendant
): Descendant {
  const { editable, editor, getActiveSelection, root } = ctx;
  if (isTextNode(node)) return node;
  if (ctx.isVoidBlock(node)) {
    if (
      node.children
        .map((c) => (isTextNode(c) ? c.text : ''))
        .join('')
        .replaceAll('\uFEFF', '')
        .trim()
    ) {
      return node;
    }
    const readDom = (live: ElementNode) => {
      const k = nodeKey(editor, live, root);
      return k === null
        ? ''
        : (
            editable.querySelector(
              `[data-widget-key="${k}"], [data-editor-node-key="${k}"], [data-node-key="${k}"]`
            )?.textContent ?? ''
          )
            .replaceAll('\uFEFF', '')
            .trim();
    };
    const matches = (cand: ElementNode) =>
      cand.type === node.type &&
      Object.entries(node).every(
        ([k, v]) =>
          k === 'children' || k === 'id' || k === 'type' || cand[k] === v
      );
    const sel = getActiveSelection();
    const vp = sel ? ctx.findEnclosingVoidPath(sel.anchor.path) : null;
    const cur = vp ? ctx.readNode(vp) : null;
    const walk = (list: readonly Descendant[]): string => {
      for (const n of list) {
        if (!isElementNode(n)) continue;
        const hit =
          (ctx.isVoidBlock(n) && matches(n) && readDom(n)) || walk(n.children);
        if (hit) return hit;
      }
      return '';
    };
    const live =
      (cur && isElementNode(cur) && matches(cur) && readDom(cur)) ||
      walk(childrenGet(editor, root));
    return live ? { ...node, children: [{ text: live }] } : node;
  }
  let changed = false;
  const children = node.children.map((ch) => {
    const next = enrichVoidForClipboard(ctx, ch);
    if (next !== ch) changed = true;
    return next;
  });
  return changed ? { ...node, children } : node;
}

export function serializePlainTextForClipboard(
  ctx: Pick<
    InputClipboardContext,
    'editor' | 'isSchemaInline' | 'isTableGridNode' | 'isTableRowNode' | 'root'
  >,
  nodes: readonly Descendant[],
  allRoots: Readonly<Record<string, readonly Descendant[]>> | undefined,
  activeRoot = ctx.root ?? 'main'
): string {
  const { editor, isSchemaInline } = ctx;
  const encodeNode = resolvePlainTextNodeEncoder(
    editor,
    nodes,
    activeRoot,
    allRoots
  );
  const posInt = (v: unknown) =>
    typeof v === 'number' && Number.isSafeInteger(v) && v >= 1 ? v : null;
  const serNode = (
    n: Descendant,
    parent: ElementNode | null,
    path: readonly number[]
  ): string => {
    if (isTextNode(n)) return n.text;
    const enc = encodeNode?.(n, parent, path);
    if (enc !== undefined) return enc;
    const cr = (n as { readonly childRoots?: unknown }).childRoots;
    if (isRecord(cr) && allRoots) {
      const parts = Object.values(cr).flatMap((r) =>
        typeof r === 'string' &&
        Object.hasOwn(allRoots, r) &&
        allRoots[r].length
          ? [serializePlainTextForClipboard(ctx, allRoots[r], allRoots, r)]
          : []
      );
      if (parts.length) return parts.join('\n');
    }
    if (ctx.isTableRowNode(n)) {
      return n.children.map((c, i) => serNode(c, n, [...path, i])).join('\t');
    }
    if (ctx.isTableGridNode(n)) {
      const rows = n.children.map((c, i) => serNode(c, n, [...path, i]));
      return rows.length ? `${rows.join('\n')}\n` : '';
    }
    return n.children.some(
      (c) => isElementNode(c) && !isInlineTypeName(c.type, isSchemaInline)
    )
      ? serList(n.children, n, path)
      : n.children.map((c, i) => serNode(c, n, [...path, i])).join('');
  };
  const serList = (
    listNodes: readonly Descendant[],
    parent: ElementNode | null,
    parentPath: readonly number[]
  ): string => {
    const counters = new Map<
      number,
      { listId: string | null; ordinal: number }
    >();
    return listNodes
      .map((n, idx) => {
        const body = serNode(n, parent, [...parentPath, idx]);
        const kind = isElementNode(n) ? listKind(n) : null;
        if (!kind || !isElementNode(n)) {
          counters.clear();
          return body;
        }
        const depth = Math.max(
          0,
          (typeof n.indent === 'number' && n.indent >= 1
            ? Math.floor(n.indent)
            : 1) - 1
        );
        for (const k of counters.keys()) if (k > depth) counters.delete(k);
        let marker =
          kind === 'task' ? `- [${n.checked === true ? 'x' : ' '}]` : '-';
        if (kind === 'numbered') {
          const listId =
            typeof n.listId === 'string' && n.listId ? n.listId : null;
          const prev = counters.get(depth);
          const ordinal =
            posInt(n.listRestart) ??
            (prev?.listId === listId
              ? prev.ordinal + 1
              : (posInt(n.listStart) ?? 1));
          counters.set(depth, { listId, ordinal });
          marker = `${ordinal}.`;
        }
        return `${'  '.repeat(depth)}${marker} ${body}`;
      })
      .join('\n');
  };
  return serList(nodes, null, []);
}

export function isPlainHtmlClipboard(
  doc: Document,
  html: string,
  text: string,
  supportsRich: boolean
): boolean {
  if (!text) return false;
  if (
    html.length > 5 * 1024 * 1024 ||
    !supportsRich ||
    !/<[a-z!/]/i.test(html)
  ) {
    return true;
  }
  try {
    const body = parseClipboardHtmlDoc(doc, html)?.body;
    if (body) {
      const bt = body.textContent ?? '';
      if (
        (body.children.length === 0 && bt === text) ||
        (!bt.trim() &&
          !body.querySelector('img, hr, table, iframe, video, audio, svg'))
      ) {
        return true;
      }
    }
  } catch {
    // ignore DOM parse failures on plain HTML check
  }
  return false;
}
