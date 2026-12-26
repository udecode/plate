import {
  type ContentSlice,
  dataTransferFormatFacet,
  definePlugin,
  type Descendant,
  EditorHtmlApiPort,
  type ElementNode,
  isElementNode,
  isTextNode,
  type PluginDataTransferFormatDeclaration,
  provide,
} from '../../../core';
import { HtmlPlugin } from '../../../html';
import {
  DEFAULT_TEXT_PARSE_LIMITS,
  getHtmlByteLength,
} from '../../../html/htmlLimits.internal';
import { normalizeWordClipboardHtml } from '../../html/cleanWordHtml.internal';
import {
  type EquationMarkers,
  materializeEquations,
} from '../../internal/wordMath';
import { hasDocxDomParser, parseDocxHtml } from '../parser';
import {
  createEquationMarkers,
  isOfficeDocument,
  prepareWordHtml,
} from './wordPasteHtml.internal';

const OFFICE_HTML_MARKER_PATTERN = /\bmso|_msocom|\bprogid\b/i;

const fitsHtmlByteLimit = (source: string) =>
  getHtmlByteLength(source) <= DEFAULT_TEXT_PARSE_LIMITS.maxBytes;

const restoreBlobUrls = (
  nodes: readonly Descendant[],
  blobMap: ReadonlyMap<string, string>
): readonly Descendant[] => {
  if (blobMap.size === 0) return nodes;
  return nodes.map((node) => {
    if (!isElementNode(node)) return node;
    const restored =
      typeof node.url === 'string' ? blobMap.get(node.url) : undefined;
    const children = restoreBlobUrls(node.children, blobMap);
    if (!restored && children === node.children) return node;
    return {
      ...node,
      ...(restored ? { url: restored } : {}),
      children,
    };
  });
};

const hasSlicePayload = (nodes: readonly Descendant[]): boolean =>
  nodes.some((node) => {
    if (isTextNode(node)) return node.text.length > 0;
    if (node.type !== 'paragraph') return true;
    return hasSlicePayload(node.children);
  });

const EMPTY_SLICE: ContentSlice = Object.freeze({
  content: Object.freeze([]),
  openEnd: 0,
  openStart: 0,
});

const cleanWordSlice = (
  slice: ContentSlice,
  markers: EquationMarkers,
  equationKinds: Readonly<{
    allowsBlockReplacement: (node: ElementNode) => boolean;
    allowsChild: (parentType: string | undefined, childType: string) => boolean;
    block: boolean;
    blockType?: string;
    inline: boolean;
    inlineType?: string;
  }>
): ContentSlice => {
  const clean = (nodes: readonly Descendant[]) =>
    materializeEquations(nodes, markers, equationKinds);

  return {
    ...slice,
    content: clean(slice.content),
    ...(slice.roots
      ? {
          roots: Object.fromEntries(
            Object.entries(slice.roots).map(([root, children]) => [
              root,
              clean(children),
            ])
          ),
        }
      : {}),
  };
};

type ParsedHtmlSliceResult = Readonly<{
  diagnostics?: ReadonlyArray<
    Readonly<{ impact?: 'lossless' | 'lossy'; message?: string }>
  >;
  ok?: boolean;
  slice?: ContentSlice;
}>;

const wordPasteDataTransferFormats: readonly PluginDataTransferFormatDeclaration[] =
  [
    {
      accept: ({ data }) =>
        typeof data === 'string' &&
        fitsHtmlByteLimit(data) &&
        OFFICE_HTML_MARKER_PATTERN.test(data),
      decode: (context) => {
        const { data, editor, registry, report, snapshot } = context;
        if (!hasDocxDomParser()) return null;
        const document = parseDocxHtml(normalizeWordClipboardHtml(data));

        if (!isOfficeDocument(document)) return null;
        const markers = createEquationMarkers(data);
        const allowUploadBlobs = Boolean(
          editor?.state.plugins.pluginKeys.has('upload')
        );
        const prepared = prepareWordHtml(
          document,
          data,
          snapshot?.getData('text/rtf') ?? '',
          markers,
          allowUploadBlobs
        );

        const leftSomethingOut = prepared.leftOut.length > 0;
        if (prepared.exceededLimits) {
          if (!leftSomethingOut) return null;
          for (const message of prepared.leftOut) {
            report?.({ impact: 'lossy', message });
          }
          report?.({
            impact: 'lossy',
            message: 'Word content is too large or too deeply nested to paste.',
          });
          return EMPTY_SLICE;
        }

        const htmlPort = editor?.getPort(EditorHtmlApiPort);
        const parsed = htmlPort?.parseSlice(prepared.html, {
          limits: { maxBytes: Number.MAX_SAFE_INTEGER },
          lossPolicy: 'allow',
        }) as ParsedHtmlSliceResult | null | undefined;

        const rawSlice = parsed?.ok ? parsed.slice : null;
        const restoredContent = rawSlice
          ? restoreBlobUrls(rawSlice.content, prepared.blobMap)
          : null;
        const hasContent =
          restoredContent !== null && hasSlicePayload(restoredContent);
        const slice: ContentSlice | null =
          rawSlice && restoredContent
            ? {
                ...rawSlice,
                content: hasContent ? restoredContent : Object.freeze([]),
                ...(rawSlice.roots
                  ? {
                      roots: Object.fromEntries(
                        Object.entries(rawSlice.roots).map(
                          ([root, children]) => [
                            root,
                            restoreBlobUrls(children, prepared.blobMap),
                          ]
                        )
                      ),
                    }
                  : {}),
              }
            : null;

        if (!leftSomethingOut && !slice?.content.length) return null;
        for (const message of prepared.leftOut) {
          report?.({ impact: 'lossy', message });
        }
        if (parsed?.diagnostics) {
          for (const diagnostic of parsed.diagnostics) {
            if (typeof diagnostic.message === 'string') {
              report?.({
                impact: diagnostic.impact ?? 'lossy',
                message: diagnostic.message,
              });
            }
          }
        }
        if (!slice) {
          report?.({
            impact: 'lossy',
            message: 'Word content is too large or too deeply nested to paste.',
          });

          return EMPTY_SLICE;
        }

        const hasRegistry = typeof registry?.has === 'function';
        const blockType =
          hasRegistry && registry.has('equation')
            ? registry.type('equation')
            : editor?.state.plugins.pluginKeys.has('equation')
              ? 'equation'
              : undefined;
        const inlineType =
          hasRegistry && registry.has('inlineEquation')
            ? registry.type('inlineEquation')
            : editor?.state.plugins.pluginKeys.has('inlineEquation')
              ? 'inlineEquation'
              : undefined;
        const compiledSchema = editor?.state.schema;
        const rootAdmission = new Map<string, boolean>();
        const isPlainTextBlock = (type: string) =>
          type === 'codeBlock' ||
          Boolean(compiledSchema?.getElementSlicePolicy?.(type)?.plainText);
        const allowsChild = (
          parentType: string | undefined,
          childType: string
        ) => {
          if (!compiledSchema) return true;
          if (parentType !== undefined) {
            if (isPlainTextBlock(parentType)) return false;
            return compiledSchema.allowsElementType(parentType, childType);
          }
          const cached = rootAdmission.get(childType);

          if (cached !== undefined) return cached;
          const allowed =
            typeof compiledSchema.canInsert === 'function'
              ? compiledSchema.canInsert('root', childType)
              : compiledSchema.element(childType) !== undefined &&
                !compiledSchema.isInline(childType);
          rootAdmission.set(childType, allowed);

          return allowed;
        };

        return cleanWordSlice(slice, markers, {
          allowsBlockReplacement: (node) =>
            compiledSchema
              ? !compiledSchema.isVoid(node.type) &&
                !compiledSchema.isInline(node.type) &&
                !isPlainTextBlock(node.type)
              : true,
          allowsChild,
          block: blockType !== undefined,
          ...(blockType ? { blockType } : {}),
          inline: inlineType !== undefined,
          ...(inlineType ? { inlineType } : {}),
        });
      },
      mimeType: 'text/html',
      priority: 100,
      scope: 'document',
    },
  ];

/** Normalizes Word clipboard payloads before the installed HTML parser runs. */
export const WordPastePlugin = definePlugin({
  build: () =>
    wordPasteDataTransferFormats.map((format) =>
      provide(dataTransferFormatFacet, format)
    ),
  key: 'wordPaste',
  requires: [HtmlPlugin],
});
