import path from 'node:path';

import {
  findRawJsxTags,
  replaceComponentTags,
  replaceMdxPrimitives,
  replaceReferenceTags,
} from '@/lib/docs-markdown';
import { hasComponentDocsPage, sourcePathToDocsRoute } from '@/lib/docs-routes';

import { registryTagAsText } from '../../../../tooling/scripts/build-package-docs.mjs';
import {
  appOnlyDocsRoutes,
  assert,
  collectMetaPageHrefs,
  CONTENT_DIR,
  type DocsMeta,
  getContentMdxFiles,
  normalizeDocsHref,
  parseMatterCached,
  PRO_META_FILE,
  readCachedFile,
  registry,
  REPO_ROOT,
} from './shared.mts';

const NON_VERB_DESC_REGEX =
  /^(A |An |The |This |Documentation |API reference |Overview |Guide |How |Why |Common |Headless |Real-time |Learn how to |Core |Element |Text |Path |Point helpers |Range |Tuple |Union |Location |Node |Active |Debug |Transaction |Source |Root-aware |Pure )/i;
const LEGACY_SHADCN_ADD_REGEX =
  /npx\s+shadcn(?:@latest)?\s+add\b[^\n]*https:\/\/platejs\.org\/r\//;
const RETIRED_PLATE_PLUS_REGEX = /^##\s+(?:Plate\s+)?Plus\b/m;
const DRIFTED_PLUGIN_H2_REGEX =
  /^##\s+(Kit Usage|Manual Usage|Add the kit|Fast path|Manual setup|API reference|API)$/gm;
const CURLY_QUOTE_REGEX = /[“”‘’]/;
const AI_SLOP_REGEX =
  /\b(seamless|seamlessly|leverage|leveraging|comprehensive|out-of-the-box|out of the box|delve|streamline|effortless|effortlessly|tailored|in order to)\b/i;
const INTERNAL_DOCS_LINK_REGEX = /\]\((\/docs(?:\/[^)#\s]+)?)\)/g;
const RELATIVE_DOCS_LINK_REGEX = /\]\((\.\.?\/[^)#\s]+)(?:#[^)]*)?\)/g;
const API_REPEATED_TITLE_REGEX = /^Plate\s|API$/i;
const ALLOWED_API_TITLES = new Set(['Editor API']);
const META_LINK_ENTRY_REGEX = /^\[([^\]]+)\]\(([^)]+)\)$/;
const ALLOWED_SIDEBAR_TITLE_DIFFS = new Map<string, string>([
  ['/docs', 'Introduction'],
  ['/docs/agents', 'Overview'],
  ['/docs/api/anchor', 'Location Ref'],
  ['/docs/api/core/plate-editor', 'Editor'],
  ['/docs/editor', 'Editor'],
  ['/docs/plugin', 'Plugin'],
  ['/docs/pro/installation', 'Installation'],
  ['/docs/pro/templates', 'Templates'],
  ['/docs/unit-testing', 'Unit Testing'],
]);

function collectMetaPageLabels(pages: string[] = []): Map<string, string> {
  const labels = new Map<string, string>();
  for (const entry of pages) {
    const match = META_LINK_ENTRY_REGEX.exec(entry);
    if (!match) continue;
    labels.set(normalizeDocsHref(match[2]), match[1]);
  }
  return labels;
}

export async function checkPlateDocsHouseStyle(
  meta: DocsMeta,
  sourceRoutes: Set<string>
) {
  const proMeta = JSON.parse(await readCachedFile(PRO_META_FILE)) as {
    pages?: string[];
  };
  const proPages = proMeta.pages ?? [];
  const metaPageHrefs = collectMetaPageHrefs(meta.pages);
  const proMetaPageHrefs = collectMetaPageHrefs(proPages);
  const allMetaLabels = new Map<string, string>([
    ...collectMetaPageLabels(meta.pages),
    ...collectMetaPageLabels(proPages),
  ]);
  const registryFallbackUrls = new Set(
    registry.items
      .filter(hasComponentDocsPage)
      .map((item) => `/docs/components/${item.name}`)
  );
  const registryLinkedDocs = new Set<string>();
  for (const item of registry.items) {
    for (const doc of item.meta?.docs ?? []) {
      if (typeof doc.route === 'string' && doc.route.startsWith('/docs/')) {
        registryLinkedDocs.add(normalizeDocsHref(doc.route));
      }
    }
  }
  const validRoutes = new Set([
    ...appOnlyDocsRoutes,
    ...registryFallbackUrls,
    ...sourceRoutes,
  ]);
  const publishedRegistryNames = new Set(
    registry.items
      .filter((item) => item.meta?.registry !== false)
      .map((item) => item.name)
  );
  const registryFiles = new Map(
    registry.items.map((item) => [
      item.name,
      (item.files ?? []).map((entry) =>
        typeof entry === 'string' ? entry : entry.path
      ),
    ])
  );
  const getRegistryContext = () => ({ publishedRegistryNames, registryFiles });
  const findings: string[] = [];
  const incomingLinks = new Set<string>(registryLinkedDocs);
  const exampleRoutes: Array<{ rel: string; route: string }> = [];
  let previewsWithCaption = 0;
  let fenceCommentFiles = 0;

  for (const file of await getContentMdxFiles()) {
    if (file.endsWith('.cn.mdx')) continue;

    const rel = path.relative(CONTENT_DIR, file);
    const route = sourcePathToDocsRoute(rel);
    const isCommercial = rel.startsWith('pro/') || rel.startsWith('business/');
    const isPlugin = rel.includes('(plugins)/');
    const isApi = rel.startsWith('api/');
    const isExample = rel.startsWith('examples/');
    const isArchive =
      rel.includes('migration') ||
      rel.startsWith('releases/') ||
      rel.includes('why-this-fork');

    if (isExample) {
      exampleRoutes.push({ rel, route });
    } else if (isCommercial && !isArchive && !proMetaPageHrefs.has(route)) {
      findings.push(
        `${rel}: orphan EN Pro/Business page "${route}" missing from content/docs/pro/meta.json pages`
      );
    } else if (!isCommercial && !isArchive && !metaPageHrefs.has(route)) {
      findings.push(
        `${rel}: orphan EN page "${route}" missing from content/docs/meta.json pages`
      );
    }

    const raw = await readCachedFile(file);
    const parsed = parseMatterCached(file, raw);
    const body = parsed.content;
    const bodyNoFences = body.replace(/```[\s\S]*?```/g, '');
    const title =
      typeof parsed.data.title === 'string' ? parsed.data.title.trim() : '';

    const sidebarLabel = allMetaLabels.get(route);
    if (
      sidebarLabel &&
      title &&
      sidebarLabel.toLowerCase() !== title.toLowerCase() &&
      ALLOWED_SIDEBAR_TITLE_DIFFS.get(route) !== sidebarLabel
    ) {
      findings.push(
        `${rel}: frontmatter title "${title}" drifts from sidebar label "${sidebarLabel}"`
      );
    }

    if (!isArchive) {
      const desc =
        typeof parsed.data.description === 'string'
          ? parsed.data.description.trim()
          : '';
      if (!desc) {
        findings.push(`${rel}: missing frontmatter description`);
      } else if (NON_VERB_DESC_REGEX.test(desc)) {
        findings.push(`${rel}: non-verb frontmatter description "${desc}"`);
      }
    }

    if (
      isApi &&
      title &&
      API_REPEATED_TITLE_REGEX.test(title) &&
      !ALLOWED_API_TITLES.has(title)
    ) {
      findings.push(`${rel}: API title "${title}" repeats Plate or API suffix`);
    }

    if (LEGACY_SHADCN_ADD_REGEX.test(body)) {
      findings.push(
        `${rel}: uses legacy https://platejs.org/r/... install URL instead of @plate/<name>`
      );
    }

    if (RETIRED_PLATE_PLUS_REGEX.test(bodyNoFences)) {
      findings.push(`${rel}: uses retired Plus heading instead of Pro`);
    }

    if (isPlugin) {
      for (const match of bodyNoFences.matchAll(DRIFTED_PLUGIN_H2_REGEX)) {
        findings.push(
          `${rel}: drifted plugin H2 "${match[0]}" (use "## Kit usage", "## Manual usage", or "## API Reference")`
        );
      }
    }

    if (!isArchive) {
      if (CURLY_QUOTE_REGEX.test(bodyNoFences)) {
        findings.push(`${rel}: contains curly quotes in prose`);
      }
      const slopMatch = AI_SLOP_REGEX.exec(bodyNoFences);
      if (slopMatch) {
        findings.push(`${rel}: contains AI-slop filler "${slopMatch[0]}"`);
      }
    }

    for (const match of bodyNoFences.matchAll(INTERNAL_DOCS_LINK_REGEX)) {
      const target = normalizeDocsHref(match[1].replace(/\.md$/, ''));
      incomingLinks.add(target);
      if (
        target === '/docs' ||
        target.startsWith('/docs/releases/') ||
        target.startsWith('/docs/migration/') ||
        validRoutes.has(target)
      ) {
        continue;
      }
      findings.push(`${rel}: broken internal docs link "${match[1]}"`);
    }

    for (const match of bodyNoFences.matchAll(RELATIVE_DOCS_LINK_REGEX)) {
      const rawRelative = match[1];
      const baseDir = rel.endsWith('/index.mdx')
        ? route
        : path.posix.dirname(route);
      const target = normalizeDocsHref(
        path.posix.resolve(baseDir, rawRelative.replace(/\.md$/, ''))
      );
      incomingLinks.add(target);
      if (validRoutes.has(target)) {
        continue;
      }
      findings.push(
        `${rel}: broken relative docs link "${rawRelative}" (resolves to "${target}")`
      );
    }

    for (const match of bodyNoFences.matchAll(
      /<ComponentPreview\b([^>]*)\/>/g
    )) {
      if (/\bcaption=/.test(match[1])) {
        previewsWithCaption += 1;
      } else {
        const previewName =
          match[1].match(/\bname="([^"]+)"/)?.[1] ?? 'unknown';
        findings.push(
          `${rel}: <ComponentPreview name="${previewName}" /> is missing a plain-text caption`
        );
      }
    }

    if (
      /<API(Parameters|Options|Returns|Props|Methods|Transforms|State|Attributes|List|Item)\b/.test(
        bodyNoFences
      )
    ) {
      findings.push(
        `${rel}: uses legacy <API*> JSX tags instead of Markdown tables or <ApiReference>`
      );
    }

    const renderedMarkdown = replaceMdxPrimitives(
      replaceReferenceTags(
        replaceComponentTags(body, (tag) => {
          try {
            return registryTagAsText(getRegistryContext, rel, tag, REPO_ROOT);
          } catch (error) {
            findings.push(
              error instanceof Error ? error.message : String(error)
            );
            return '';
          }
        }),
        () => ''
      ),
      {
        toolbarButtonsCatalog: () => 'Catalog',
      }
    );
    const leakedJsxTags = findRawJsxTags(renderedMarkdown);
    if (leakedJsxTags.length > 0) {
      findings.push(
        `${rel}: raw JSX tag(s) leak into Markdown export: ${leakedJsxTags.map((tag) => `<${tag}>`).join(', ')}`
      );
    }

    if (/```(?:tsx?|jsx?)\b[^\n]*\n[\s\S]*?^\s*\/\//m.test(body)) {
      fenceCommentFiles += 1;
    }
  }

  for (const { rel, route } of exampleRoutes) {
    if (!incomingLinks.has(route) && !metaPageHrefs.has(route)) {
      findings.push(
        `${rel}: unlisted example page "${route}" has zero incoming links from docs or registry metadata`
      );
    }
  }

  assert(
    findings.length === 0,
    `$plate-docs house-style audit found ${findings.length} violation(s):\n${findings
      .map((line) => `- ${line}`)
      .join('\n')}`
  );

  if (process.argv.includes('--audit')) {
    console.info(
      `[plate-docs audit] 0 hard blockers (${previewsWithCaption} captioned previews, 0 legacy <API*> EN files, 0 raw JSX leaks, 0 orphan EN Plate/Plite pages; advisory: ${fenceCommentFiles} files with // lines in ts/tsx fences)`
    );
  }
}
