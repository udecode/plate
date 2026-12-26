import { createHash } from 'node:crypto';
import {
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  writeFileSync,
} from 'node:fs';
import path from 'node:path';

import { getHighlighter } from '@shikijs/compat';
import {
  remarkHeading,
  remarkMdxFiles,
  remarkStructure,
} from 'fumadocs-core/mdx-plugins';
import { pageSchema } from 'fumadocs-core/source/schema';
import { defineConfig, defineDocs } from 'fumadocs-mdx/config';
import { createGenerator, remarkAutoTypeTable } from 'fumadocs-typescript';
import { rehype } from 'rehype';
import rehypeAutolinkHeadings from 'rehype-autolink-headings';
import rehypePrettyCode from 'rehype-pretty-code';
import rehypeSlug from 'rehype-slug';
import { codeImport } from 'remark-code-import';
import remarkGfm from 'remark-gfm';
import { visit } from 'unist-util-visit';
import { z } from 'zod';

import {
  getCodeCalloutTitleKind,
  getCodeTitleIconLabel,
} from './src/lib/code-title-icon';
import { rehypeComponent } from './src/lib/rehype-component';
import { rehypeNpmCommand } from './src/lib/rehype-npm-command';

import 'dotenv/config';

const typeTableGenerator = createGenerator();
const codeHtmlSerializer = rehype().data('settings', { fragment: true });

const MDX_PRETTY_CODE_CACHE_VERSION =
  'mdx-pretty-code-v2:rehype-pretty-code@0.6.0:shiki@1.10.1:github-light-aa:github-dark';

const LIGHT_CODE_COLOR_REPLACEMENTS: Record<string, string> = {
  '#22863a': '#116329',
  '#d73a49': '#cf222e',
  '#e36209': '#953800',
};

function normalizeLightSyntaxColor(style: string): string {
  return style.replace(/color:(#[0-9a-f]{6})/gi, (match, hex: string) => {
    const replacement = LIGHT_CODE_COLOR_REPLACEMENTS[hex.toLowerCase()];
    return replacement ? `color:${replacement}` : match;
  });
}
const PRETTY_CODE_PLACEHOLDER_TAG = '__plate_cached_pretty_code__';
let mdxPrettyCodeCacheDir: string | null | undefined;

function resolveMdxPrettyCodeCacheDir(): string | null {
  if (mdxPrettyCodeCacheDir !== undefined) return mdxPrettyCodeCacheDir;
  if (
    process.env.VERCEL ||
    process.env.VERCEL_ENV ||
    process.env.PLATE_WWW_SHIKI_DISK_CACHE === '0'
  ) {
    mdxPrettyCodeCacheDir = null;
    return null;
  }
  try {
    const cwd = process.cwd();
    const appDir = existsSync(path.join(cwd, 'source.config.ts'))
      ? cwd
      : existsSync(path.join(cwd, 'apps/www/source.config.ts'))
        ? path.join(cwd, 'apps/www')
        : cwd;
    const dir = path.join(
      appDir,
      'node_modules/.cache/plate-www/mdx-pretty-code-v1'
    );
    mkdirSync(dir, { recursive: true });
    mdxPrettyCodeCacheDir = dir;
    return dir;
  } catch {
    mdxPrettyCodeCacheDir = null;
    return null;
  }
}

type CachedPrettyCodeNode = {
  children?: unknown[];
  properties?: Record<string, unknown>;
  tagName?: string;
  type: string;
};

function readCachedPrettyCodeNode(
  cacheKey: string
): CachedPrettyCodeNode | null {
  const dir = resolveMdxPrettyCodeCacheDir();
  if (!dir) return null;
  const filePath = path.join(dir, `${cacheKey}.json`);
  if (!existsSync(filePath)) return null;
  try {
    const parsed: unknown = JSON.parse(readFileSync(filePath, 'utf-8'));
    if (
      parsed &&
      typeof parsed === 'object' &&
      !Array.isArray(parsed) &&
      typeof (parsed as { type?: unknown }).type === 'string'
    ) {
      return parsed as CachedPrettyCodeNode;
    }
    return null;
  } catch {
    return null;
  }
}

function writeCachedPrettyCodeNode(cacheKey: string, node: unknown) {
  const dir = resolveMdxPrettyCodeCacheDir();
  if (!dir) return;
  try {
    const filePath = path.join(dir, `${cacheKey}.json`);
    const tmpPath = `${filePath}.${process.pid}.${Math.random().toString(16).slice(2, 8)}.tmp`;
    writeFileSync(tmpPath, JSON.stringify(node), 'utf-8');
    renameSync(tmpPath, filePath);
  } catch {
    // Ignore read-only filesystem or cross-worker rename races.
  }
}

function computePrettyCodeBlockKey(preNode: any, codeEl: any): string {
  const className = Array.isArray(codeEl.properties?.className)
    ? codeEl.properties.className.join(' ')
    : String(codeEl.properties?.className ?? '');
  const meta = getCodeMeta(codeEl) ?? '';
  return createHash('sha256')
    .update(MDX_PRETTY_CODE_CACHE_VERSION)
    .update('\0')
    .update(className)
    .update('\0')
    .update(meta)
    .update('\0')
    .update(String(preNode.__rawString__ ?? ''))
    .update('\0')
    .update(
      JSON.stringify({
        collapsible: Boolean(preNode.__collapsible__),
        event: preNode.__event__ ?? null,
        prompt: Boolean(preNode.__prompt__),
        showLineNumbers: Boolean(preNode.__showLineNumbers__),
        src: preNode.__src__ ?? null,
        style: preNode.__style__ ?? null,
      })
    )
    .digest('hex');
}

const EVENT_META_REGEX = /event="([^"]*)"/;
const COMMAND_CODE_REGEX = /^(bun|npm|npx|pnpm|yarn)\s/;
const WHITESPACE_REGEX = /\s+/;
const PROMPT_COLLAPSE_LINES = 12;
const shouldCompileDocsDynamically = process.env.PLATE_WWW_DYNAMIC_DOCS === '1';
const shouldLoadDocsAsync = process.env.PLATE_WWW_ASYNC_DOCS === '1';
const shouldHighlightCode =
  process.env.PLATE_WWW_CODE_HIGHLIGHT === '1' ||
  (!shouldCompileDocsDynamically &&
    process.env.PLATE_WWW_DISABLE_CODE_HIGHLIGHT !== '1');

function addMetaToken(meta: string | undefined, token: string) {
  if (meta?.split(WHITESPACE_REGEX).includes(token)) {
    return meta;
  }

  return [meta, token].filter(Boolean).join(' ');
}

function getCodeMeta(codeEl: any) {
  return typeof codeEl.data?.meta === 'string'
    ? codeEl.data.meta
    : typeof codeEl.properties?.metastring === 'string'
      ? codeEl.properties.metastring
      : undefined;
}

function setCodeMeta(codeEl: any, meta: string | undefined) {
  codeEl.data ??= {};
  codeEl.properties ??= {};

  if (meta) {
    codeEl.data.meta = meta;
    codeEl.properties.metastring = meta;
  } else {
    codeEl.data.meta = undefined;
    codeEl.properties.metastring = undefined;
  }
}

const docPropertiesSchema = z.object({
  route: z.string().optional(),
  title: z.string().optional(),
});

const linksPropertiesSchema = z.object({
  api: z.string().optional(),
  doc: z.string().optional(),
});

export const docs = defineDocs({
  dir: '../../content/docs',
  docs: {
    ...(shouldCompileDocsDynamically
      ? { dynamic: true }
      : shouldLoadDocsAsync
        ? { async: true }
        : {
            postprocess: {
              includeProcessedMarkdown: true,
            },
          }),
    schema: pageSchema.extend({
      component: z.boolean().default(false),
      docs: z.array(docPropertiesSchema).optional(),
      featured: z.boolean().default(false),
      links: linksPropertiesSchema.optional(),
      published: z.boolean().default(true),
      toc: z.boolean().default(true),
    }),
  },
});

export default defineConfig({
  mdxOptions: {
    rehypeCodeOptions: false,
    rehypePlugins: (plugins) =>
      [
        rehypeSlug,
        rehypeComponent,
        () => (tree: any) => {
          visit(tree, (node: any) => {
            if (node?.type === 'element' && node?.tagName === 'pre') {
              const codeEl = node.children?.[0];

              if (codeEl?.tagName !== 'code') {
                return;
              }
              let codeMeta = getCodeMeta(codeEl);

              if (codeMeta) {
                const match = codeMeta.match(EVENT_META_REGEX);

                if (match) {
                  node.__event__ = match ? match[1] : null;
                  codeMeta = codeMeta.replace(EVENT_META_REGEX, '').trim();
                  setCodeMeta(codeEl, codeMeta);
                }
              }

              const rawString = codeEl.children?.[0].value ?? '';
              const metaTokens = codeMeta?.split(WHITESPACE_REGEX) ?? [];
              const isPrompt = metaTokens.includes('prompt');
              const showLineNumbers =
                metaTokens.includes('showLineNumbers') ||
                (!isPrompt &&
                  rawString.trimEnd().includes('\n') &&
                  !COMMAND_CODE_REGEX.test(rawString.trimStart()));

              if (showLineNumbers) {
                codeMeta = addMetaToken(codeMeta, 'showLineNumbers');
                setCodeMeta(codeEl, codeMeta);
              }

              node.__showLineNumbers__ = showLineNumbers;
              node.__rawString__ = rawString;
              node.__src__ = node.properties?.__src__;
              node.__style__ = node.properties?.__style__;
              node.__prompt__ = isPrompt;
              node.__collapsible__ =
                isPrompt &&
                rawString.split('\n').length > PROMPT_COLLAPSE_LINES;
              node.properties.__rawString__ = rawString;
              node.properties.__showLineNumbers__ = showLineNumbers;

              if (showLineNumbers) {
                codeEl.properties ??= {};
                codeEl.properties['data-line-numbers'] = '';
              }

              if (
                shouldHighlightCode &&
                node.children?.length === 1 &&
                codeEl.children?.length === 1 &&
                codeEl.children[0]?.type === 'text' &&
                resolveMdxPrettyCodeCacheDir()
              ) {
                const cacheKey = computePrettyCodeBlockKey(node, codeEl);
                const cached = readCachedPrettyCodeNode(cacheKey);
                if (cached) {
                  node.tagName = PRETTY_CODE_PLACEHOLDER_TAG;
                  node.properties = {};
                  node.children = [];
                  node.__cachedFragment__ = cached;
                } else {
                  node.__prettyCodeCacheKey__ = cacheKey;
                }
              }
            }
          });
        },
        ...(shouldHighlightCode
          ? [
              [
                rehypePrettyCode,
                {
                  getHighlighter,
                  theme: {
                    dark: 'github-dark',
                    light: 'github-light',
                  },
                  onVisitHighlightedLine(node: any) {
                    node.properties.className.push('line--highlighted');
                  },
                  onVisitHighlightedWord(node: any) {
                    node.properties.className = ['word--highlighted'];
                  },
                  onVisitLine(node: any) {
                    node.properties['data-line'] = '';

                    if (node.children.length === 0) {
                      node.children = [{ type: 'text', value: ' ' }];
                      return;
                    }

                    for (const child of node.children) {
                      if (typeof child?.properties?.style === 'string') {
                        child.properties.style = normalizeLightSyntaxColor(
                          child.properties.style
                        );
                      }
                    }
                  },
                },
              ],
              () => (tree: any) => {
                visit(tree, (node: any) => {
                  if (
                    node?.type === 'element' &&
                    node?.tagName === PRETTY_CODE_PLACEHOLDER_TAG &&
                    node.__cachedFragment__
                  ) {
                    const cached = node.__cachedFragment__;
                    delete node.__cachedFragment__;
                    node.tagName = cached.tagName;
                    node.properties = cached.properties;
                    node.children = cached.children;
                    return;
                  }

                  if (node?.type === 'element' && node?.tagName === 'div') {
                    if (
                      !('data-rehype-pretty-code-fragment' in node.properties)
                    ) {
                      return;
                    }

                    const hasMeta = node.children.some(
                      (child: any) => child.tagName === 'div'
                    );

                    const getHastText = (hastNode: any): string => {
                      if (hastNode?.type === 'text') {
                        return String(hastNode.value ?? '');
                      }

                      if (Array.isArray(hastNode?.children)) {
                        return hastNode.children.map(getHastText).join('');
                      }

                      return '';
                    };

                    for (const titleElement of node.children.filter(
                      (child: any) =>
                        child.tagName === 'div' &&
                        'data-rehype-pretty-code-title' in child.properties
                    )) {
                      const calloutKind = getCodeCalloutTitleKind(
                        getHastText(titleElement)
                      );

                      if (calloutKind) {
                        titleElement.properties['data-callout-title'] =
                          calloutKind;
                        continue;
                      }

                      const iconLabel = getCodeTitleIconLabel(
                        titleElement.properties?.['data-language']
                      );

                      if (iconLabel) {
                        titleElement.properties['data-file-icon-label'] =
                          iconLabel;
                      }
                    }

                    for (const preElement of node.children.filter(
                      (child: any) => child.tagName === 'pre'
                    )) {
                      preElement.properties.__withMeta__ = hasMeta;
                      preElement.properties.__rawString__ = node.__rawString__;
                      preElement.properties.__showLineNumbers__ =
                        node.__showLineNumbers__;

                      let codeElement: any;

                      for (const child of preElement.children ?? []) {
                        if (child.tagName === 'code') {
                          codeElement = child;
                          break;
                        }
                      }

                      if (codeElement) {
                        codeElement.properties ??= {};
                        if (node.__showLineNumbers__) {
                          codeElement.properties['data-line-numbers'] = '';
                        }
                        if (codeElement.children?.length) {
                          // Serialize highlighted token spans into one HTML string so MDX does not
                          // compile each token into a JSX span call and exhaust webpack's server heap.
                          codeElement.properties.__html__ =
                            codeHtmlSerializer.stringify({
                              children: codeElement.children,
                              type: 'root',
                            });
                          codeElement.children = [];
                        }
                      }
                      if (node.__src__) {
                        preElement.properties.__src__ = node.__src__;
                      }
                      if (node.__event__) {
                        preElement.properties.__event__ = node.__event__;
                      }
                      if (node.__style__) {
                        preElement.properties.__style__ = node.__style__;
                      }
                      if (node.__prompt__) {
                        preElement.properties['data-prompt'] = '';
                      }
                      if (node.__collapsible__) {
                        preElement.properties['data-collapsible'] = '';
                      }
                    }

                    if (typeof node.__prettyCodeCacheKey__ === 'string') {
                      writeCachedPrettyCodeNode(node.__prettyCodeCacheKey__, {
                        children: node.children,
                        properties: node.properties,
                        tagName: node.tagName,
                        type: node.type,
                      });
                    }
                  }
                });
              },
            ]
          : []),
        rehypeNpmCommand,
        [
          rehypeAutolinkHeadings,
          {
            properties: {
              ariaLabel: 'Link to section',
              className: ['subheading-anchor group/subheading'],
              'data-empty': 'true',
            },
          },
        ],
        ...plugins,
      ] as any,
    remarkNpmOptions: false,
    remarkPlugins: (plugins) =>
      [
        remarkGfm,
        [remarkHeading, { generateToc: false }],
        codeImport,
        remarkMdxFiles,
        [remarkAutoTypeTable, { generator: typeTableGenerator }],
        [remarkStructure, { exportAs: 'structuredData' }],
        ...plugins,
      ] as any,
  },
});
