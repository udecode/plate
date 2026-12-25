import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';

import { ensureRegistry } from '../../apps/www/scripts/registry-cache.mjs';

const skipWwwImports =
  process.env.PLATE_SKIP_PACKAGE_DOCS === '1' &&
  path.basename(process.argv[1] ?? '') === 'build-package-docs.mjs';

const { replaceComponentTags, replaceMdxPrimitives, replaceReferenceTags } =
  skipWwwImports ? {} : await import('../../apps/www/src/lib/docs-markdown.ts');
const {
  formatDocsIndexAnnotation,
  renderApiReferenceMarkdownFromSymbols,
  renderComponentPropsMarkdownFromExports,
  renderSpecListMarkdownFromDomain,
  renderToolbarButtonsCatalogMarkdownFromItems,
  summarizeDescription,
} = skipWwwImports
  ? {}
  : await import('../../apps/www/src/lib/docs-reference-markdown.ts');
const { getAppPreviewMetadata } = skipWwwImports
  ? {}
  : await import('../../apps/www/src/previews/manifest.ts');

export const DOCS_SOURCE = 'content/docs';
export const API_REFERENCE_MANIFEST =
  'apps/www/src/generated/api-reference-manifest.json';
export const COMPONENT_PROPS_MANIFEST =
  'apps/www/src/generated/component-props-manifest.json';
export const REGISTRY_METADATA =
  'apps/www/src/__registry__/registry-metadata.json';

const ROOT = path.resolve(import.meta.dirname, '../..');
const PACKED_INDEX_DESC_MAX_LENGTH = 68;

const PLATE_CORE_LOOP = `## Core Loop

\`\`\`tsx
import { EditorContent, EditorRoot, useCreateEditor } from 'platejs/react';
import { BasicBlocksKit } from '@/components/editor/basic-blocks';

export function MyEditor() {
  const editor = useCreateEditor({
    initialValue: [{ children: [{ text: 'Hello Plate.' }], type: 'paragraph' }],
    plugins: [...BasicBlocksKit],
  });
  return <EditorRoot editor={editor}><EditorContent /></EditorRoot>;
}
\`\`\`

## Conventions

- Import core APIs from \`platejs\`, React runtime from \`platejs/react\`, static SSR from \`platejs/static\`, and feature subpaths from \`platejs/<feature>\` (or \`platejs/<feature>/react\`).
- Install copied Plate UI components with \`npx shadcn@latest add @plate/<name>\` so markup, icons, and styles live in your app.
- Read \`../skills/plate/SKILL.md\` for task-focused setup, UI sync, and testing playbooks.`;

const PLATE_SECTION_ORDER = [
  'Guides & Core',
  'Plugins',
  'UI Primitives',
  'API Reference',
];

export const docsIndexHeading = ({ name, version }) =>
  `# Plate docs for ${name}@${version}`;

export function classifyPackedSection(file) {
  if (file.includes('/api/')) return 'API Reference';
  if (file.includes('/components/')) return 'UI Primitives';
  if (file.includes('/(plugins)/')) return 'Plugins';
  return 'Guides & Core';
}

export function renderDocsIndex(packageJson, pages, { registryNames } = {}) {
  const entrypoints = new Set(
    Object.keys(packageJson.exports ?? {})
      .filter(
        (key) => key !== '.' && key !== './package.json' && key !== './internal'
      )
      .map((key) => `${packageJson.name}/${key.slice(2)}`)
  );
  const intro = `${docsIndexHeading(packageJson)}

These pages match the installed \`${packageJson.name}\` version. A \`/docs/<path>\` link resolves to \`<path>.md\` here (\`/docs\` is \`index.md\`). Open only the pages your task needs.`;

  if (pages.length === 0) {
    return `${intro}\n`;
  }

  const formatPageLine = ({ description, out, title }) => {
    const slug = out === 'index.md' ? '' : out.replace(/\.md$/, '');
    const summary = summarizeDescription(
      description,
      PACKED_INDEX_DESC_MAX_LENGTH
    );
    const annotation = formatDocsIndexAnnotation(slug, {
      entrypoints,
      packageName: packageJson.name,
      registryNames,
    });
    const detail = [summary, annotation].filter(Boolean).join(' ');

    return `- [${title}](${out})${detail ? `: ${detail}` : ''}`;
  };

  const hasSections = pages.some((page) => Boolean(page.section));
  let body;

  if (hasSections) {
    const grouped = new Map();

    for (const page of pages) {
      const key = page.section ?? PLATE_SECTION_ORDER[0];
      if (!grouped.has(key)) grouped.set(key, []);
      grouped.get(key).push(page);
    }

    const sectionKeys = [
      ...PLATE_SECTION_ORDER.filter((key) => grouped.has(key)),
      ...[...grouped.keys()].filter(
        (key) => !PLATE_SECTION_ORDER.includes(key)
      ),
    ];

    body = sectionKeys
      .map(
        (section) =>
          `## ${section}\n\n${grouped.get(section).map(formatPageLine).join('\n')}`
      )
      .join('\n\n');
  } else {
    body = pages.map(formatPageLine).join('\n');
  }

  return `${intro}\n\n${PLATE_CORE_LOOP}\n\n${body}\n`;
}

export const inSeparateDocsSite = (file, root = ROOT) => {
  for (
    let dir = path.dirname(file);
    dir.startsWith(`${DOCS_SOURCE}/`);
    dir = path.dirname(dir)
  ) {
    const meta = path.join(root, dir, 'meta.json');

    if (
      existsSync(meta) &&
      JSON.parse(readFileSync(meta, 'utf-8')).root === true
    ) {
      return true;
    }
  }

  return false;
};

const cachedReferenceManifests = new Map();

function readRequiredManifest(relPath, root = ROOT) {
  const fullPath = path.join(root, relPath);

  if (!existsSync(fullPath)) {
    throw new Error(
      `Missing generated docs manifest "${relPath}". Run "pnpm generate" before packing docs.`
    );
  }

  return JSON.parse(readFileSync(fullPath, 'utf-8'));
}

function ensureReferenceManifests(root = ROOT) {
  if (!existsSync(path.join(root, API_REFERENCE_MANIFEST))) {
    execFileSync(
      'pnpm',
      ['--filter', 'www', 'api-reference', '--manifest-only'],
      { cwd: root, stdio: 'inherit' }
    );
  }

  if (!existsSync(path.join(root, COMPONENT_PROPS_MANIFEST))) {
    if (!existsSync(path.join(root, REGISTRY_METADATA))) {
      ensureRegistry(path.join(root, 'apps/www'), { quiet: true });
    }
    execFileSync('pnpm', ['--filter', 'www', 'component-props'], {
      cwd: root,
      stdio: 'inherit',
    });
  }
}

function getReferenceManifests(root = ROOT) {
  const cached = cachedReferenceManifests.get(root);
  if (cached) return cached;

  ensureReferenceManifests(root);

  const api = readRequiredManifest(API_REFERENCE_MANIFEST, root);
  const manifests = {
    apiSymbols: Object.values(api.packages.platejs.symbols),
    props: readRequiredManifest(COMPONENT_PROPS_MANIFEST, root),
    spec: readRequiredManifest(
      'apps/www/src/generated/spec-evidence-manifest.json',
      root
    ),
  };

  cachedReferenceManifests.set(root, manifests);

  return manifests;
}

function referenceTagAsMarkdown(tag, root = ROOT) {
  const { apiSymbols, props, spec } = getReferenceManifests(root);

  if (tag.kind === 'SpecList' && tag.spec) {
    return renderSpecListMarkdownFromDomain(spec.specs[tag.spec]);
  }

  if (tag.kind === 'ComponentProps' && tag.name) {
    return renderComponentPropsMarkdownFromExports(
      props.components[tag.name] ?? []
    );
  }

  if (tag.kind === 'ApiReference') {
    return renderApiReferenceMarkdownFromSymbols(apiSymbols, {
      entrypoint: tag.entrypoint,
      kind: tag.symbolKind,
      prefix: tag.prefix,
      runtimeOnly: tag.runtimeOnly,
      symbols: tag.symbols,
    });
  }

  return '';
}

export function registryTagAsText(getRegistryContext, file, tag, root = ROOT) {
  const { caption, kind, name, src } = tag;
  const withCaption = (line) =>
    caption ? (line ? `${line}\n\n_${caption}_` : `_${caption}_`) : line;
  const sourceNote = (label, files, baseDir = 'apps/www/src/registry') =>
    `_${label} in the Plate repository: ${files
      .map((source) => `\`${baseDir}/${source}\``)
      .join(', ')}._`;

  if (!name) {
    if (!src) throw new Error(`${file}: <Component${kind}> has no name or src`);
    return withCaption(sourceNote('Source', [src]));
  }

  const { publishedRegistryNames, registryFiles } = getRegistryContext();
  if (
    publishedRegistryNames
      ? publishedRegistryNames.has(name)
      : existsSync(path.join(root, 'apps/www/public/r', `${name}.json`))
  ) {
    return withCaption(
      `_Registry item \`${name}\`: \`npx shadcn@latest add @plate/${name}\`._`
    );
  }

  const files = registryFiles.get(name);
  if (files) return withCaption(sourceNote(`Example \`${name}\``, files));

  if (kind === 'Preview') {
    const preview = getAppPreviewMetadata(name);
    if (
      preview &&
      preview.files.length > 0 &&
      preview.files.every((source) =>
        existsSync(path.join(root, 'apps/www/src', source))
      )
    ) {
      return withCaption(
        sourceNote(`Preview \`${name}\``, preview.files, 'apps/www/src')
      );
    }
  }

  throw new Error(`${file}: unknown registry item ${name}`);
}

export function toMarkdown(getRegistryContext, file, root = ROOT) {
  const text = readFileSync(path.join(root, file), 'utf-8');
  const [, head, body] = /^---\n([\s\S]*?)\n---\n([\s\S]*)$/.exec(text) ?? [];
  if (head === undefined) throw new Error(`${file} has no frontmatter`);

  const field = (key) => {
    const value = new RegExp(`^${key}:\\s*(.+)$`, 'm').exec(head)?.[1].trim();
    return value?.startsWith('"') ? JSON.parse(value) : value;
  };
  const title = field('title');
  if (!title) throw new Error(`${file} has no title`);
  const description = field('description');
  const content = replaceMdxPrimitives(
    replaceReferenceTags(
      replaceComponentTags(body, (tag) =>
        registryTagAsText(getRegistryContext, file, tag, root)
      ),
      (tag) => referenceTagAsMarkdown(tag, root)
    ),
    {
      toolbarButtonsCatalog: () =>
        renderToolbarButtonsCatalogMarkdownFromItems(
          getRegistryContext().registryItems,
          { linkToComponentDocs: false }
        ),
    }
  ).trim();

  return {
    description,
    markdown: [`# ${title}`, description, content]
      .filter(Boolean)
      .join('\n\n')
      .concat('\n'),
    title,
  };
}

export function routeToOutputPath(route, baseRoute) {
  if (route === baseRoute) return 'index.md';
  return `${route.slice(`${baseRoute}/`.length)}.md`;
}
