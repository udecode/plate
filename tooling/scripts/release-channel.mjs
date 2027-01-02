// Single source of truth for Plate's active buyer release channel
// (beta prerelease vs GA) and deterministic contract checker.
// Reads `.changeset/pre.json` to decide whether buyer surfaces must pin
// `@platejs/cli@beta` + `https://beta.platejs.org` or GA untagged `@platejs/cli` + `https://platejs.org`.

import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const DEFAULT_ROOT = resolve(fileURLToPath(new URL('../..', import.meta.url)));

export const RELEASE_CHANNELS = Object.freeze({
  beta: Object.freeze({
    apiOrigin: 'https://api.platejs.org',
    channel: 'beta',
    cliDistTag: 'beta',
    cliPackage: '@platejs/cli@beta',
    npxCli: 'npx @platejs/cli@beta',
    platePackage: 'platejs@beta',
    pnpmDlxCli: 'pnpm dlx @platejs/cli@beta',
    registryUrl: 'https://beta.platejs.org/r/{style}/{name}.json',
    siteOrigin: 'https://beta.platejs.org',
    spaceOrigin: 'https://space.platejs.org',
  }),
  ga: Object.freeze({
    apiOrigin: 'https://api.platejs.org',
    channel: 'ga',
    cliDistTag: null,
    cliPackage: '@platejs/cli',
    npxCli: 'npx @platejs/cli',
    platePackage: 'platejs',
    pnpmDlxCli: 'pnpm dlx @platejs/cli',
    registryUrl: 'https://platejs.org/r/{style}/{name}.json',
    siteOrigin: 'https://platejs.org',
    spaceOrigin: 'https://space.platejs.org',
  }),
});

export function resolveReleaseChannel(root = DEFAULT_ROOT) {
  const prePath = join(root, '.changeset/pre.json');
  if (existsSync(prePath)) {
    try {
      const pre = JSON.parse(readFileSync(prePath, 'utf-8'));
      if (pre?.mode === 'pre') {
        const tag =
          typeof pre.tag === 'string' && pre.tag.trim()
            ? pre.tag.trim()
            : 'beta';
        if (tag === 'beta') return RELEASE_CHANNELS.beta;
        return Object.freeze({
          apiOrigin: RELEASE_CHANNELS.beta.apiOrigin,
          channel: tag,
          cliDistTag: tag,
          cliPackage: `@platejs/cli@${tag}`,
          npxCli: `npx @platejs/cli@${tag}`,
          platePackage: `platejs@${tag}`,
          pnpmDlxCli: `pnpm dlx @platejs/cli@${tag}`,
          registryUrl: `https://${tag}.platejs.org/r/{style}/{name}.json`,
          siteOrigin: `https://${tag}.platejs.org`,
          spaceOrigin: RELEASE_CHANNELS.beta.spaceOrigin,
        });
      }
    } catch {
      // Fall through to GA if pre.json cannot be parsed.
    }
  }
  return RELEASE_CHANNELS.ga;
}

const BUYER_SINGLE_FILES = [
  'README.md',
  'packages/platejs/README.md',
  'packages/cli/README.md',
  'apps/www/src/lib/pricing.ts',
  'apps/www/src/app/(app)/account/account-catalog.ts',
  'apps/www/src/app/(app)/account/account-catalog-pro-core.ts',
  'apps/www/src/app/(app)/account/account-catalog-pro-platform.ts',
  'apps/www/src/app/(app)/account/account-catalog-business.ts',
];

const BUYER_SCANNED_DIRS = [
  {
    dir: 'content/docs',
    ext: /\.mdx?$/u,
    skipDirs: new Set(['content/docs/releases']),
  },
  { dir: 'skills/plate', ext: /\.md$/u, skipDirs: new Set() },
];

const CLI_INVOCATION_RE =
  /\b(?:npx|pnpm\s+dlx|bunx|yarn\s+dlx|pnpm\s+add(?:\s+(?:-D|--save-dev))?|npm\s+i(?:nstall)?(?:\s+(?:-D|--save-dev))?)\s+(@platejs\/cli(?:@[a-z0-9.-]+)?)(?=$|[\s`'")])/gu;

const PLATEJS_INSTALL_CMD_RE =
  /\b(?:pnpm\s+add|npm\s+i(?:nstall)?|bun\s+add|yarn\s+add)\b(?:\s+(?:-[A-Za-z]+|--[a-z0-9-]+))*\s+([^\n`'")|;&]+)/gu;

const PLATEJS_SPEC_RE = /(?:^|\s)(platejs(?:@[a-z0-9.-]+)?)(?=$|[\s`'")])/gu;

const CHANNEL_ENDPOINT_URL_RE =
  /https:\/\/(beta\.)?platejs\.org(?=\/(?:r|docs|pricing(?:\.md)?|llms\.txt|registry|\.well-known|terms|privacy)\b)/gu;

const SKILLS_SITE_URL_RE =
  /\bnpx\s+skills\s+add\s+(https:\/\/(?:beta\.)?platejs\.org)\b/gu;

const SHADCN_CREATE_BARE_PLATE_RE =
  /\bnpx\s+shadcn(?:@latest)?\s+create\s+(@plate\/[a-z0-9-]+)\b/gu;

const SITE_URL_CONST_RE =
  /\bPLATE_SITE_URL\s*=\s*['"](https:\/\/(?:beta\.)?platejs\.org)['"]/gu;

const ANY_BETA_ORIGIN_RE = /https:\/\/beta\.platejs\.org\b/gu;
const ANY_GA_ORIGIN_RE = /https:\/\/platejs\.org\b/u;
const PRO_IFRAME_RE = /<iframe\b[^>]*\bpro\.platejs\.org\b/iu;

const PUBLIC_SITE_URL_JSON_RE = /"PUBLIC_SITE_URL"\s*:\s*"(https:\/\/[^"]+)"/u;

function walkBuyerFiles(root, relDir, extRe, skipDirs, out) {
  const fullDir = join(root, relDir);
  if (!existsSync(fullDir)) return;
  for (const entry of readdirSync(fullDir, { withFileTypes: true }).sort(
    (a, b) => a.name.localeCompare(b.name)
  )) {
    const rel = `${relDir}/${entry.name}`;
    if (entry.isDirectory()) {
      if (skipDirs.has(rel)) continue;
      walkBuyerFiles(root, rel, extRe, skipDirs, out);
    } else if (entry.isFile() && extRe.test(entry.name)) {
      out.push(rel);
    }
  }
}

const BUYER_FILE_FAST_RE = /platejs|PLATE_SITE_URL|@plate\//iu;

export function checkBuyerReleaseChannel(root = DEFAULT_ROOT) {
  const active = resolveReleaseChannel(root);
  const errors = [];

  const wranglerPath = join(root, 'api/wrangler.jsonc');
  if (existsSync(wranglerPath)) {
    const raw = readFileSync(wranglerPath, 'utf-8');
    const match = PUBLIC_SITE_URL_JSON_RE.exec(raw);
    if (match && match[1] !== active.siteOrigin) {
      errors.push(
        `api/wrangler.jsonc sets PUBLIC_SITE_URL="${match[1]}" while active release channel is "${active.channel}" (expected "${active.siteOrigin}").`
      );
    }
  }

  const files = [];
  for (const rel of BUYER_SINGLE_FILES) {
    if (existsSync(join(root, rel))) files.push(rel);
  }
  for (const { dir, ext, skipDirs } of BUYER_SCANNED_DIRS) {
    walkBuyerFiles(root, dir, ext, skipDirs, files);
  }

  for (const rel of files) {
    const raw = readFileSync(join(root, rel), 'utf-8');
    if (!BUYER_FILE_FAST_RE.test(raw)) continue;
    const isCode = /\.[cm]?[jt]sx?$/u.test(rel);
    const isContentDoc = rel.startsWith('content/docs/');
    const checkShadcnCreate =
      (isContentDoc && !rel.endsWith('.cn.mdx')) ||
      rel === 'README.md' ||
      rel === 'packages/platejs/README.md' ||
      rel === 'packages/cli/README.md';
    const checkPlatePackageInstall =
      rel === 'README.md' ||
      rel === 'packages/platejs/README.md' ||
      rel === 'packages/cli/README.md' ||
      rel.startsWith('skills/plate/');
    const lines = raw.split(/\r?\n/u);
    for (let i = 0; i < lines.length; i += 1) {
      const line = lines[i];
      if (!BUYER_FILE_FAST_RE.test(line)) continue;
      if (isCode) {
        const trimmed = line.trim();
        if (trimmed.startsWith('//') || trimmed.startsWith('*')) continue;
      } else if (
        isContentDoc &&
        line.includes('<iframe') &&
        PRO_IFRAME_RE.test(line)
      ) {
        errors.push(
          `${rel}:${i + 1}: embeds a pro.platejs.org iframe; link /docs/pro, /docs/business, or /pricing instead.`
        );
      }

      if (line.includes('@platejs/cli')) {
        for (const match of line.matchAll(CLI_INVOCATION_RE)) {
          const found = match[1];
          if (found !== active.cliPackage) {
            errors.push(
              `${rel}:${i + 1}: CLI command uses "${found}" while active release channel is "${active.channel}" (expected "${active.cliPackage}").`
            );
          }
        }
      }

      if (checkPlatePackageInstall && line.includes('platejs')) {
        for (const cmdMatch of line.matchAll(PLATEJS_INSTALL_CMD_RE)) {
          for (const specMatch of cmdMatch[1].matchAll(PLATEJS_SPEC_RE)) {
            const found = specMatch[1];
            if (found !== active.platePackage) {
              errors.push(
                `${rel}:${i + 1}: package install command uses "${found}" while active release channel is "${active.channel}" (expected "${active.platePackage}").`
              );
            }
          }
        }
      }

      if (line.includes('PLATE_SITE_URL')) {
        for (const match of line.matchAll(SITE_URL_CONST_RE)) {
          const foundOrigin = match[1];
          if (foundOrigin !== active.siteOrigin) {
            errors.push(
              `${rel}:${i + 1}: PLATE_SITE_URL is "${foundOrigin}" while active release channel is "${active.channel}" (expected "${active.siteOrigin}").`
            );
          }
        }
      }

      if (active.channel === 'ga') {
        if (line.includes('beta.platejs.org')) {
          ANY_BETA_ORIGIN_RE.lastIndex = 0;
          if (ANY_BETA_ORIGIN_RE.test(line)) {
            ANY_BETA_ORIGIN_RE.lastIndex = 0;
            errors.push(
              `${rel}:${i + 1}: references "https://beta.platejs.org" while active release channel is "ga" (expected "${active.siteOrigin}").`
            );
          }
        }
        continue;
      }

      if (line.includes('platejs.org')) {
        for (const match of line.matchAll(CHANNEL_ENDPOINT_URL_RE)) {
          const foundOrigin = match[1]
            ? 'https://beta.platejs.org'
            : 'https://platejs.org';
          if (foundOrigin !== active.siteOrigin) {
            errors.push(
              `${rel}:${i + 1}: channel URL uses "${foundOrigin}" while active release channel is "${active.channel}" (expected "${active.siteOrigin}").`
            );
          }
        }

        if (line.includes('skills')) {
          for (const match of line.matchAll(SKILLS_SITE_URL_RE)) {
            const foundOrigin = match[1];
            if (foundOrigin !== active.siteOrigin) {
              errors.push(
                `${rel}:${i + 1}: skills site URL uses "${foundOrigin}" while active release channel is "${active.channel}" (expected "${active.siteOrigin}").`
              );
            }
          }
        }

        ANY_BETA_ORIGIN_RE.lastIndex = 0;
        if (ANY_BETA_ORIGIN_RE.test(line) && ANY_GA_ORIGIN_RE.test(line)) {
          errors.push(
            `${rel}:${i + 1}: mixes "https://beta.platejs.org" and "https://platejs.org" on the same line (active release channel is "${active.channel}").`
          );
        }
        ANY_BETA_ORIGIN_RE.lastIndex = 0;
      }

      if (checkShadcnCreate && line.includes('@plate/')) {
        for (const match of line.matchAll(SHADCN_CREATE_BARE_PLATE_RE)) {
          errors.push(
            `${rel}:${i + 1}: \`shadcn create ${match[1]}\` resolves to v53 on platejs.org while active release channel is "${active.channel}" (pass a "${active.siteOrigin}/r/..." item URL instead).`
          );
        }
      }
    }
  }

  return errors;
}

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(resolve(process.argv[1])).href
) {
  const errors = checkBuyerReleaseChannel();
  if (errors.length > 0) {
    for (const error of errors) console.error(error);
    process.exitCode = 1;
  } else {
    console.log('ok: buyer release-channel contracts verified.');
  }
}
