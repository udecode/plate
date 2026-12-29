import { resolveHtmlApi } from './api-html';
import { runCommandWithBase } from './command';
import {
  InsertData,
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
import type { Editor, ResolvedDOMElement } from './editor-types';
import { facet } from './facet';
import { formatFacet, inputRuleFacet } from './facets';
import { dispatchInput, runKitInputRules } from './input-rules';
import { collectNodeText } from './node-query';
import {
  asString,
  isFunction,
  isNumber,
  isObj,
  isString,
  nonEmptyString,
} from './plugin-utils';
import { DOMHostPort, EditorMarkdownApiPort } from './ports';
import { SEMANTIC_COMMAND_META } from './publish';
import { nodeKey, nodesGet } from './queries/nodes';
import { pointsEnd } from './queries/points';
import { marksGet, selectionGet } from './queries/selection';
import { sliceExport } from './queries/slice';
import { decodeHtmlEntities, escapeHtmlAttr } from './render-values';
import {
  CLIPBOARD_FRAGMENT_MIME,
  CLIPBOARD_SLICE_MIME,
  decodePluginTransferFormats,
  editorHtmlTransfers,
  encodeEditorFragment,
  encodePluginTransferFormats,
  isPlainTextPaste,
  startTransfer,
  writeTransfer,
} from './transfer-formats';
import { findElementEntry } from './transfer-plan';
import { type ClipboardDiagnostic, readTransferSlice } from './transfer-slice';
import type { ContentSlice } from './tree';
import { dedupeNodeSelectionPaths, type Transaction } from './tx';
import { isPointLike } from './tx-delete';
import { isSetRootInDoc } from './tx-operations';
import { optRoot } from './tx-utils';
import type { Descendant, ElementNode, Path, Selection } from './types';
import { isElementNode, isTextNode } from './types';
import { nodesRemove } from './verbs/remove';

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
  readonly getData?: (type: string) => string;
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
  | {
      /** What the editor could not take from the slice. Left out when nothing was lost. */
      readonly diagnostics?: readonly ClipboardDiagnostic[];
      readonly kind: 'slice';
      readonly slice: ContentSlice;
    }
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

const toFiniteInt = (v: unknown) =>
  isNumber(v) && Number.isFinite(v) ? Math.floor(v) : null;

function extractPlainText(
  nodes: readonly Descendant[],
  isInlineLike: (n: Descendant) => boolean,
  encodeNode?: PlainTextNodeEncoder,
  parent: ElementNode | null = null,
  parentPath: readonly number[] = []
): string {
  const lines: string[] = [];
  const counts = new Map<number, number>();
  let buf = '';
  const flush = () => {
    if (buf) {
      lines.push(buf);
      buf = '';
    }
  };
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
      continue;
    }
    flush();
    if (!isElementNode(n)) continue;
    let body =
      encoded !== undefined
        ? encoded
        : extractPlainText(n.children, isInlineLike, encodeNode, n, path);
    if (/^(?:image|file|video|audio|mediaEmbed)$/.test(n.type)) {
      const label = body.trim() || (asString(n.alt ?? n.name) ?? '');
      const url = asString(n.sourceUrl ?? n.url) ?? '';
      body = label && url ? `${label} (${url})` : label || url;
    }
    const listType =
      nonEmptyString(n.listType) ?? nonEmptyString(n.listStyleType);
    if (!listType) {
      counts.clear();
      lines.push(body);
      continue;
    }
    const indent = Math.max(0, toFiniteInt(n.indent) ?? 1);
    for (const d of counts.keys()) if (d > indent) counts.delete(d);
    let marker: string;
    if (
      /^(?:decimal|(?:lower|upper)-(?:alpha|roman)|numbered)$/.test(listType)
    ) {
      const next =
        (!counts.has(indent) ? toFiniteInt(n.listStart) : null) ??
        (counts.get(indent) ?? 0) + 1;
      counts.set(indent, next);
      marker = `${next}. `;
    } else {
      counts.delete(indent);
      marker = /^(?:task|todo)$/.test(listType)
        ? n.checked === true
          ? '[x] '
          : '[ ] '
        : '- ';
    }
    lines.push(`${'  '.repeat(Math.max(0, indent - 1))}${marker}${body}`);
  }
  flush();
  return lines.join('\n');
}

export const resolvePlainTextNodeEncoder = (
  ed: Editor,
  sliceNodes: readonly Descendant[],
  activeRoot: string,
  allRoots?: Readonly<Record<string, readonly Descendant[]>>
): PlainTextNodeEncoder | undefined => {
  const map = new Map<string, (ctx: Record<string, unknown>) => unknown>();
  for (const [nodeType, codec] of facet(ed, formatFacet).get('plainText') ??
    []) {
    const enc = (codec as { readonly encode?: unknown } | undefined)?.encode;
    if (!map.has(nodeType) && isFunction(enc)) {
      map.set(nodeType, enc as (ctx: Record<string, unknown>) => unknown);
    }
  }
  if (!map.size) return undefined;
  const document = {
    children: sliceNodes,
    ...(allRoots && { roots: allRoots }),
  };
  return (node, parent, path) => {
    const enc = map.get(node.type);
    if (!enc) return undefined;
    try {
      const out = enc({
        document,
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

const SURFACE_CLIPBOARD_CACHE =
  /*#__PURE__*/
  new WeakMap<EditorSurfaceRuntime, SurfaceClipboardOps>();

function buildSurfaceClipboard(rt: EditorSurfaceRuntime): SurfaceClipboardOps {
  const cached = SURFACE_CLIPBOARD_CACHE.get(rt);
  if (cached) return cached;
  const { scopedRoot } = rt;
  const ed = () => rt.getEditor();

  const parseMdPaste = (md: string): readonly Descendant[] | null => {
    const editor = ed();
    const mdPort = editor.getPort(EditorMarkdownApiPort);
    if (isFunction(mdPort?.parseSlice)) {
      try {
        const res = mdPort.parseSlice(md, { lossPolicy: 'allow' }) as {
          ok?: boolean;
          slice?: { content?: readonly Descendant[] };
        };
        if (
          res?.ok &&
          Array.isArray(res.slice?.content) &&
          res.slice.content.length
        ) {
          return res.slice.content;
        }
      } catch {
        // Fall back to lightweight image check below
      }
    }
    const m = /^!\[([^\]]*)\]\(([^)\s]+)\)\s*$/.exec(md.trim());
    const { nodes } = editor.state.schema;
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
            (isElementNode(c) && editor.state.schema.isInline(c.type))
        )
      ) {
        normalized = { ...slice, openEnd: 1, openStart: para ? 1 : 0 };
      }
    }
    const pt =
      !(tx?.selection() ?? selectionGet(editor)) &&
      pointsEnd(editor, [], scopedRoot);
    let applied = false;
    const commit = editor.update({ tags: ['paste'] }, (t) => {
      const innerBefore = t.steps.length;
      const res = t.run(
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
      applied = Boolean(res) || t.steps.length !== innerBefore;
    });
    return (
      commit !== null ||
      applied ||
      steps()?.length !== before ||
      effects() !== beforeEffects
    );
  };

  const readSlice = (dt?: ClipboardDataReader): ClipboardReadResult => {
    if (!dt?.getData) return { kind: 'empty' };
    const get = dt.getData.bind(dt);
    const received = readTransferSlice(ed(), get);
    if (received) {
      const { diagnostics, slice } = received;
      return {
        kind: 'slice',
        slice,
        ...(diagnostics.length ? { diagnostics } : {}),
      };
    }
    const html = get('text/html');
    if (html) return { html, kind: 'html' };
    const markdown = get('text/markdown');
    if (markdown) return { kind: 'markdown', markdown };
    const text = get('text/plain');
    return text ? { kind: 'text', text } : { kind: 'empty' };
  };

  const encodeSlice = (
    slice: object & { readonly content?: unknown; readonly fragment?: unknown },
    formats?: WriteClipboardSliceOptions['formats']
  ): Map<string, string> => {
    const data = new Map<string, string>();
    const sliceNodes: readonly Descendant[] = Array.isArray(slice.content)
      ? slice.content
      : Array.isArray(slice.fragment)
        ? slice.fragment
        : [];
    const json = JSON.stringify(slice);
    const editor = ed();
    const { schema } = editor.state;
    const html = editorHtmlTransfers.get(editor);
    const htmlPort = resolveHtmlApi(editor);
    const baseHtml =
      formats?.['text/html'] ??
      html?.encode(sliceNodes) ??
      html?.serialize(sliceNodes) ??
      htmlPort?.serialize({ children: sliceNodes }).data ??
      null;
    const encodedFrag = encodeEditorFragment({ slice, version: 1 });
    data.set(CLIPBOARD_SLICE_MIME, json);
    data.set(CLIPBOARD_FRAGMENT_MIME, json);
    data.set('application/x-editor-fragment', encodedFrag);
    data.set(
      'text/plain',
      formats?.['text/plain'] ??
        extractPlainText(
          sliceNodes,
          (n) =>
            isTextNode(n) ||
            (isElementNode(n) &&
              (schema.isInline(n.type) || n.type === 'a' || n.type === 'link')),
          resolvePlainTextNodeEncoder(editor, sliceNodes, scopedRoot ?? 'main')
        )
    );
    if (baseHtml !== null) {
      data.set(
        'text/html',
        `<div ${CLIPBOARD_SLICE_ATTR}="${escapeHtmlAttr(json)}" data-editor-fragment="${encodedFrag}" data-editor-fragment-format="x-editor-fragment">${baseHtml}</div>`
      );
    }
    encodePluginTransferFormats(
      editor,
      { setData: (mime, value) => data.set(mime, value) },
      slice
    );
    for (const [mime, value] of Object.entries(formats ?? {})) {
      if (!RESERVED_MIMES.has(mime)) data.set(mime, value);
    }
    return data;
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
    writeTransfer(
      dt,
      startTransfer(ed(), encodeSlice(slice, rawOpts?.formats), 'copy')
    );
  };

  const isSetRoot = () =>
    isSetRootInDoc(ed().state.schema, rt.getProjectedRead(), scopedRoot);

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
          const found = findElementEntry(rt, cur, key, cutRoot);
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
      const data = encodeSlice(exported);
      const plain = data.get('text/plain') ?? '';
      const rawHtml = data.get('text/html') ?? '';
      const cutId = `cut_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;
      const cutHtml = rawHtml.startsWith('<div ')
        ? rawHtml.replace('<div ', `<div data-editor-cut="${cutId}" `)
        : `<div data-editor-fragment="${escapeHtmlAttr(data.get('application/x-editor-fragment') ?? '')}" data-editor-cut="${cutId}" ${CLIPBOARD_SLICE_ATTR}="${escapeHtmlAttr(data.get(CLIPBOARD_SLICE_MIME) ?? '')}">${rawHtml}</div>`;
      const editable = (
        rt.isDestroyed() ? undefined : cur.getPort(DOMHostPort)?.editable()
      ) as ResolvedDOMElement | null | undefined;
      const win = editable?.ownerDocument?.defaultView;
      const cb = win?.navigator?.clipboard;
      const { finish } = startTransfer(
        cur,
        new Map([
          ['text/html', cutHtml],
          ['text/plain', plain],
        ]),
        'cut'
      );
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
          finish(true);
        } else if (cb && isFunction(Reflect.get(cb, 'writeText'))) {
          await cb.writeText(plain);
        } else return false;
      } catch {
        return false;
      } finally {
        finish(false);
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
      const pasteCore = (dt: typeof initialData): boolean => {
        const curEditor = rt.getEditor();
        const rules = facet(curEditor, inputRuleFacet);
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
            ? clipboardHtmlKind(parsed.html, rawPlain, rules.length > 0)
            : 'plain';
        if (rawPlain && !plainOnly && rules.length > 0 && htmlKind !== 'rich') {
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
            const s = resolveHtmlApi(curEditor)?.parseSlice(parsed.html, {
              lossPolicy: 'allow',
            });
            decoded = s?.ok && s.slice ? (s.slice as ContentSlice) : null;
          }
          const frag =
            decoded === undefined
              ? (html?.parse(parsed.html) ?? [])
              : (decoded?.content ?? []);
          const handled = applyRich(
            frag.length &&
              frag.every(
                (n) => isTextNode(n) || curEditor.state.schema.isInline(n)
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
              /!\[[^\]]*\]\([^)\s]+\)|(?:^|\n)(?:#{1,6}\s+\S|```)/.test(text)))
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
      };
      const paste = (dt: typeof initialData): boolean => {
        const overrides = ed().state.plugins.commandOverrides;
        if (!overrides.get(InsertData)?.length) return pasteCore(dt);
        let result = false;
        const exec = (tx: Transaction) => {
          const prev = activePaste;
          activePaste = tx;
          try {
            result = runCommandWithBase(
              tx,
              InsertData,
              dt as InsertDataInput,
              overrides,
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
      const curEditor = ed();
      const rules = facet(curEditor, inputRuleFacet);
      if (
        !rules.some(
          (r) => r.target === 'insertData' || ('on' in r && r.on === 'paste')
        ) &&
        !curEditor.state.plugins.pluginKeys.has('upload')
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

  SURFACE_CLIPBOARD_CACHE.set(rt, ops);
  return ops;
}

export const getSurfaceClipboard = (
  editor: Editor
): SurfaceClipboardOps | undefined => {
  const rt = getSurfaceRuntime(editor);
  return rt ? buildSurfaceClipboard(rt) : undefined;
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
