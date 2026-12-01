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

import { listDocPages, readRegistryItems } from './docs-sources.mjs';

const { replaceComponentTags, replaceMdxPrimitives, replaceReferenceTags } =
  await import('../../apps/www/src/lib/docs-markdown.ts');

export const DOCS_DIR = 'dist/docs';
export const PLATE_SKILL_DIR = 'dist/skills/plate';
export const PLATE_SKILL_PATH = `${PLATE_SKILL_DIR}/SKILL.md`;
export const PLATE_SKILL_SOURCE_DIR = 'skills/plate';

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

export function renderDocsIndex(packageJson, pages) {
  const isPlite = packageJson.name === 'plitejs';
  const baseRoute = isPlite ? '/docs/plite' : '/docs';
  const exportKeys = new Set(Object.keys(packageJson.exports ?? {}));
  const footer = isPlite
    ? ''
    : '\n\nCopied Plate UI components come from the shadcn registry (`npx shadcn@latest add @plate/<name>`) and are not listed as separate pages here.';

  const formatSubpathHint = (out) => {
    if (isPlite || !out.endsWith('.md') || out.includes('/')) return '';
    const slug = out.slice(0, -3);
    if (!exportKeys.has(`./${slug}`)) return '';
    return ` (\`${packageJson.name}/${slug}\`)`;
  };

  return `${docsIndexHeading(packageJson)}

These pages match the installed \`${packageJson.name}\` version. A \`${baseRoute}/<path>\` link in a page is the file \`<path>.md\` in this folder when the list below names it, and \`${baseRoute}\` is \`index.md\`. Read the pages your task needs before you write editor code.

${pages
  .map(
    ({ description, out, title }) =>
      `- [${title}](${out})${formatSubpathHint(out)}${description ? `: ${description}` : ''}`
  )
  .join('\n')}${footer}
`;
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
    includeFile: (file) =>
      !file.endsWith('.cn.mdx') && !inSeparateDocsSite(file),
  },
  plitejs: {
    baseRoute: '/docs/plite',
    directory: 'packages/plitejs',
    includeFile: (file) =>
      !file.endsWith('.cn.mdx') && file.startsWith(PLITE_DOCS_SOURCE),
  },
};

const inSeparateDocsSite = (file) => {
  for (
    let dir = path.dirname(file);
    dir.startsWith(`${DOCS_SOURCE}/`);
    dir = path.dirname(dir)
  ) {
    const meta = path.join(ROOT, dir, 'meta.json');

    if (
      existsSync(meta) &&
      JSON.parse(readFileSync(meta, 'utf-8')).root === true
    ) {
      return true;
    }
  }

  return false;
};

let cachedReferenceManifests = null;

function getReferenceManifests() {
  if (cachedReferenceManifests) return cachedReferenceManifests;

  const readJson = (relPath) => {
    const fullPath = path.join(ROOT, relPath);

    return existsSync(fullPath)
      ? JSON.parse(readFileSync(fullPath, 'utf-8'))
      : null;
  };

  cachedReferenceManifests = {
    api: readJson('apps/www/src/generated/api-reference-manifest.json'),
    props: readJson('apps/www/src/generated/component-props-manifest.json'),
    spec: readJson('apps/www/src/generated/spec-evidence-manifest.json'),
  };

  return cachedReferenceManifests;
}

function escapeCell(value) {
  return String(value ?? '')
    .replace(/\|/g, '\\|')
    .replace(/\r?\n/g, ' ')
    .trim();
}

function referenceTagAsMarkdown(tag) {
  const { api, props, spec } = getReferenceManifests();

  if (tag.kind === 'SpecList' && tag.spec && spec?.specs?.[tag.spec]) {
    const domain = spec.specs[tag.spec];
    const sections = [
      `_Verified by ${domain.count} automated test${domain.count === 1 ? '' : 's'}._`,
    ];

    for (const group of domain.groups) {
      sections.push(
        `### ${group.title}\n\n${group.items.map((item) => `- [x] ${item.text} (\`${item.id}\`)`).join('\n')}`
      );
    }

    return sections.join('\n\n');
  }

  if (
    tag.kind === 'ComponentProps' &&
    tag.name &&
    props?.components?.[tag.name]
  ) {
    const exportsList = props.components[tag.name];
    const blocks = ['## Props'];

    for (const exp of exportsList) {
      const lines = [`### ${exp.name}`];
      if (exp.description) lines.push('', exp.description);
      if (exp.extends?.length) {
        lines.push(
          '',
          `Extends: ${exp.extends.map((x) => `\`${x}\``).join(', ')}`
        );
      }
      lines.push(
        '',
        '| Prop | Type | Default | Description |',
        '| --- | --- | --- | --- |'
      );
      for (const prop of exp.props) {
        const badges = [
          prop.required ? '_(required)_' : '',
          prop.deprecated ? '_(deprecated)_' : '',
          prop.experimental ? '_(experimental)_' : '',
        ]
          .filter(Boolean)
          .join(' ');
        const nameCell = badges
          ? `\`${prop.name}\` ${badges}`
          : `\`${prop.name}\``;
        lines.push(
          `| ${nameCell} | \`${escapeCell(prop.type)}\` | ${prop.default ? `\`${escapeCell(prop.default)}\`` : '—'} | ${escapeCell(prop.description || '—')} |`
        );
      }
      blocks.push(lines.join('\n'));
    }

    return blocks.join('\n\n');
  }

  if (tag.kind === 'ApiReference' && api?.packages?.platejs?.symbols) {
    const symbolSet = tag.symbols?.length ? new Set(tag.symbols) : null;
    const entries = Object.values(api.packages.platejs.symbols)
      .filter((entry) => {
        if (tag.entrypoint && entry.entrypoint !== tag.entrypoint) return false;
        if (tag.symbolKind && entry.kind !== tag.symbolKind) return false;
        if (tag.runtimeOnly && !entry.runtime) return false;
        if (tag.prefix && !entry.name.startsWith(tag.prefix)) return false;
        if (symbolSet && !symbolSet.has(entry.name)) return false;
        return true;
      })
      .sort((a, b) =>
        a.runtime !== b.runtime
          ? a.runtime
            ? -1
            : 1
          : a.name.localeCompare(b.name)
      );

    if (entries.length === 0) return '';

    const rows = [
      '| Symbol | Kind | Signature | Description |',
      '| --- | --- | --- | --- |',
      ...entries.map(
        (entry) =>
          `| \`${entry.name}\` | \`${entry.kind}\` | \`${escapeCell(entry.signature.split('\n')[0])}\` | ${escapeCell(entry.documentation || '—')} |`
      ),
    ];

    return `${tag.entrypoint ? `Exports from \`${tag.entrypoint}\`:\n\n` : ''}${rows.join('\n')}`;
  }

  return '';
}

function registryTagAsText(registryFiles, file, { caption, kind, name, src }) {
  const withCaption = (line) =>
    caption ? (line ? `${line}\n\n_${caption}_` : `_${caption}_`) : line;
  const sourceNote = (label, files) =>
    `_${label} in the Plate repository: ${files
      .map((source) => `\`apps/www/src/registry/${source}\``)
      .join(', ')}._`;

  if (kind === 'PreviewPro') {
    return withCaption(
      `_Plate Pro example \`${name}\`, which is not in the free registry._`
    );
  }
  if (!name) {
    if (!src) throw new Error(`${file}: <Component${kind}> has no name or src`);
    return withCaption(sourceNote('Source', [src]));
  }
  if (existsSync(path.join(ROOT, 'apps/www/public/r', `${name}.json`))) {
    return withCaption(
      `_Registry item \`${name}\`: \`npx shadcn@latest add @plate/${name}\`._`
    );
  }

  const files = registryFiles.get(name);
  if (!files) throw new Error(`${file}: unknown registry item ${name}`);
  return withCaption(sourceNote(`Example \`${name}\``, files));
}

function renderToolbarButtonsCatalogMarkdown(registryItems) {
  const rows = registryItems
    .filter((item) => item.name.endsWith('-toolbar-button'))
    .sort((a, b) => (a.title || a.name).localeCompare(b.title || b.name))
    .map(
      (item) =>
        `| ${item.title || item.name} | ${escapeCell(item.description)} | \`npx shadcn@latest add @plate/${item.name}\` |`
    );

  if (rows.length === 0) return '';

  return [
    '| Button | Purpose | Install |',
    '| --- | --- | --- |',
    ...rows,
  ].join('\n');
}

function toMarkdown(registryFiles, registryItems, file) {
  const text = readFileSync(path.join(ROOT, file), 'utf-8');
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
        registryTagAsText(registryFiles, file, tag)
      ),
      referenceTagAsMarkdown
    ),
    {
      toolbarButtonsCatalog: () =>
        renderToolbarButtonsCatalogMarkdown(registryItems),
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

export function writePackageDocs(targetName = 'platejs') {
  const target = PACKAGE_TARGETS[targetName];
  if (!target) {
    throw new Error(
      `Unknown package docs target "${targetName}". Expected one of: ${Object.keys(PACKAGE_TARGETS).join(', ')}`
    );
  }

  const packageDir = path.join(ROOT, target.directory);
  const packageJson = JSON.parse(
    readFileSync(path.join(packageDir, 'package.json'), 'utf-8')
  );
  const outDir = path.join(packageDir, DOCS_DIR);
  const registryItems = readRegistryItems(ROOT);
  const registryFiles = new Map(
    registryItems.map((item) => [
      item.name,
      item.files.map((file) => file.path),
    ])
  );
  const pages = listDocPages(ROOT)
    .filter(({ file }) => target.includeFile(file))
    .map(({ file, route }) => ({
      out: routeToOutputPath(route, target.baseRoute),
      ...toMarkdown(registryFiles, registryItems, file),
    }))
    .sort((a, b) => (a.out < b.out ? -1 : 1));

  rmSync(outDir, { force: true, recursive: true });

  for (const { markdown, out } of pages) {
    mkdirSync(path.dirname(path.join(outDir, out)), { recursive: true });
    writeFileSync(path.join(outDir, out), markdown);
  }

  writeFileSync(
    path.join(outDir, 'llms.txt'),
    renderDocsIndex(packageJson, pages)
  );

  if (target.bundledSkill) {
    const skillDestDir = path.join(packageDir, target.bundledSkill.targetDir);
    rmSync(skillDestDir, { force: true, recursive: true });
    mkdirSync(path.dirname(skillDestDir), { recursive: true });
    cpSync(path.join(ROOT, target.bundledSkill.sourceDir), skillDestDir, {
      recursive: true,
    });
  }
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  writePackageDocs(process.argv[2] ?? 'platejs');
}
