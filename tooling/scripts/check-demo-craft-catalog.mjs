import { existsSync, readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const REPO_ROOT = fileURLToPath(new URL('../..', import.meta.url));
export const EXAMPLES_DIR = 'apps/www/src/registry/examples';
export const BLOCKS_CATALOG_FILE =
  'apps/www/src/app/(app)/blocks/blocks-catalog.ts';
const BLOCKS_CATALOG_FILES = [
  BLOCKS_CATALOG_FILE,
  'apps/www/src/app/(app)/blocks/blocks-catalog-data.ts',
  'apps/www/src/app/(app)/blocks/blocks-catalog-demos.ts',
];
export const REGISTRY_EXAMPLES_FILE =
  'apps/www/src/registry/registry-examples.ts';

const ACCOUNT_CATALOG_FILES = [
  'apps/www/src/app/(app)/account/account-catalog-pro.ts',
  'apps/www/src/app/(app)/account/account-catalog-pro-core.ts',
  'apps/www/src/app/(app)/account/account-catalog-pro-platform.ts',
];
const CONTENT_DOCS_DIR = 'content/docs';
const PREVIEWS_MANIFEST_FILE = 'apps/www/src/previews/manifest.ts';
const REGISTRY_BLOCKS_FILE = 'apps/www/src/registry/registry-blocks.ts';

const extractBracketedSection = (source, anchorRe, openChar, closeChar) => {
  const match = anchorRe.exec(source);
  if (!match) return null;

  const start = source.indexOf(openChar, match.index + match[0].length);
  if (start === -1) return null;

  let depth = 0;
  let inString = null;
  let inLineComment = false;
  let inBlockComment = false;
  let escaped = false;

  for (let index = start; index < source.length; index += 1) {
    const ch = source[index];
    const next = source[index + 1];

    if (inLineComment) {
      if (ch === '\n') inLineComment = false;
      continue;
    }
    if (inBlockComment) {
      if (ch === '*' && next === '/') {
        inBlockComment = false;
        index += 1;
      }
      continue;
    }
    if (inString) {
      if (escaped) {
        escaped = false;
      } else if (ch === '\\') {
        escaped = true;
      } else if (ch === inString) {
        inString = null;
      }
      continue;
    }
    if (ch === '/' && next === '/') {
      inLineComment = true;
      index += 1;
      continue;
    }
    if (ch === '/' && next === '*') {
      inBlockComment = true;
      index += 1;
      continue;
    }
    if (ch === "'" || ch === '"' || ch === '`') {
      inString = ch;
      continue;
    }
    if (ch === openChar) {
      depth += 1;
    } else if (ch === closeChar) {
      depth -= 1;
      if (depth === 0) {
        return {
          end: index + 1,
          start,
          text: source.slice(start, index + 1),
        };
      }
    }
  }

  return null;
};

const extractTopLevelObjectChunks = (source, baseOffset = 0) => {
  const chunks = [];
  let depth = 0;
  let start = -1;
  let inString = null;
  let inLineComment = false;
  let inBlockComment = false;
  let escaped = false;

  for (let index = 0; index < source.length; index += 1) {
    const ch = source[index];
    const next = source[index + 1];

    if (inLineComment) {
      if (ch === '\n') inLineComment = false;
      continue;
    }
    if (inBlockComment) {
      if (ch === '*' && next === '/') {
        inBlockComment = false;
        index += 1;
      }
      continue;
    }
    if (inString) {
      if (escaped) {
        escaped = false;
      } else if (ch === '\\') {
        escaped = true;
      } else if (ch === inString) {
        inString = null;
      }
      continue;
    }
    if (ch === '/' && next === '/') {
      inLineComment = true;
      index += 1;
      continue;
    }
    if (ch === '/' && next === '*') {
      inBlockComment = true;
      index += 1;
      continue;
    }
    if (ch === "'" || ch === '"' || ch === '`') {
      inString = ch;
      continue;
    }
    if (ch === '{') {
      if (depth === 0) start = index;
      depth += 1;
    } else if (ch === '}') {
      depth -= 1;
      if (depth === 0 && start !== -1) {
        chunks.push({
          offset: baseOffset + start,
          text: source.slice(start, index + 1),
        });
        start = -1;
      }
    }
  }

  return chunks;
};

const lineNumberAtOffset = (source, offset) =>
  source.slice(0, Math.max(0, offset)).split(/\r?\n/u).length;

const parseBlocksCatalogEntries = (source) => {
  const entries = [];

  const sliceCopySection = extractBracketedSection(
    source,
    /\bSLICE_BLOCK_COPY\b[\s\S]*?=(?=\s*\{)/u,
    '{',
    '}'
  );
  if (sliceCopySection) {
    const inner = sliceCopySection.text.slice(1, -1);
    const innerOffset = sliceCopySection.start + 1;
    for (const chunk of extractTopLevelObjectChunks(inner, innerOffset)) {
      const beforeChunk = source.slice(
        Math.max(sliceCopySection.start, chunk.offset - 120),
        chunk.offset
      );
      const keyMatch = beforeChunk.match(/'([a-z0-9-]+)':\s*$/u);
      if (!keyMatch) continue;
      const sliceMatch = chunk.text.match(/\bsliceName:\s*'([a-z0-9-]+)'/u);
      entries.push({
        fromSliceCopy: true,
        isConceptDemo: false,
        line: lineNumberAtOffset(source, chunk.offset),
        sliceName: sliceMatch?.[1] ?? null,
        slug: keyMatch[1],
      });
    }
  }

  const outsideSliceCopy = sliceCopySection
    ? `${source.slice(0, sliceCopySection.start)}${' '.repeat(sliceCopySection.end - sliceCopySection.start)}${source.slice(sliceCopySection.end)}`
    : source;

  for (const chunk of extractTopLevelObjectChunks(outsideSliceCopy, 0)) {
    const slugMatch = chunk.text.match(/\bslug:\s*'([a-z0-9-]+)'/u);
    if (!slugMatch) continue;
    const sliceMatch = chunk.text.match(/\bsliceName:\s*'([a-z0-9-]+)'/u);
    const isConceptDemo = /\bcategory:\s*'demos'(?=[,\s}])/u.test(chunk.text);
    entries.push({
      fromSliceCopy: false,
      isConceptDemo,
      line: lineNumberAtOffset(source, chunk.offset),
      sliceName: sliceMatch?.[1] ?? null,
      slug: slugMatch[1],
    });
  }

  return entries;
};

const parseRegistryArrayNames = (
  source,
  exportPattern,
  { skipUnpublished = false } = {}
) => {
  const names = new Set();
  const section = extractBracketedSection(source, exportPattern, '[', ']');
  if (!section) return names;
  for (const chunk of extractTopLevelObjectChunks(
    section.text.slice(1, -1),
    section.start + 1
  )) {
    if (skipUnpublished && /\bregistry:\s*false\b/u.test(chunk.text)) continue;
    const nameMatch = chunk.text.match(/\bname:\s*'([a-z0-9-]+)'/u);
    if (nameMatch) names.add(nameMatch[1]);
  }
  return names;
};

const parseRegisteredNamesByExampleStem = (source) => {
  const byStem = new Map();
  for (const chunk of extractTopLevelObjectChunks(source, 0)) {
    const nameMatch = chunk.text.match(/\bname:\s*'([a-z0-9-]+)'/u);
    if (!nameMatch) continue;
    for (const fileMatch of chunk.text.matchAll(
      /path:\s*'examples\/([a-z0-9-]+-demo)\.tsx'/gu
    )) {
      const names = byStem.get(fileMatch[1]) ?? new Set();
      names.add(nameMatch[1]);
      byStem.set(fileMatch[1], names);
    }
  }
  return byStem;
};

const parseAppPreviewManifestNames = (source) => {
  const names = new Set();
  const section = extractBracketedSection(
    source,
    /export\s+const\s+APP_PREVIEW_MANIFEST\b[\s\S]*?=(?=\s*\{)/u,
    '{',
    '}'
  );
  const target = section ? section.text : source;
  for (const match of target.matchAll(/^\s*'([a-z0-9-]+)':\s*\{/gmu)) {
    names.add(match[1]);
  }
  for (const match of target.matchAll(/\bname:\s*'([a-z0-9-]+)'/gu)) {
    names.add(match[1]);
  }
  return names;
};

const readProSliceDemoSlugs = (root) => {
  const slicesBySlug = new Map();

  for (const file of ACCOUNT_CATALOG_FILES) {
    const section = extractBracketedSection(
      readOptional(root, file),
      /export\s+const\s+PRO_SLICES(?:_[A-Z]+)?\b[^=]*=(?=\s*\[)/u,
      '[',
      ']'
    );
    if (!section) continue;

    for (const chunk of extractTopLevelObjectChunks(
      section.text.slice(1, -1),
      section.start + 1
    )) {
      const nameMatch = chunk.text.match(/\bname:\s*'([a-z0-9-]+)'/u);
      const hrefMatch = chunk.text.match(
        /\bdemoHref:\s*'\/blocks\/([a-z0-9-]+)'/u
      );
      if (!nameMatch || !hrefMatch) continue;
      const names = slicesBySlug.get(hrefMatch[1]) ?? [];
      names.push(nameMatch[1]);
      slicesBySlug.set(hrefMatch[1], names);
    }
  }

  return slicesBySlug;
};

const collectEnDocFiles = (dir) => {
  const files = [];
  if (!existsSync(dir)) return files;
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      files.push(...collectEnDocFiles(full));
    } else if (entry.name.endsWith('.mdx') && !entry.name.endsWith('.cn.mdx')) {
      files.push(full);
    }
  }
  return files;
};

const readOptional = (root, rel) => {
  const full = path.join(root, rel);
  return existsSync(full) ? readFileSync(full, 'utf-8') : '';
};

export const readBlocksCatalogSources = (root = REPO_ROOT) =>
  BLOCKS_CATALOG_FILES.map((file) => ({
    file,
    source: readOptional(root, file),
  })).filter(({ source }) => source);

const readBlocksCatalogEntries = (root) =>
  readBlocksCatalogSources(root).flatMap(({ file, source }) =>
    parseBlocksCatalogEntries(source).map((entry) => ({ ...entry, file }))
  );

export const scanBlockInstallability = (root = REPO_ROOT) => {
  const findings = [];

  const registrySource = readOptional(root, REGISTRY_EXAMPLES_FILE);
  const publishedNames = new Set([
    ...parseRegistryArrayNames(
      registrySource,
      /export\s+const\s+examples\b[^=]*=(?=\s*\[)/u,
      { skipUnpublished: true }
    ),
    ...parseRegistryArrayNames(
      readOptional(root, REGISTRY_BLOCKS_FILE),
      /export\s+const\s+registryBlocks\b[^=]*=(?=\s*\[)/u
    ),
  ]);
  const unpublishedExampleNames = parseRegistryArrayNames(
    registrySource,
    /export\s+const\s+demoExamples\b[^=]*=(?=\s*\(?\s*\[)/u
  );
  const manifestSource = readOptional(root, PREVIEWS_MANIFEST_FILE);
  const manifestNames = manifestSource
    ? parseAppPreviewManifestNames(manifestSource)
    : new Set();

  const seen = new Set();
  for (const { file, isConceptDemo, line, slug } of readBlocksCatalogEntries(
    root
  )) {
    if (seen.has(slug)) continue;
    seen.add(slug);
    const invalid = isConceptDemo
      ? !manifestNames.has(slug) && !unpublishedExampleNames.has(slug)
      : manifestNames.has(slug) || !publishedNames.has(slug);
    if (invalid) {
      findings.push({
        file,
        identity: `block-not-installable:${slug}`,
        line,
        rule: 'demo-blocks-not-installable',
      });
    }
  }

  return findings;
};

export const scanSliceDuplicates = (root = REPO_ROOT) => {
  const findings = [];

  for (const { file, source } of readBlocksCatalogSources(root)) {
    const lines = source.split(/\r?\n/u);
    for (let index = 0; index < lines.length; index += 1) {
      const trimmed = lines[index].trim();
      if (trimmed.startsWith('//') || trimmed.startsWith('*')) continue;
      if (/\bSLICE_COMPANION_SLUGS\b/u.test(lines[index])) {
        findings.push({
          file,
          identity: 'forbidden:SLICE_COMPANION_SLUGS',
          line: index + 1,
          rule: 'demo-slice-duplicate',
        });
      }
    }
  }

  const proSlicesBySlug = readProSliceDemoSlugs(root);

  const entriesBySlice = new Map();
  for (const entry of readBlocksCatalogEntries(root)) {
    const sliceNames = entry.sliceName
      ? [entry.sliceName]
      : entry.fromSliceCopy
        ? (proSlicesBySlug.get(entry.slug) ?? [])
        : [];

    for (const sliceName of sliceNames) {
      const list = entriesBySlice.get(sliceName) ?? [];
      list.push(entry);
      entriesBySlice.set(sliceName, list);
    }
  }

  for (const [sliceName, list] of entriesBySlice.entries()) {
    if (list.length > 1) {
      findings.push({
        file: list[1].file,
        identity: `duplicate-slice:${sliceName}`,
        line: list[1].line,
        rule: 'demo-slice-duplicate',
      });
    }
  }

  return findings;
};

export const scanOrphanDemos = (root = REPO_ROOT) => {
  const findings = [];
  const examplesDir = path.join(root, EXAMPLES_DIR);
  if (!existsSync(examplesDir)) return findings;

  const demoFiles = readdirSync(examplesDir)
    .filter((name) => name.endsWith('-demo.tsx'))
    .sort((a, b) => a.localeCompare(b));
  if (demoFiles.length === 0) return findings;

  const referencedNames = new Set();

  const proSlicesBySlug = readProSliceDemoSlugs(root);
  const manifestSource = readOptional(root, PREVIEWS_MANIFEST_FILE);
  const manifestNames = manifestSource
    ? parseAppPreviewManifestNames(manifestSource)
    : new Set();

  for (const entry of readBlocksCatalogEntries(root)) {
    if (entry.fromSliceCopy) {
      if (manifestNames.has(entry.slug)) continue;
      const sliceNames = proSlicesBySlug.get(entry.slug) ?? [];
      if (sliceNames.length === 0) continue;
      if (entry.sliceName && !sliceNames.includes(entry.sliceName)) continue;
    }
    referencedNames.add(entry.slug);
  }

  for (const docFile of collectEnDocFiles(path.join(root, CONTENT_DOCS_DIR))) {
    const docSource = readFileSync(docFile, 'utf-8');
    for (const match of docSource.matchAll(
      /(?:\bname=["']|\/blocks\/|\/demos\/)([a-z0-9-]+)/gu
    )) {
      referencedNames.add(match[1]);
    }
  }

  // Keep intentional Pro-workbench and browser-tested demo routes live.
  const proWorkbenchSrcDir = path.join(root, 'private-apps/pro-workbench/src');
  if (existsSync(proWorkbenchSrcDir)) {
    for (const entry of readdirSync(proWorkbenchSrcDir, {
      withFileTypes: true,
    })) {
      if (!entry.isFile() || !entry.name.endsWith('.ts')) continue;
      const proWorkbenchSource = readFileSync(
        path.join(proWorkbenchSrcDir, entry.name),
        'utf-8'
      );
      for (const match of proWorkbenchSource.matchAll(
        /['"]([a-z0-9-]+-demo)\.tsx['"]/gu
      )) {
        referencedNames.add(match[1]);
      }
    }
  }
  const browserTestsDirs = [
    path.join(root, 'apps/www/tests/browser'),
    path.join(root, 'api/pro/registry/playwright-suite'),
  ];
  const walkSpecs = (dir) => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        walkSpecs(full);
      } else if (entry.name.endsWith('.ts') || entry.name.endsWith('.tsx')) {
        const specSource = readFileSync(full, 'utf-8');
        for (const match of specSource.matchAll(
          /\/blocks\/([a-z0-9-]+-demo)\b/gu
        )) {
          referencedNames.add(match[1]);
        }
      }
    }
  };
  for (const dir of browserTestsDirs) {
    if (existsSync(dir)) walkSpecs(dir);
  }

  const registrySource = readOptional(root, REGISTRY_EXAMPLES_FILE);
  const registeredByStem = registrySource
    ? parseRegisteredNamesByExampleStem(registrySource)
    : new Map();

  for (const fileName of demoFiles) {
    const stem = fileName.slice(0, -'.tsx'.length);
    const candidates = [stem, ...(registeredByStem.get(stem) ?? [])];
    if (!candidates.some((name) => referencedNames.has(name))) {
      findings.push({
        file: `${EXAMPLES_DIR}/${fileName}`,
        identity: `orphan-demo:${stem}`,
        line: 1,
        rule: 'demo-orphan',
      });
    }
  }

  return findings;
};
