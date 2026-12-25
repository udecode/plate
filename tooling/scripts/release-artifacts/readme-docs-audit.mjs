import { readFileSync } from 'node:fs';
import { posix as posixPath } from 'node:path';

import { parse } from '@babel/parser';

import {
  docsIndexHeading,
  PLATE_SKILL_DIR,
  PLATE_SKILL_PATH,
} from '../build-package-docs.mjs';
import {
  exportAliasPattern,
  getPublicExports,
  identifierPattern,
  javascriptExtensionPattern,
  normalizePackedPath,
} from './release-utils.mjs';

const { findRawJsxTags } =
  await import('../../../apps/www/src/lib/docs-markdown.ts');

export const MIN_PACKED_README_BYTES = 500;
export const MAX_PACKED_LLMS_TXT_BYTES = 18 * 1024;
export const MAX_SKILL_ENTRY_BYTES = 5 * 1024;
export const MAX_SKILL_REFERENCE_BYTES = Math.round(4.5 * 1024);
export const MAX_SKILL_TOTAL_BYTES = 24 * 1024;
const readmeHeadingPattern = /^#\s+\S/m;
const readmeUsageSectionPattern = /^##\s+(?!license\b)\S/im;
const readmeCodeFencePattern = /```[\w-]*\r?\n[\s\S]*?\S[\s\S]*?\r?\n```/;
const readmeInstallCommandPattern =
  /\b(?:npm\s+i(?:nstall)?|pnpm\s+(?:add|dlx)|npx|bun(?:x|\s+add)|yarn\s+(?:add|dlx))\b/i;

const escapeRegExp = (value) => value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const readmePascalCaseSymbolPattern = /^[A-Z][A-Za-z0-9]*[a-z][A-Za-z0-9]*$/;
const readmeCodeBlockPattern = /```([\w-]*)\r?\n([\s\S]*?)\r?\n```/g;
const readmeImportSpecifiersPattern =
  /\bimport\s+(?:type\s+)?\{([^}]+)\}\s+from\s+['"]([^'"]+)['"]/g;
const readmeUseClausePattern =
  /\bUse\s+((?:`[^`]+`(?:\s*,\s*(?:and\s+|or\s+)?|\s+and\s+|\s+or\s+))*`[^`]+`)/g;
const readmeInlineCodePattern = /`([^`\r\n]+)`/g;
const readmeCallableIdentifierPattern = /^([A-Za-z_$][\w$]*)\s*\(/;
const readmeStaticMemberPattern = /^([A-Z][A-Za-z0-9]*[a-z][A-Za-z0-9]*)\./;
const readmeJsFenceLanguages = new Set([
  '',
  'js',
  'jsx',
  'mjs',
  'mts',
  'ts',
  'tsx',
]);

export function auditPackedSkillBudgets(files) {
  const errors = [];
  const referencesPrefix = `${PLATE_SKILL_DIR}/references/`;
  let totalBytes = 0;

  for (const file of files) {
    const packedPath = normalizePackedPath(file);
    const isEntry = packedPath === PLATE_SKILL_PATH;
    const isReference =
      packedPath.startsWith(referencesPrefix) && packedPath.endsWith('.md');

    if (!isEntry && !isReference) continue;

    const bytes = Buffer.byteLength(file.source ?? '', 'utf-8');
    totalBytes += bytes;

    if (isEntry && bytes > MAX_SKILL_ENTRY_BYTES) {
      errors.push(
        `${packedPath} is ${bytes} bytes (max ${MAX_SKILL_ENTRY_BYTES} bytes)`
      );
    }

    if (isReference && bytes > MAX_SKILL_REFERENCE_BYTES) {
      errors.push(
        `${packedPath} is ${bytes} bytes (max ${MAX_SKILL_REFERENCE_BYTES} bytes)`
      );
    }
  }

  if (totalBytes > MAX_SKILL_TOTAL_BYTES) {
    errors.push(
      `${PLATE_SKILL_DIR}/ total is ${totalBytes} bytes (max ${MAX_SKILL_TOTAL_BYTES} bytes)`
    );
  }

  return errors;
}

export function auditPackedDocs({ docs, files, packageJson }) {
  const indexPath = `${docs}/llms.txt`;
  const index = files.find((file) => normalizePackedPath(file) === indexPath);

  if (!index) {
    return [
      `${indexPath} is missing, so the release would ship without its docs`,
    ];
  }

  const errors = [];
  const indexBytes = Buffer.byteLength(index.source ?? '', 'utf-8');
  if (indexBytes > MAX_PACKED_LLMS_TXT_BYTES) {
    errors.push(
      `${indexPath} is ${indexBytes} bytes (max ${MAX_PACKED_LLMS_TXT_BYTES} bytes)`
    );
  }
  const heading = docsIndexHeading(packageJson);
  const packedFiles = new Set(files.map(normalizePackedPath));
  const pages = [...index.source.matchAll(/\]\(([^)]+\.md)\)/g)].map(
    ([, page]) => page
  );

  if (index.source.split('\n', 1)[0] !== heading) {
    errors.push(`${indexPath} must open with "${heading}"`);
  }
  if (pages.length === 0) errors.push(`${indexPath} lists no pages`);
  for (const page of pages) {
    if (!packedFiles.has(`${docs}/${page}`)) {
      errors.push(`${indexPath} lists ${page}, which the package lacks`);
    }
    if (
      packageJson.name === 'platejs' &&
      (page === 'plite.md' || page.startsWith('plite/'))
    ) {
      errors.push(
        `${indexPath} lists Plite page ${page}, violating the Plate/Plite boundary`
      );
    }
  }

  for (const file of files) {
    const packedPath = normalizePackedPath(file);
    if (!packedPath.startsWith(`${docs}/`) || !packedPath.endsWith('.md')) {
      continue;
    }

    if (
      packageJson.name === 'platejs' &&
      (packedPath === `${docs}/plite.md` ||
        packedPath.startsWith(`${docs}/plite/`))
    ) {
      errors.push(
        `${packedPath} must not be packed in platejs (Plite belongs in plitejs)`
      );
    }

    const leakedTags = findRawJsxTags(file.source ?? '');
    if (leakedTags.length > 0) {
      errors.push(
        `${packedPath} leaks raw JSX tag(s) in packed Markdown: ${leakedTags.map((tag) => `<${tag}>`).join(', ')}`
      );
    }
  }

  errors.push(...auditPackedSkillBudgets(files));

  return errors;
}

function collectBindingIdentifiers(pattern, names) {
  if (!pattern || typeof pattern !== 'object') return;
  if (pattern.type === 'Identifier') {
    names.add(pattern.name);
    return;
  }
  if (pattern.type === 'AssignmentPattern') {
    collectBindingIdentifiers(pattern.left, names);
    return;
  }
  if (pattern.type === 'RestElement') {
    collectBindingIdentifiers(pattern.argument, names);
    return;
  }
  if (pattern.type === 'ArrayPattern') {
    for (const element of pattern.elements) {
      collectBindingIdentifiers(element, names);
    }
    return;
  }
  if (pattern.type === 'ObjectPattern') {
    for (const prop of pattern.properties) {
      if (prop.type === 'RestElement') {
        collectBindingIdentifiers(prop.argument, names);
      } else {
        collectBindingIdentifiers(prop.value, names);
      }
    }
  }
}

function resolvePackedModulePath(filesByPath, fromPath, specifier, kind) {
  const base = posixPath.normalize(
    posixPath.join(posixPath.dirname(fromPath), specifier)
  );
  const declarationBase = base.replace(javascriptExtensionPattern, '.d.ts');
  const candidates =
    kind === 'types'
      ? [
          declarationBase,
          `${base}.d.ts`,
          `${base}/index.d.ts`,
          `${base}.ts`,
          `${base}.tsx`,
          `${base}/index.ts`,
          `${base}/index.tsx`,
        ]
      : [
          base,
          `${base}.js`,
          `${base}/index.js`,
          `${base}.ts`,
          `${base}.tsx`,
          `${base}/index.ts`,
          `${base}/index.tsx`,
        ];

  return candidates.find((candidate) => filesByPath.has(candidate)) ?? null;
}

function collectPackedModuleExportNames(
  filesByPath,
  entryPath,
  kind,
  visited = new Set()
) {
  const names = new Set();
  let hasExternalStar = false;

  const visit = (currentPath) => {
    const visitKey = `${kind}:${currentPath}`;
    if (visited.has(visitKey)) return;
    visited.add(visitKey);

    const file = filesByPath.get(currentPath);
    if (!file) return;

    const isDts = currentPath.endsWith('.d.ts');
    const isTypeScript =
      kind === 'types' ||
      isDts ||
      currentPath.endsWith('.ts') ||
      currentPath.endsWith('.tsx');
    const plugins = isTypeScript ? [['typescript', { dts: isDts }], 'jsx'] : [];
    const fileSource =
      file.source ??
      (file.absolutePath ? readFileSync(file.absolutePath, 'utf-8') : '');
    const ast = parse(fileSource, {
      plugins,
      sourceType: 'module',
    });

    for (const statement of ast.program.body) {
      if (statement.type === 'ExportNamedDeclaration') {
        const { declaration, specifiers } = statement;
        if (declaration) {
          if (declaration.type === 'VariableDeclaration') {
            for (const declarator of declaration.declarations) {
              collectBindingIdentifiers(declarator.id, names);
            }
          } else if (declaration.id?.type === 'Identifier') {
            names.add(declaration.id.name);
          }
        }
        for (const specifier of specifiers ?? []) {
          const { exported } = specifier;
          if (exported?.type === 'Identifier') {
            names.add(exported.name);
          } else if (exported?.type === 'StringLiteral') {
            names.add(exported.value);
          }
        }
      } else if (statement.type === 'ExportAllDeclaration') {
        const source = statement.source?.value;
        if (typeof source !== 'string') continue;
        if (source.startsWith('.')) {
          const resolved = resolvePackedModulePath(
            filesByPath,
            currentPath,
            source,
            kind
          );
          if (resolved) visit(resolved);
        } else {
          hasExternalStar = true;
        }
      }
    }
  };

  visit(entryPath);

  return { hasExternalStar, names };
}

function extractCitedSymbol(rawToken) {
  const token = rawToken.trim();
  if (identifierPattern.test(token)) return token;
  const callable = token.match(readmeCallableIdentifierPattern);
  if (callable) return callable[1];
  const staticMember = token.match(readmeStaticMemberPattern);
  if (staticMember) return staticMember[1];

  return null;
}

function auditReadmePackageReferences({
  files,
  packageJson,
  source,
  verifyExports = false,
}) {
  if (!packageJson?.name || !packageJson.exports) return [];

  const errors = [];
  const packageName = packageJson.name;
  const publicExports = getPublicExports(packageJson);
  const exportsBySpecifier = new Map(
    publicExports.map((item) => [item.specifier, item])
  );
  const filesByPath = new Map(
    files.map((file) => [normalizePackedPath(file), file])
  );
  const entrypointExportCache = new Map();

  const getEntrypointExports = (specifier) => {
    if (entrypointExportCache.has(specifier)) {
      return entrypointExportCache.get(specifier);
    }

    const packageExport = exportsBySpecifier.get(specifier);
    if (!packageExport) return null;

    const targets = [
      { kind: 'runtime', target: packageExport.importTarget },
      { kind: 'types', target: packageExport.typesTarget },
    ];
    const names = new Set();
    let hasPackedTarget = false;
    let hasExternalStar = false;

    for (const { kind, target } of targets) {
      if (!target) continue;
      const packedPath = normalizePackedPath(target);
      if (!filesByPath.has(packedPath)) continue;
      hasPackedTarget = true;
      const collected = collectPackedModuleExportNames(
        filesByPath,
        packedPath,
        kind
      );
      for (const name of collected.names) names.add(name);
      if (collected.hasExternalStar) hasExternalStar = true;
    }

    const result = hasPackedTarget ? { hasExternalStar, names } : null;
    entrypointExportCache.set(specifier, result);

    return result;
  };

  const checkSubpathSpecifier = (specifier, seenSubpaths) => {
    if (seenSubpaths.has(specifier)) return;
    seenSubpaths.add(specifier);

    const subpath = `./${specifier.slice(packageName.length + 1)}`;
    if (subpath === './internal') {
      errors.push(
        `README.md references private bridge "${specifier}", which is not public API`
      );
      return;
    }
    if (!exportsBySpecifier.has(specifier)) {
      errors.push(
        `README.md references "${specifier}", which is absent from ${packageName} package.json exports`
      );
    }
  };

  const checkSymbolExport = (specifier, symbol, seenSymbols) => {
    const key = `${specifier}#${symbol}`;
    if (seenSymbols.has(key)) return;
    seenSymbols.add(key);

    const entrypointExports = getEntrypointExports(specifier);
    if (!entrypointExports) return;
    if (entrypointExports.names.has(symbol)) return;
    if (entrypointExports.hasExternalStar) return;

    errors.push(
      `README.md cites "${symbol}" from "${specifier}", which is not exported by the packed entrypoint`
    );
  };

  const seenSubpaths = new Set();
  const seenSymbols = new Set();
  const escapedName = escapeRegExp(packageName);
  const inlineSubpathPattern = new RegExp(
    `(?:^|[^\\w/.-])(\`${escapedName}/([A-Za-z0-9._/-]+)\`|['"]${escapedName}/([A-Za-z0-9._/-]+)['"])`,
    'gm'
  );

  for (const match of source.matchAll(inlineSubpathPattern)) {
    const subpath = match[2] ?? match[3];
    if (
      !subpath ||
      subpath.includes('*') ||
      subpath.endsWith('/') ||
      subpath.startsWith('dist/')
    ) {
      continue;
    }
    checkSubpathSpecifier(`${packageName}/${subpath}`, seenSubpaths);
  }

  for (const fenceMatch of source.matchAll(readmeCodeBlockPattern)) {
    const language = (fenceMatch[1] ?? '').toLowerCase();
    const blockSource = fenceMatch[2] ?? '';
    if (!readmeJsFenceLanguages.has(language)) continue;

    for (const importMatch of blockSource.matchAll(
      readmeImportSpecifiersPattern
    )) {
      const specifier = importMatch[2];
      if (
        specifier !== packageName &&
        !specifier.startsWith(`${packageName}/`)
      ) {
        continue;
      }
      if (specifier !== packageName) {
        checkSubpathSpecifier(specifier, seenSubpaths);
      }

      for (const rawItem of importMatch[1].split(',')) {
        const cleaned = rawItem
          .trim()
          .replace(/^type\s+/, '')
          .split(exportAliasPattern)[0]
          ?.trim();
        if (cleaned && identifierPattern.test(cleaned)) {
          checkSymbolExport(specifier, cleaned, seenSymbols);
        }
      }
    }
  }

  if (!verifyExports) return errors;

  const proseOnly = source.replace(readmeCodeBlockPattern, '');
  const fromSubpathPattern = new RegExp(
    `\\bfrom\\s+\`(${escapedName}(?:/[A-Za-z0-9._/-]+)?)\``
  );
  const tableRowPattern = new RegExp(
    `^\\|\\s*\`(${escapedName}(?:/[A-Za-z0-9._/-]+)?)\`\\s*\\|([^|\\r\\n]+)\\|`,
    'gm'
  );

  for (const rowMatch of proseOnly.matchAll(tableRowPattern)) {
    const specifier = rowMatch[1];
    const description = rowMatch[2];
    if (specifier.includes('*')) continue;

    for (const codeMatch of description.matchAll(readmeInlineCodePattern)) {
      const symbol = extractCitedSymbol(codeMatch[1]);
      if (symbol) checkSymbolExport(specifier, symbol, seenSymbols);
    }
  }

  const proseWithoutTables = proseOnly
    .split(/\r?\n/)
    .filter((line) => !line.trimStart().startsWith('|'))
    .join('\n');

  for (const sentence of proseWithoutTables.split(
    /(?<=[.!?])\s+|\r?\n\r?\n+/
  )) {
    const fromMatch = sentence.match(fromSubpathPattern);
    const targetSpecifier = fromMatch?.[1] ?? packageName;

    if (fromMatch) {
      for (const codeMatch of sentence.matchAll(readmeInlineCodePattern)) {
        const raw = codeMatch[1].trim();
        if (raw === targetSpecifier) continue;
        const symbol = extractCitedSymbol(raw);
        if (symbol) checkSymbolExport(targetSpecifier, symbol, seenSymbols);
      }
    }

    for (const useMatch of sentence.matchAll(readmeUseClausePattern)) {
      for (const codeMatch of useMatch[1].matchAll(readmeInlineCodePattern)) {
        const symbol = extractCitedSymbol(codeMatch[1]);
        if (symbol) checkSymbolExport(targetSpecifier, symbol, seenSymbols);
      }
    }

    for (const codeMatch of sentence.matchAll(readmeInlineCodePattern)) {
      const symbol = extractCitedSymbol(codeMatch[1]);
      if (symbol && readmePascalCaseSymbolPattern.test(symbol)) {
        checkSymbolExport(targetSpecifier, symbol, seenSymbols);
      }
    }
  }

  return errors;
}

export function auditPackedReadme({
  files,
  minBytes = MIN_PACKED_README_BYTES,
  packageJson,
  requireInstall = false,
  verifyExports = false,
}) {
  const readme = files.find(
    (file) => normalizePackedPath(file).toLowerCase() === 'readme.md'
  );

  if (!readme) {
    return ['README.md is missing from the packed release'];
  }

  const source = readme.source ?? '';
  const bytes = Buffer.byteLength(source.trim(), 'utf-8');
  const errors = [];

  if (bytes < minBytes) {
    errors.push(
      `README.md is ${bytes} bytes (minimum ${minBytes} bytes); replace the stub with real package documentation`
    );
  }

  if (!readmeHeadingPattern.test(source)) {
    errors.push('README.md must include a top-level "# <Title>" heading');
  }

  if (!readmeCodeFencePattern.test(source)) {
    errors.push(
      'README.md must include at least one fenced code block with usage or install commands'
    );
  }

  if (requireInstall) {
    if (!readmeUsageSectionPattern.test(source)) {
      errors.push(
        'README.md must include at least one non-License "## <Section>" heading for install or usage'
      );
    }

    if (!readmeInstallCommandPattern.test(source)) {
      errors.push(
        'README.md must include an install or CLI command snippet (npm, pnpm, npx, bun, or yarn)'
      );
    }
  }

  errors.push(
    ...auditReadmePackageReferences({
      files,
      packageJson,
      source,
      verifyExports,
    })
  );

  return errors;
}
