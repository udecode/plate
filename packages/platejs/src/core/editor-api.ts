import {
  EDITOR_INTERNALS,
  type EditorSurfaceRuntime,
  EMPTY_CHILDREN,
  withPluginProperties,
} from './commit-pipeline';
import { getEditorHistoryCoordinator } from './editor';
import { getTransferFormats } from './editor-plugins';
import {
  evaluateTransferPlan,
  findElementEntry,
  historyQueryMethods,
  isSetContentRoot,
} from './editor-read';
import type {
  Editor,
  EditorApi,
  EditorRead,
  RootScope,
  RootTransaction,
} from './editor-types';
import {
  runTextDelete,
  runTextInsert,
  SEMANTIC_COMMAND_META,
} from './editor-update';
import { collectNodeText } from './node-query';
import { revealTarget } from './plugin-points';
import { isFunction, isNumber, isObj, isString } from './plugin-utils';
import { DOMHostPort } from './ports';
import { decodeHtmlEntities, escapeHtmlAttr } from './render-values';
import {
  getInputRulesService,
  getRichRuntimeHelpers,
  getTransferFormatsService,
  inputSteps,
} from './service-registry';
import { mapPoint } from './step-mapping';
import {
  CLIPBOARD_FRAGMENT_MIME,
  CLIPBOARD_SLICE_MIME,
  editorHtmlTransfers,
  embeddedFragment,
  encodeEditorFragment,
  isPlainTextPaste,
  parseFragment,
  readFragmentData,
  reportTransferError,
} from './transfer-formats';
import type { ContentSlice } from './tree-api';
import { dedupeNodeSelectionPaths, type Transaction } from './tx';
import { isPointLike } from './tx-delete';
import { optRoot } from './tx-utils';
import type {
  Commit,
  Descendant,
  ElementNode,
  HistoryResult,
  Path,
  Selection,
} from './types';
import { isElementNode, isTextNode } from './types';

// oxlint-disable-next-line plate/no-branded-value -- legacy clipboard HTML attribute wire format compatibility; expires 2027-03-15; approved zbeyens
const CLIPBOARD_SLICE_ATTR = 'data-plate-slice';

type PlainTextNodeEncoder = (
  node: ElementNode,
  parent: ElementNode | null,
  path: readonly number[]
) => string | undefined;

const defineFormatsIdentity = <T>(formats: T): T => formats;

const resolvePlainTextNodeEncoder = (
  ed: Editor,
  sliceNodes: readonly Descendant[],
  activeRoot: string
): PlainTextNodeEncoder | undefined => {
  let encoders: Map<string, (ctx: Record<string, unknown>) => unknown> | null =
    null;
  for (const entry of ed.kit.pluginsOrdered) {
    const spec = entry.handle.spec as {
      readonly formats?: unknown;
      readonly node?: { readonly type?: string };
    };
    const raw =
      (entry.options as { readonly formats?: unknown } | undefined)?.formats ??
      spec.formats;
    if (!raw) continue;
    const nodeType = entry.elementType ?? spec.node?.type ?? entry.key;
    let resolved: unknown;
    try {
      resolved = isFunction(raw)
        ? raw({
            defineFormats: defineFormatsIdentity,
            editor: ed,
            name: entry.key,
            schema: { key: entry.key, type: nodeType },
          })
        : raw;
    } catch {
      continue;
    }
    const encode = isObj(resolved)
      ? (resolved as { readonly plainText?: { readonly encode?: unknown } })
          .plainText?.encode
      : undefined;
    if (isFunction(encode) && nodeType && !encoders?.has(nodeType)) {
      (encoders ??= new Map()).set(
        nodeType,
        encode as (ctx: Record<string, unknown>) => unknown
      );
    }
  }
  if (!encoders) return undefined;
  const map = encoders;
  const copyDoc = { children: sliceNodes };
  return (node, parent, path) => {
    const encode = map.get(node.type);
    if (!encode) return undefined;
    try {
      const out = encode({
        document: copyDoc,
        editor: ed,
        node,
        parent,
        path,
        root: activeRoot,
      });
      return isString(out) ? out : undefined;
    } catch {
      return undefined;
    }
  };
};

const extractPlainText = (
  nodes: readonly Descendant[],
  isInlineLike: (n: Descendant) => boolean,
  encodeNode?: PlainTextNodeEncoder,
  parent: ElementNode | null = null,
  parentPath: readonly number[] = []
): string => {
  if (!parent && !parentPath.length) {
    const rich = getRichRuntimeHelpers()?.extractPlainText;
    if (rich) return rich(nodes, isInlineLike, encodeNode);
  }
  const lines: string[] = [];
  let buf = '';
  for (let i = 0; i < nodes.length; i += 1) {
    const n = nodes[i];
    const path = [...parentPath, i];
    const encoded = isElementNode(n)
      ? encodeNode?.(n, parent, path)
      : undefined;
    if (isInlineLike(n)) {
      buf +=
        encoded !== undefined
          ? encoded
          : encodeNode && isElementNode(n)
            ? extractPlainText(n.children, isInlineLike, encodeNode, n, path)
            : collectNodeText(n);
    } else {
      if (buf) {
        lines.push(buf);
        buf = '';
      }
      if (isElementNode(n)) {
        lines.push(
          encoded !== undefined
            ? encoded
            : extractPlainText(n.children, isInlineLike, encodeNode, n, path)
        );
      }
    }
  }
  if (buf) lines.push(buf);
  return lines.join('\n');
};

const NOOP = () => {};
const HTML_TAG_RE = /<[a-z!/]/i;
const CRLF_RE = /\r\n?/g;

function clipboardHtmlKind(html: string, text: string, checkLink: boolean) {
  if (!text) return 'rich';
  if (html === text || !HTML_TAG_RE.test(html)) return 'plain';
  const frag = (
    /<[!]--StartFragment-->([\s\S]*?)<[!]--EndFragment-->/i.exec(html)?.[1] ??
    html
  ).replace(
    /(?:<[!]--[\s\S]*?-->|<!doctype[^>]*>|<meta\b[^>]*>|<\/?(?:html|head|body)\s*>)/gi,
    ''
  );
  const dec = (v: string) => decodeHtmlEntities(v).replace(CRLF_RE, '\n');
  if (!HTML_TAG_RE.test(frag) && dec(frag) === text.replace(CRLF_RE, '\n')) {
    return 'plain';
  }
  const label = checkLink ? text.trim() : '';
  if (!label) return 'rich';
  const stripped = frag.replace(/<\/?(?:p|div|span|a)\b[^>]*>/gi, '');
  if (HTML_TAG_RE.test(stripped) || dec(stripped).trim() !== label) {
    return 'rich';
  }
  const href = /<a\b[^>]*\bhref=(?:"([^"]*)"|'([^']*)')[^>]*>/i.exec(frag);
  return !href || decodeHtmlEntities(href[1] ?? href[2] ?? '').trim() === label
    ? 'simple'
    : 'rich';
}

const DOM_NULL_METHODS =
  'editable findEventRange resolveDOMNode resolveDOMPoint resolveDOMRange resolveEventRange resolveNode resolveRange resolveRangeRect resolveWindow root scroll toDOMNode toDOMRange toEditorRange toNode toPath visibleRect'.split(
    ' '
  );
const ROOT_TX_METHODS =
  'deleteText insertNodes insertText joinNodes removeNodes setLeafMarks setNodeProps'.split(
    ' '
  );
const RESERVED_MIMES =
  /*#__PURE__*/
  new Set([
    'application/x-editor-fragment',
    CLIPBOARD_FRAGMENT_MIME,
    CLIPBOARD_SLICE_MIME,
    'text/html',
    'text/plain',
  ]);
const refuse = (reason: string) => ({ reason, status: 'refused' as const });

function createHistoryApi(rt: EditorSurfaceRuntime): EditorApi['history'] {
  const blocked = (): HistoryResult => ({
    reason: rt.isDestroyed() ? 'destroyed' : 'read-only',
    status: 'blocked',
  });
  const guard =
    <T>(
      onBlocked: () => T,
      onEmpty: () => T,
      method: 'clear' | 'record' | 'register' | 'revert'
    ) =>
    (...args: unknown[]): T => {
      if (rt.isWriteBlocked()) return onBlocked();
      const p = rt.getHistoryPort();
      const fn = p?.[method] as ((...a: unknown[]) => T) | undefined;
      return fn ? fn.apply(p, args) : onEmpty();
    };
  const replay =
    (m: 'redo' | 'undo') =>
    (opts?: Readonly<Record<string, unknown>>): HistoryResult => {
      if (rt.isWriteBlocked()) return blocked();
      const c = getEditorHistoryCoordinator(rt.getEditor());
      if (c && opts === undefined) return c[m]() as HistoryResult;
      const p = rt.getHistoryPort();
      return (
        p?.[`${m}Result`]?.(opts) ?? { status: p?.[m]() ? 'applied' : 'empty' }
      );
    };
  return {
    ...historyQueryMethods(rt),
    clear: guard(NOOP, NOOP, 'clear'),
    record: guard(
      () => ({ status: 'skipped' as const }),
      () => ({ status: 'skipped' as const }),
      'record'
    ),
    redo: replay('redo'),
    register: guard(
      () => NOOP,
      () => NOOP,
      'register'
    ),
    revert: guard(blocked, () => ({ status: 'empty' as const }), 'revert'),
    undo: replay('undo'),
  };
}

function createDomApi(rt: EditorSurfaceRuntime, clipboard: unknown) {
  const host = () =>
    rt.isDestroyed() ? undefined : rt.getEditor().getPort(DOMHostPort);
  const fwd =
    (method: string, fallback: unknown) =>
    (...args: unknown[]) => {
      const h = host();
      return h
        ? (Reflect.get(h, method)?.apply(h, args) ?? fallback)
        : fallback;
    };
  const dragFwd =
    (method: string, fallback: unknown) =>
    (...args: unknown[]) =>
      (
        host()?.drag as Record<string, (...x: unknown[]) => unknown> | undefined
      )?.[method]?.(...args) ?? fallback;
  const domObj: Record<string, unknown> = {
    blur: () => {
      host()?.blur();
      rt.setFocused(false);
    },
    clipboard,
    deselect: () => {
      if (!rt.isWriteBlocked()) rt.tx((t) => t.selection.set(null));
    },
    drag: {
      indicate: dragFwd('indicate', undefined),
      resolveTarget: dragFwd('resolveTarget', null),
      start: dragFwd('start', null),
    },
    focus: (opts?: Record<string, unknown>) => {
      const ok = host()?.focus(opts) ?? true;
      if (ok) rt.setFocused(true);
      return ok;
    },
    isComposing: fwd('isComposing', false),
    isFocused: rt.isFocused,
    isReadOnly: rt.isReadOnly,
    redrawBlocks: fwd('redrawBlocks', undefined),
    resolvePoint: (domNode: unknown, offset = 0) =>
      host()?.resolvePoint(domNode, offset) ?? null,
    reveal: (target?: unknown, opts?: Record<string, unknown>) => {
      const revealed = revealTarget(rt.getEditor(), target);
      return Boolean(host()?.reveal?.(target, opts) || revealed);
    },
    scrollIntoView: fwd('scrollIntoView', NOOP),
    select: (target: unknown) => {
      if (rt.isWriteBlocked()) return;
      const h = host();
      if (h) h.select(target);
      else if (target === null || (isObj(target) && 'kind' in target)) {
        rt.tx((t) => t.setSelection(target as Selection | null));
      }
    },
  };
  for (const m of DOM_NULL_METHODS) domObj[m] = fwd(m, null);
  return domObj as unknown as EditorApi['dom'];
}

export function createMountedApi(rt: EditorSurfaceRuntime): EditorApi {
  return withPluginProperties(
    {
      dom: createDomApi(rt, {
        insertData: (data: { getData: (type: string) => string }) =>
          !rt.isWriteBlocked() &&
          Boolean(
            data.getData('text/plain') &&
            rt.tx((tx) => tx.text.insert(data.getData('text/plain')))
          ),
      }),
      history: createHistoryApi(rt),
    } as EditorApi,
    (key) => rt.resolveInstalledPluginApi([key])
  );
}

const decodeSlice = (raw: string) =>
  parseFragment(
    raw,
    (p) =>
      isObj(p) && !Array.isArray(p)
        ? isObj(p.slice) && !Array.isArray(p.slice)
          ? p.slice
          : p
        : null,
    true
  );

export function createEditorApi(
  rt: EditorSurfaceRuntime,
  read: EditorRead
): EditorApi {
  const { scopedRoot } = rt;
  const runTx = (
    fn: (t: Transaction) => void,
    meta?: typeof SEMANTIC_COMMAND_META
  ): Commit | null => (rt.isWriteBlocked() ? null : rt.tx(fn, meta));

  const parseMdPaste = (md: string): readonly Descendant[] | null => {
    const mdApi = editorApi.markdown as
      | { readonly deserialize?: (input: string) => readonly Descendant[] }
      | undefined;
    if (isFunction(mdApi?.deserialize)) {
      try {
        const nodes = mdApi.deserialize(md);
        if (Array.isArray(nodes) && nodes.length) return nodes;
      } catch {
        // Fall back to lightweight image check below
      }
    }
    const m = /^!\[([^\]]*)\]\(([^)\s]+)\)\s*$/.exec(md.trim());
    const { nodes } = rt.getEditor().kit.schema;
    const type = nodes.has('img') ? 'img' : nodes.has('image') ? 'image' : null;
    return m && type
      ? [
          {
            ...(m[1] && { alt: m[1] }),
            children: [{ text: '' }],
            type,
            url: m[2],
          },
        ]
      : null;
  };

  const replaceClipboardSlice = (slice: unknown, tx?: Transaction): boolean => {
    const steps = inputSteps.get(rt.getSession()) ?? (() => tx?.steps);
    const before = steps()?.length;
    const ed = rt.getEditor();
    const effects = () => EDITOR_INTERNALS.get(ed)?.activeEffectCount?.();
    const beforeEffects = effects();
    let normalized = slice;
    if (
      isObj(slice) &&
      Array.isArray(slice.content) &&
      slice.content.length === 1 &&
      !slice.openStart &&
      !slice.openEnd
    ) {
      const [node] = slice.content;
      const para =
        isElementNode(node) && (node.type === 'paragraph' || node.type === 'p');
      if (
        isElementNode(node) &&
        (para || node.type === 'heading' || /^h[1-6]$/.test(node.type)) &&
        node.indent === undefined &&
        node.listType === undefined &&
        node.children.every(
          (c) =>
            isTextNode(c) ||
            (isElementNode(c) && ed.kit.schema.isInline(c.type))
        )
      ) {
        normalized = { ...slice, openEnd: 1, openStart: para ? 1 : 0 };
      }
    }
    const pt =
      !(tx?.selection() ?? read.selection()) && read.points.end([], scopedRoot);
    return (
      ed.update({ tags: ['paste'] }).slice.replace(
        normalized,
        pt
          ? {
              at: {
                anchor: pt,
                focus: pt,
                kind: 'text' as const,
                ...optRoot(scopedRoot),
              },
            }
          : undefined
      ) !== null ||
      steps()?.length !== before ||
      effects() !== beforeEffects
    );
  };

  const readSlice = (dt?: { readonly getData?: (type: string) => string }) => {
    if (!dt?.getData) return { kind: 'empty' as const };
    const get = dt.getData.bind(dt);
    const raw = readFragmentData(get);
    const slice = raw && decodeSlice(raw);
    if (slice) return { kind: 'slice' as const, slice };
    const html = get('text/html');
    if (html) {
      const parsed = embeddedFragment(html);
      const decoded = parsed && decodeSlice(parsed);
      return decoded
        ? { kind: 'slice' as const, slice: decoded }
        : { html, kind: 'html' as const };
    }
    const markdown = get('text/markdown');
    if (markdown) return { kind: 'markdown' as const, markdown };
    const text = get('text/plain');
    return text ? { kind: 'text' as const, text } : { kind: 'empty' as const };
  };

  const writeSlice = (
    dt?: { readonly setData?: (type: string, value: string) => void },
    options?: {
      readonly formats?: Readonly<Record<string, string>>;
      readonly slice?: any;
    }
  ) => {
    if (!dt?.setData) return;
    const slice = options && 'slice' in options ? options.slice : options;
    if (!isObj(slice)) return;
    const formats = options?.formats;
    const sliceNodes: readonly Descendant[] = Array.isArray(slice.content)
      ? slice.content
      : Array.isArray(slice.fragment)
        ? slice.fragment
        : [];
    const json = JSON.stringify(slice);
    const ed = rt.getEditor();
    const { schema } = ed.kit;
    const html = editorHtmlTransfers.get(ed);
    const baseHtml =
      formats?.['text/html'] ??
      html?.encode(sliceNodes) ??
      html?.serialize(sliceNodes) ??
      ed.api.html?.serialize({ children: sliceNodes }).data ??
      null;
    const encodedFrag = encodeEditorFragment({ slice, version: 1 });
    dt.setData(CLIPBOARD_SLICE_MIME, json);
    dt.setData(CLIPBOARD_FRAGMENT_MIME, json);
    dt.setData('application/x-editor-fragment', encodedFrag);
    dt.setData(
      'text/plain',
      formats?.['text/plain'] ??
        extractPlainText(
          sliceNodes,
          (n) =>
            isTextNode(n) ||
            (isElementNode(n) &&
              (schema.isInline(n.type) || n.type === 'a' || n.type === 'link')),
          resolvePlainTextNodeEncoder(ed, sliceNodes, scopedRoot ?? 'main')
        )
    );
    if (baseHtml !== null) {
      dt.setData(
        'text/html',
        `<div ${CLIPBOARD_SLICE_ATTR}="${escapeHtmlAttr(json)}" data-editor-fragment="${encodedFrag}" data-editor-fragment-format="x-editor-fragment">${baseHtml}</div>`
      );
    }
    const written = new Set<string>();
    for (const { context, format } of getTransferFormats(ed)) {
      const { mimeType } = format;
      if (!format.encode || written.has(mimeType)) continue;
      try {
        const encoded = format.encode({ ...context, slice });
        if (isString(encoded) && encoded) {
          dt.setData(mimeType, encoded);
          written.add(mimeType);
        }
      } catch (error) {
        reportTransferError(error);
      }
    }
    if (formats) {
      for (const [mime, value] of Object.entries(formats)) {
        if (!RESERVED_MIMES.has(mime)) dt.setData(mime, value);
      }
    }
  };

  const isSetRoot = () => isSetContentRoot(rt, scopedRoot);
  const clipboardObj = {
    cut: async (options?: {
      readonly at?: unknown;
      readonly root?: string;
    }): Promise<boolean> => {
      if (rt.isWriteBlocked()) return false;
      let cutRoot = scopedRoot;
      const setRoot = (r: unknown) => {
        if (isString(r) && r && r !== 'main') cutRoot = r;
      };
      setRoot(options?.root);
      const rawPaths: Path[] = [];
      const pushPath = (p: unknown) => {
        if (Array.isArray(p) && p.length && p.every(isNumber)) rawPaths.push(p);
      };
      const at = options?.at ?? read.selection();
      if (isObj(at) && !Array.isArray(at)) {
        const implicit = options?.at == null;
        if (!implicit || at.kind === 'node' || at.kind === 'text') {
          setRoot(at.root);
        }
        if (at.kind === 'node' && Array.isArray(at.paths)) {
          at.paths.forEach(pushPath);
        } else if (
          implicit &&
          at.kind === 'text' &&
          isPointLike(at.anchor) &&
          at.anchor.path.length
        ) {
          rawPaths.push([at.anchor.path[0]]);
        }
      } else {
        for (const key of Array.isArray(at) ? at : [at]) {
          if (!isNumber(key) && !isString(key)) {
            pushPath(key);
            continue;
          }
          const found = findElementEntry(rt, read, key, cutRoot);
          if (found?.[1].length) {
            cutRoot = found[2];
            rawPaths.push(found[1]);
          }
        }
      }
      const cutPaths = dedupeNodeSelectionPaths(rawPaths);
      const cutSel: Selection = {
        kind: 'node',
        paths: cutPaths,
        ...optRoot(cutRoot),
      };
      const exported = cutPaths.length
        ? read.slice.export({ at: cutSel })
        : null;
      if (!exported?.content.length) return false;
      const keys = cutPaths.flatMap((p) => {
        const k = read.key(p, cutRoot);
        return k !== null ? [String(k)] : [];
      });
      const cap: Record<string, string> = {};
      writeSlice({ setData: (t, v) => (cap[t] = v) }, { slice: exported });
      const plain = cap['text/plain'] ?? '';
      const rawHtml = cap['text/html'] ?? '';
      const cutId = `cut_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;
      const cutHtml = rawHtml.startsWith('<div ')
        ? rawHtml.replace('<div ', `<div data-editor-cut="${cutId}" `)
        : `<div data-editor-fragment="${escapeHtmlAttr(cap['application/x-editor-fragment'])}" data-editor-cut="${cutId}" ${CLIPBOARD_SLICE_ATTR}="${escapeHtmlAttr(cap[CLIPBOARD_SLICE_MIME])}">${rawHtml}</div>`;
      const win = editorApi.dom.editable()?.ownerDocument?.defaultView;
      const cb = win?.navigator?.clipboard;
      try {
        if (
          cb &&
          isFunction(Reflect.get(cb, 'write')) &&
          isFunction(win?.ClipboardItem) &&
          isFunction(win?.Blob)
        ) {
          const blob = (t: string, v: string) => new win.Blob([v], { type: t });
          await cb.write([
            new win.ClipboardItem({
              'text/html': blob('text/html', cutHtml),
              'text/plain': blob('text/plain', plain),
            }),
          ]);
        } else if (cb && isFunction(Reflect.get(cb, 'writeText'))) {
          await cb.writeText(plain);
        } else return false;
      } catch {
        return false;
      }
      if (rt.isWriteBlocked()) return false;
      const resolved = keys.flatMap((k) => {
        const e = read.nodes.get(k as any, cutRoot);
        return e?.[1].length ? [e[1].slice()] : [];
      });
      return (
        rt.tx(
          (t) =>
            t.nodes.remove({
              at: resolved.length ? { ...cutSel, paths: resolved } : cutSel,
              ...optRoot(cutRoot),
            }),
          { merge: false, origin: 'clipboard:cut' }
        ) !== null
      );
    },

    insertData: (incoming?: {
      readonly files?: unknown;
      readonly getData?: (type: string) => string;
      readonly types?: readonly string[];
    }) => {
      if (rt.isWriteBlocked() || !incoming?.getData) return false;
      let activePaste: Transaction | undefined;
      const applySlice = (slice: unknown) =>
        replaceClipboardSlice(slice, activePaste);
      const paste = (dt: typeof incoming): boolean =>
        rt.runWithCommandMiddleware('insertData', dt, () => {
          const ed = rt.getEditor();
          const plainOnly = isPlainTextPaste(dt);
          if (!plainOnly) {
            const pluginSlice =
              getTransferFormatsService()?.decode(ed, dt) ?? null;
            if (pluginSlice) return applySlice(pluginSlice);
          }
          const rawPlain = dt.getData?.('text/plain') ?? '';
          const parsed = plainOnly
            ? rawPlain
              ? ({ kind: 'text' as const, text: rawPlain } as const)
              : ({ kind: 'empty' as const } as const)
            : readSlice(dt);
          if (parsed.kind === 'slice') return applySlice(parsed.slice);
          const htmlKind =
            parsed.kind === 'html'
              ? clipboardHtmlKind(
                  parsed.html,
                  rawPlain,
                  ed.kit.inputRules.length > 0
                )
              : 'plain';
          const ir =
            !plainOnly && ed.kit.inputRules.length
              ? getInputRulesService()
              : undefined;
          if (rawPlain && ir && htmlKind !== 'rich') {
            const sel = read.selection();
            const pt =
              sel?.kind === 'text'
                ? sel.anchor
                : read.points.end([], scopedRoot);
            const changes = inputSteps.get(rt.getSession());
            const before = changes?.().length;
            if (
              (pt &&
                ir.runKitInputRules(
                  ed,
                  read,
                  'paste',
                  pt,
                  sel?.kind === 'text' ? (sel.root ?? scopedRoot) : scopedRoot,
                  rawPlain,
                  activePaste
                )) ||
              changes?.().length !== before
            ) {
              return true;
            }
          }
          const applyRich = (
            nodes: readonly Descendant[],
            slice?: ContentSlice | null
          ) =>
            !nodes.length
              ? undefined
              : applySlice({
                    ...slice,
                    content: nodes,
                    openEnd: 0,
                    openStart: 0,
                  })
                ? true
                : read.selection()?.kind === 'node' || isSetRoot()
                  ? false
                  : undefined;
          if (parsed.kind === 'html' && htmlKind !== 'plain') {
            const html = editorHtmlTransfers.get(ed);
            const decoded: ContentSlice | null | undefined = html
              ? html.decode(parsed.html, {
                  files: dt.files,
                  getData: (m) => dt.getData?.(m) ?? '',
                  types: dt.types ?? [],
                })
              : (() => {
                  const s = ed.api.html?.parseSlice(parsed.html);
                  return s?.ok ? s.slice : null;
                })();
            const frag =
              decoded === undefined
                ? (html?.parse(parsed.html) ?? [])
                : (decoded?.content ?? []);
            const handled = applyRich(
              frag.length &&
                frag.every((n) => isTextNode(n) || ed.kit.schema.isInline(n))
                ? [{ children: frag, type: 'paragraph' }]
                : frag,
              decoded
            );
            if (handled !== undefined) return handled;
          }
          const text =
            parsed.kind === 'text'
              ? parsed.text
              : parsed.kind === 'markdown'
                ? parsed.markdown
                : rawPlain;
          if (
            !plainOnly &&
            (parsed.kind === 'markdown' ||
              (text &&
                /!\[[^\]]*\]\([^)\s]+\)|(?:^|\n)(?:#{1,6}\s+\S|```)/.test(
                  text
                )))
          ) {
            const handled = applyRich(parseMdPaste(text) ?? []);
            if (handled !== undefined) return handled;
          }
          if (!text) return false;
          const sel = activePaste?.selection() ?? read.selection();
          if (sel?.kind === 'node' || (sel?.kind !== 'text' && isSetRoot())) {
            return false;
          }
          const marks = read.marks();
          const normalized = text.replace(CRLF_RE, '\n');
          const lines = normalized.split('\n');
          return (
            rt.tx((t) => {
              t.tags.add('paste');
              if (!sel && lines.length === 1) {
                const at = read.points.end([], scopedRoot);
                if (at) {
                  t.text.insert(normalized, { at, root: scopedRoot });
                  return;
                }
              }
              if (sel?.kind === 'text') {
                if (!read.selection.isCollapsed()) t.slice.delete();
                const cur = t.selection();
                if (cur?.kind === 'text') {
                  const targetRoot = cur.root ?? scopedRoot;
                  lines.forEach((line, i) => {
                    if (i) t.break.insert(optRoot(targetRoot));
                    if (marks !== null) t.setStoredMarks(marks);
                    if (line) t.text.insert(line, { root: targetRoot });
                  });
                  return;
                }
              }
              if (!isSetRoot()) {
                t.insertNodes(
                  [],
                  read.blockCount(scopedRoot),
                  lines.map((line) => ({
                    children: [{ ...marks, text: line }],
                    type: 'paragraph',
                  })),
                  scopedRoot
                );
              }
            }) !== null
          );
        });
      const { inputRules, pluginsByKey } = rt.getEditor().kit;
      if (
        !inputRules.some(
          (r) => r.target === 'insertData' || ('on' in r && r.on === 'paste')
        ) &&
        !pluginsByKey.has('upload')
      ) {
        return paste(incoming);
      }
      let handled = false;
      rt.tx(
        (t) => {
          activePaste = t;
          t.tags.add('paste');
          const steps = inputSteps.get(rt.getSession()) ?? (() => t.steps);
          const n = steps().length;
          handled = true;
          const ir = getInputRulesService();
          const proceed = (rep?: unknown) => {
            handled =
              paste(isObj(rep) && 'getData' in rep ? rep : incoming) ||
              steps().length > n;
          };
          if (ir) {
            ir.dispatchInput(
              rt,
              t,
              'insertData',
              incoming.getData?.('text/plain') ?? '',
              proceed,
              incoming
            );
          } else proceed();
        },
        { merge: false }
      );
      return handled;
    },

    readSlice,
    writeSelection: (dt?: {
      readonly setData?: (type: string, value: string) => void;
    }) => {
      const slice = read.slice.export();
      writeSlice(dt, { slice });
      return slice;
    },
    writeSlice,
  };

  type TransferWriter = { setData?: (type: string, value: string) => void };
  const transferCopy = (dt?: TransferWriter) => {
    dt?.setData?.('text/plain', read.text.string());
    const html = editorHtmlTransfers.get(rt.getEditor());
    if (html) dt?.setData?.('text/html', html.serialize(read.children()));
  };
  const runTransfer = (
    intent: 'copy' | 'move',
    input: unknown,
    onNodes: (
      plan: Extract<ReturnType<typeof evaluateTransferPlan>, { admitted: true }>
    ) => unknown
  ) =>
    rt.runWithCommandMiddleware(`transfer.${intent}`, input, (resolved) => {
      if (intent === 'copy' && (!isObj(resolved) || !('to' in resolved))) {
        transferCopy(input as TransferWriter | undefined);
        return undefined;
      }
      const plan = evaluateTransferPlan(rt, read, resolved, intent, true);
      if (!plan.admitted) return refuse(plan.reason);
      if (plan.text) {
        const { text } = plan;
        return rt.tx(
          (t) => {
            let target = text.point;
            if (intent === 'move') {
              t.text.delete({
                at: { kind: 'text', ...text.range },
                root: plan.fromRoot,
              });
              if (!t.steps.length) return;
              for (const step of t.steps) {
                target = mapPoint(target, step, plan.targetRoot) ?? target;
              }
            }
            if (text.slice?.openEnd === 0) {
              t.slice.replace(text.slice, {
                at: target,
                root: plan.targetRoot,
              });
            } else {
              t.text.insert(text.value, { at: target, root: plan.targetRoot });
            }
          },
          { merge: false, origin: `transfer:${intent}` }
        )
          ? {
              at: read.selection(),
              status: intent === 'move' ? 'moved' : 'copied',
            }
          : refuse('policy');
      }
      return onNodes(plan);
    });
  const transferInsertData = (dt?: { getData?: (type: string) => string }) => {
    clipboardObj.insertData(dt);
  };
  const runSemanticTx = (fn: (t: Transaction) => void) =>
    runTx(fn, SEMANTIC_COMMAND_META);

  const editorApi = {
    deleteText: runTextDelete.bind(null, rt, read, runSemanticTx),
    dom: createDomApi(rt, clipboardObj),
    history: createHistoryApi(rt),
    insertNodes: (
      path: Path,
      index: number,
      nodes: readonly Descendant[],
      root?: string
    ) => runTx((t) => t.insertNodes(path, index, nodes, root ?? scopedRoot)),
    insertText: runTextInsert.bind(null, rt, read, runSemanticTx),
    react: { settleInput: NOOP },
    removeNodes: (path: Path, index: number, count: number, root?: string) =>
      count <= 0
        ? null
        : runTx((t) => t.removeNodes(path, index, count, root ?? scopedRoot)),
    setNodes: (
      path: Path,
      props: Readonly<Record<string, unknown>>,
      root?: string
    ) => runTx((t) => t.setNodeProps(path, props, root ?? scopedRoot)),
    setSelection: (selection: Selection | null) =>
      runTx((t) => t.setSelection(selection)),
    transfer: {
      check: read.transfer.check,
      copy: (input?: TransferWriter) =>
        runTransfer('copy', input, (plan) => {
          const to = plan.insertTo;
          if (!to) return refuse('target-missing');
          return rt.tx(
            (t) =>
              t.blocks.duplicate({
                at: {
                  kind: 'node',
                  paths: plan.sourceEntries.map(([, p]) => p),
                },
                root: plan.targetRoot,
                to,
              }),
            { merge: false, origin: 'transfer:copy' }
          )
            ? { at: to, status: 'copied' }
            : refuse('policy');
        }),
      cut: (dt?: TransferWriter) => {
        transferCopy(dt);
        const sel = read.selection();
        if (
          !rt.isWriteBlocked() &&
          sel?.kind === 'text' &&
          !read.selection.isCollapsed()
        ) {
          rt.tx((t) => t.slice.delete());
        }
      },
      insertData: transferInsertData,
      move: (input?: unknown) =>
        runTransfer('move', input, (plan) =>
          !plan.moves.length
            ? refuse('no-op')
            : rt.tx(
                  (t) => {
                    for (const s of plan.moves) {
                      t.moveNode(s.from, s.to, plan.fromRoot, plan.targetRoot);
                    }
                  },
                  { merge: false, origin: 'transfer:move' }
                )
              ? { at: read.selection(), status: 'moved' as const }
              : refuse('policy')
        ),
      paste: transferInsertData,
    },
  } as unknown as EditorApi;

  for (const spec of 'html localSync,local-sync markdown sync,sync-react'.split(
    ' '
  )) {
    const keys = spec.split(',');
    let override: Record<string, unknown> | undefined;
    Object.defineProperty(editorApi, keys[0], {
      configurable: true,
      enumerable: true,
      get: () => override ?? rt.resolveInstalledPluginApi(keys),
      set: (value: Record<string, unknown> | undefined) => {
        if (!rt.isWriteBlocked()) override = value;
      },
    });
  }

  return withPluginProperties(editorApi, (key) =>
    rt.resolveInstalledPluginApi([key])
  );
}

export function createRootScope(
  rt: {
    readonly api: EditorApi;
    readonly read: EditorRead;
  } & Pick<EditorSurfaceRuntime, 'scopedRoot' | 'tx'>,
  name?: string
): RootScope {
  const targetRoot = name ?? rt.scopedRoot ?? 'main';
  const effectiveRoot = targetRoot === 'main' ? undefined : targetRoot;
  return {
    api: rt.api,
    children: () =>
      effectiveRoot === undefined
        ? rt.read.children()
        : (rt.read.root(effectiveRoot) ?? EMPTY_CHILDREN),
    name: targetRoot,
    node: (path) => rt.read.node(path, effectiveRoot),
    read: rt.read,
    tx: (fn, meta) =>
      rt.tx((t) => {
        const scoped: Record<string, unknown> = {
          moveNode: (from: Path, to: Path) =>
            t.moveNode(from, to, effectiveRoot, effectiveRoot),
          splitNode: (
            p: Path,
            pos: number,
            props?: Readonly<Record<string, unknown>>
          ) => t.splitNode(p, pos, props, effectiveRoot),
        };
        for (const m of ROOT_TX_METHODS) {
          scoped[m] = (...args: unknown[]) =>
            (t as unknown as Record<string, (...a: unknown[]) => unknown>)[m](
              ...args,
              effectiveRoot
            );
        }
        fn(scoped as unknown as RootTransaction);
      }, meta),
  };
}

export { createEditorUpdate } from './editor-update';
