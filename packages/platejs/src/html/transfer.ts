import { parseHtmlToRoot } from '#html-backend-source';
import { getHtmlDocument } from '#html-platform-source';

import {
  type CompiledPlugins,
  type Descendant,
  type DocumentValue,
  type Editor,
  facet,
  formatFacet,
  isElementNode,
  schemaFacet,
} from '../core';
import {
  editorHtmlTransfers,
  reportTransferError,
} from '../core/transfer-formats';
import { restoreAppleConvertedSpaces } from './html-dom.internal';
import { words } from './html-scan';
import { decodeCompiledHtml, prepareHtmlDocument } from './htmlDecode.internal';
import {
  createBrowserHtmlDocument,
  fitsHtmlByteLimit,
} from './htmlLimits.internal';
import {
  htmlMappingDiagnostics,
  type HtmlMappingLoss,
  htmlTreeLocation,
  isRejectedRemoval,
  unsafeContentDiagnostic,
} from './htmlRules.internal';
import { sanitizeHtmlDom } from './htmlSafety';
import {
  encodeCompiledHtml,
  ReportedHtmlEncodeError,
} from './htmlSerialize.internal';
import { collapseWhiteSpace } from './htmlWhitespace.internal';
import { compileMappings } from './mapping';
import { prepareNotionClipboardHtml } from './notionClipboard.internal';
import type {
  HtmlDiagnostic,
  HtmlEditorParseOptions,
  HtmlErrorDiagnostic,
  HtmlSerializeResult,
  HtmlSliceParseResult,
  HtmlWarningDiagnostic,
} from './types';

type Transfer = {
  data: string;
  editor: Editor;
  mimeType: string;
  report: (diagnostic: {
    impact: 'lossless' | 'lossy';
    message: string;
  }) => void;
  snapshot: {
    files?: unknown;
    getData: (mime: string) => string;
    types: readonly string[];
  };
};

const compiled = new WeakMap<
  Editor,
  ReturnType<typeof compileMappings> & { plugins: CompiledPlugins }
>();

const mappings = (editor: Editor) => {
  const cached = compiled.get(editor);
  if (cached?.plugins === editor.state.plugins) return cached;
  const next = { ...compileMappings(editor), plugins: editor.state.plugins };
  compiled.set(editor, next);
  return next;
};

export function checkPolicy(policy?: 'allow' | 'reject') {
  if (policy !== undefined && policy !== 'allow' && policy !== 'reject') {
    throw new TypeError('lossPolicy must be "allow" or "reject".');
  }
  return policy ?? 'reject';
}

const finish = (diagnostics: HtmlDiagnostic[]) => {
  const first = diagnostics.find(
    (item): item is HtmlErrorDiagnostic => item.severity === 'error'
  );
  return first
    ? ({
        diagnostics: [first, ...diagnostics.filter((d) => d !== first)],
        ok: false,
      } as const)
    : ({
        diagnostics: diagnostics.filter(
          (item): item is HtmlWarningDiagnostic => item.severity === 'warning'
        ),
        ok: true,
      } as const);
};

const hasSerializeCodec = (c: unknown): boolean =>
  Array.isArray(c)
    ? c.some(hasSerializeCodec)
    : Boolean(c && typeof c === 'object' && 'serialize' in c && c.serialize);

const hasDirectCodec = (c: unknown): boolean =>
  Array.isArray(c)
    ? c.some(hasDirectCodec)
    : Boolean(
        c &&
        typeof c === 'object' &&
        ((c as Record<string, unknown>).compilerCodec === true ||
          ((typeof (c as Record<string, unknown>).serialize === 'function' ||
            typeof (c as Record<string, unknown>).deserialize === 'function') &&
            (!Array.isArray((c as Record<string, unknown>).match) ||
              typeof (c as Record<string, unknown>).encode === 'function')))
      );

export function parseMapped(
  editor: Editor,
  source: string,
  kind: 'document' | 'slice',
  options?: HtmlEditorParseOptions,
  transfer?: Transfer
): HtmlSliceParseResult | null | undefined {
  const policy = checkPolicy(options?.lossPolicy);
  const { artifact, getFormatContext, state } = mappings(editor);
  const admitsMathml = artifact.matcherIndex.tags.has('math');
  const raw = transfer?.snapshot.getData('text/html');
  const fullDocument =
    kind === 'slice' &&
    /^\s*(?:<!doctype\s+html[^>]*>\s*)?<html\b/i.test(source);
  const parsed = parseHtmlToRoot(
    source,
    fullDocument ? 'document' : kind,
    createBrowserHtmlDocument,
    {
      admitsMathml,
      limits: options?.limits,
      skipMaxBytes:
        !!raw &&
        transfer?.mimeType === 'text/html' &&
        raw !== source &&
        fitsHtmlByteLimit(raw),
      skipWhenPlainTextEquals:
        raw === source ? transfer?.snapshot.getData('text/plain') : undefined,
    }
  );
  if (!parsed.ok) return parsed;
  if (parsed.skippedPlainTextMatch) return null;
  const { root } = parsed;
  const htmlCodecs = facet(editor, formatFacet).get('html');
  if (
    root.querySelector(
      'figure img[src],figure video[src],video source[src],:scope > img[src]'
    ) &&
    htmlCodecs &&
    [...htmlCodecs.entries()].some(
      ([key, c]) => key !== 'html' && hasSerializeCodec(c)
    )
  ) {
    return undefined;
  }
  if (fullDocument) root.removeAttribute('style');
  if (transfer) {
    restoreAppleConvertedSpaces(root, source);
    prepareNotionClipboardHtml(root, transfer.snapshot);
  }
  const diagnostics: HtmlDiagnostic[] = parsed.diagnostics.map((d) =>
    (d.code === 'html-unsafe-content' && isRejectedRemoval(d, policy)) ||
    (d.code === 'html-unsupported-content' &&
      d.kind === 'element' &&
      policy === 'reject')
      ? { ...d, severity: 'error' }
      : d
  );
  const losses: HtmlMappingLoss[] = [];
  const onLoss = (loss: HtmlMappingLoss) => losses.push(loss);
  if (artifact.prepareDocument.length) {
    prepareHtmlDocument(artifact, getFormatContext, root, state, root, onLoss);
    sanitizeHtmlDom(
      root,
      (el, removal) =>
        diagnostics.push(
          unsafeContentDiagnostic(
            removal,
            { source: htmlTreeLocation(root, el) },
            policy
          )
        ),
      { admitsMathml }
    );
  }
  const { children, roots } = decodeCompiledHtml(
    editor,
    options?.collapseWhitespace === false ? root : collapseWhiteSpace(root),
    artifact,
    state,
    {
      getFormatContext,
      onLoss,
      operationKey: root,
      reportMappingErrors: !!transfer,
    }
  );
  diagnostics.push(...htmlMappingDiagnostics(losses, 'parse', policy));
  const result = finish(diagnostics);
  if (!result.ok) return result;
  const validate = (nodes: readonly Descendant[]) => {
    for (const node of nodes) {
      if (!isElementNode(node)) continue;
      for (const key of Object.keys(node)) {
        const d = state.property({
          key,
          placement: 'element',
          type: node.type,
        })?.value;
        if (d?.validate && !d.validate(node[key])) {
          throw new TypeError(`Invalid HTML property ${key}`);
        }
      }
      validate(node.children);
    }
  };
  validate(children);
  let content = children;
  if (
    kind === 'document' ||
    (transfer &&
      children.some((n) => isElementNode(n) && !state.schema.isInline(n)))
  ) {
    const blocks: Descendant[] = [];
    let inline: Descendant[] = [];
    const flush = () => {
      if (inline.length) {
        blocks.push({ children: inline, type: 'paragraph' });
        inline = [];
      }
    };
    for (const n of content) {
      if (isElementNode(n) && !state.schema.isInline(n)) {
        flush();
        blocks.push(n);
      } else {
        inline.push(n);
      }
    }
    flush();
    content = blocks;
  }
  return {
    ...result,
    slice: {
      content,
      openEnd: 0,
      openStart: 0,
      ...(Object.keys(roots).length ? { roots } : {}),
    },
  };
}

export function decodeHtmlDataTransfer(transfer: Transfer) {
  const result = parseMapped(
    transfer.editor,
    transfer.data,
    'slice',
    { lossPolicy: 'allow' },
    transfer
  );
  if (result === undefined) return undefined;
  if (!result?.ok) return null;
  for (const d of result.diagnostics) {
    transfer.report({
      impact: 'impact' in d ? d.impact : 'lossy',
      message: d.message,
    });
  }
  return result.slice;
}

export function serializeMapped(
  editor: Editor,
  document: DocumentValue,
  policy: 'allow' | 'reject',
  transfer = false
): HtmlSerializeResult | null {
  const { aliases, artifact, custom, getFormatContext, state } =
    mappings(editor);
  if (!custom) return null;
  const direct = new Set<string>();
  const htmlCodecs = facet(editor, formatFacet).get('html');
  for (const [key, codec] of htmlCodecs ?? []) {
    if (key === 'html' || !codec) continue;
    const type = aliases.get(key) ?? key;
    if (!artifact.serializerIndex.elementsByType.get(type)?.length) {
      direct.add(type);
    }
  }
  const needsCodec = (node: Descendant): boolean =>
    isElementNode(node) &&
    (direct.has(node.type) || node.children.some(needsCodec));
  if (
    direct.size &&
    (document.children.some(needsCodec) ||
      Object.values(document.roots ?? {}).some((nodes) =>
        nodes.some(needsCodec)
      ))
  ) {
    return null;
  }
  const losses: HtmlMappingLoss[] = [];
  const diagnostics: HtmlDiagnostic[] = [];
  const data = encodeCompiledHtml(
    editor,
    { content: document.children, openEnd: 0, openStart: 0 },
    artifact.serializerIndex,
    state,
    {
      document,
      getFormatContext,
      onLoss: (loss) => losses.push(loss),
      onUnsafe: (removal) =>
        diagnostics.push(
          unsafeContentDiagnostic(removal, { model: removal.model }, policy)
        ),
      operationKey: {},
      reportMappingErrors: transfer,
    }
  );
  diagnostics.push(...htmlMappingDiagnostics(losses, 'serialize', policy));
  const result = finish(diagnostics);
  return result.ok ? { ...result, data } : result;
}

export function writeMapped(editor: Editor, nodes: readonly Descendant[]) {
  try {
    const result = serializeMapped(editor, { children: nodes }, 'reject', true);
    if (!result) return undefined;
    return !result.ok ||
      result.diagnostics.some(
        (d) =>
          d.code === 'html-unsupported-content' ||
          d.code === 'html-unsafe-content'
      )
      ? null
      : result.data;
  } catch (error) {
    if (!(error instanceof ReportedHtmlEncodeError)) reportTransferError(error);
    return null;
  }
}

const adaptedTransfers = new WeakSet<object>();

function adaptHtmlNodes(
  editor: Editor,
  nodes: readonly Descendant[]
): readonly Descendant[] {
  const s = editor.state.schema.nodes;
  const heading = s.has('heading') && !s.has('h1');
  const tbl = s.has('table');
  const rename: Record<string, string> = {};
  if ((tbl || s.has('tableCell')) && !s.has('td')) {
    rename.td = 'tableCell';
    rename.th = 'tableCell';
  }
  if ((tbl || s.has('tableRow')) && !s.has('tr')) rename.tr = 'tableRow';
  if (s.has('image') && !s.has('img')) rename.img = 'image';
  if (!heading && !Object.keys(rename).length) return nodes;
  const map = (node: Descendant): Descendant => {
    if (!isElementNode(node)) return node;
    const mapped = { ...node, children: node.children.map(map) };
    if (heading && /^h[1-6]$/.test(node.type)) {
      return { ...mapped, level: Number(node.type[1]), type: 'heading' };
    }
    const next = rename[node.type];
    return next
      ? {
          ...mapped,
          ...(node.type === 'th' ? { header: true } : {}),
          type: next,
        }
      : mapped;
  };
  return nodes.map(map);
}

const COMPILER_OWNED_PLUGINS = words(
  'bookmark paragraphBorder paragraphShading textAlign lineHeight script kbd'
);

export function canMap(editor: Editor, source: string) {
  const entry = editorHtmlTransfers.get(editor);
  if (entry && !adaptedTransfers.has(entry)) {
    adaptedTransfers.add(entry);
    const rawParse = entry.parse;
    entry.parse = (html) => adaptHtmlNodes(editor, rawParse(html));
  }
  if (!getHtmlDocument()) return false;
  const { plugins, schema } = editor.state;
  const pluginsByKey = plugins.pluginKeys;
  const htmlCodecs = plugins.getFacet(formatFacet).get('html');
  if (
    pluginsByKey.has('columnGroup') ||
    pluginsByKey.has('details') ||
    pluginsByKey.has('list') ||
    (htmlCodecs &&
      [...htmlCodecs.entries()].some(
        ([key, codec]) => key !== 'html' && hasDirectCodec(codec)
      ))
  ) {
    return false;
  }
  if (
    /<(?:style|frameset|frame)\b/i.test(source) ||
    /^\s*<(?:tr|td|th)\b/i.test(source)
  ) {
    return true;
  }
  const hasMarkSchema = plugins
    .getFacet(schemaFacet)
    .some(
      (s) =>
        s.kind === 'mark' ||
        (s.kind === 'raw' &&
          s.schema !== null &&
          typeof s.schema === 'object' &&
          'mark' in s.schema)
    );
  if (
    (plugins.pluginOrder.some((key) => COMPILER_OWNED_PLUGINS.has(key)) ||
      hasMarkSchema) &&
    !mappings(editor).custom
  ) {
    return false;
  }
  if (
    !/<(?!html\b|head\b|body\b|title\b|frameset\b|frame\b|p\b|span\b|tr\b|td\b|th\b)[a-z]/i.test(
      source
    )
  ) {
    return true;
  }
  const { artifact, custom } = mappings(editor);
  if (custom) return true;
  const mapped = new Set(artifact.rules.map((r) => r.owner));
  return plugins.pluginOrder.every(
    (key) =>
      mapped.has(key) ||
      (key === 'mediaEmbed' && !/<(?:iframe|figure)\b/i.test(source)) ||
      !schema.nodes.has(key)
  );
}
