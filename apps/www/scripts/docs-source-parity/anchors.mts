import { createRequire } from 'node:module';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

import { apiItemAnchor, apiListAnchor } from '@/lib/docs-anchors';
import {
  type DocsCategory,
  getDocsCategoryGroups,
} from '@/lib/docs-nav-metadata';
import { sourcePathToDocsRoute } from '@/lib/docs-routes';
import { hrefWithLocale } from '@/lib/withLocale';

import {
  assert,
  CN_DOCS_PREFIX_REGEX,
  CONTENT_DIR,
  DOCS_HREF_REGEX,
  normalizeDocsHref,
  parseMatterCached,
  readCachedFile,
  withoutCodeFences,
} from './shared.mts';

let tocModule:
  | typeof import('fumadocs-core/content/toc').getTableOfContents
  | undefined;
async function getRemarkTableOfContents(content: string) {
  if (!tocModule) {
    const mod = await import('fumadocs-core/content/toc');
    tocModule = mod.getTableOfContents;
  }
  return tocModule(content);
}

type SluggerCtor = new () => { slug: (value: string) => string };
let sluggerCtor: SluggerCtor | undefined;
async function getSluggerCtor(): Promise<SluggerCtor> {
  if (!sluggerCtor) {
    const wwwRequire = createRequire(import.meta.url);
    const fumadocsRequire = createRequire(
      wwwRequire.resolve('fumadocs-core/package.json')
    );
    const sluggerPath = fumadocsRequire.resolve('github-slugger');
    const mod = await import(pathToFileURL(sluggerPath).href);
    sluggerCtor = mod.default as SluggerCtor;
  }
  return sluggerCtor;
}

const HEADING_ID_REGEX = /\s*\[#([^\]]+?)\]\s*$/u;
const ATX_HEADING_REGEX =
  /^ {0,3}(#{1,6})(?:[ \t]+(.*?))?[ \t]*(?:#+[ \t]*)?$/u;
const SETEXT_UNDERLINE_REGEX = /^ {0,3}(?:={2,}|-{2,})[ \t]*$/u;
const FENCE_LINE_REGEX = /^ {0,3}(`{3,}|~{3,})([^\n]*)$/u;
const HTML_ENTITY_START_REGEX = /^&(?:#\d+|#x[0-9a-f]+|[a-z][a-z0-9]+);/i;
const DOCS_ANCHOR_LINK_REGEX = /\]\(((?:\/cn)?\/docs[^\s#)]*)?#([^\s)]+)\)/g;
const API_TAG_REGEX = /<(\/?)(API[A-Za-z]*)((?:[^>"']|"[^"]*"|'[^']*')*)>/g;
const JSX_STRING_ATTRIBUTE_REGEX = /\b(\w+)=(?:"([^"]*)"|'([^']*)')/g;

const API_LIST_TYPES: Record<string, string> = {
  APIAttributes: 'attributes',
  APIListAPI: 'api',
  APIMethods: 'methods',
  APIOptions: 'options',
  APIParameters: 'parameters',
  APIProps: 'props',
  APIReturns: 'returns',
  APIState: 'state',
  APITransforms: 'transforms',
};

function getJsxStringAttributes(attributes: string) {
  return new Map(
    [...attributes.matchAll(JSX_STRING_ATTRIBUTE_REGEX)].map((match) => [
      match[1],
      match[2] ?? match[3],
    ])
  );
}

function findOutsideBackticks(
  raw: string,
  delim: string,
  start: number
): number {
  let i = start;
  while (i <= raw.length - delim.length) {
    if (raw[i] === '`') {
      let ticks = 1;
      while (raw[i + ticks] === '`') ticks += 1;
      const close = raw.indexOf('`'.repeat(ticks), i + ticks);
      if (close === -1) return -1;
      i = close + ticks;
      continue;
    }
    if (raw.startsWith(delim, i)) return i;
    i += 1;
  }
  return -1;
}

function flattenSimpleInlineMarkdown(raw: string): string | null {
  let out = '';
  let i = 0;
  while (i < raw.length) {
    const ch = raw[i];
    if (ch === '`') {
      let ticks = 1;
      while (raw[i + ticks] === '`') ticks += 1;
      const delim = '`'.repeat(ticks);
      const close = raw.indexOf(delim, i + ticks);
      if (close === -1) return null;
      let code = raw.slice(i + ticks, close);
      if (
        code.length >= 2 &&
        code.startsWith(' ') &&
        code.endsWith(' ') &&
        code.trim().length > 0
      ) {
        code = code.slice(1, -1);
      }
      out += code;
      i = close + ticks;
      continue;
    }
    if (ch === '<' || ch === '{' || ch === '\\') return null;
    if (ch === '&' && HTML_ENTITY_START_REGEX.test(raw.slice(i))) return null;
    if (ch === '!' && raw[i + 1] === '[') return null;
    if (ch === ']' && raw[i + 1] === '[') return null;
    if (ch === '[') {
      const closeBracket = findOutsideBackticks(raw, ']', i + 1);
      if (closeBracket !== -1 && raw[closeBracket + 1] === '(') {
        const closeParen = raw.indexOf(')', closeBracket + 2);
        if (closeParen === -1) return null;
        const inner = flattenSimpleInlineMarkdown(
          raw.slice(i + 1, closeBracket)
        );
        if (inner === null) return null;
        out += inner;
        i = closeParen + 1;
        continue;
      }
    }
    if (
      (ch === '*' && raw[i + 1] === '*') ||
      (ch === '_' && raw[i + 1] === '_') ||
      (ch === '~' && raw[i + 1] === '~')
    ) {
      const delim = ch + ch;
      const close = findOutsideBackticks(raw, delim, i + 2);
      if (close !== -1) {
        const inner = flattenSimpleInlineMarkdown(raw.slice(i + 2, close));
        if (inner === null) return null;
        out += inner;
        i = close + 2;
        continue;
      }
    }
    if (ch === '*' || ch === '_') {
      const close = findOutsideBackticks(raw, ch, i + 1);
      if (close !== -1) {
        // Underscores inside identifiers (foo_bar_baz) are literal in GFM.
        if (
          ch === '_' &&
          i > 0 &&
          /\w/u.test(raw[i - 1]) &&
          close + 1 < raw.length &&
          /\w/u.test(raw[close + 1])
        ) {
          out += ch;
          i += 1;
          continue;
        }
        const inner = flattenSimpleInlineMarkdown(raw.slice(i + 1, close));
        if (inner === null) return null;
        out += inner;
        i = close + 1;
        continue;
      }
    }
    out += ch;
    i += 1;
  }

  return out;
}

export async function extractHeadingAnchorsFast(
  content: string
): Promise<Set<string> | null> {
  const GithubSlugger = await getSluggerCtor();
  const slugger = new GithubSlugger();
  const anchors = new Set<string>();
  const lines = content.split(/\r?\n/u);
  let activeFence: { char: string; len: number } | null = null;
  let prevNonEmptyPlainText = false;
  let inHtmlBlock = false;

  for (const line of lines) {
    const fenceMatch = FENCE_LINE_REGEX.exec(line);
    if (activeFence) {
      if (
        fenceMatch &&
        fenceMatch[1].startsWith(activeFence.char) &&
        fenceMatch[1].length >= activeFence.len &&
        fenceMatch[2].trim() === ''
      ) {
        activeFence = null;
      }
      prevNonEmptyPlainText = false;
      continue;
    }

    const trimmed = line.trim();
    if (trimmed.length === 0) {
      inHtmlBlock = false;
      prevNonEmptyPlainText = false;
      continue;
    }

    if (inHtmlBlock) {
      prevNonEmptyPlainText = false;
      continue;
    }

    if (fenceMatch) {
      activeFence = {
        char: fenceMatch[1][0],
        len: fenceMatch[1].length,
      };
      prevNonEmptyPlainText = false;
      continue;
    }

    if (/^ {0,3}<(?:[A-Za-z/!?])/u.test(line)) {
      inHtmlBlock = true;
      prevNonEmptyPlainText = false;
      continue;
    }

    if (prevNonEmptyPlainText && SETEXT_UNDERLINE_REGEX.test(line)) {
      return null;
    }

    const headingMatch = ATX_HEADING_REGEX.exec(line);
    if (headingMatch) {
      const rawText = (headingMatch[2] ?? '').trim();
      const customIdMatch = HEADING_ID_REGEX.exec(rawText);
      if (customIdMatch?.[1]) {
        const customId = customIdMatch[1];
        anchors.add(customId);
        slugger.slug(customId);
      } else {
        const flattened = flattenSimpleInlineMarkdown(rawText);
        if (flattened === null) return null;
        anchors.add(slugger.slug(flattened));
      }
      prevNonEmptyPlainText = false;
      continue;
    }

    prevNonEmptyPlainText =
      !trimmed.startsWith('>') &&
      !trimmed.startsWith('<') &&
      !trimmed.startsWith('|') &&
      !/^[-*+]\s/u.test(trimmed) &&
      !/^\d+\.\s/u.test(trimmed) &&
      !SETEXT_UNDERLINE_REGEX.test(line);
  }

  return anchors;
}

async function getDocsAnchors(filePath: string, source: string) {
  const { content } = parseMatterCached(filePath, source);
  const fastAnchors = await extractHeadingAnchorsFast(content);
  let anchors: Set<string>;
  if (fastAnchors) {
    anchors = fastAnchors;
  } else {
    const toc = await getRemarkTableOfContents(content);
    anchors = new Set(toc.map((item) => item.url.slice(1)));
  }
  const apiNames: string[] = [];
  const listTypes: string[] = [];
  const markup = withoutCodeFences(content.split('\n')).join('\n');

  for (const [tag, closing, name, rawAttributes] of markup.matchAll(
    API_TAG_REGEX
  )) {
    const attributes = getJsxStringAttributes(rawAttributes);
    const selfClosing = tag.endsWith('/>');
    const listType =
      name === 'APIList'
        ? (attributes.get('listType') ?? 'parameters')
        : API_LIST_TYPES[name];
    const apiName = apiNames.at(-1);

    if (closing) {
      if (name === 'API') apiNames.pop();
      else if (listType) listTypes.pop();
    } else if (name === 'API') {
      if (!selfClosing) apiNames.push(attributes.get('name') ?? '');
    } else if (listType) {
      if (apiName) anchors.add(apiListAnchor(apiName, listType));
      if (!selfClosing) listTypes.push(listType);
    } else if (name === 'APIItem' && apiName) {
      anchors.add(
        apiItemAnchor(apiName, listTypes.at(-1), attributes.get('name') ?? '')
      );
    } else if (name === 'APISubListItem' && apiName) {
      anchors.add(
        apiItemAnchor(
          apiName,
          listTypes.at(-1),
          attributes.get('parent') ?? '',
          attributes.get('name') ?? ''
        )
      );
    }
  }

  for (const [, htmlId] of markup.matchAll(/\bid="([^"]+)"/g)) {
    anchors.add(htmlId);
  }

  return anchors;
}

export async function checkDocsAnchors(sourcePaths: string[]) {
  const sourcePathByRoute = new Map(
    sourcePaths.map((sourcePath) => [
      sourcePathToDocsRoute(sourcePath),
      sourcePath,
    ])
  );
  const sources = new Map(
    await Promise.all(
      sourcePaths.map(async (sourcePath) => {
        const absPath = path.join(CONTENT_DIR, sourcePath);
        return [sourcePath, await readCachedFile(absPath)] as const;
      })
    )
  );
  const anchorsBySourcePath = new Map(
    await Promise.all(
      [...sources].map(
        async ([sourcePath, source]) =>
          [
            sourcePath,
            await getDocsAnchors(path.join(CONTENT_DIR, sourcePath), source),
          ] as const
      )
    )
  );
  const appOnlyAnchorsByRoute = new Map<string, Set<string>>();
  for (const [route, category] of [
    ['/docs/api', 'api'],
    ['/docs/examples', 'example'],
    ['/docs/plugins', 'plugin'],
  ] as ReadonlyArray<[string, DocsCategory]>) {
    const anchors = new Set(
      getDocsCategoryGroups(category)
        .map((group) => group.title?.toLowerCase().replaceAll(' ', '-'))
        .filter((id): id is string => Boolean(id))
    );
    appOnlyAnchorsByRoute.set(route, anchors);
    appOnlyAnchorsByRoute.set(`/cn${route}`, anchors);
  }
  const resolveRouteWithEnglishFallback = (route: string) =>
    sourcePathByRoute.get(route) ??
    sourcePathByRoute.get(route.replace(CN_DOCS_PREFIX_REGEX, ''));
  const errors: string[] = [];

  for (const [sourcePath, source] of sources) {
    const lines = withoutCodeFences(source.split('\n'));

    for (const [index, line] of lines.entries()) {
      for (const [, href = '', encodedAnchor] of line.matchAll(
        DOCS_ANCHOR_LINK_REGEX
      )) {
        const link = `${href}#${encodedAnchor}`;
        const anchor = decodeURIComponent(encodedAnchor);
        const route = normalizeDocsHref(href);
        const appOnlyAnchors = href
          ? appOnlyAnchorsByRoute.get(route)
          : undefined;
        if (appOnlyAnchors) {
          if (!appOnlyAnchors.has(anchor)) {
            errors.push(
              `${sourcePath}:${index + 1}: ${link} has no #${anchor} on ${route}`
            );
          }
          continue;
        }
        const targetPath = href
          ? resolveRouteWithEnglishFallback(route)
          : sourcePath;

        if (!targetPath) {
          errors.push(
            `${sourcePath}:${index + 1}: ${link} opens no MDX docs page`
          );
          continue;
        }
        if (anchorsBySourcePath.get(targetPath)?.has(anchor)) continue;

        const cnTwin = sourcePathByRoute.get(hrefWithLocale(route, 'cn'));
        const hint =
          sourcePath.endsWith('.cn.mdx') &&
          DOCS_HREF_REGEX.test(href) &&
          cnTwin &&
          anchorsBySourcePath.get(cnTwin)?.has(anchor)
            ? `; link /cn${link} instead`
            : '';

        errors.push(
          `${sourcePath}:${index + 1}: ${link} has no #${anchor} on ${targetPath}${hint}`
        );
      }
    }
  }

  assert(
    errors.length === 0,
    `Docs links name anchors their target page does not render:\n${errors
      .map((error) => `- ${error}`)
      .join('\n')}`
  );
}
