#!/usr/bin/env node
// Zero-baseline brand & commercial-docs boundary gate:
// 1. Plite/plitejs belongs in /docs/plite (and explicit engine-comparison or
//    benchmark caveats), never in homepage, pricing, account, sink, registry
//    demos, or general Plate docs.
// 2. Internal codenames ("Plate v2", "Space v2", "Potion v2", "Paper v2", "v2 beta") belong
//    only in release/changelog history, never in live product UI, docs, or skills.
// 3. Public Pro/Business docs (`content/docs/{pro,business}/`, `skills/plate/`)
//    stay buyer-facing (outcomes + short quickstart) and never leak internal
//    implementation blueprints (SQL table names, receipt prefixes, probe IDs,
//    sub-policy/hook internals, internal Worker routes/filenames, or low-level
//    recipes), which belong in paid private README.md manuals behind PLATE_API_KEY.
// 4. Template apps (`private-apps/{space,paper,agent}`) reuse Plate's canonical
//    `PlateAiIcon` (2 dots + plate) for brand logos, headers, login screens, and
//    favicons; legacy rainbow gradients, flask SVGs, and bespoke template logos
//    are banned.
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { MATERIALIZED_PRIVATE_APP_RE } from './private-files.mjs';
import { templateWebAbs, templateWebRel } from './template-layout.mjs';

const REPO_ROOT = fileURLToPath(new URL('../..', import.meta.url));
const PLITE_MENTION_RE = /\bplite(?:js)?\b/iu;
const V2_CODENAME_RE = /\b(?:plate|space|potion|paper)\s+v2\b|\bv2\s+beta\b/iu;
const PRELAUNCH_COMMERCIAL_COPY_RE =
  /\b(?:early[- ]access|beta\s+rates?|coming[- ]soon)\b|早期访问|Beta\s*(?:优惠)?价|抢先体验/iu;
const MAX_COMMERCIAL_BULLET_WORDS = 55;
const MAX_COMMERCIAL_BULLET_COMMAS = 8;
const CODE_SPAN_RE = /\\.|(?<!`)(`+)(?!`).*?(?<!`)\1(?!`)/gu;

const WRITING_SLOP_RULES = [
  ['long dash', /[‒-―⸺⸻﹘]/u],
  ['hyphen as dash', /(?<=\S) --? (?=\S)/u],
  ['curly quote', /[‘’“”]/u],
  ['the word "seam"', /\bseams?\b/iu],
  [
    'filler phrase',
    /\b(?:in order to|due to the fact that|it is important to note)\b/iu,
  ],
  [
    'AI vocabulary',
    /\b(?:additionally|crucial(?:ly)?|delv(?:e|es|ed|ing)|enduring|foster(?:s|ed|ing)?|garner(?:s|ed|ing)?|interplays?|intricate|pivotal|showcas(?:e|es|ed|ing)|tapestr(?:y|ies)|testaments?|vibrant)\b/iu,
  ],
  [
    '"is" in costume',
    /\b(?:serv(?:e|es|ing) as|st(?:ands|ood) as|boast(?:s|ed|ing)?)\b/iu,
  ],
];

const COMMERCIAL_DOC_RULES = [
  {
    re: /`(?:p[a-z]{2,3}|epu)1\.`/u,
    rule: 'no-commercial-receipt-prefix',
  },
  {
    re: /\bplate_[a-z][a-z0-9_]+\b|\b(?:CREATE|ALTER)\s+TABLE\b/u,
    rule: 'no-commercial-sql-table',
  },
  {
    re: /\b[A-Z]{3,}-[A-Z]{2,}-[A-Z]{2,}(?:-[A-Z0-9]+)*\b/u,
    rule: 'no-commercial-probe-id',
  },
  {
    re: /\bpolicy\.[a-zA-Z0-9_]+\b|`onAdmit`/u,
    rule: 'no-commercial-internal-policy',
  },
  {
    re: /\b(?:POST|PUT|PATCH|DELETE)\s+\/[a-z]|\bGET\s+\/(?!whoami\b)[a-z]|`[a-z0-9-]+-(?:handler|worker)\.ts`/u,
    rule: 'no-commercial-internal-route',
  },
  {
    re: /\b(?:D1\s+CAS|single-row\s+(?:atomic\s+)?(?:D1\s+)?CAS|sanitize-before-redact|byte-identical\s+404|token_hash|WORM-first)\b/iu,
    rule: 'no-commercial-internal-recipe',
  },
  {
    re: /\b(?:living|production|editor|workspace)\s+blueprints?\b|\bcomposable\s+(?:`[^`]+`\s+)?slices?\b/iu,
    rule: 'no-commercial-jargon',
  },
];

const isCommercialDoc = (file) =>
  file.startsWith('content/docs/pro/') ||
  file.startsWith('content/docs/business/') ||
  file.startsWith('skills/plate/');

const isCommercialBuyerCopy = (file) =>
  file.startsWith('content/docs/pro/') ||
  file.startsWith('content/docs/business/') ||
  file === 'skills/plate/references/pricing.md';

const isPrelaunchGuardedSurface = (file) =>
  !file.endsWith('.cn.mdx') &&
  (file === 'apps/www/src/app/(app)/page.tsx' ||
    file === 'apps/www/src/app/cn/page.tsx' ||
    file === 'apps/www/src/lib/pricing.ts' ||
    file === 'apps/www/src/lib/editor-comparison.ts' ||
    file === 'apps/www/src/lib/editor-comparison-data.ts' ||
    file.startsWith('apps/www/src/lib/editor-comparison/') ||
    file === 'content/docs/(guides)/comparison.mdx' ||
    file === 'skills/plate/references/pricing.md' ||
    file.startsWith('apps/www/src/app/(app)/_components/') ||
    file.startsWith('apps/www/src/app/(app)/pricing/') ||
    file.startsWith('apps/www/src/app/(app)/pricing.md/') ||
    file.startsWith('apps/www/src/app/(app)/account/') ||
    file.startsWith('apps/www/src/app/(app)/blocks/') ||
    file.startsWith('apps/www/src/app/(app)/security/') ||
    file.startsWith('apps/www/src/app/cn/pricing/') ||
    file.startsWith('apps/www/src/app/cn/account/') ||
    file.startsWith('content/docs/pro/') ||
    file.startsWith('content/docs/business/'));

const PLITE_ALLOWLISTED_FILES = new Set([
  'content/docs/(guides)/comparison.cn.mdx',
  'content/docs/(guides)/comparison.mdx',
  'content/docs/(guides)/performance.cn.mdx',
  'content/docs/(guides)/performance.mdx',
  'content/docs/meta.json',
  'skills/plate/SKILL.md',
  'skills/plate/references/setup.md',
]);

const V2_ONLY_FILES = new Set([
  'apps/www/src/lib/docs-markdown.ts',
  'apps/www/src/lib/editor-comparison.ts',
  'apps/www/src/lib/editor-comparison-data.ts',
  'apps/www/src/lib/setup-prompts.ts',
  'content/docs/meta.json',
  'skills/plate/SKILL.md',
  'skills/plate/references/setup.md',
]);

const SINGLE_FILES = [
  'apps/www/src/app/(app)/page.tsx',
  'apps/www/src/app/cn/page.tsx',
  'apps/www/src/lib/docs-markdown.ts',
  'apps/www/src/lib/editor-comparison.ts',
  'apps/www/src/lib/editor-comparison-data.ts',
  'apps/www/src/lib/pricing.ts',
  'apps/www/src/lib/setup-prompts.ts',
  'content/docs/meta.json',
  'skills/plate/SKILL.md',
  'skills/plate/references/pricing.md',
  'skills/plate/references/setup.md',
];

const SCANNED_DIRS = [
  { dir: 'apps/www/src/app/(app)/_components', ext: /\.(?:ts|tsx)$/u },
  { dir: 'apps/www/src/app/(app)/pricing', ext: /\.(?:ts|tsx)$/u },
  { dir: 'apps/www/src/app/(app)/pricing.md', ext: /\.(?:ts|tsx)$/u },
  { dir: 'apps/www/src/app/(app)/account', ext: /\.(?:ts|tsx)$/u },
  { dir: 'apps/www/src/app/(app)/blocks', ext: /\.(?:ts|tsx)$/u },
  { dir: 'apps/www/src/app/(app)/privacy', ext: /\.(?:ts|tsx)$/u },
  { dir: 'apps/www/src/app/(app)/security', ext: /\.(?:ts|tsx)$/u },
  { dir: 'apps/www/src/app/(app)/terms', ext: /\.(?:ts|tsx)$/u },
  { dir: 'apps/www/src/app/cn/pricing', ext: /\.(?:ts|tsx)$/u },
  { dir: 'apps/www/src/app/cn/account', ext: /\.(?:ts|tsx)$/u },
  { dir: 'apps/www/src/lib/editor-comparison', ext: /\.ts$/u },
  { dir: 'apps/www/src/registry/examples', ext: /-demo\.tsx$/u },
  { dir: 'content/docs', ext: /\.mdx?$/u },
];

const walkFiles = (root, relDir, extRe, out) => {
  const fullDir = path.join(root, relDir);
  if (!existsSync(fullDir)) return;
  for (const entry of readdirSync(fullDir, { withFileTypes: true })) {
    const rel = `${relDir}/${entry.name}`;
    if (MATERIALIZED_PRIVATE_APP_RE.test(rel)) continue;
    if (entry.isDirectory()) {
      if (rel === 'content/docs/plite' || rel === 'content/docs/releases') {
        continue;
      }
      walkFiles(root, rel, extRe, out);
    } else if (
      entry.isFile() &&
      extRe.test(entry.name) &&
      !/\.(?:spec|test)\.[cm]?[jt]sx?$/u.test(entry.name)
    ) {
      out.push(rel);
    }
  }
};

export const scanPlateBrandText = (file, source) => {
  if (
    file.startsWith('content/docs/plite/') ||
    file.startsWith('content/docs/releases/')
  ) {
    return [];
  }
  const checkPlite =
    !PLITE_ALLOWLISTED_FILES.has(file) &&
    !V2_ONLY_FILES.has(file) &&
    !file.startsWith('apps/www/src/app/(app)/terms/') &&
    !file.startsWith('apps/www/src/app/(app)/privacy/');
  const checkCommercial = isCommercialDoc(file);
  const checkBuyerCopy = isCommercialBuyerCopy(file);
  const checkPrelaunch = isPrelaunchGuardedSurface(file);
  const findings = [];
  const lines = source.split(/\r?\n/u);
  let inCodeFence = false;
  for (let index = 0; index < lines.length; index += 1) {
    const lineText = lines[index];
    const trimmed = lineText.trim();
    if (trimmed.startsWith('```')) {
      inCodeFence = !inCodeFence;
      continue;
    }
    if (trimmed.startsWith('//') || trimmed.startsWith('*')) continue;
    if (checkPlite && PLITE_MENTION_RE.test(lineText)) {
      findings.push({
        file,
        line: index + 1,
        rule: 'no-plite-leak',
        text: trimmed,
      });
    }
    if (V2_CODENAME_RE.test(lineText)) {
      findings.push({
        file,
        line: index + 1,
        rule: 'no-v2-codename',
        text: trimmed,
      });
    }
    if (
      checkPrelaunch &&
      !inCodeFence &&
      PRELAUNCH_COMMERCIAL_COPY_RE.test(lineText)
    ) {
      findings.push({
        file,
        line: index + 1,
        rule: 'no-prelaunch-commercial-copy',
        text: `Remove pre-launch label ("early access", "Beta rate", "coming soon") and write live platejs.org copy: ${trimmed.slice(0, 120)}`,
      });
    }
    if (checkCommercial && !inCodeFence) {
      for (const { re, rule } of COMMERCIAL_DOC_RULES) {
        if (re.test(lineText)) {
          findings.push({
            file,
            line: index + 1,
            rule,
            text: trimmed,
          });
        }
      }
    }
    if (checkBuyerCopy && !inCodeFence) {
      const prose = lineText.replace(CODE_SPAN_RE, (match, run) =>
        run ? '' : match
      );
      for (const [ruleName, pattern] of WRITING_SLOP_RULES) {
        const match = pattern.exec(prose);
        if (match) {
          findings.push({
            file,
            line: index + 1,
            rule: `no-commercial-writing-slop(${ruleName})`,
            text: `"${match[0].trim()}": ${trimmed.slice(0, 120)}`,
          });
        }
      }
      if (/^\s*[-*]\s+/u.test(lineText)) {
        const words = trimmed.split(/\s+/u).length;
        const commas = (trimmed.match(/,/gu) ?? []).length;
        if (
          words > MAX_COMMERCIAL_BULLET_WORDS ||
          commas > MAX_COMMERCIAL_BULLET_COMMAS
        ) {
          findings.push({
            file,
            line: index + 1,
            rule: 'no-commercial-bullet-bloat',
            text: `${words} words, ${commas} commas (max ${MAX_COMMERCIAL_BULLET_WORDS} words, ${MAX_COMMERCIAL_BULLET_COMMAS} commas): ${trimmed.slice(0, 120)}`,
          });
        }
      }
    }
  }
  if (PLATE_PRO_ICON_BG_WRAPPER_RE.test(source)) {
    findings.push({
      file,
      line: 1,
      rule: 'no-plate-pro-icon-background',
      text: 'Render PlateProIcon directly without a background wrapper box.',
    });
  }
  return findings;
};

const CANONICAL_PRO_ICON_SVG_SNIPPETS = [
  'd="M5 12h14"',
  'stroke-width="2"',
  'cx="12" cy="12" r="2.65"',
];

const LEGACY_TEMPLATE_LOGO_RE =
  /#6EB6F2|potion-logo-gradient|paper-logo-gradient|id="_x30_1"/iu;

const PLATE_PRO_ICON_BG_WRAPPER_RE =
  /<(?:div|span)\b[^>]*\bbg-[^>]*>\s*<PlateProIcon\b[^>]*\/>\s*<\/(?:div|span)>/u;

const SHARED_TEMPLATE_BRAND_ASSETS = [
  'public/favicon.svg',
  'public/favicon.ico',
  'public/favicon-16x16.png',
  'public/favicon-32x32.png',
  'public/apple-touch-icon.png',
  'public/android-chrome-192x192.png',
  'public/android-chrome-512x512.png',
  'public/assets/icons/logo.svg',
  'public/assets/logo.png',
];

export const scanTemplateLogoText = (file, source) => {
  const findings = [];
  if (LEGACY_TEMPLATE_LOGO_RE.test(source)) {
    findings.push({
      file,
      line: 1,
      rule: 'no-legacy-template-logo',
      text: 'Legacy rainbow gradient or flask template logo detected; use PlateProIcon instead.',
    });
  }
  if (
    file.endsWith('/public/favicon.svg') ||
    file.endsWith('/public/assets/icons/logo.svg') ||
    file === 'private-apps/agent/src/app/icon.svg'
  ) {
    for (const snippet of CANONICAL_PRO_ICON_SVG_SNIPPETS) {
      if (!source.includes(snippet)) {
        findings.push({
          file,
          line: 1,
          rule: 'template-icon-must-use-plate-pro-icon',
          text: `Missing canonical PlateProIcon geometry (${snippet}). Run node tooling/scripts/generate-template-logos.mjs.`,
        });
        break;
      }
    }
  }
  if (
    (file === 'private-apps/space/src/components/ui/icons.tsx' ||
      file === 'private-apps/space/apps/web/src/components/ui/icons.tsx' ||
      file === 'private-apps/paper/src/components/ui/icons.tsx') &&
    !/\blogo\s*:\s*PlateProIcon\b/u.test(source)
  ) {
    findings.push({
      file,
      line: 1,
      rule: 'template-logo-must-use-plate-pro-icon',
      text: 'Icons.logo must reference PlateProIcon (keep PlateAiIcon for AI only).',
    });
  }
  if (file === 'private-apps/paper/src/components/header/docs-header.tsx') {
    const homeLinkMatch = /aria-label="Paper home"[\s\S]{0,400}<\/Link>/u.exec(
      source
    );
    if (!homeLinkMatch || !homeLinkMatch[0].includes('<PlateProIcon')) {
      findings.push({
        file,
        line: 1,
        rule: 'template-logo-must-use-plate-pro-icon',
        text: 'Paper DocsHeader home link must render <PlateProIcon /> instead of PlateAiIcon or a bespoke icon.',
      });
    }
  }
  if (
    (file === 'private-apps/space/src/routes/__root.tsx' ||
      file === 'private-apps/space/apps/web/src/routes/__root.tsx' ||
      file === 'private-apps/paper/src/routes/__root.tsx') &&
    !source.includes("href: '/favicon.svg'")
  ) {
    findings.push({
      file,
      line: 1,
      rule: 'template-root-must-link-favicon-svg',
      text: 'Template root route must link /favicon.svg.',
    });
  }
  if (PLATE_PRO_ICON_BG_WRAPPER_RE.test(source)) {
    findings.push({
      file,
      line: 1,
      rule: 'no-plate-pro-icon-background',
      text: 'Render PlateProIcon directly without a background wrapper box.',
    });
  }
  return findings;
};

export const scanTemplateLogos = (root = REPO_ROOT) => {
  const findings = [];
  let filesChecked = 0;

  for (const app of ['space', 'paper']) {
    const appDir = templateWebRel(root, app);
    if (!existsSync(path.join(root, appDir))) continue;

    const legacyLogoIcon = `${appDir}/src/components/icons/LogoIcon.tsx`;
    if (existsSync(path.join(root, legacyLogoIcon))) {
      findings.push({
        file: legacyLogoIcon,
        line: 1,
        rule: 'no-legacy-template-logo',
        text: 'Delete legacy LogoIcon.tsx and render PlateProIcon directly.',
      });
    }

    for (const rel of [
      `${appDir}/src/components/ui/icons.tsx`,
      `${appDir}/src/routes/__root.tsx`,
      `${appDir}/public/favicon.svg`,
      `${appDir}/public/assets/icons/logo.svg`,
      ...(app === 'paper'
        ? [`${appDir}/src/components/header/docs-header.tsx`]
        : []),
    ]) {
      const abs = path.join(root, rel);
      if (!existsSync(abs)) {
        findings.push({
          file: rel,
          line: 1,
          rule: 'template-icon-must-use-plate-pro-icon',
          text: `Missing required template brand file: ${rel}`,
        });
        continue;
      }
      filesChecked += 1;
      findings.push(...scanTemplateLogoText(rel, readFileSync(abs, 'utf-8')));
    }

    const srcFiles = [];
    walkFiles(root, `${appDir}/src`, /\.(?:ts|tsx|svg)$/u, srcFiles);
    for (const rel of srcFiles) {
      filesChecked += 1;
      const source = readFileSync(path.join(root, rel), 'utf-8');
      if (LEGACY_TEMPLATE_LOGO_RE.test(source)) {
        findings.push({
          file: rel,
          line: 1,
          rule: 'no-legacy-template-logo',
          text: 'Legacy rainbow gradient or flask template logo reference detected.',
        });
      }
      if (PLATE_PRO_ICON_BG_WRAPPER_RE.test(source)) {
        findings.push({
          file: rel,
          line: 1,
          rule: 'no-plate-pro-icon-background',
          text: 'Render PlateProIcon directly without a background wrapper box.',
        });
      }
    }
  }

  if (existsSync(path.join(root, 'private-apps/agent/src'))) {
    const agentSrcFiles = [];
    walkFiles(root, 'private-apps/agent/src', /\.(?:ts|tsx)$/u, agentSrcFiles);
    for (const rel of agentSrcFiles) {
      filesChecked += 1;
      const source = readFileSync(path.join(root, rel), 'utf-8');
      if (PLATE_PRO_ICON_BG_WRAPPER_RE.test(source)) {
        findings.push({
          file: rel,
          line: 1,
          rule: 'no-plate-pro-icon-background',
          text: 'Render PlateProIcon directly without a background wrapper box.',
        });
      }
    }
  }

  const spaceExists = existsSync(path.join(root, 'private-apps/space'));
  const paperExists = existsSync(path.join(root, 'private-apps/paper'));
  if (spaceExists && paperExists) {
    for (const asset of SHARED_TEMPLATE_BRAND_ASSETS) {
      const spaceFile = templateWebAbs(root, 'space', asset);
      const paperFile = templateWebAbs(root, 'paper', asset);
      if (!existsSync(spaceFile) || !existsSync(paperFile)) {
        findings.push({
          file: `private-apps/{space,paper}/${asset}`,
          line: 1,
          rule: 'template-brand-parity',
          text: `Missing shared template brand asset: ${asset}`,
        });
        continue;
      }
      filesChecked += 1;
      if (!readFileSync(spaceFile).equals(readFileSync(paperFile))) {
        findings.push({
          file: `private-apps/paper/${asset}`,
          line: 1,
          rule: 'template-brand-parity',
          text: `Paper and Space brand asset diverged (${asset}). Run node tooling/scripts/generate-template-logos.mjs.`,
        });
      }
    }
  }

  const agentIconRel = 'private-apps/agent/src/app/icon.svg';
  const agentIconAbs = path.join(root, agentIconRel);
  if (existsSync(path.join(root, 'private-apps/agent'))) {
    if (!existsSync(agentIconAbs)) {
      findings.push({
        file: agentIconRel,
        line: 1,
        rule: 'template-icon-must-use-plate-pro-icon',
        text: 'Missing Plate Agent icon.svg.',
      });
    } else {
      filesChecked += 1;
      const agentIcon = readFileSync(agentIconAbs, 'utf-8');
      findings.push(...scanTemplateLogoText(agentIconRel, agentIcon));
      if (spaceExists) {
        const spaceFavicon = templateWebAbs(
          root,
          'space',
          'public/favicon.svg'
        );
        if (
          existsSync(spaceFavicon) &&
          !readFileSync(spaceFavicon).equals(Buffer.from(agentIcon, 'utf-8'))
        ) {
          findings.push({
            file: agentIconRel,
            line: 1,
            rule: 'template-brand-parity',
            text: 'Agent icon.svg diverged from Space/Paper favicon.svg. Run node tooling/scripts/generate-template-logos.mjs.',
          });
        }
      }
    }
  }

  return { filesChecked, findings };
};

export const scanPlateBrand = (root = REPO_ROOT) => {
  const files = [];
  for (const rel of SINGLE_FILES) {
    if (existsSync(path.join(root, rel))) files.push(rel);
  }
  for (const { dir, ext } of SCANNED_DIRS) {
    walkFiles(root, dir, ext, files);
  }
  const unique = [...new Set(files)].sort((a, b) => a.localeCompare(b));
  const findings = [];
  for (const rel of unique) {
    const source = readFileSync(path.join(root, rel), 'utf-8');
    findings.push(...scanPlateBrandText(rel, source));
  }
  const templateLogos = scanTemplateLogos(root);
  findings.push(...templateLogos.findings);
  return {
    filesChecked: unique.length + templateLogos.filesChecked,
    findings,
  };
};

const main = () => {
  const { filesChecked, findings } = scanPlateBrand(REPO_ROOT);
  if (findings.length > 0) {
    for (const finding of findings) {
      console.error(
        `[${finding.rule}] ${finding.file}:${finding.line}: ${finding.text}`
      );
    }
    console.error(
      `Found ${findings.length} brand or commercial-copy finding(s) across public Plate surfaces. Keep Plate / Space / Paper brand clean, keep internal blueprints inside paid private README.md files, avoid corporate jargon ("production blueprint", "composable slice"), keep commercial bullets concise (<= ${MAX_COMMERCIAL_BULLET_WORDS} words, <= ${MAX_COMMERCIAL_BULLET_COMMAS} commas), and pass writing-check.mjs.`
    );
    return 1;
  }
  console.info(`Plate brand boundary passed (${filesChecked} files).`);
  return 0;
};

if (
  process.argv[1] &&
  path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)
) {
  process.exitCode = main();
}
