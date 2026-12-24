import remarkGfm from 'remark-gfm';
import remarkMath from 'remark-math';

import {
  definePlugin,
  type Descendant,
  type ElementNode,
  isElementNode,
  isTextNode,
  markSchema,
  nodeSchema,
} from '../../../core';
import type { EditorDocumentValue } from './coreCompat';
import {
  createMarkdownRuntimeFromHost,
  type MarkdownRuntime,
} from './markdownRuntime';
import {
  buildMarkdownHostFromPlugins,
  type CompiledMarkdownHost,
} from './vnextRuntimeAdapter';

const makeStandaloneBlock = (
  key: string,
  nodeType: string,
  extra?: Readonly<{
    content?: string;
    inline?: boolean;
    object?: boolean;
    void?: boolean;
  }>
) =>
  definePlugin({
    build: () => [
      nodeSchema(
        {
          ...(extra?.content ? { content: extra.content } : {}),
          ...(extra?.inline ? { inline: true } : {}),
          ...(extra?.object ? { object: true } : {}),
          ...(extra?.void ? { void: true } : {}),
          type: nodeType,
        },
        key
      ),
    ],
    key,
  });

const makeStandaloneMark = (key: string) =>
  definePlugin({
    build: () => [markSchema(key)],
    key,
  });

const STANDALONE_PLUGINS = [
  makeStandaloneBlock('paragraph', 'paragraph'),
  makeStandaloneBlock('heading', 'heading'),
  makeStandaloneBlock('blockquote', 'blockquote', { content: 'block+' }),
  makeStandaloneBlock('horizontalRule', 'horizontalRule', { void: true }),
  makeStandaloneBlock('codeBlock', 'codeBlock'),
  makeStandaloneBlock('link', 'link', { inline: true }),
  makeStandaloneBlock('list', 'list'),
  makeStandaloneBlock('table', 'table', { content: 'tableRow+' }),
  makeStandaloneBlock('tableRow', 'tableRow', { content: 'tableCell*' }),
  makeStandaloneBlock('tableCell', 'tableCell', { content: 'block+' }),
  makeStandaloneBlock('callout', 'callout', { content: 'block+' }),
  makeStandaloneBlock('columnGroup', 'columnGroup', { content: 'column+' }),
  makeStandaloneBlock('column', 'column', { content: 'block+' }),
  makeStandaloneBlock('details', 'details', { content: 'block+' }),
  makeStandaloneBlock('detailsSummary', 'summary'),
  makeStandaloneBlock('date', 'date', { inline: true, void: true }),
  makeStandaloneBlock('footnote', 'footnoteReference', {
    inline: true,
    void: true,
  }),
  makeStandaloneBlock('footnoteDefinition', 'footnoteDefinition', {
    content: 'block+',
  }),
  makeStandaloneBlock('mention', 'mention', { inline: true, void: true }),
  makeStandaloneBlock('reference', 'reference', { inline: true, void: true }),
  makeStandaloneBlock('image', 'image', { object: true }),
  makeStandaloneBlock('video', 'video', { object: true }),
  makeStandaloneBlock('audio', 'audio', { object: true }),
  makeStandaloneBlock('file', 'file', { object: true }),
  makeStandaloneBlock('mediaEmbed', 'mediaEmbed', { object: true }),
  makeStandaloneBlock('equation', 'equation', { void: true }),
  makeStandaloneBlock('inlineEquation', 'inlineEquation', {
    inline: true,
    void: true,
  }),
  makeStandaloneBlock('toc', 'toc', { void: true }),
  makeStandaloneMark('bold'),
  makeStandaloneMark('italic'),
  makeStandaloneMark('underline'),
  makeStandaloneMark('strikethrough'),
  makeStandaloneMark('code'),
  makeStandaloneMark('highlight'),
  makeStandaloneMark('kbd'),
  makeStandaloneMark('script'),
  makeStandaloneMark('color'),
  makeStandaloneMark('backgroundColor'),
  makeStandaloneMark('fontFamily'),
  makeStandaloneMark('fontSize'),
  makeStandaloneMark('indent'),
  makeStandaloneMark('textAlign'),
] as const;

let cachedStandaloneHost: CompiledMarkdownHost | null = null;
let cachedStandaloneRuntime: MarkdownRuntime | null = null;

export const getStandaloneMarkdownHost = (): CompiledMarkdownHost => {
  cachedStandaloneHost ??= buildMarkdownHostFromPlugins(STANDALONE_PLUGINS);
  return cachedStandaloneHost;
};

export const getStandaloneMarkdownRuntime = (): MarkdownRuntime => {
  cachedStandaloneRuntime ??= createMarkdownRuntimeFromHost(
    getStandaloneMarkdownHost(),
    {
      plainMarks: null,
      remarkPlugins: [remarkGfm as any, remarkMath as any],
      remarkStringifyOptions: null,
    }
  );
  return cachedStandaloneRuntime;
};

/**
 * Normalize legacy shorthand node shapes (such as `h1`..`h6`, `p`, `code-block`,
 * `img`, `hr`, `ul`/`ol`/`li`, `tr`/`td`/`th`) into canonical unified node types
 * before passing a standalone document into the remark serializer.
 */
const normalizeLegacyNodesForSerialize = (
  nodes: readonly Descendant[]
): Descendant[] => {
  const out: Descendant[] = [];

  for (const node of nodes) {
    if (isTextNode(node)) {
      out.push(node);
      continue;
    }
    if (!isElementNode(node)) continue;

    const rec = node as ElementNode & Record<string, unknown>;
    const headingMatch = /^h([1-6])$/.exec(rec.type);
    if (headingMatch) {
      out.push({
        ...rec,
        children: normalizeLegacyNodesForSerialize(rec.children),
        level: Number(headingMatch[1]),
        type: 'heading',
      });
      continue;
    }
    if (rec.type === 'p') {
      out.push({
        ...rec,
        children: normalizeLegacyNodesForSerialize(rec.children),
        type: 'paragraph',
      });
      continue;
    }
    if (rec.type === 'hr') {
      out.push({
        ...rec,
        children: [{ text: '' }],
        type: 'horizontalRule',
      });
      continue;
    }
    if (rec.type === 'code-block' || rec.type === 'code_block') {
      const lang =
        typeof rec.language === 'string'
          ? rec.language
          : typeof rec.lang === 'string'
            ? rec.lang
            : undefined;
      const { lang: _lang, ...rest } = rec;
      out.push({
        ...rest,
        ...(lang ? { language: lang } : {}),
        children: normalizeLegacyNodesForSerialize(rec.children),
        type: 'codeBlock',
      });
      continue;
    }
    if (rec.type === 'img') {
      out.push({
        ...rec,
        children: normalizeLegacyNodesForSerialize(rec.children),
        type: 'image',
      });
      continue;
    }
    if (rec.type === 'a') {
      out.push({
        ...rec,
        children: normalizeLegacyNodesForSerialize(rec.children),
        type: 'link',
      });
      continue;
    }
    if (
      rec.type === 'ul' ||
      rec.type === 'bulleted-list' ||
      rec.type === 'ol' ||
      rec.type === 'numbered-list'
    ) {
      const isOrdered = rec.type === 'ol' || rec.type === 'numbered-list';
      const flattenList = (
        listNode: ElementNode,
        ordered: boolean,
        indent: number
      ) => {
        for (const item of listNode.children) {
          if (!isElementNode(item)) continue;
          const isTask =
            typeof (item as Record<string, unknown>).checked === 'boolean';
          const listType = isTask ? 'task' : ordered ? 'numbered' : 'bulleted';
          const inlineKids: Descendant[] = [];
          const subLists: ElementNode[] = [];
          for (const kid of item.children) {
            if (
              isElementNode(kid) &&
              (kid.type === 'ul' ||
                kid.type === 'bulleted-list' ||
                kid.type === 'ol' ||
                kid.type === 'numbered-list')
            ) {
              subLists.push(kid);
            } else if (
              isElementNode(kid) &&
              (kid.type === 'p' ||
                kid.type === 'paragraph' ||
                kid.type === 'lic')
            ) {
              inlineKids.push(
                ...normalizeLegacyNodesForSerialize(kid.children)
              );
            } else {
              inlineKids.push(...normalizeLegacyNodesForSerialize([kid]));
            }
          }
          out.push({
            ...(isTask
              ? { checked: (item as Record<string, unknown>).checked }
              : {}),
            children: inlineKids.length > 0 ? inlineKids : [{ text: '' }],
            indent,
            listType,
            type: 'paragraph',
          });
          for (const sub of subLists) {
            flattenList(
              sub,
              sub.type === 'ol' || sub.type === 'numbered-list',
              indent + 1
            );
          }
        }
      };
      flattenList(rec, isOrdered, 1);
      continue;
    }
    if (rec.type === 'table') {
      const rows: ElementNode[] = [];
      const collectRows = (list: readonly Descendant[]) => {
        for (const child of list) {
          if (!isElementNode(child)) continue;
          if (
            child.type === 'thead' ||
            child.type === 'tbody' ||
            child.type === 'tfoot'
          ) {
            collectRows(child.children);
            continue;
          }
          if (child.type === 'tr' || child.type === 'tableRow') {
            const cells: ElementNode[] = [];
            for (const c of child.children) {
              if (!isElementNode(c)) continue;
              const isHeader =
                c.type === 'th' ||
                (c as Record<string, unknown>).header === true;
              const normalizedKids = normalizeLegacyNodesForSerialize(
                c.children
              );
              const hasBlock = normalizedKids.some(
                (k) => isElementNode(k) && k.type === 'paragraph'
              );
              cells.push({
                ...c,
                children: hasBlock
                  ? normalizedKids
                  : [
                      {
                        children:
                          normalizedKids.length > 0
                            ? normalizedKids
                            : [{ text: '' }],
                        type: 'paragraph',
                      },
                    ],
                ...(isHeader ? { header: true } : {}),
                type: 'tableCell',
              });
            }
            rows.push({ ...child, children: cells, type: 'tableRow' });
          }
        }
      };
      collectRows(rec.children);
      out.push({ ...rec, children: rows, type: 'table' });
      continue;
    }
    if (rec.type === 'inline_equation') {
      out.push({
        ...rec,
        children: [{ text: '' }],
        type: 'inlineEquation',
      });
      continue;
    }

    // Extract inline images inside a paragraph into canonical form if standalone
    out.push({
      ...rec,
      children: normalizeLegacyNodesForSerialize(rec.children),
    });
  }

  return out;
};

export const normalizeStandaloneDocumentForSerialize = (
  source: EditorDocumentValue | readonly Descendant[]
): EditorDocumentValue => {
  if (Array.isArray(source)) {
    return {
      children: normalizeLegacyNodesForSerialize(source),
    };
  }
  const doc = source as EditorDocumentValue;
  return {
    ...doc,
    children: normalizeLegacyNodesForSerialize(doc.children),
  };
};
