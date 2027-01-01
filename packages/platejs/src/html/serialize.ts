import type * as C from '../core';
import {
  hasLivePendingAuthored,
  hasPendingAuthoredDocument,
  projectAuthoredDocument,
  projectLiveAuthoredDocument,
} from '../interchange/authored-projection.internal';
import * as CL from '../interchange/conversion-laws';
import { decideHtmlAttribute } from '../interchange/markup-policy';
import { LEAF_MARK_TAGS } from './engine/spec';
import { encodeParagraphStyle, styles } from './engine/style';
import { sanitizeHtmlFragment } from './engine/write';
import { unsafeContentDiagnostic } from './policy';
import { resolveCodecs, stateFor } from './registry';
import { addStyle, writeStream } from './stream';
import type * as T from './types';

type SerializeOptions = T.HtmlSerializeOptions &
  Readonly<{
    compiledPlugins?: C.CompiledPlugins;
    editor?: C.Editor;
    liveSource?: C.Editor;
  }>;

const isWarning = (d: T.HtmlDiagnostic): d is T.HtmlWarningDiagnostic =>
  d.severity === 'warning';

const documentOf = (
  source: C.DocumentJSON | readonly C.NodeJSON[]
): C.DocumentJSON => ('children' in source ? source : { children: source });

function linkedAnchors(document: C.DocumentJSON) {
  const found = new Set<string>();
  const visit = (nodes: readonly C.NodeJSON[]) => {
    for (const n of nodes) {
      if (!n.type) continue;
      if (
        n.type === 'link' &&
        typeof n.url === 'string' &&
        n.url.startsWith('#')
      ) {
        const name = n.url.slice(1);
        found.add(name);
        try {
          found.add(decodeURIComponent(name));
        } catch {
          // A malformed escape can only match the literal fragment.
        }
      }
      visit(n.children);
    }
  };
  visit(document.children);
  for (const nodes of Object.values(document.roots ?? {})) {
    if (Array.isArray(nodes)) visit(nodes);
  }
  return found;
}

export const serializeDocument = (
  source: C.DocumentJSON | readonly C.NodeJSON[],
  options: SerializeOptions
): T.HtmlSerializeResult => {
  const lossPolicy = CL.resolveLossPolicy(options.lossPolicy);
  const projection = CL.resolveFormatProjection(options.projection);
  const given = documentOf(source);
  const hasLivePending = options.liveSource
    ? hasLivePendingAuthored(options.liveSource)
    : false;
  if (!projection && (hasLivePending || hasPendingAuthoredDocument(given))) {
    throw new TypeError(CL.FORMAT_PROJECTION_REQUIRED_MESSAGE);
  }
  const baseDoc =
    projection && options.liveSource && hasLivePending
      ? projectLiveAuthoredDocument(options.liveSource, projection)
      : given;
  const document = projection
    ? projectAuthoredDocument(baseDoc, { projection }).document
    : baseDoc;
  const diagnostics: T.HtmlDiagnostic[] = [];
  const codecs = resolveCodecs(options);
  let anchors: Set<string> | undefined;
  const visited = new Set<string>();
  const builtin: Record<string, string[]> = {
    heading: ['level'],
    summary: ['level'],
    link: ['url', 'target', 'rel'],
    image: ['url', 'alt', 'width'],
    table: [
      'columnWidths',
      'colSizes',
      'borderStyle',
      'density',
      'layout',
      'stickyHeader',
      'stickyColumn',
      'striped',
    ],
    tableRow: ['height'],
    tableCell: [
      'rowSpan',
      'colSpan',
      'backgroundColor',
      'background',
      'header',
      'borders',
      'verticalAlign',
    ],
    codeBlock: ['language', 'meta'],
  };
  const unmapped = (
    key: string,
    path: number[],
    root: string,
    kind: 'element' | 'mark' | 'attribute'
  ) => {
    if (
      (kind === 'attribute' &&
        /^(?:children|childRoots|id|text|type)$/.test(key)) ||
      (kind !== 'element' &&
        /^(?:authored|comment|suggestion)(?:_|$)/.test(key))
    ) {
      return;
    }
    if (
      kind === 'mark' &&
      (key === 'text' ||
        key === 'script' ||
        Object.hasOwn(styles, key) ||
        LEAF_MARK_TAGS.some(([mark]) => mark === key))
    ) {
      return;
    }
    diagnostics.push({
      action: 'dropped',
      code: 'html-unsupported-content',
      impact: 'lossy',
      kind,
      message: `HTML has no encoder for ${kind} "${key}".`,
      model: {
        path: [...path],
        ...(kind !== 'element' && { property: key }),
        root,
      },
      owner: key,
      phase: 'serialize',
      severity:
        kind !== 'attribute' && lossPolicy === 'reject' ? 'error' : 'warning',
    });
  };
  const data = writeStream(
    document.children,
    codecs,
    document.roots,
    stateFor(codecs, options.editor),
    (tag, key, raw, path) => {
      const decision = decideHtmlAttribute(tag, key, raw, false, false);
      if (decision && 'removal' in decision) {
        diagnostics.push(
          unsafeContentDiagnostic(
            decision.removal,
            { model: { root: 'main', path: [...path] } },
            lossPolicy
          )
        );
        return undefined;
      }
      const value = decision?.value ?? raw;
      return key === 'style' ? value.replace(/;$/, '') : value;
    },
    (n, preserve) => {
      const { bookmark, id, type } = n;
      const own = 'data-editor-html-';
      const attrs: Record<string, unknown> = {};
      if (type === 'image' && !codecs.writers.has(type)) {
        Object.assign(attrs, { src: n.url, alt: n.alt, width: n.width });
      }
      if (options.includeEditorAttrs && id) attrs['data-editor-node-key'] = id;
      if (codecs.known.has('bookmark') && typeof bookmark === 'string') {
        attrs.id = bookmark;
        attrs['data-bookmark'] = bookmark;
      } else if (type === 'heading' && id && !/^fill\.\d+$/.test(id)) {
        anchors ??= linkedAnchors(document);
        attrs.id = [`heading-${id}`, id].find((name) => anchors?.has(name));
      }
      const css: Record<string, string | number> = {};
      const look = encodeParagraphStyle(n, codecs.known);
      if (look.between) {
        attrs[`${own}paragraph-border-between`] = 'true';
        attrs[`${own}paragraph-border-stroke`] = look.stroke;
      }
      if (look.stroke) preserve('paragraphBorder');
      if (look.css['background-color']) preserve('paragraphShading');
      if (typeof n.textAlign === 'string') {
        css['text-align'] = n.textAlign;
        preserve('textAlign');
      }
      if (
        typeof n.lineHeight === 'number' ||
        typeof n.lineHeight === 'string'
      ) {
        css['line-height'] = n.lineHeight;
        preserve('lineHeight');
      }
      if (typeof n.keepWithNext === 'boolean') {
        attrs['data-editor-keep-with-next'] = String(n.keepWithNext);
        if (n.keepWithNext) css['break-after'] = 'avoid';
        preserve('keepWithNext');
      }
      for (const [key, prop, attr] of [
        ['spaceBefore', 'margin-top', 'space-before'],
        ['spaceAfter', 'margin-bottom', 'space-after'],
        ['indentStart', 'margin-inline-start', 'indent-start'],
        ['indentEnd', 'margin-inline-end'],
        ['firstLineIndent', 'text-indent'],
        ['marginLeft', 'margin-left'],
      ]) {
        if (typeof n[key] === 'number') {
          css[prop] = `${n[key]}px`;
          if (attr) attrs[own + attr] = n[key];
          preserve(key);
        }
      }
      if (n.indent && !n.listType) {
        attrs[`${own}indent`] = n.indent;
        css['margin-inline-start'] =
          Number(n.indent) * codecs.indent.offset + codecs.indent.unit;
        preserve('indent');
      }
      addStyle(attrs, { ...look.css, ...css });
      return attrs;
    },
    (node, childrenHtml) => {
      const html = codecs.writers
        .get(node.type)
        ?.rule.serialize?.(node, { childrenHtml });
      return html === undefined ? undefined : sanitizeHtmlFragment(html);
    },
    unmapped,
    visited,
    (node, says, custom, path, root) => {
      for (const key of Object.keys(node)) {
        if (says.includes(key) || node[key] === undefined) continue;
        if (
          node.listType &&
          /^(list(?:Id|Type|Style|Levels|Restart|Start)|checked|indent)$/.test(
            key
          )
        ) {
          continue;
        }
        if (key === 'bookmark' && codecs.known.has('bookmark')) continue;
        if (!custom && builtin[node.type]?.includes(key)) continue;
        unmapped(key, path, root, 'attribute');
      }
    }
  );
  for (const name of Object.keys(document.roots ?? {})) {
    if (!visited.has(name)) {
      diagnostics.push({
        code: 'html-unsupported-root',
        root: name,
        severity: 'warning',
        impact: 'lossy',
        message: `Omitted root ${name}.`,
      });
    }
  }
  const errors = CL.partitionErrorFirstDiagnostics(diagnostics);
  if (errors) return { diagnostics: errors, ok: false };
  const lost = Object.keys(document.meta ?? {}).map(
    (key): T.HtmlWarningDiagnostic => ({
      code: 'html-unsupported-metadata',
      impact: 'lossy',
      key,
      message: 'HTML omits document metadata.',
      severity: 'warning',
    })
  );
  return {
    data,
    diagnostics: [...diagnostics.filter(isWarning), ...lost],
    ok: true,
  };
};
