import { collectPackedModuleExportNames } from './readme-docs-audit-exports.mjs';
import {
  exportAliasPattern,
  getPublicExports,
  identifierPattern,
  normalizePackedPath,
} from './release-utils.mjs';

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

function extractCitedSymbol(rawToken) {
  const token = rawToken.trim();
  if (identifierPattern.test(token)) return token;
  const callable = token.match(readmeCallableIdentifierPattern);
  if (callable) return callable[1];
  const staticMember = token.match(readmeStaticMemberPattern);
  if (staticMember) return staticMember[1];

  return null;
}

export function auditReadmePackageReferences({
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
