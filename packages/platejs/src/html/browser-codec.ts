import { htmlInputSlots } from '#html-platform-source';

import {
  AuthoredPolicyPort,
  contributionFacet,
  definePlugin,
  type Descendant,
  type DocumentValue,
  type Editor,
  EditorHtmlApiPort,
  type EditorHtmlPortApi,
  formatFacet,
  hasPlugin,
  HtmlCodecPort,
  type HtmlCodecPortApi,
  isElementNode,
  isTextNode,
  lifecycleFacet,
  pluginOptions,
  provide,
  slotFacet,
  valueGet,
} from '../core';
import { getRawSession } from '../core/commit-pipeline';
import { withParsedIds } from '../core/element-ids';
import { editorHtmlTransfers } from '../core/transfer-formats';
import { parseHtmlInternal } from './browser-codec-decode.internal';
import { fmtAttrs, listItemAttrs } from './browser-codec-format.internal';
import {
  serEditorNodes,
  serializeHtmlCore,
} from './browser-codec-serialize.internal';
import {
  assertOpts,
  byteLen,
  DEF_LIM,
  hasIndent,
  hasPendingAuthored,
  partErrs,
  PROJ_ERR,
  resPolicy,
  toSlice,
} from './browser-codec-shared.internal';
import { compileHtmlToNodes } from './html-parse';
import type { ParseHtmlToRoot } from './htmlParserBackend.types.internal';
import {
  type ListMarkerReader,
  num,
  resolveIndentOptions,
  setListMarkerReader,
} from './list-shared';
import type {
  HtmlApi,
  HtmlDiagnostic,
  HtmlDocumentParseResult,
  HtmlEditorParseOptions,
  HtmlEditorSerializeOptions,
  HtmlSerializeResult,
  HtmlSliceParseResult,
  HtmlWarningDiagnostic,
} from './types';

export { parseHtmlInternal } from './browser-codec-decode.internal';
export { resolveCompiledPlugins } from './browser-codec-registry.internal';
export { serializeHtmlCore } from './browser-codec-serialize.internal';
export { compileHtmlToNodes } from './html-parse';

/** Shared semantic block table driving DOMParser decode and HTML serialization. */
export const SEMANTIC_BLOCK_RULES: ReadonlyArray<
  Readonly<{ tag: string; type: string; void?: true }>
> = [
  { tag: 'p', type: 'paragraph' },
  { tag: 'blockquote', type: 'blockquote' },
  { tag: 'pre', type: 'codeBlock' },
  { tag: 'hr', type: 'horizontalRule', void: true },
  { tag: 'details', type: 'details' },
  { tag: 'summary', type: 'summary' },
  { tag: 'table', type: 'table' },
  { tag: 'tr', type: 'tableRow' },
  { tag: 'td', type: 'tableCell' },
  { tag: 'th', type: 'tableCell' },
  { tag: 'img', type: 'image', void: true },
];

function activateListHtml(
  ed: Editor,
  resolveMarker?: ListMarkerReader,
  parseHtmlToRoot?: ParseHtmlToRoot
) {
  if (!hasPlugin(ed, 'html')) return undefined;
  setListMarkerReader(ed, resolveMarker);
  const host = (getRawSession(ed) ?? ed.getSession()) as unknown as {
    replacePort?: (t: unknown, i: unknown) => void;
    unregisterPort?: (t: unknown, i: unknown) => void;
  };
  if (
    typeof host?.replacePort !== 'function' ||
    typeof host?.unregisterPort !== 'function'
  ) {
    return () => setListMarkerReader(ed);
  }
  const prior = ed.getPort(HtmlCodecPort);
  const priorHtml = ed.getPort(EditorHtmlApiPort);
  const listHtmlApi = Object.assign(createEditorHtmlApi(ed, parseHtmlToRoot), {
    [Symbol.for('platejs.vnext.listAwareHtml')]: true,
  }) as unknown as EditorHtmlPortApi;
  let dead = false;
  const codec: HtmlCodecPortApi = {
    parse: (html = '') =>
      ed.getPort(EditorHtmlApiPort)?.deserialize?.(html) ?? [],
    serialize: (list) => {
      host.unregisterPort?.(HtmlCodecPort, codec);
      try {
        const { offset, unit } = resolveIndentOptions(
          pluginOptions(ed, 'indent')
        );
        const okU = /^[a-z%]+$/i.test(unit);
        return list
          .map((node) => {
            const body = prior
              ? prior.serialize([node])
              : serEditorNodes(ed, [node]);
            if (!isElementNode(node)) return body;
            const m = resolveMarker?.(list, node);
            const prot = listItemAttrs(node, m?.type);
            const css: Record<string, string | undefined> = {};
            const addL = (k: string, v: unknown) => {
              if (okU && typeof v === 'number' && Number.isFinite(v)) {
                css[k] = `${v}${unit}`;
              }
            };
            addL(
              'margin-left',
              node.indentStart ??
                (node.indent ? num(node.indent) * offset : undefined)
            );
            addL('margin-right', node.indentEnd);
            addL('text-indent', node.firstLineIndent);
            if (m) {
              if (/^[a-z0-9-]+$/i.test(m.cssStyle)) {
                css['list-style-type'] = m.cssStyle;
              }
              const tag = m.type === 'numbered' ? 'ol' : 'ul';
              return `<${tag}${m.ordinal === undefined ? '' : ` start="${m.ordinal}"`}><li${fmtAttrs('li', prot, { style: css })}>${body}</li></${tag}>`;
            }
            const a = fmtAttrs('p', prot, { style: css });
            return a
              ? body.replace(/^<([a-z0-9]+)/i, (_, t: string) => `<${t}${a}`)
              : body;
          })
          .join('');
      } finally {
        if (!dead) host.replacePort?.(HtmlCodecPort, codec);
        else if (prior && ed.getPort(HtmlCodecPort) === undefined) {
          host.replacePort?.(HtmlCodecPort, prior);
        }
      }
    },
  };
  host.replacePort(HtmlCodecPort, codec);
  host.replacePort(EditorHtmlApiPort, listHtmlApi);
  return () => {
    dead = true;
    setListMarkerReader(ed);
    if (ed.getPort(EditorHtmlApiPort) === listHtmlApi) {
      if (priorHtml) host.replacePort?.(EditorHtmlApiPort, priorHtml);
      else host.unregisterPort?.(EditorHtmlApiPort, listHtmlApi);
    }
    if (ed.getPort(HtmlCodecPort) !== codec) return;
    if (prior) host.replacePort?.(HtmlCodecPort, prior);
    else host.unregisterPort?.(HtmlCodecPort, codec);
  };
}

function createEditorHtmlApi(
  editor: Editor,
  parseHtmlToRoot?: ParseHtmlToRoot
): HtmlApi {
  const ctx = () => ({
    compiledPlugins: editor.state.plugins,
    editor,
    parseHtmlToRoot,
    schema: editor.state.schema,
  });
  const parse = (
    s: string,
    o?: HtmlEditorParseOptions
  ): HtmlDocumentParseResult => {
    assertOpts(o);
    const r = parseHtmlInternal(s, 'document', { ...o, ...ctx() });
    return r.ok
      ? withParsedIds(editor, {
          diagnostics: r.diagnostics,
          document: { children: r.nodes, ...(r.roots && { roots: r.roots }) },
          ok: true,
        })
      : { diagnostics: r.diagnostics, ok: false };
  };
  return {
    deserialize: (html) => {
      const r = parseHtmlInternal(html, 'document', {
        ...ctx(),
        lossPolicy: 'allow',
      });
      return r.ok ? [...r.nodes] : compileHtmlToNodes(html);
    },
    parse,
    parseDocument: parse,
    parseSlice: (s, o): HtmlSliceParseResult => {
      assertOpts(o);
      const r = parseHtmlInternal(s, 'slice', { ...o, ...ctx() });
      return r.ok
        ? { diagnostics: r.diagnostics, ok: true, slice: toSlice(r) }
        : { diagnostics: r.diagnostics, ok: false };
    },
    serialize: (srcOrOpts): HtmlSerializeResult => {
      const isDir =
        srcOrOpts != null &&
        (Array.isArray(srcOrOpts) ||
          (typeof srcOrOpts === 'object' && 'children' in srcOrOpts));
      const opts = isDir
        ? undefined
        : (srcOrOpts as
            | (HtmlEditorSerializeOptions & { includeEditorAttrs?: boolean })
            | undefined);
      if (!isDir) assertOpts(opts);
      const policy = resPolicy(opts?.lossPolicy);
      const proj = opts?.projection;
      if (proj !== undefined && proj !== 'accepted' && proj !== 'proposed') {
        throw new TypeError(PROJ_ERR);
      }
      const target = isDir
        ? (srcOrOpts as DocumentValue | readonly Descendant[])
        : (opts?.document ?? valueGet(editor));
      const rawDoc: DocumentValue =
        'children' in target ? target : { children: target };
      if (!proj && hasPendingAuthored(rawDoc)) throw new TypeError(PROJ_ERR);
      const ap = proj
        ? (editor.getPort(AuthoredPolicyPort) as
            | {
                project?: (
                  d: DocumentValue,
                  m: 'accepted' | 'proposed'
                ) => DocumentValue;
              }
            | undefined)
        : undefined;
      const doc = proj && ap?.project ? ap.project(rawDoc, proj) : rawDoc;
      if (doc.children.some(hasIndent)) {
        const c = editor.getPort(HtmlCodecPort);
        if (c) {
          return { data: c.serialize(doc.children), diagnostics: [], ok: true };
        }
      }
      const ds: HtmlDiagnostic[] = [];
      const data = serializeHtmlCore(
        doc,
        { ...opts, ...ctx(), lossPolicy: policy },
        ds,
        policy
      );
      const part = partErrs(ds);
      if (part) return { diagnostics: part, ok: false };
      const w: HtmlWarningDiagnostic[] = ds.filter(
        (d): d is HtmlWarningDiagnostic => d.severity === 'warning'
      );
      if (doc.meta) {
        for (const key of Object.keys(doc.meta)) {
          w.push({
            code: 'html-unsupported-metadata',
            impact: 'lossy',
            key,
            message: 'HTML omits document metadata.',
            severity: 'warning',
          });
        }
      }
      return { data, diagnostics: w, ok: true };
    },
  };
}

export function createHtmlPlugin(parseHtmlToRoot?: ParseHtmlToRoot) {
  return definePlugin({
    build: () => [
      provide(contributionFacet, {
        id: 'html.list-activator',
        pluginKey: 'html',
        value: (ed: Editor, resolveMarker?: ListMarkerReader) =>
          activateListHtml(ed, resolveMarker, parseHtmlToRoot),
      }),
      provide(formatFacet, {
        codec: {
          deserialize: (i: unknown) =>
            typeof i === 'string' ? compileHtmlToNodes(i) : [],
          serialize: (n: unknown) =>
            serializeHtmlCore(
              Array.isArray(n) ? (n as Descendant[]) : [n as Descendant],
              undefined,
              [],
              'allow'
            ),
        },
        format: 'html',
        key: 'html',
      }),
      ...('inputStages' in htmlInputSlots &&
      Array.isArray(htmlInputSlots.inputStages)
        ? [
            provide(slotFacet, {
              component: htmlInputSlots.inputStages,
              name: 'inputStages',
              pluginKey: 'html',
            }),
          ]
        : []),
      provide(lifecycleFacet, {
        key: 'html',
        mount: ({ editor }) => {
          const api = createEditorHtmlApi(editor, parseHtmlToRoot);
          const hasSliceContent = (ns: readonly Descendant[]): boolean =>
            ns.some((n) =>
              isTextNode(n)
                ? n.text.length > 0
                : n.type !== 'paragraph' || hasSliceContent(n.children)
            );
          const enc = (nodes: readonly Descendant[]) => {
            if (nodes.some(hasIndent)) {
              const c = editor.getPort(HtmlCodecPort);
              if (c) return c.serialize(nodes);
            }
            return serEditorNodes(editor, nodes);
          };
          editorHtmlTransfers.set(editor, {
            decode: (data, snapshot) => {
              const rawHtml = snapshot.getData('text/html');
              const r = parseHtmlInternal(data, 'slice', {
                compiledPlugins: editor.state.plugins,
                editor,
                lossPolicy: 'allow',
                parseHtmlToRoot,
                schema: editor.state.schema,
                skipMaxBytes:
                  Boolean(rawHtml) &&
                  rawHtml !== data &&
                  byteLen(rawHtml) <= DEF_LIM.maxBytes,
                transferSnapshot: snapshot,
              });
              if (!r.ok || r.skippedPlainTextMatch) return null;
              if (
                snapshot.getData('text/plain') &&
                !hasSliceContent(r.nodes) &&
                !/<br\b/i.test(data)
              ) {
                return null;
              }
              return toSlice(r);
            },
            encode: enc,
            parse: (html) => api.deserialize(html),
            serialize: enc,
          });
          (
            getRawSession(editor) as
              | import('../core').InternalSession
              | undefined
          )?.replacePort(
            EditorHtmlApiPort,
            Object.freeze(api) as unknown as EditorHtmlPortApi
          );
          return () => {
            editorHtmlTransfers.delete(editor);
          };
        },
      }),
    ],
    key: 'html',
  });
}

/** Browser-native `DOMParser` HTML plugin with zero `parse5` imports. */
export const HtmlPlugin =
  /*#__PURE__*/
  createHtmlPlugin();
