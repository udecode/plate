#!/usr/bin/env node

import fs from 'node:fs';
import path from 'node:path';
import process from 'node:process';
import { fileURLToPath } from 'node:url';

import {
  documentationExtensions,
  findRootImportCandidatesAsync,
  getBabelParse,
  maskNonJsMarkdownFences,
  MD_IMPORT_PATTERN,
  mightHaveMovedMarkdownImport,
  mightHaveMovedRootImport,
  rewriteModuleDeclaration,
  sourceExtensions,
} from './entrypoint-imports-scan.mjs';
import { checkPlatejsEntrypointOwners } from './entrypoint-owners.mjs';

export {
  checkPlatejsEntrypointOwners,
  findRootImportCandidatesAsync,
  mightHaveMovedRootImport,
};

const repoRoot = path.resolve(import.meta.dirname, '../..');

export const checkPlatejsEntrypointImports = async ({
  candidateFilesPromise = null,
  ownersOnly = false,
  root = repoRoot,
  write = false,
} = {}) => {
  if (ownersOnly && write) {
    throw new Error('Cannot combine --owners-only with --write.');
  }

  const candidatesTask = ownersOnly
    ? null
    : (candidateFilesPromise ?? findRootImportCandidatesAsync(root));
  const ownerMaps = checkPlatejsEntrypointOwners(root);
  if (ownersOnly) {
    console.log(
      `Plate entrypoint symbol ownership is unique (${ownerMaps.headlessOwners.size} headless, ${ownerMaps.reactOwners.size} react symbols).`
    );
    return { changed: [], ownerMaps, scannedCount: 0 };
  }

  const files = await candidatesTask;
  const changed = [];
  let scannedCount = 0;

  for (const relativeFilename of files) {
    if (relativeFilename.startsWith('apps/www/public/r/')) continue;

    const filename = path.join(root, relativeFilename);
    const extension = path.extname(filename);
    if (
      !sourceExtensions.has(extension) &&
      !documentationExtensions.has(extension)
    ) {
      continue;
    }
    if (!fs.statSync(filename, { throwIfNoEntry: false })?.isFile()) continue;

    scannedCount += 1;
    const source = fs.readFileSync(filename, 'utf-8');
    if (documentationExtensions.has(extension)) {
      if (!mightHaveMovedMarkdownImport(source, ownerMaps)) continue;
      const scanSource = maskNonJsMarkdownFences(source);
      const parse = getBabelParse();
      const replacements = [...scanSource.matchAll(MD_IMPORT_PATTERN)]
        .map((match) => {
          let statement;
          try {
            statement = parse(match[0], {
              plugins: ['jsx', 'typescript'],
              sourceType: 'module',
            }).program.body[0];
          } catch (error) {
            throw new Error(
              `Cannot parse import in ${relativeFilename}: ${error.message}`,
              { cause: error }
            );
          }
          const replacement = rewriteModuleDeclaration(
            statement,
            match[0],
            ownerMaps
          );

          return replacement === null
            ? null
            : {
                end: match.index + match[0].length,
                replacement,
                start: match.index,
              };
        })
        .filter(Boolean)
        .sort((left, right) => right.start - left.start);
      if (replacements.length === 0) continue;

      let next = source;
      for (const { end, replacement, start } of replacements) {
        next = `${next.slice(0, start)}${replacement}${next.slice(end)}`;
      }
      changed.push(relativeFilename);
      if (write) fs.writeFileSync(filename, next);
      continue;
    }

    if (!mightHaveMovedRootImport(source, ownerMaps)) continue;

    let program;
    try {
      ({ program } = getBabelParse()(source, {
        errorRecovery: false,
        plugins: ['jsx', 'typescript'],
        sourceType: 'unambiguous',
      }));
    } catch (error) {
      throw new Error(`Cannot parse ${relativeFilename}: ${error.message}`, {
        cause: error,
      });
    }

    const replacements = program.body
      .filter(
        (node) =>
          node.type === 'ImportDeclaration' ||
          (node.type === 'ExportNamedDeclaration' && node.source)
      )
      .map((node) => ({
        node,
        replacement: rewriteModuleDeclaration(node, source, ownerMaps),
      }))
      .filter(({ replacement }) => replacement !== null)
      .sort((left, right) => right.node.start - left.node.start);
    if (replacements.length === 0) continue;

    let next = source;
    for (const { node, replacement } of replacements) {
      next = `${next.slice(0, node.start)}${replacement}${next.slice(node.end)}`;
    }
    changed.push(relativeFilename);
    if (write) fs.writeFileSync(filename, next);
  }

  if (!write && changed.length > 0) {
    console.error(changed.join('\n'));
    console.error(
      `${changed.length} files import moved Plate symbols from a root entrypoint.`
    );
    process.exit(1);
  }

  console.log(
    write
      ? `Migrated ${changed.length} files to canonical Plate feature entrypoints.`
      : 'Plate root imports use canonical entrypoint owners.'
  );
  return { changed, ownerMaps, scannedCount };
};

const run = async () => {
  const write = process.argv.includes('--write');
  const ownersOnly = process.argv.includes('--owners-only');
  const rootArg = process.argv.find((arg) => arg.startsWith('--root='));
  const targetRoot = rootArg
    ? path.resolve(rootArg.slice('--root='.length))
    : repoRoot;

  if (ownersOnly && write) {
    console.error('Cannot combine --owners-only with --write.');
    process.exit(1);
  }

  await checkPlatejsEntrypointImports({
    ownersOnly,
    root: targetRoot,
    write,
  });
};

const isMain =
  process.argv[1] &&
  path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);

if (isMain) {
  await run();
}
