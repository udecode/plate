import { resolveHtmlApi } from './api-html';
import { runCommandWithBase } from './command';
import {
  type InsertDataInput,
  insertPlainPasteText,
  normalizeInsertData,
  ReplaceSlice,
} from './commands';
import {
  EDITOR_INTERNALS,
  type EditorSurfaceRuntime,
  getSurfaceRuntime,
  inputSteps,
} from './commit-pipeline';
import {
  getBuiltinCommandOverride,
  getTransferFormats,
} from './editor-plugins';
import { evaluateTransferPlan, findElementEntry } from './editor-read';
import type { Editor, ResolvedDOMElement } from './editor-types';
import { SEMANTIC_COMMAND_META } from './editor-update';
import { dispatchInput, runKitInputRules } from './input-rules';
import { isFunction, isNumber, isObj, isString } from './plugin-utils';
import { extractPlainTextRich } from './plugins-rich';
import { DOMHostPort, EditorMarkdownApiPort } from './ports';
import { childrenGet, nodeKey, nodesGet } from './queries/nodes';
import { pointsEnd } from './queries/points';
import {
  marksGet,
  selectionGet,
  selectionIsCollapsed,
} from './queries/selection';
import { sliceExport } from './queries/slice';
import { textString } from './queries/text';
import { decodeHtmlEntities, escapeHtmlAttr } from './render-values';
import { mapPoint } from './step-mapping';
import {
  CLIPBOARD_FRAGMENT_MIME,
  CLIPBOARD_SLICE_MIME,
  decodePluginTransferFormats,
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
import { isSetRootInDoc } from './tx-operations';
import { optRoot } from './tx-utils';
import type { Descendant, ElementNode, Path, Selection } from './types';
import { isElementNode, isTextNode } from './types';
import { blocksDuplicate } from './verbs/blocks';
import { textDelete } from './verbs/delete';
import { nodesRemove, nodesMove } from './verbs/remove';
import { sliceDelete, sliceReplace } from './verbs/slice';
import { textInsert } from './verbs/text';

// oxlint-disable-next-line plate/no-branded-value -- legacy clipboard HTML attribute wire format compatibility; expires 2027-03-15; approved zbeyens
const CLIPBOARD_SLICE_ATTR = 'data-plate-slice';
const HTML_TAG_RE = /<[a-z!/]/i;
const CRLF_RE = /\r\n?/g;

const RESERVED_MIMES =
  /*#__PURE__*/
  new Set([
    'application/x-editor-fragment',
    CLIPBOARD_FRAGMENT_MIME,
    CLIPBOARD_SLICE_MIME,
    'text/html',
    'text/plain',
  ]);

type PlainTextNodeEncoder = (
  node: ElementNode,
  parent: ElementNode | null,
  path: readonly number[]
) => string | undefined;

/** Minimal DataTransfer-like reader for clipboard and transfer operations. */
export interface ClipboardDataReader {
  readonly files?: unknown;
  readonly getData?: (type: string) => string;
  readonly text?: string;
  readonly types?: readonly string[];
}

/** Minimal DataTransfer-like writer for clipboard and transfer operations. */
export interface ClipboardDataWriter {
  readonly setData?: (type: string, value: string) => void;
}

/** Options accepted by `writeClipboardSlice`. */
export interface WriteClipboardSliceOptions {
  readonly formats?: Readonly<Record<string, string>>;
  readonly slice?: ContentSlice | Record<string, unknown>;
}

/** Result returned by `readClipboardSlice`. */
export type ClipboardReadResult =
  | { readonly kind: 'empty' }
  | { readonly html: string; readonly kind: 'html' }
  | { readonly kind: 'markdown'; readonly markdown: string }
  | { readonly kind: 'slice'; readonly slice: ContentSlice }
  | { readonly kind: 'text'; readonly text: string };

/** Surface clipboard operations bound to an editor runtime. */
export interface SurfaceClipboardOps {
  readonly cut: (options?: {
    readonly at?: unknown;
    readonly root?: string;
  }) => Promise<boolean>;
  readonly insertData: (incoming?: ClipboardDataReader) => boolean;
  readonly readSlice: (dt?: ClipboardDataReader) => ClipboardReadResult;
  writeSelection: (dt?: ClipboardDataWriter) => ContentSlice;
  readonly writeSlice: (
    dt?: ClipboardDataWriter,
    options?: WriteClipboardSliceOptions | ContentSlice
  ) => void;
}

/** Result returned by `transferMove` and `transferCopy`. */
export type TransferActionResult =
  | {
      readonly at?: unknown;
      readonly diagnostics?: readonly unknown[];
      readonly status: 'copied' | 'moved';
    }
  | {
      readonly diagnostics?: readonly unknown[];
      readonly reason: string;
      readonly status: 'refused';
    };

/** Surface transfer operations bound to an editor runtime. */
export interface SurfaceTransferOps {
  readonly copy: (
    input?: ClipboardDataWriter | Record<string, unknown>
  ) => TransferActionResult | undefined;
  readonly cut: (dt?: ClipboardDataWriter) => void;
  readonly insertData: (dt?: ClipboardDataReader) => void;
  readonly move: (input?: unknown) => TransferActionResult;
  readonly paste: (dt?: ClipboardDataReader) => void;
}

const resolvePlainTextNodeEncoder = (
  ed: Editor,
  sliceNodes: readonly Descendant[],
  activeRoot: string
): PlainTextNodeEncoder | undefined => {
  const map = new Map<string, (ctx: Record<string, unknown>) => unknown>();
  for (const e of ed.kit.pluginsOrdered) {
    const spec = e.handle.spec as {
      readonly formats?: unknown;
      readonly node?: { readonly type?: string };
    };
    const raw =
      (e.options as { readonly formats?: unknown } | undefined)?.formats ??
      spec.formats;
    const type = e.elementType ?? spec.node?.type ?? e.key;
    if (!raw || !type || map.has(type)) continue;
    try {
      const res = isFunction(raw)
        ? raw({
            defineFormats: <T>(f: T) => f,
            editor: ed,
            name: e.key,
            schema: { key: e.key, type },
          })
        : raw;
      const enc = (
        res as
          | { readonly plainText?: { readonly encode?: unknown } }
          | undefined
      )?.plainText?.encode;
      if (isFunction(enc)) {
        map.set(type, enc as (ctx: Record<string, unknown>) => unknown);
      }
    } catch {
      // Ignore malformed plugin plain-text encoders.
    }
  }
  if (!map.size) return undefined;
  const copyDoc = { children: sliceNodes };
  return (node, parent, path) => {
    const enc = map.get(node.type);
    if (!enc) return undefined;
    try {
      const out = enc({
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
  ) as ContentSlice | null;

const refuse = (reason: string) => ({ reason, status: 'refused' as const });

const SURFACE_IO_CACHE =
  /*#__PURE__*/
  new WeakMap<
    EditorSurfaceRuntime,
    {
      readonly clipboard: SurfaceClipboardOps;
      readonly transfer: SurfaceTransferOps;
    }
  >();

export function buildSurfaceIO(rt: EditorSurfaceRuntime): {
  readonly clipboard: SurfaceClipboardOps;
  readonly transfer: SurfaceTransferOps;
} {
  const cached = SURFACE_IO_CACHE.get(rt);
  if (cached) return cached;
  const { scopedRoot } = rt;
  const ed = () => rt.getEditor();

  const parseMdPaste = (md: string): readonly Descendant[] | null => {
    const editor = ed();
    const mdPort = editor.getPort(EditorMarkdownApiPort);
    if (isFunction(mdPort?.deserialize)) {
      try {
        const nodes = mdPort.deserialize(md);
        if (Array.isArray(nodes) && nodes.length) return nodes;
      } catch {
        // Fall back to lightweight image check below
      }
    }
    const m = /^!\[([^\]]*)\]\(([^)\s]+)\)\s*$/.exec(md.trim());
    const { nodes } = editor.kit.schema;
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
    const editor = ed();
    const effects = () => EDITOR_INTERNALS.get(editor)?.activeEffectCount?.();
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
            (isElementNode(c) && editor.kit.schema.isInline(c.type))
        )
      ) {
        normalized = { ...slice, openEnd: 1, openStart: para ? 1 : 0 };
      }
    }
    const pt =
      !(tx?.selection() ?? selectionGet(editor)) &&
      pointsEnd(editor, [], scopedRoot);
    const commit = editor.update({ tags: ['paste'] }, (t) => {
      t.run(
        ReplaceSlice,
        pt
          ? {
              at: {
                anchor: pt,
                focus: pt,
                kind: 'text' as const,
                ...optRoot(scopedRoot),
              },
              slice: normalized,
            }
          : { slice: normalized }
      );
    });
    return (
      commit !== null ||
      steps()?.length !== before ||
      effects() !== beforeEffects
    );
  };

  const readSlice = (dt?: ClipboardDataReader): ClipboardReadResult => {
    if (!dt?.getData) return { kind: 'empty' };
    const get = dt.getData.bind(dt);
    const raw = readFragmentData(get);
    const slice = raw && decodeSlice(raw);
    if (slice) return { kind: 'slice', slice };
    const html = get('text/html');
    if (html) {
      const parsed = embeddedFragment(html);
      const decoded = parsed && decodeSlice(parsed);
      return decoded
        ? { kind: 'slice', slice: decoded }
        : { html, kind: 'html' };
    }
    const markdown = get('text/markdown');
    if (markdown) return { kind: 'markdown', markdown };
    const text = get('text/plain');
    return text ? { kind: 'text', text } : { kind: 'empty' };
  };

  const writeSlice = (
    dt?: ClipboardDataWriter,
    options?: WriteClipboardSliceOptions | ContentSlice
  ) => {
    if (!dt?.setData) return;
    const rawOpts = options as WriteClipboardSliceOptions | undefined;
    const slice =
      rawOpts && 'slice' in rawOpts ? rawOpts.slice : (options as unknown);
    if (!isObj(slice)) return;
    const formats = rawOpts?.formats;
    const sliceNodes: readonly Descendant[] = Array.isArray(slice.content)
      ? slice.content
      : Array.isArray(slice.fragment)
        ? slice.fragment
        : [];
    const json = JSON.stringify(slice);
    const editor = ed();
    const { schema } = editor.kit;
    const html = editorHtmlTransfers.get(editor);
    const htmlPort = resolveHtmlApi(editor);
    const baseHtml =
      formats?.['text/html'] ??
      html?.encode(sliceNodes) ??
      html?.serialize(sliceNodes) ??
      htmlPort?.serialize({ children: sliceNodes }).data ??
      null;
    const encodedFrag = encodeEditorFragment({ slice, version: 1 });
    dt.setData(CLIPBOARD_SLICE_MIME, json);
    dt.setData(CLIPBOARD_FRAGMENT_MIME, json);
    dt.setData('application/x-editor-fragment', encodedFrag);
    dt.setData(
      'text/plain',
      formats?.['text/plain'] ??
        extractPlainTextRich(
          sliceNodes,
          (n) =>
            isTextNode(n) ||
            (isElementNode(n) &&
              (schema.isInline(n.type) || n.type === 'a' || n.type === 'link')),
          resolvePlainTextNodeEncoder(editor, sliceNodes, scopedRoot ?? 'main')
        )
    );
    if (baseHtml !== null) {
      dt.setData(
        'text/html',
        `<div ${CLIPBOARD_SLICE_ATTR}="${escapeHtmlAttr(json)}" data-editor-fragment="${encodedFrag}" data-editor-fragment-format="x-editor-fragment">${baseHtml}</div>`
      );
    }
    const written = new Set<string>();
    for (const { context, format } of getTransferFormats(editor)) {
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

  const isSetRoot = () =>
    isSetRootInDoc(ed().kit.schema, rt.getProjectedRead(), scopedRoot);

  const ops: SurfaceClipboardOps = {
    cut: async (options) => {
      if (rt.isWriteBlocked()) return false;
      const cur = ed();
      let cutRoot = scopedRoot;
      const setRoot = (r: unknown) => {
        if (isString(r) && r && r !== 'main') cutRoot = r;
      };
      setRoot(options?.root);
      const rawPaths: Path[] = [];
      const pushPath = (p: unknown) => {
        if (Array.isArray(p) && p.length && p.every(isNumber)) rawPaths.push(p);
      };
      const at = options?.at ?? selectionGet(cur);
      if (isObj(at) && !Array.isArray(at)) {
        const imp = options?.at == null;
        if (!imp || at.kind === 'node' || at.kind === 'text') setRoot(at.root);
        if (at.kind === 'node' && Array.isArray(at.paths)) {
          at.paths.forEach(pushPath);
        } else if (
          imp &&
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
          const found = findElementEntry(rt, cur.read, key, cutRoot);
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
        ? sliceExport(cur, { at: cutSel })
        : null;
      if (!exported?.content.length) return false;
      const keys = cutPaths.flatMap((p) => {
        const k = nodeKey(cur, p, cutRoot);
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
      const editable = (
        rt.isDestroyed() ? undefined : cur.getPort(DOMHostPort)?.editable()
      ) as ResolvedDOMElement | null | undefined;
      const win = editable?.ownerDocument?.defaultView;
      const cb = win?.navigator?.clipboard;
      try {
        if (
          cb &&
          isFunction(Reflect.get(cb, 'write')) &&
          isFunction(win?.ClipboardItem) &&
          isFunction(win?.Blob)
        ) {
          const blob = (type: string, v: string) => new win.Blob([v], { type });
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
        const e = nodesGet(cur, k as any, cutRoot);
        return e?.[1].length ? [e[1].slice()] : [];
      });
      return (
        rt.tx(
          (t) =>
            nodesRemove(t, {
              at: resolved.length ? { ...cutSel, paths: resolved } : cutSel,
              ...optRoot(cutRoot),
            }),
          { merge: false, origin: 'clipboard:cut' }
        ) !== null
      );
    },

    insertData: (incoming) => {
      if (
        rt.isWriteBlocked() ||
        !incoming ||
        (!isFunction(incoming.getData) && !isString(incoming.text))
      ) {
        return false;
      }
      const initialData =
        isFunction(incoming.getData) && !('text' in incoming)
          ? incoming
          : normalizeInsertData<NonNullable<typeof incoming>>(
              incoming,
              null as any
            );
      let activePaste: Transaction | undefined;
      const applySlice = (slice: unknown) =>
        replaceClipboardSlice(slice, activePaste);
      const pasteCore = (dtIn: typeof initialData): boolean =>
        rt.runWithCommandMiddleware('insertData', dtIn, (resolved) => {
          const dt = resolved as typeof initialData;
          const curEditor = rt.getEditor();
          const plainOnly = isPlainTextPaste(dt);
          if (!plainOnly) {
            const pluginSlice = decodePluginTransferFormats(curEditor, dt);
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
                  curEditor.kit.inputRules.length > 0
                )
              : 'plain';
          if (
            rawPlain &&
            !plainOnly &&
            curEditor.kit.inputRules.length &&
            htmlKind !== 'rich'
          ) {
            const sel = selectionGet(curEditor);
            const pt =
              sel?.kind === 'text'
                ? sel.anchor
                : pointsEnd(curEditor, [], scopedRoot);
            const changes = inputSteps.get(rt.getSession());
            const before = changes?.().length;
            if (
              (pt &&
                runKitInputRules(
                  curEditor,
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
                : selectionGet(curEditor)?.kind === 'node' || isSetRoot()
                  ? false
                  : undefined;
          if (parsed.kind === 'html' && htmlKind !== 'plain') {
            const html = editorHtmlTransfers.get(curEditor);
            let decoded: ContentSlice | null | undefined;
            if (html) {
              decoded = html.decode(parsed.html, {
                files: dt.files,
                getData: (m) => dt.getData?.(m) ?? '',
                types: dt.types ?? [],
              });
            } else {
              const s = resolveHtmlApi(curEditor)?.parseSlice(parsed.html);
              decoded = s?.ok && s.slice ? (s.slice as ContentSlice) : null;
            }
            const frag =
              decoded === undefined
                ? (html?.parse(parsed.html) ?? [])
                : (decoded?.content ?? []);
            const handled = applyRich(
              frag.length &&
                frag.every(
                  (n) => isTextNode(n) || curEditor.kit.schema.isInline(n)
                )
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
          const sel = activePaste?.selection() ?? selectionGet(curEditor);
          if (sel?.kind === 'node' || (sel?.kind !== 'text' && isSetRoot())) {
            return false;
          }
          const marks = marksGet(curEditor);
          let applied = false;
          const committed = rt.tx((t) => {
            applied = insertPlainPasteText(t, text, scopedRoot, marks);
          });
          return committed !== null || applied;
        });
      const paste = (dt: typeof initialData): boolean => {
        const ax = getBuiltinCommandOverride(ed(), 'insertData');
        if (!ax) return pasteCore(dt);
        let result = false;
        const exec = (tx: Transaction) => {
          const prev = activePaste;
          activePaste = tx;
          try {
            result = runCommandWithBase(
              tx,
              ax.cmd,
              dt as InsertDataInput,
              ax.overrides,
              (_t, d) => pasteCore(d as typeof initialData)
            );
          } finally {
            activePaste = prev;
          }
        };
        if (activePaste) {
          exec(activePaste);
          return result;
        }
        const commit = rt.tx(exec, SEMANTIC_COMMAND_META);
        return Boolean(
          result && (commit !== null || rt.getLastRefusal?.() === undefined)
        );
      };
      const { inputRules, pluginsByKey } = ed().kit;
      if (
        !inputRules.some(
          (r) => r.target === 'insertData' || ('on' in r && r.on === 'paste')
        ) &&
        !pluginsByKey.has('upload')
      ) {
        return paste(initialData);
      }
      let handled = false;
      rt.tx(
        (t) => {
          activePaste = t;
          t.tags.add('paste');
          const steps = inputSteps.get(rt.getSession()) ?? (() => t.steps);
          const n = steps().length;
          handled = true;
          const proceed = (rep?: unknown) => {
            handled =
              paste(
                rep === undefined
                  ? initialData
                  : normalizeInsertData(rep, initialData)
              ) || steps().length > n;
          };
          dispatchInput(
            rt,
            t,
            'insertData',
            initialData.getData?.('text/plain') ?? '',
            proceed,
            initialData
          );
        },
        { merge: false }
      );
      return handled;
    },

    readSlice,
    writeSelection: (dt) => {
      const slice = sliceExport(ed());
      writeSlice(dt, { slice });
      return slice;
    },
    writeSlice,
  };

  const clipboard = ops;

  const transferCopy = (dt?: ClipboardDataWriter) => {
    const editor = ed();
    dt?.setData?.('text/plain', textString(editor));
    const html = editorHtmlTransfers.get(editor);
    if (html) dt?.setData?.('text/html', html.serialize(childrenGet(editor)));
  };

  const runTransfer = <R = TransferActionResult | undefined>(
    intent: 'copy' | 'move',
    input: unknown,
    onNodes: (
      plan: Extract<ReturnType<typeof evaluateTransferPlan>, { admitted: true }>
    ) => R
  ): R =>
    rt.runWithCommandMiddleware(`transfer.${intent}`, input, (resolved) => {
      const editor = ed();
      if (intent === 'copy' && (!isObj(resolved) || !('to' in resolved))) {
        transferCopy(input as ClipboardDataWriter | undefined);
        return undefined;
      }
      const plan = evaluateTransferPlan(
        rt,
        editor.read,
        resolved,
        intent,
        true
      );
      if (!plan.admitted) return refuse(plan.reason);
      if (plan.text) {
        const { text } = plan;
        return rt.tx(
          (t) => {
            let target = text.point;
            if (intent === 'move') {
              textDelete(t, {
                at: { kind: 'text', ...text.range },
                root: plan.fromRoot,
              });
              if (!t.steps.length) return;
              for (const step of t.steps) {
                target = mapPoint(target, step, plan.targetRoot) ?? target;
              }
            }
            if (text.slice?.openEnd === 0) {
              sliceReplace(t, text.slice, {
                at: target,
                root: plan.targetRoot,
              });
            } else {
              textInsert(t, text.value, { at: target, root: plan.targetRoot });
            }
          },
          { merge: false, origin: `transfer:${intent}` }
        )
          ? {
              at: selectionGet(editor),
              status: intent === 'move' ? 'moved' : 'copied',
            }
          : refuse('policy');
      }
      return onNodes(plan);
    }) as R;

  const transferInsertData = (dt?: ClipboardDataReader) => {
    clipboard.insertData(dt);
  };

  const transfer: SurfaceTransferOps = {
    copy: (input) =>
      runTransfer('copy', input, (plan) => {
        const to = plan.insertTo;
        if (!to) return refuse('target-missing');
        return rt.tx(
          (t) =>
            blocksDuplicate(t, {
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
    cut: (dt) => {
      const curEditor = rt.getEditor();
      transferCopy(dt);
      const sel = selectionGet(curEditor);
      if (
        !rt.isWriteBlocked() &&
        sel?.kind === 'text' &&
        !selectionIsCollapsed(curEditor)
      ) {
        rt.tx((t) => sliceDelete(t));
      }
    },
    insertData: transferInsertData,
    move: (input) =>
      runTransfer<TransferActionResult>('move', input, (plan) =>
        !plan.moves.length
          ? refuse('no-op')
          : rt.tx(
                (t) => {
                  for (const s of plan.moves) {
                    nodesMove(t, {
                      adjusted: true,
                      at: s.from,
                      fromRoot: plan.fromRoot,
                      to: s.to,
                      toRoot: plan.targetRoot,
                    });
                  }
                },
                { merge: false, origin: 'transfer:move' }
              )
            ? { at: selectionGet(ed()), status: 'moved' as const }
            : refuse('policy')
      ),
    paste: transferInsertData,
  };

  const bundle = { clipboard, transfer };
  SURFACE_IO_CACHE.set(rt, bundle);
  return bundle;
}

export const getSurfaceClipboard = (
  editor: Editor
): SurfaceClipboardOps | undefined => {
  const rt = getSurfaceRuntime(editor);
  return rt ? buildSurfaceIO(rt).clipboard : undefined;
};

const getSurfaceTransfer = (editor: Editor): SurfaceTransferOps | undefined => {
  const rt = getSurfaceRuntime(editor);
  return rt ? buildSurfaceIO(rt).transfer : undefined;
};

/** Inserts pasted or dropped transfer data through `editor`'s clipboard pipeline. */
export const insertClipboardData = (
  editor: Editor,
  data?: ClipboardDataReader
): boolean => getSurfaceClipboard(editor)?.insertData(data) ?? false;

/** Reads a `ContentSlice` or raw payload from a `DataTransfer`-like object. */
export const readClipboardSlice = (
  editor: Editor,
  dt?: ClipboardDataReader
): ClipboardReadResult =>
  getSurfaceClipboard(editor)?.readSlice(dt) ?? { kind: 'empty' };

/** Writes the active selection to a `DataTransfer`-like object and returns the exported slice. */
export const writeClipboardSelection = (
  editor: Editor,
  dt?: ClipboardDataWriter
): ContentSlice =>
  getSurfaceClipboard(editor)?.writeSelection(dt) ?? {
    content: [],
    openEnd: 0,
    openStart: 0,
  };

/** Writes an explicit slice to a `DataTransfer`-like object. */
export const writeClipboardSlice = (
  editor: Editor,
  dt?: ClipboardDataWriter,
  options?: WriteClipboardSliceOptions | ContentSlice
): void => {
  getSurfaceClipboard(editor)?.writeSlice(dt, options);
};

/** Cuts the targeted or selected blocks to the browser clipboard and removes them. */
export const cutClipboard = (
  editor: Editor,
  options?: { readonly at?: unknown; readonly root?: string }
): Promise<boolean> =>
  getSurfaceClipboard(editor)?.cut(options) ?? Promise.resolve(false);

/** Moves nodes or text via `editor`'s transfer policy. */
export const transferMove = (
  editor: Editor,
  input?: unknown
): TransferActionResult =>
  getSurfaceTransfer(editor)?.move(input) ?? {
    reason: 'read-only-target',
    status: 'refused',
  };

/** Copies nodes or text via `editor`'s transfer policy. */
export const transferCopy = (
  editor: Editor,
  input?: ClipboardDataWriter | Record<string, unknown>
): TransferActionResult =>
  getSurfaceTransfer(editor)?.copy(input) ?? {
    reason: 'read-only-target',
    status: 'refused',
  };

/** Cuts the active selection via `editor`'s transfer policy. */
export const transferCut = (editor: Editor, dt?: ClipboardDataWriter): void => {
  getSurfaceTransfer(editor)?.cut(dt);
};
