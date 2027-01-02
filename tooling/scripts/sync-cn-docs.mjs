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
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  DEFAULT_MANIFEST_PATH,
  hashContent,
  initManifestFromExisting,
  normalizeLf,
  protectMdx,
  readManifest,
  restoreMdx,
  scanDocsStatus,
  toCnPath,
  validateTranslatedMdx,
  writeManifest,
} from './sync-cn-docs-mdx.mjs';

export {
  hashContent,
  initManifestFromExisting,
  protectMdx,
  restoreMdx,
  scanDocsStatus,
  toCnPath,
  validateTranslatedMdx,
};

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
      model: cli.model ?? 'gemini-flash-latest',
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
  '4. Keep brand names exact: Plate, Plate Pro, Plate Business, Space, Paper. Never introduce "Plite", "plitejs", or "Plate Plus".',
  '5. Return ONLY the translated MDX document with no outer markdown fence or commentary.',
].join('\n');

function stripOuterFence(text) {
  const trimmed = normalizeLf(text).trim();
  const m = /^```(?:mdx|markdown|md)?\n([\s\S]*)\n```$/u.exec(trimmed);
  return m ? m[1] : trimmed;
}

async function translateProtectedMdx(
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
      'No translation API key found. Set GEMINI_API_KEY (default gemini-flash-latest), OPENROUTER_API_KEY, or OPENAI_API_KEY.'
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
