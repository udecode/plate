import { createHash } from 'node:crypto';
import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  writeFileSync,
} from 'node:fs';
import path from 'node:path';

export const DEFAULT_DOCS_DIR = 'content/docs';
export const DEFAULT_MANIFEST_PATH = 'tooling/cn-sync-manifest.json';

const PROTECTED_JSX_TAGS = new Set([
  'ApiReference',
  'ComponentPreview',
  'ComponentSource',
  'ProSliceInfo',
  'SpecList',
]);

// Gemini 2.5 Flash standard rates ($/1M tokens) for status cost estimates.
const FLASH_INPUT_USD_PER_M = 0.15;
const FLASH_OUTPUT_USD_PER_M = 0.6;

export function normalizeLf(text) {
  return String(text ?? '').replace(/\r\n/g, '\n');
}

export function hashContent(text) {
  return createHash('sha256').update(normalizeLf(text), 'utf-8').digest('hex');
}

export function toCnPath(enRelPath) {
  if (!enRelPath.endsWith('.mdx') || enRelPath.endsWith('.cn.mdx')) {
    throw new Error(`Expected an English .mdx path, got: ${enRelPath}`);
  }
  return `${enRelPath.slice(0, -'.mdx'.length)}.cn.mdx`;
}

function collectEnglishDocs(root, { docsDir = DEFAULT_DOCS_DIR } = {}) {
  const baseDir = path.join(root, docsDir);
  if (!existsSync(baseDir)) return [];
  const results = [];
  const walk = (dir) => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        walk(full);
      } else if (
        entry.isFile() &&
        entry.name.endsWith('.mdx') &&
        !entry.name.endsWith('.cn.mdx')
      ) {
        results.push(path.relative(root, full).split(path.sep).join('/'));
      }
    }
  };
  walk(baseDir);
  return results.sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
}

export function readManifest(root, manifestPath = DEFAULT_MANIFEST_PATH) {
  const full = path.join(root, manifestPath);
  if (!existsSync(full)) {
    return { entries: {}, model: null, version: 1 };
  }
  try {
    const parsed = JSON.parse(readFileSync(full, 'utf-8'));
    if (!parsed || typeof parsed !== 'object') {
      return { entries: {}, model: null, version: 1 };
    }
    return {
      entries:
        parsed.entries && typeof parsed.entries === 'object'
          ? parsed.entries
          : {},
      model: typeof parsed.model === 'string' ? parsed.model : null,
      version: 1,
    };
  } catch {
    return { entries: {}, model: null, version: 1 };
  }
}

export function writeManifest(
  root,
  manifest,
  manifestPath = DEFAULT_MANIFEST_PATH
) {
  const full = path.join(root, manifestPath);
  mkdirSync(path.dirname(full), { recursive: true });
  const sortedEntries = Object.fromEntries(
    Object.entries(manifest.entries ?? {}).sort(([a], [b]) =>
      a < b ? -1 : a > b ? 1 : 0
    )
  );
  const payload = {
    entries: sortedEntries,
    model: manifest.model ?? null,
    updatedAt: new Date().toISOString(),
    version: 1,
  };
  writeFileSync(full, `${JSON.stringify(payload, null, 2)}\n`, 'utf-8');
}

function extractFrontmatterRoutes(source) {
  const lf = normalizeLf(source);
  if (!lf.startsWith('---\n')) return [];
  const end = lf.indexOf('\n---\n', 4);
  if (end === -1) return [];
  const fm = lf.slice(4, end);
  const routes = [];
  for (const line of fm.split('\n')) {
    const match = /^\s*-?\s*route:\s*(.+?)\s*$/u.exec(line);
    if (match) routes.push(match[1]);
  }
  return routes;
}

function countFencedBlocks(source) {
  const lines = normalizeLf(source).split('\n');
  let count = 0;
  let openChar = null;
  let openLen = 0;
  for (const line of lines) {
    if (!openChar) {
      const m = /^[ \t]{0,3}(`{3,}|~{3,})/u.exec(line);
      if (m) {
        openChar = m[1][0];
        openLen = m[1].length;
        count += 1;
      }
    } else {
      const closeRe = new RegExp(
        `^[ \\t]{0,3}${openChar}{${openLen},}[ \\t]*$`,
        'u'
      );
      if (closeRe.test(line)) {
        openChar = null;
        openLen = 0;
      }
    }
  }
  return { count, unclosed: openChar !== null };
}

export function protectMdx(enSource) {
  const lines = normalizeLf(enSource).split('\n');
  const blocks = [];
  const out = [];

  let i = 0;
  while (i < lines.length) {
    const line = lines[i];

    // 1. Fenced code block (``` or ~~~)
    const fenceMatch = /^[ \t]{0,3}(`{3,}|~{3,})/u.exec(line);
    if (fenceMatch) {
      const char = fenceMatch[1][0];
      const len = fenceMatch[1].length;
      const closeRe = new RegExp(`^[ \\t]{0,3}${char}{${len},}[ \\t]*$`, 'u');
      const start = i;
      i += 1;
      while (i < lines.length && !closeRe.test(lines[i])) {
        i += 1;
      }
      const end = i < lines.length ? i : lines.length - 1;
      const raw = lines.slice(start, end + 1).join('\n');
      const token = `@@PLATE_CODE_${blocks.length}@@`;
      blocks.push({ kind: 'code', raw, token });
      out.push(token);
      i = end + 1;
      continue;
    }

    // 2. Standalone self-closing JSX component block
    const jsxStart = /^[ \t]*<([A-Z][A-Za-z0-9]*)\b/u.exec(line);
    if (jsxStart && PROTECTED_JSX_TAGS.has(jsxStart[1])) {
      const start = i;
      let j = i;
      let foundSelfClose = false;
      while (j < lines.length && j - start <= 24) {
        if (/\/\s*>[ \t]*$/u.test(lines[j])) {
          foundSelfClose = true;
          break;
        }
        if (j > start && /^[ \t]*</u.test(lines[j])) {
          break;
        }
        j += 1;
      }
      if (foundSelfClose) {
        const raw = lines.slice(start, j + 1).join('\n');
        const token = `@@PLATE_JSX_${blocks.length}@@`;
        blocks.push({ kind: 'jsx', raw, token });
        out.push(token);
        i = j + 1;
        continue;
      }
    }

    out.push(line);
    i += 1;
  }

  return {
    blocks,
    protectedText: out.join('\n'),
  };
}

export function restoreMdx(translatedProtected, state) {
  let result = normalizeLf(translatedProtected);
  for (const block of state.blocks) {
    result = result.replace(block.token, () => block.raw);
  }
  return result;
}

export function validateTranslatedMdx({
  enSource,
  rawTranslated,
  restored,
  relPath,
  state,
}) {
  const errors = [];
  const raw = normalizeLf(rawTranslated).trim();
  if (!raw) {
    return { errors: ['empty translation output'], ok: false };
  }

  for (const block of state.blocks) {
    const parts = raw.split(block.token);
    const occurrences = parts.length - 1;
    if (occurrences !== 1) {
      errors.push(
        `placeholder ${block.token} appeared ${occurrences} times (expected 1)`
      );
    }
  }

  if (/@@PLATE_(?:CODE|JSX)_\d+@@/u.test(restored)) {
    errors.push('unrestored @@PLATE_*@@ placeholder left in output');
  }

  const enFences = countFencedBlocks(enSource);
  const cnFences = countFencedBlocks(restored);
  if (cnFences.unclosed) {
    errors.push('unclosed fenced code block in translated output');
  }
  if (enFences.count !== cnFences.count) {
    errors.push(
      `fenced code block count mismatch (EN ${enFences.count} vs CN ${cnFences.count})`
    );
  }

  const enLf = normalizeLf(enSource);
  const cnLf = normalizeLf(restored);
  if (enLf.startsWith('---\n')) {
    if (!cnLf.startsWith('---\n') || !cnLf.includes('\n---\n', 4)) {
      errors.push('missing or unclosed YAML frontmatter');
    } else {
      const enRoutes = extractFrontmatterRoutes(enLf);
      const cnRoutes = extractFrontmatterRoutes(cnLf);
      for (const route of enRoutes) {
        if (!cnRoutes.includes(route)) {
          errors.push(`frontmatter route missing or modified: ${route}`);
        }
      }
    }
  }

  const isPliteOrPerf =
    relPath.startsWith('content/docs/plite/') || /performance/iu.test(relPath);
  if (!isPliteOrPerf) {
    for (const [label, re] of [
      ['Plite', /\bPlite\b/u],
      ['plitejs', /\bplitejs\b/u],
      ['Plate Plus', /\bPlate Plus\b/iu],
    ]) {
      if (re.test(cnLf) && !re.test(enLf)) {
        errors.push(`forbidden brand term introduced: ${label}`);
      }
    }
  }

  const enProseChars = state.protectedText
    .replace(/@@PLATE_(?:CODE|JSX)_\d+@@/gu, '')
    .trim().length;
  const cnProseChars = raw
    .replace(/@@PLATE_(?:CODE|JSX)_\d+@@/gu, '')
    .trim().length;
  if (enProseChars >= 200 && cnProseChars < Math.floor(enProseChars * 0.15)) {
    errors.push(
      `translation looks truncated (${cnProseChars} chars vs ${enProseChars} EN prose chars)`
    );
  }

  return { errors, ok: errors.length === 0 };
}

export function scanDocsStatus(
  root,
  {
    docsDir = DEFAULT_DOCS_DIR,
    filter = null,
    includePlite = false,
    manifest = null,
    manifestPath = DEFAULT_MANIFEST_PATH,
  } = {}
) {
  const loadedManifest = manifest ?? readManifest(root, manifestPath);
  const allEn = collectEnglishDocs(root, { docsDir }).filter((relPath) => {
    if (!includePlite && relPath.startsWith(`${docsDir}/plite/`)) return false;
    if (filter && !relPath.includes(filter)) return false;
    return true;
  });

  const items = [];
  let missingCount = 0;
  let staleCount = 0;
  let upToDateCount = 0;
  let pendingRawChars = 0;
  let pendingProseChars = 0;

  for (const enRelPath of allEn) {
    const cnRelPath = toCnPath(enRelPath);
    const enSource = readFileSync(path.join(root, enRelPath), 'utf-8');
    const enSha256 = hashContent(enSource);
    const cnFull = path.join(root, cnRelPath);
    const cnExists = existsSync(cnFull);
    const entry = loadedManifest.entries?.[enRelPath];

    let state = 'missing';
    if (cnExists) {
      state = entry?.enSha256 === enSha256 ? 'upToDate' : 'stale';
    }

    const protectedMdx = protectMdx(enSource);
    const proseChars = protectedMdx.protectedText.length;

    if (state === 'missing') missingCount += 1;
    else if (state === 'stale') staleCount += 1;
    else upToDateCount += 1;

    if (state !== 'upToDate') {
      pendingRawChars += enSource.length;
      pendingProseChars += proseChars;
    }

    items.push({
      cnRelPath,
      enRelPath,
      enSha256,
      proseChars,
      rawChars: enSource.length,
      state,
    });
  }

  const estInputTokens = Math.ceil(pendingProseChars / 4);
  const estOutputTokens = Math.ceil(pendingProseChars / 3.5);
  const estCostUsd =
    (estInputTokens / 1_000_000) * FLASH_INPUT_USD_PER_M +
    (estOutputTokens / 1_000_000) * FLASH_OUTPUT_USD_PER_M;

  return {
    estCostUsd: Number(estCostUsd.toFixed(4)),
    estInputTokens,
    estOutputTokens,
    items,
    missingCount,
    pendingCount: missingCount + staleCount,
    pendingProseChars,
    pendingRawChars,
    staleCount,
    total: items.length,
    upToDateCount,
  };
}

export function initManifestFromExisting(
  root,
  {
    docsDir = DEFAULT_DOCS_DIR,
    includePlite = false,
    manifestPath = DEFAULT_MANIFEST_PATH,
  } = {}
) {
  const manifest = readManifest(root, manifestPath);
  const allEn = collectEnglishDocs(root, { docsDir }).filter(
    (relPath) => includePlite || !relPath.startsWith(`${docsDir}/plite/`)
  );
  let stamped = 0;
  const now = new Date().toISOString();
  for (const enRelPath of allEn) {
    const cnRelPath = toCnPath(enRelPath);
    const cnFull = path.join(root, cnRelPath);
    if (!existsSync(cnFull)) continue;
    const enSha256 = hashContent(
      readFileSync(path.join(root, enRelPath), 'utf-8')
    );
    const cnSha256 = hashContent(readFileSync(cnFull, 'utf-8'));
    manifest.entries[enRelPath] = { cnSha256, enSha256, updatedAt: now };
    stamped += 1;
  }
  writeManifest(root, manifest, manifestPath);
  return { stamped, total: allEn.length };
}
