#!/usr/bin/env node
// Batch EN -> CN MDX documentation translator with SHA-256 manifest tracking,
// deterministic code-fence & JSX-tag protection, and post-translation guards.
//
// Usage:
//   node tooling/scripts/sync-cn-docs.mjs                      # status report + Flash cost estimate
//   node tooling/scripts/sync-cn-docs.mjs --status --json      # machine-readable status
//   node tooling/scripts/sync-cn-docs.mjs --init-manifest      # stamp hashes for existing .cn.mdx twins
//   node tooling/scripts/sync-cn-docs.mjs --write --dry-run    # preview files that would translate
//   node tooling/scripts/sync-cn-docs.mjs --write [--filter <prefix>] [--limit <n>] [--concurrency 6] [--verify]

import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  writeFileSync,
} from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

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

export function collectEnglishDocs(root, { docsDir = DEFAULT_DOCS_DIR } = {}) {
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

export function resolveProviderConfig(env = process.env, cli = {}) {
  const provider =
    cli.provider ??
    (env.GEMINI_API_KEY
      ? 'gemini'
      : env.OPENROUTER_API_KEY
        ? 'openrouter'
        : env.OPENAI_API_KEY
          ? 'openai'
          : null);

  if (!provider) {
    return null;
  }

  if (provider === 'gemini') {
    const apiKey = env.GEMINI_API_KEY;
    if (!apiKey) return null;
    return {
      apiKey,
      model: cli.model ?? 'gemini-2.5-flash',
      provider: 'gemini',
    };
  }
  if (provider === 'openrouter') {
    const apiKey = env.OPENROUTER_API_KEY;
    if (!apiKey) return null;
    return {
      apiKey,
      model: cli.model ?? 'google/gemini-2.5-flash',
      provider: 'openrouter',
    };
  }
  if (provider === 'openai') {
    const apiKey = env.OPENAI_API_KEY;
    if (!apiKey) return null;
    return {
      apiKey,
      model: cli.model ?? 'gpt-4o-mini',
      provider: 'openai',
    };
  }
  throw new Error(`Unsupported provider: ${provider}`);
}

const SYSTEM_PROMPT = [
  'You translate Plate documentation MDX files from English into concise, natural Simplified Chinese.',
  'Hard rules:',
  '1. Preserve every placeholder token matching @@PLATE_CODE_<n>@@ or @@PLATE_JSX_<n>@@ verbatim, on its own line, in the exact same order.',
  '2. Preserve all MDX/JSX tags (<Steps>, <PackageInfo>, <Callout>, etc.), Markdown table columns, headings hierarchy, inline `code` identifiers, CLI commands, package names, and URLs verbatim.',
  '3. In YAML frontmatter (--- ... ---), translate only title and description values (and docs[*].title if present). Never change YAML keys, route values, or links.',
  '4. Keep brand names exact: Plate, Plate Pro, Plate Business, Potion, Paper. Never introduce "Plite", "plitejs", or "Plate Plus".',
  '5. Return ONLY the translated MDX document with no outer markdown fence or commentary.',
].join('\n');

function stripOuterFence(text) {
  const trimmed = normalizeLf(text).trim();
  const m = /^```(?:mdx|markdown|md)?\n([\s\S]*)\n```$/u.exec(trimmed);
  return m ? m[1] : trimmed;
}

export async function translateProtectedMdx(
  protectedText,
  providerConfig,
  { fetchImpl = globalThis.fetch } = {}
) {
  const { apiKey, model, provider } = providerConfig;
  if (provider === 'gemini') {
    const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent?key=${encodeURIComponent(apiKey)}`;
    const res = await fetchImpl(url, {
      body: JSON.stringify({
        contents: [{ parts: [{ text: protectedText }], role: 'user' }],
        generationConfig: { temperature: 0.1 },
        systemInstruction: { parts: [{ text: SYSTEM_PROMPT }] },
      }),
      headers: { 'Content-Type': 'application/json' },
      method: 'POST',
    });
    if (!res.ok) {
      const body = await res.text();
      throw new Error(`Gemini API ${res.status}: ${body.slice(0, 300)}`);
    }
    const json = await res.json();
    const text =
      json?.candidates?.[0]?.content?.parts
        ?.map((part) => part?.text ?? '')
        .join('') ?? '';
    return stripOuterFence(text);
  }

  const endpoint =
    provider === 'openrouter'
      ? 'https://openrouter.ai/api/v1/chat/completions'
      : 'https://api.openai.com/v1/chat/completions';
  const res = await fetchImpl(endpoint, {
    body: JSON.stringify({
      messages: [
        { content: SYSTEM_PROMPT, role: 'system' },
        { content: protectedText, role: 'user' },
      ],
      model,
      temperature: 0.1,
    }),
    headers: {
      Authorization: `Bearer ${apiKey}`,
      'Content-Type': 'application/json',
    },
    method: 'POST',
  });
  if (!res.ok) {
    const body = await res.text();
    throw new Error(`${provider} API ${res.status}: ${body.slice(0, 300)}`);
  }
  const json = await res.json();
  const text = json?.choices?.[0]?.message?.content ?? '';
  return stripOuterFence(text);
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

function parseArgs(argv) {
  const opts = {
    concurrency: 6,
    dryRun: false,
    filter: null,
    includePlite: false,
    initManifest: false,
    json: false,
    limit: null,
    manifestPath: DEFAULT_MANIFEST_PATH,
    model: null,
    provider: null,
    root: process.cwd(),
    verify: false,
    write: false,
  };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--status') continue;
    if (arg === '--write') opts.write = true;
    else if (arg === '--dry-run') opts.dryRun = true;
    else if (arg === '--json') opts.json = true;
    else if (arg === '--init-manifest') opts.initManifest = true;
    else if (arg === '--include-plite') opts.includePlite = true;
    else if (arg === '--verify') opts.verify = true;
    else if (arg === '--filter') {
      i += 1;
      opts.filter = argv[i] ?? null;
    } else if (arg === '--limit') {
      i += 1;
      opts.limit = Number(argv[i]) || null;
    } else if (arg === '--concurrency') {
      i += 1;
      opts.concurrency = Math.max(1, Math.min(16, Number(argv[i]) || 6));
    } else if (arg === '--model') {
      i += 1;
      opts.model = argv[i] ?? null;
    } else if (arg === '--provider') {
      i += 1;
      opts.provider = argv[i] ?? null;
    } else if (arg === '--root') {
      i += 1;
      opts.root = path.resolve(argv[i] ?? '.');
    } else if (arg === '--manifest') {
      i += 1;
      opts.manifestPath = argv[i] ?? opts.manifestPath;
    } else if (arg === '--help' || arg === '-h') {
      console.log(
        'Usage: node tooling/scripts/sync-cn-docs.mjs [--status] [--json] [--init-manifest] [--write [--dry-run] [--filter <substr>] [--limit <n>] [--concurrency <n>] [--provider gemini|openrouter|openai] [--model <name>] [--include-plite] [--verify]]'
      );
      process.exit(0);
    } else {
      throw new Error(`Unknown option: ${arg}`);
    }
  }
  return opts;
}

async function runPool(items, concurrency, worker) {
  const results = new Array(items.length);
  let next = 0;
  const runners = Array.from(
    { length: Math.min(concurrency, items.length) },
    async () => {
      while (next < items.length) {
        const idx = next;
        next += 1;
        results[idx] = await worker(items[idx], idx);
      }
    }
  );
  await Promise.all(runners);
  return results;
}

async function main(argv) {
  const opts = parseArgs(argv);

  if (opts.initManifest) {
    const res = initManifestFromExisting(opts.root, {
      includePlite: opts.includePlite,
      manifestPath: opts.manifestPath,
    });
    console.log(
      `Stamped ${res.stamped}/${res.total} existing EN->CN pairs in ${opts.manifestPath}.`
    );
    return;
  }

  const status = scanDocsStatus(opts.root, {
    filter: opts.filter,
    includePlite: opts.includePlite,
    manifestPath: opts.manifestPath,
  });

  if (!opts.write) {
    if (opts.json) {
      console.log(JSON.stringify(status, null, 2));
      return;
    }
    console.log(
      `CN docs status: ${status.upToDateCount}/${status.total} up-to-date, ${status.staleCount} stale, ${status.missingCount} missing.`
    );
    console.log(
      `Pending prose: ${status.pendingProseChars.toLocaleString()} chars (~${status.estInputTokens.toLocaleString()} input tokens, est. $${status.estCostUsd.toFixed(4)} on Gemini 2.5 Flash; raw ${status.pendingRawChars.toLocaleString()} chars before code-fence stripping).`
    );
    const pending = status.items.filter((item) => item.state !== 'upToDate');
    for (const item of pending.slice(0, 20)) {
      console.log(`  [${item.state}] ${item.enRelPath}`);
    }
    if (pending.length > 20) {
      console.log(`  ... and ${pending.length - 20} more.`);
    }
    return;
  }

  let pending = status.items.filter((item) => item.state !== 'upToDate');
  if (opts.limit && opts.limit > 0) {
    pending = pending.slice(0, opts.limit);
  }

  if (pending.length === 0) {
    console.log('All selected CN docs are already up to date.');
    return;
  }

  if (opts.dryRun) {
    console.log(`Dry run: would translate ${pending.length} files:`);
    for (const item of pending) {
      console.log(
        `  [${item.state}] ${item.enRelPath} -> ${item.cnRelPath} (${item.proseChars} prose chars)`
      );
    }
    return;
  }

  const providerConfig = resolveProviderConfig(process.env, opts);
  if (!providerConfig) {
    throw new Error(
      'No translation API key found. Set GEMINI_API_KEY (default gemini-2.5-flash), OPENROUTER_API_KEY, or OPENAI_API_KEY.'
    );
  }

  console.log(
    `Translating ${pending.length} docs via ${providerConfig.provider}/${providerConfig.model} (concurrency=${opts.concurrency})...`
  );
  const manifest = readManifest(opts.root, opts.manifestPath);
  manifest.model = `${providerConfig.provider}/${providerConfig.model}`;

  let okCount = 0;
  const failures = [];

  await runPool(pending, opts.concurrency, async (item) => {
    const enSource = readFileSync(
      path.join(opts.root, item.enRelPath),
      'utf-8'
    );
    const state = protectMdx(enSource);

    let lastErrors = [];
    for (let attempt = 1; attempt <= 2; attempt += 1) {
      try {
        const rawTranslated = await translateProtectedMdx(
          state.protectedText,
          providerConfig
        );
        const restored = `${restoreMdx(rawTranslated, state).trimEnd()}\n`;
        const validation = validateTranslatedMdx({
          enSource,
          rawTranslated,
          relPath: item.enRelPath,
          restored,
          state,
        });
        if (validation.ok) {
          const cnFull = path.join(opts.root, item.cnRelPath);
          mkdirSync(path.dirname(cnFull), { recursive: true });
          writeFileSync(cnFull, restored, 'utf-8');
          manifest.entries[item.enRelPath] = {
            cnSha256: hashContent(restored),
            enSha256: item.enSha256,
            updatedAt: new Date().toISOString(),
          };
          writeManifest(opts.root, manifest, opts.manifestPath);
          okCount += 1;
          console.log(`  ok [${okCount}/${pending.length}] ${item.cnRelPath}`);
          return;
        }
        lastErrors = validation.errors;
      } catch (error) {
        lastErrors = [error instanceof Error ? error.message : String(error)];
      }
    }
    failures.push({ errors: lastErrors, file: item.enRelPath });
    console.error(`  FAIL ${item.enRelPath}: ${lastErrors.join('; ')}`);
  });

  console.log(
    `Done: ${okCount} translated, ${failures.length} failed. Manifest saved to ${opts.manifestPath}.`
  );

  if (opts.verify && okCount > 0) {
    const checks = [
      ['pnpm', ['--filter', 'www', 'build:source']],
      ['pnpm', ['check', 'plate-brand']],
      ['node', ['tooling/scripts/check-plate-doc-code-contracts.mjs']],
    ];
    for (const [cmd, args] of checks) {
      const res = spawnSync(cmd, args, { cwd: opts.root, stdio: 'inherit' });
      if (res.status !== 0) {
        process.exit(res.status ?? 1);
      }
    }
  }

  if (failures.length > 0) {
    process.exit(1);
  }
}

const isEntrypoint =
  process.argv[1] &&
  path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);

if (isEntrypoint) {
  main(process.argv.slice(2)).catch((error) => {
    console.error(error instanceof Error ? error.message : String(error));
    process.exit(1);
  });
}
