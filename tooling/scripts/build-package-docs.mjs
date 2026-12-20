import { execFileSync } from 'node:child_process';
import {
  cpSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

import { ensureRegistry } from '../../apps/www/scripts/registry-cache.mjs';
import { listDocPages, readRegistryItems } from './docs-sources.mjs';

const { replaceComponentTags, replaceMdxPrimitives, replaceReferenceTags } =
  await import('../../apps/www/src/lib/docs-markdown.ts');
const {
  formatDocsIndexAnnotation,
  renderApiReferenceMarkdownFromSymbols,
  renderComponentPropsMarkdownFromExports,
  renderSpecListMarkdownFromDomain,
  renderToolbarButtonsCatalogMarkdownFromItems,
  summarizeDescription,
} = await import('../../apps/www/src/lib/docs-reference-markdown.ts');
const { getAppPreviewMetadata } =
  await import('../../apps/www/src/previews/manifest.ts');

export const DOCS_DIR = 'dist/docs';
export const PLATE_SKILL_DIR = 'dist/skills/plate';
export const PLATE_SKILL_PATH = `${PLATE_SKILL_DIR}/SKILL.md`;
const PLATE_SKILL_SOURCE_DIR = 'skills/plate';

const ROOT = path.resolve(import.meta.dirname, '../..');

export function listPlateSkillFiles(root = ROOT) {
  const baseDir = path.join(root, PLATE_SKILL_SOURCE_DIR);
  const results = [];

  const walk = (dir, prefix = '') => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const rel = prefix ? `${prefix}/${entry.name}` : entry.name;
      const full = path.join(dir, entry.name);

      if (entry.isDirectory()) {
        walk(full, rel);
      } else if (entry.isFile()) {
        results.push(rel);
      }
    }
  };

  if (existsSync(baseDir)) {
    walk(baseDir);
  }

  return results.sort((a, b) => a.localeCompare(b));
}

export const docsIndexHeading = ({ name, version }) =>
  `# ${name === 'plitejs' ? 'Plite' : 'Plate'} docs for ${name}@${version}`;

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

const PLITE_CORE_LOOP = `## Core Loop

\`\`\`ts
import { createEditor } from 'plitejs';

const editor = createEditor({
  initialValue: [{ type: 'paragraph', children: [{ text: 'Hello Plite.' }] }],
});
editor.tf.insertText(' World');
\`\`\``;

const PLATE_SECTION_ORDER = [
  'Guides & Core',
  'Plugins',
  'UI Primitives',
  'API Reference',
];

const PLITE_SECTION_ORDER = ['Guides & Concepts', 'API Reference'];

function classifyPackedSection(file, isPlite) {
  if (isPlite) {
    return file.includes('/api/') || file.endsWith('/api.mdx')
      ? 'API Reference'
      : 'Guides & Concepts';
  }
  if (file.includes('/api/')) return 'API Reference';
  if (file.includes('/components/')) return 'UI Primitives';
  if (file.includes('/(plugins)/')) return 'Plugins';
  return 'Guides & Core';
}

export function renderDocsIndex(packageJson, pages, { registryNames } = {}) {
  const isPlite = packageJson.name === 'plitejs';
  const baseRoute = isPlite ? '/docs/plite' : '/docs';
  const entrypoints = new Set(
    Object.keys(packageJson.exports ?? {})
      .filter(
        (key) => key !== '.' && key !== './package.json' && key !== './internal'
      )
      .map((key) => `${packageJson.name}/${key.slice(2)}`)
  );
  const intro = `${docsIndexHeading(packageJson)}

These pages match the installed \`${packageJson.name}\` version. A \`${baseRoute}/<path>\` link in a page is the file \`<path>.md\` in this folder when the list below names it, and \`${baseRoute}\` is \`index.md\`. Read only the pages your task needs before you write editor code.`;

  if (pages.length === 0) {
    return `${intro}\n`;
  }

  const formatPageLine = ({ description, out, title }) => {
    const slug = out === 'index.md' ? '' : out.replace(/\.md$/, '');
    const summary = summarizeDescription(description);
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
    const order = isPlite ? PLITE_SECTION_ORDER : PLATE_SECTION_ORDER;
    const grouped = new Map();

    for (const page of pages) {
      const key = page.section ?? order[0];
      if (!grouped.has(key)) grouped.set(key, []);
      grouped.get(key).push(page);
    }

    const sectionKeys = [
      ...order.filter((key) => grouped.has(key)),
      ...[...grouped.keys()].filter((key) => !order.includes(key)),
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

  const coreBlock = isPlite ? PLITE_CORE_LOOP : PLATE_CORE_LOOP;

  return `${intro}\n\n${coreBlock}\n\n${body}\n`;
}

const DOCS_SOURCE = 'content/docs';
const PLITE_DOCS_SOURCE = 'content/docs/plite/';

const PACKAGE_TARGETS = {
  platejs: {
    baseRoute: '/docs',
    bundledSkill: {
      sourceDir: PLATE_SKILL_SOURCE_DIR,
      targetDir: PLATE_SKILL_DIR,
    },
    directory: 'packages/platejs',
    includeFile: (file, root) =>
      !file.endsWith('.cn.mdx') && !inSeparateDocsSite(file, root),
  },
  plitejs: {
    baseRoute: '/docs/plite',
    directory: 'packages/plitejs',
    includeFile: (file) =>
      !file.endsWith('.cn.mdx') && file.startsWith(PLITE_DOCS_SOURCE),
  },
};

const inSeparateDocsSite = (file, root = ROOT) => {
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

const API_REFERENCE_MANIFEST =
  'apps/www/src/generated/api-reference-manifest.json';
const COMPONENT_PROPS_MANIFEST =
  'apps/www/src/generated/component-props-manifest.json';
const REGISTRY_METADATA = 'apps/www/src/__registry__/registry-metadata.json';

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

function renderToolbarButtonsCatalogMarkdown(registryItems) {
  return renderToolbarButtonsCatalogMarkdownFromItems(registryItems, {
    linkToComponentDocs: false,
  });
}

function toMarkdown(getRegistryContext, file, root = ROOT) {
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
        renderToolbarButtonsCatalogMarkdown(getRegistryContext().registryItems),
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

function routeToOutputPath(route, baseRoute) {
  if (route === baseRoute) return 'index.md';
  return `${route.slice(`${baseRoute}/`.length)}.md`;
}

export function writePackageDocs(targetName = 'platejs', { root = ROOT } = {}) {
  const target = PACKAGE_TARGETS[targetName];
  if (!target) {
    throw new Error(
      `Unknown package docs target "${targetName}". Expected one of: ${Object.keys(PACKAGE_TARGETS).join(', ')}`
    );
  }

  const packageDir = path.join(root, target.directory);
  const packageJson = JSON.parse(
    readFileSync(path.join(packageDir, 'package.json'), 'utf-8')
  );
  const outDir = path.join(packageDir, DOCS_DIR);
  let registryContext = null;
  const getRegistryContext = () => {
    if (registryContext) return registryContext;

    ensureRegistry(path.join(root, 'apps/www'), { quiet: true });
    const registryItems = readRegistryItems(root);
    const registryFiles = new Map(
      registryItems.map((item) => [
        item.name,
        item.files.map((file) => file.path),
      ])
    );
    registryContext = { registryFiles, registryItems };

    return registryContext;
  };
  const isPlite = targetName === 'plitejs';
  const pages = listDocPages(root)
    .filter(({ file }) => target.includeFile(file, root))
    .map(({ file, route }) => ({
      out: routeToOutputPath(route, target.baseRoute),
      section: classifyPackedSection(file, isPlite),
      ...toMarkdown(getRegistryContext, file, root),
    }))
    .sort((a, b) => (a.out < b.out ? -1 : 1));

  rmSync(outDir, { force: true, recursive: true });
  mkdirSync(outDir, { recursive: true });

  for (const { markdown, out } of pages) {
    mkdirSync(path.dirname(path.join(outDir, out)), { recursive: true });
    writeFileSync(path.join(outDir, out), markdown);
  }

  const registryNames =
    isPlite || !registryContext
      ? undefined
      : new Set(
          registryContext.registryItems
            .filter((item) => item.meta?.registry !== false)
            .map((item) => item.name)
        );

  writeFileSync(
    path.join(outDir, 'llms.txt'),
    renderDocsIndex(packageJson, pages, { registryNames })
  );

  if (target.bundledSkill) {
    const skillDestDir = path.join(packageDir, target.bundledSkill.targetDir);
    rmSync(skillDestDir, { force: true, recursive: true });
    mkdirSync(path.dirname(skillDestDir), { recursive: true });
    cpSync(path.join(root, target.bundledSkill.sourceDir), skillDestDir, {
      recursive: true,
    });
  }
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  if (process.env.PLATE_SKIP_PACKAGE_DOCS === '1') {
    process.exit(0);
  }
  writePackageDocs(process.argv[2] ?? 'platejs');
}
