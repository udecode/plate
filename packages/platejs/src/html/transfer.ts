import { parseHtmlToRoot } from '#html-backend-source';
import { getHtmlDocument } from '#html-platform-source';

import {
  ContentSlice,
  type Editor,
  type DocumentValue,
  type Descendant,
  isElementNode,
} from '../core';
import { restoreAppleConvertedSpaces } from '../core/html-dom.internal';
import { reportTransferError } from '../core/transfer-formats';
import { decodeCompiledHtml, prepareHtmlDocument } from './htmlDecode.internal';
import {
  fitsHtmlByteLimit,
  createBrowserHtmlDocument,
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

type DataTransferDiagnostic = {
  impact: 'lossy' | 'lossless';
  message: string;
};
type Snapshot = {
  files?: unknown;
  getData: (mime: string) => string;
  types: readonly string[];
};
type Transfer = {
  editor: Editor;
  data: string;
  mimeType: string;
  report: (diagnostic: DataTransferDiagnostic) => void;
  snapshot: Snapshot;
};
const compiled = new WeakMap<
  Editor,
  ReturnType<typeof compileMappings> & { kit: Editor['kit'] }
>();
function mappings(editor: Editor) {
  const cached = compiled.get(editor);
  if (cached?.kit === editor.kit) return cached;
  const next = { ...compileMappings(editor), kit: editor.kit };
  compiled.set(editor, next);
  return next;
}
export function checkPolicy(policy?: 'allow' | 'reject') {
  if (policy !== undefined && policy !== 'allow' && policy !== 'reject') {
    throw new TypeError('lossPolicy must be "allow" or "reject".');
  }
  return policy ?? 'reject';
}
function finish(diagnostics: HtmlDiagnostic[]) {
  const first = diagnostics.find(
    (item): item is HtmlErrorDiagnostic => item.severity === 'error'
  );
  if (first) {
    return {
      ok: false,
      diagnostics: [first, ...diagnostics.filter((d) => d !== first)],
    } as const;
  }
  return {
    ok: true,
    diagnostics: diagnostics.filter(
      (item): item is HtmlWarningDiagnostic => item.severity === 'warning'
    ),
  } as const;
}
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
      limits: options?.limits,
      admitsMathml,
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
  if (
    root.querySelector(
      'figure img[src],figure video[src],video source[src],:scope > img[src]'
    ) &&
    editor.kit.pluginsOrdered.some(
      (entry) =>
        entry.formatDeclaration?.html &&
        typeof entry.formatDeclaration.html === 'object' &&
        'serialize' in entry.formatDeclaration.html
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
      if (isElementNode(node)) {
        for (const key of Object.keys(node)) {
          const descriptor = state.property({
            key,
            type: node.type,
            placement: 'element',
          })?.value;
          if (descriptor?.validate && !descriptor.validate(node[key])) {
            throw new TypeError(`Invalid HTML property ${key}`);
          }
        }
        validate(node.children);
      }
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
        blocks.push({ type: 'paragraph', children: inline });
        inline = [];
      }
    };
    for (const n of content) {
      if (isElementNode(n) && !state.schema.isInline(n)) {
        flush();
        blocks.push(n);
      } else inline.push(n);
    }
    flush();
    content = blocks;
  }
  return {
    ...result,
    slice: ContentSlice.closed(
      content,
      Object.keys(roots).length ? { roots } : undefined
    ),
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
  // Undefined lets the media codec decode a figure. Null consumes a plain-text match or a refused transfer.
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
  const { artifact, getFormatContext, state, custom } = mappings(editor);
  if (!custom) return null;
  // A format factory can coexist with direct codecs that own nested roots.
  const direct = new Set<string>();
  for (const { handle, elementType, key } of editor.kit.pluginsOrdered) {
    const type = elementType ?? key;
    if (
      typeof handle.spec.formats === 'object' &&
      handle.spec.formats?.html &&
      !artifact.serializerIndex.elementsByType.get(type)?.length
    ) {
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
    ContentSlice.closed(document.children),
    artifact.serializerIndex,
    state,
    {
      document,
      getFormatContext,
      operationKey: {},
      reportMappingErrors: transfer,
      onLoss: (loss) => losses.push(loss),
      onUnsafe: (removal) =>
        diagnostics.push(
          unsafeContentDiagnostic(removal, { model: removal.model }, policy)
        ),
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
    if (
      !result.ok ||
      result.diagnostics.some(
        (d) =>
          d.code === 'html-unsupported-content' ||
          d.code === 'html-unsafe-content'
      )
    ) {
      return null;
    }
    return result.data;
  } catch (error) {
    if (!(error instanceof ReportedHtmlEncodeError)) reportTransferError(error);
    return null;
  }
}
export function canMap(editor: Editor, source: string) {
  if (!getHtmlDocument()) return false;
  const { pluginsByKey, pluginsOrdered } = editor.kit;
  if (
    pluginsByKey.has('columnGroup') ||
    pluginsByKey.has('details') ||
    pluginsByKey.has('list')
  ) {
    return false;
  }
  if (
    pluginsOrdered.some(
      ({ handle, key }) =>
        key !== 'html' &&
        typeof handle.spec.formats === 'object' &&
        handle.spec.formats?.html
    )
  ) {
    return false;
  }
  if (
    /<(?:style|frameset|frame)\b/i.test(source) ||
    /^\s*<(?:tr|td|th)\b/i.test(source)
  ) {
    return true;
  }
  if (
    pluginsOrdered.some(
      ({ key, schemaDeclaration }) =>
        [
          'bookmark',
          'paragraphBorder',
          'paragraphShading',
          'textAlign',
          'lineHeight',
          'script',
          'kbd',
        ].includes(key) ||
        (!!schemaDeclaration && 'mark' in schemaDeclaration)
    ) &&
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
  const { custom, artifact } = mappings(editor);
  if (custom) return true;
  const mapped = new Set(artifact.rules.map((rule) => rule.owner));
  return pluginsOrdered.every(
    (entry) =>
      mapped.has(entry.key) ||
      (entry.key === 'mediaEmbed' && !/<(?:iframe|figure)\b/i.test(source)) ||
      (!entry.elementType && !entry.schemaDeclaration)
  );
}
