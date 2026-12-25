import { existsSync } from 'node:fs';
import { join, relative } from 'node:path';

import type * as TS from '@typescript/typescript6';

import { packageDirectory, packageName, repoRoot } from './cache.mts';

export type SymbolFact = {
  aliases: string[];
  documentation: string;
  entrypoint: string;
  kind: string;
  name: string;
  runtime: boolean;
  signature: string;
  source: string | null;
  typeParameters: string[];
};

export type PublicTypeExport = { entrypoint: string; name: string };

const declarationSuffixPattern = /\.d\.ts$/;
const regionIndexCache = new WeakMap<
  TS.SourceFile,
  Array<{ offset: number; source: string }>
>();
const resolvedSourceCache = new Map<string, string>();

export const specifier = (entrypoint: string) =>
  entrypoint === '.' ? packageName : `${packageName}${entrypoint.slice(1)}`;

const symbolKind = (ts: typeof TS, symbol: TS.Symbol) => {
  const { flags } = symbol;

  if (flags & ts.SymbolFlags.Interface) return 'interface';
  if (flags & ts.SymbolFlags.TypeAlias) return 'type';
  if (flags & ts.SymbolFlags.Class) return 'class';
  if (flags & ts.SymbolFlags.Function) return 'function';
  if (flags & ts.SymbolFlags.Enum) return 'enum';
  if (flags & ts.SymbolFlags.Variable) return 'const';
  if (flags & ts.SymbolFlags.NamespaceModule) return 'namespace';

  return 'symbol';
};

const getRegionIndex = (sourceFile: TS.SourceFile) => {
  let regions = regionIndexCache.get(sourceFile);
  if (regions) return regions;

  regions = [];
  for (const match of sourceFile.text.matchAll(/#region ([^\n]+\.d\.ts)/g)) {
    regions.push({ offset: match.index ?? 0, source: match[1] });
  }
  regionIndexCache.set(sourceFile, regions);
  return regions;
};

export const findRegionSourceAtOffset = (
  regions: ReadonlyArray<{ offset: number; source: string }>,
  start: number
) => {
  if (regions.length === 0) return null;

  let lo = 0;
  let hi = regions.length - 1;
  let matchedIndex = -1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (regions[mid].offset < start) {
      matchedIndex = mid;
      lo = mid + 1;
    } else {
      hi = mid - 1;
    }
  }
  return matchedIndex === -1 ? null : regions[matchedIndex].source;
};

const findSource = (sourceFile: TS.SourceFile, declaration: TS.Declaration) => {
  const declarationSource = findRegionSourceAtOffset(
    getRegionIndex(sourceFile),
    declaration.getStart(sourceFile)
  );
  if (!declarationSource) return null;
  const cached = resolvedSourceCache.get(declarationSource);
  if (cached !== undefined) return cached;

  const sourceStem = declarationSource.replace(declarationSuffixPattern, '');
  const candidates = [`${sourceStem}.ts`, `${sourceStem}.tsx`];
  let resolved = relative(
    repoRoot,
    join(packageDirectory, candidates[0])
  ).replaceAll('\\', '/');
  for (const candidate of candidates) {
    const candidatePath = join(packageDirectory, candidate);
    if (existsSync(candidatePath)) {
      resolved = relative(repoRoot, candidatePath).replaceAll('\\', '/');
      break;
    }
  }
  resolvedSourceCache.set(declarationSource, resolved);
  return resolved;
};

export const resolveSymbol = (
  ts: typeof TS,
  checker: TS.TypeChecker,
  symbol: TS.Symbol
) =>
  symbol.flags & ts.SymbolFlags.Alias
    ? checker.getAliasedSymbol(symbol)
    : symbol;

const formatDeclaration = (
  ts: typeof TS,
  declaration: TS.Declaration,
  checker: TS.TypeChecker,
  publicExports: Map<TS.Symbol, PublicTypeExport[]>
) => {
  const sourceFile = declaration.getSourceFile();
  const rawText = declaration.getText(sourceFile);
  if (!rawText.includes('plitejs')) return rawText;

  const start = declaration.getStart(sourceFile);
  const replacements: Array<{ end: number; start: number; text: string }> = [];

  const visit = (node: TS.Node) => {
    if (
      ts.isImportTypeNode(node) &&
      ts.isLiteralTypeNode(node.argument) &&
      ts.isStringLiteral(node.argument.literal) &&
      node.qualifier
    ) {
      const moduleName = node.argument.literal.text;
      if (moduleName === 'plitejs' || moduleName.startsWith('plitejs/')) {
        let { qualifier } = node;
        while (ts.isQualifiedName(qualifier)) qualifier = qualifier.left;

        const qualifierName = qualifier.text;
        const symbol = checker.getSymbolAtLocation(qualifier);
        const resolved = symbol && resolveSymbol(ts, checker, symbol);
        const candidates = resolved?.declarations?.length
          ? publicExports.get(resolved)
          : undefined;
        const preferredEntrypoint = moduleName.replace(/^plitejs/, 'platejs');
        const candidate = candidates
          ?.filter((entry) => entry.name === qualifierName)
          .sort(
            (left, right) =>
              Number(right.entrypoint === preferredEntrypoint) -
                Number(left.entrypoint === preferredEntrypoint) ||
              left.entrypoint.length - right.entrypoint.length ||
              left.entrypoint.localeCompare(right.entrypoint)
          )[0];

        if (!candidate) {
          throw new Error(
            `No identical public Plate export for ${moduleName}.${qualifierName}.`
          );
        }

        replacements.push({
          end: node.argument.literal.end - start,
          start: node.argument.literal.getStart(sourceFile) - start,
          text: JSON.stringify(candidate.entrypoint),
        });
      }
    }

    ts.forEachChild(node, visit);
  };

  visit(declaration);

  return replacements
    .sort((left, right) => right.start - left.start)
    .reduce(
      (text, replacement) =>
        text.slice(0, replacement.start) +
        replacement.text +
        text.slice(replacement.end),
      rawText
    );
};

export const extractEntrypoint = (
  ts: typeof TS,
  packageRoot: string,
  entrypoint: string,
  declarationRelativePath: string,
  runtimeNames: Set<string>,
  program: TS.Program,
  publicExports: Map<TS.Symbol, PublicTypeExport[]>
) => {
  const declarationPath = join(packageRoot, declarationRelativePath);
  const checker = program.getTypeChecker();
  const sourceFile = program.getSourceFile(declarationPath);

  if (!sourceFile) {
    throw new Error(`Missing packed declaration ${declarationRelativePath}.`);
  }

  const moduleSymbol = checker.getSymbolAtLocation(sourceFile);

  if (!moduleSymbol) {
    throw new Error(
      `Cannot inspect packed entrypoint ${specifier(entrypoint)}.`
    );
  }

  const exportedSymbols = checker
    .getExportsOfModule(moduleSymbol)
    .sort((left, right) => left.name.localeCompare(right.name));
  const declarationNames = new Set(
    exportedSymbols.map((symbol) => symbol.name)
  );

  for (const runtimeName of runtimeNames) {
    if (!declarationNames.has(runtimeName)) {
      throw new Error(
        `${specifier(entrypoint)} exports runtime value ${runtimeName} without a declaration.`
      );
    }
  }

  return exportedSymbols.map((exportedSymbol): SymbolFact => {
    const symbol = resolveSymbol(ts, checker, exportedSymbol);
    const declarations = symbol.declarations ?? [];
    const functionDeclarations = declarations.filter(ts.isFunctionDeclaration);
    const declaration = declarations[0];
    const declarationSourceFile = declaration?.getSourceFile();
    const aliases =
      symbol.name === exportedSymbol.name ? [] : [symbol.name].sort();
    const typeParameters =
      declaration && 'typeParameters' in declaration
        ? (
            (declaration.typeParameters as
              | TS.NodeArray<TS.TypeParameterDeclaration>
              | undefined) ?? []
          ).map((parameter) => parameter.getText(declarationSourceFile))
        : [];

    return {
      aliases,
      documentation: ts.displayPartsToString(
        symbol.getDocumentationComment(checker)
      ),
      entrypoint: specifier(entrypoint),
      kind: symbolKind(ts, symbol),
      name: exportedSymbol.name,
      runtime: runtimeNames.has(exportedSymbol.name),
      signature:
        functionDeclarations.length > 1
          ? functionDeclarations
              .map((fnDecl) =>
                formatDeclaration(ts, fnDecl, checker, publicExports)
              )
              .join('\n')
          : declaration
            ? formatDeclaration(ts, declaration, checker, publicExports)
            : checker.typeToString(
                checker.getTypeOfSymbolAtLocation(exportedSymbol, sourceFile),
                sourceFile,
                ts.TypeFormatFlags.NoTruncation
              ),
      source: declaration
        ? findSource(declaration.getSourceFile(), declaration)
        : null,
      typeParameters,
    };
  });
};
