import {
  existsSync,
  mkdirSync,
  promises as fs,
  readFileSync,
  renameSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import path from 'node:path';

import { collectWorkspacePlateExportsWithMeta } from '../../../../tooling/scripts/plate-public-exports.mjs';
import { resolveWwwCacheDir } from './docs-source-freshness.mjs';
import {
  extractCodeFences,
  extractFenceImportsFast,
  extractFenceImportsTs,
  type FenceImportSpec,
  REMOVED_REGISTRY_KIT_PREFIX,
} from './fence-imports.mts';
import {
  APP_ROOT,
  ARCHIVE_DOC_PREFIX_REGEX,
  assert,
  collectSourceFiles,
  CONTENT_DIR,
  getContentMdxFiles,
  getSkillMdFiles,
  readCachedFile,
  registry,
  REPO_ROOT,
  SKILLS_PLATE_DIR,
} from './shared.mts';

export { extractFenceImportsFast, type FenceImportSpec };

const PLATE_EXPORTS_CACHE_SCHEMA_VERSION = 1;
const CLI_CODEMOD_DIR = path.join(REPO_ROOT, 'packages/cli/src/codemod');
const PLATE_REGISTRY_ITEM_REGEX = /@plate\/([a-z0-9][a-z0-9-]*)/gu;
const LEGACY_UDECODE_PLATE_REGEX = /^@udecode\/plate(?:\/|-|$)/;

const SKILL_ENTRY_MAX_BYTES = 5 * 1024;
const SKILL_REFERENCE_MAX_BYTES = Math.round(4.5 * 1024);
const SKILL_TOTAL_MAX_BYTES = 24 * 1024;

function loadCachedWorkspacePlateExports(repoRoot: string) {
  const cachePath = path.join(
    resolveWwwCacheDir(APP_ROOT),
    'plate-public-exports.json'
  );
  const anchorFiles = [
    'tooling/scripts/plate-public-exports.mjs',
    'tooling/scripts/plate-public-exports/resolve.mjs',
    'tooling/scripts/plate-public-exports/summarize-file.mjs',
    'packages/platejs/package.json',
    'packages/platejs/scripts/subpath-source-map.json',
  ];

  const statEntry = (relPath: string) => {
    try {
      const st = statSync(path.join(repoRoot, relPath));
      return `${st.size}:${st.mtimeMs}`;
    } catch {
      return null;
    }
  };

  if (existsSync(cachePath)) {
    try {
      const stamp = JSON.parse(readFileSync(cachePath, 'utf-8')) as {
        exportsByEntrypoint?: Record<string, string[]>;
        schemaVersion?: number;
        stats?: Record<string, string>;
      };
      if (
        stamp.schemaVersion === PLATE_EXPORTS_CACHE_SCHEMA_VERSION &&
        stamp.stats &&
        stamp.exportsByEntrypoint
      ) {
        let fresh = true;
        for (const relPath of anchorFiles) {
          if (!(relPath in stamp.stats)) {
            fresh = false;
            break;
          }
        }
        if (fresh) {
          for (const [relPath, expectedStat] of Object.entries(stamp.stats)) {
            if (statEntry(relPath) !== expectedStat) {
              fresh = false;
              break;
            }
          }
        }
        if (fresh) {
          return new Map(
            Object.entries(stamp.exportsByEntrypoint).map(([spec, names]) => [
              spec,
              new Set(names),
            ])
          );
        }
      }
    } catch {
      // Rebuild on malformed cache.
    }
  }

  const { exportsByEntrypoint, readFiles } =
    collectWorkspacePlateExportsWithMeta(repoRoot);
  const stats: Record<string, string> = {};
  for (const relPath of new Set([...anchorFiles, ...readFiles])) {
    const value = statEntry(relPath);
    if (value !== null) stats[relPath] = value;
  }

  try {
    mkdirSync(path.dirname(cachePath), { recursive: true });
    const tempPath = `${cachePath}.${process.pid}.tmp`;
    writeFileSync(
      tempPath,
      `${JSON.stringify({
        exportsByEntrypoint: Object.fromEntries(
          [...exportsByEntrypoint].map(([spec, names]) => [spec, [...names]])
        ),
        schemaVersion: PLATE_EXPORTS_CACHE_SCHEMA_VERSION,
        stats,
      })}\n`
    );
    renameSync(tempPath, cachePath);
  } catch {
    // Cache writes are best-effort.
  }

  return exportsByEntrypoint;
}

export async function checkPlateDocCodeImports() {
  const symbolsByEntrypoint = loadCachedWorkspacePlateExports(REPO_ROOT);

  const allDocFiles = await getContentMdxFiles();
  const docFiles = allDocFiles.filter((fullPath) => {
    const rel = path.relative(CONTENT_DIR, fullPath).replaceAll('\\', '/');
    return !ARCHIVE_DOC_PREFIX_REGEX.test(rel);
  });
  const skillFiles = await getSkillMdFiles();
  const findings: string[] = [];

  for (const fullPath of [...docFiles, ...skillFiles]) {
    const rel = path.relative(REPO_ROOT, fullPath).replaceAll('\\', '/');
    const source = await readCachedFile(fullPath);

    for (const { code, meta } of extractCodeFences(source)) {
      if (/\bdont\b/.test(meta)) continue;

      const specs =
        extractFenceImportsFast(code) ?? (await extractFenceImportsTs(code));

      for (const stmt of specs) {
        const { specifier } = stmt;

        if (specifier.startsWith(REMOVED_REGISTRY_KIT_PREFIX)) {
          findings.push(
            `${rel}: removed v53 registry kit import "${specifier}" (use "@/components/editor/<name>")`
          );
          continue;
        }

        if (LEGACY_UDECODE_PLATE_REGEX.test(specifier)) {
          findings.push(
            `${rel}: legacy "@udecode/plate*" import "${specifier}" (use "platejs" subpaths)`
          );
          continue;
        }

        if (
          (specifier !== 'platejs' && !specifier.startsWith('platejs/')) ||
          specifier === 'platejs/package.json'
        ) {
          continue;
        }

        const exportedSymbols = symbolsByEntrypoint.get(specifier);
        if (!exportedSymbols) {
          findings.push(`${rel}: unknown platejs entrypoint "${specifier}"`);
          continue;
        }

        if (
          stmt.kind === 'import' &&
          stmt.defaultName &&
          !exportedSymbols.has('default')
        ) {
          findings.push(
            `${rel}: "${specifier}" has no default export ("${stmt.defaultName}")`
          );
        }

        for (const importedName of stmt.namedBindings) {
          if (!exportedSymbols.has(importedName)) {
            findings.push(
              `${rel}: "${importedName}" is not exported from "${specifier}"`
            );
          }
        }
      }
    }
  }

  assert(
    findings.length === 0,
    `Plate docs/skills import-export parity check found ${findings.length} violation(s):\n${findings
      .map((line) => `- ${line}`)
      .join('\n')}`
  );
}

export async function checkPlateRegistryRefs() {
  const knownItems = new Set(registry.items.map((item) => item.name));
  const allDocFiles = await getContentMdxFiles();
  const enDocFiles = allDocFiles.filter((fullPath) => {
    const rel = path.relative(CONTENT_DIR, fullPath).replaceAll('\\', '/');
    return !rel.endsWith('.cn.mdx') && !ARCHIVE_DOC_PREFIX_REGEX.test(rel);
  });
  const skillFiles = await getSkillMdFiles();
  const cliCodemodFiles = await collectSourceFiles(CLI_CODEMOD_DIR, ['.ts']);
  const findings: string[] = [];

  for (const fullPath of [...enDocFiles, ...skillFiles, ...cliCodemodFiles]) {
    const rel = path.relative(REPO_ROOT, fullPath).replaceAll('\\', '/');
    const source = await readCachedFile(fullPath);

    for (const [lineIndex, line] of source.split('\n').entries()) {
      for (const match of line.matchAll(PLATE_REGISTRY_ITEM_REGEX)) {
        const itemName = match[1];
        if (!knownItems.has(itemName)) {
          findings.push(
            `${rel}:${lineIndex + 1}: references unknown Plate registry item "@plate/${itemName}"`
          );
        }
      }
    }
  }

  assert(
    findings.length === 0,
    `Plate registry item reference check found ${findings.length} violation(s):\n${findings
      .map((line) => `- ${line}`)
      .join('\n')}`
  );
}

export async function checkSkillByteBudgets() {
  const findings: string[] = [];
  let totalBytes = 0;

  const entryPath = path.join(SKILLS_PLATE_DIR, 'SKILL.md');
  const entrySource = await readCachedFile(entryPath);
  const entryBytes = Buffer.byteLength(entrySource, 'utf-8');
  totalBytes += entryBytes;

  if (entryBytes > SKILL_ENTRY_MAX_BYTES) {
    findings.push(
      `skills/plate/SKILL.md is ${entryBytes} bytes (max ${SKILL_ENTRY_MAX_BYTES} bytes)`
    );
  }

  const refsDir = path.join(SKILLS_PLATE_DIR, 'references');
  const rawRefEntries = await fs.readdir(refsDir, { withFileTypes: true });
  const refEntries = rawRefEntries
    .filter((entry) => entry.isFile() && entry.name.endsWith('.md'))
    .sort((a, b) => a.name.localeCompare(b.name));
  const skillsDocPath = path.join(CONTENT_DIR, 'agents/skills.mdx');
  const skillsDocSource = await readCachedFile(skillsDocPath);

  for (const entry of refEntries) {
    const refPath = path.join(refsDir, entry.name);
    const refSource = await readCachedFile(refPath);
    const refBytes = Buffer.byteLength(refSource, 'utf-8');
    totalBytes += refBytes;

    if (refBytes > SKILL_REFERENCE_MAX_BYTES) {
      findings.push(
        `skills/plate/references/${entry.name} is ${refBytes} bytes (max ${SKILL_REFERENCE_MAX_BYTES} bytes)`
      );
    }

    const refRel = `references/${entry.name}`;
    if (!entrySource.includes(refRel)) {
      findings.push(`skills/plate/SKILL.md omits reference guide "${refRel}"`);
    }
    if (!skillsDocSource.includes(refRel)) {
      findings.push(
        `content/docs/agents/skills.mdx omits reference guide "${refRel}"`
      );
    }
  }

  if (totalBytes > SKILL_TOTAL_MAX_BYTES) {
    findings.push(
      `skills/plate/ total is ${totalBytes} bytes (max ${SKILL_TOTAL_MAX_BYTES} bytes)`
    );
  }

  assert(
    findings.length === 0,
    `Plate consumer skill check found ${findings.length} violation(s):\n${findings
      .map((line) => `- ${line}`)
      .join('\n')}`
  );
}
