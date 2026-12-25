import { existsSync, readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { MATERIALIZED_PRIVATE_APP_RE } from './private-files.mjs';
import { templateWebAbs, templateWebRel } from './template-layout.mjs';

const REPO_ROOT = fileURLToPath(new URL('../..', import.meta.url));

const CANONICAL_PRO_ICON_SVG_SNIPPETS = [
  'd="M5 12h14"',
  'stroke-width="2"',
  'cx="12" cy="12" r="2.65"',
];

const LEGACY_TEMPLATE_LOGO_RE =
  /#6EB6F2|potion-logo-gradient|paper-logo-gradient|id="_x30_1"/iu;

export const PLATE_PRO_ICON_BG_WRAPPER_RE =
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

export const walkBrandFiles = (root, relDir, extRe, out) => {
  const fullDir = path.join(root, relDir);
  if (!existsSync(fullDir)) return;
  for (const entry of readdirSync(fullDir, { withFileTypes: true })) {
    const rel = `${relDir}/${entry.name}`;
    if (MATERIALIZED_PRIVATE_APP_RE.test(rel)) continue;
    if (entry.isDirectory()) {
      if (rel === 'content/docs/plite' || rel === 'content/docs/releases') {
        continue;
      }
      walkBrandFiles(root, rel, extRe, out);
    } else if (
      entry.isFile() &&
      extRe.test(entry.name) &&
      !/\.(?:spec|test)\.[cm]?[jt]sx?$/u.test(entry.name)
    ) {
      out.push(rel);
    }
  }
};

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
    walkBrandFiles(root, `${appDir}/src`, /\.(?:ts|tsx|svg)$/u, srcFiles);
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
    walkBrandFiles(
      root,
      'private-apps/agent/src',
      /\.(?:ts|tsx)$/u,
      agentSrcFiles
    );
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
