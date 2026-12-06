#!/usr/bin/env node
// Generates canonical PlateAiIcon (2 dots + plate) SVG, PNG, and ICO brand
// assets for all Plate templates (`private-apps/{potion,paper,agent}`) from
// `apps/www/src/registry/components/editor/plate-ai-icon.tsx`.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const REPO_ROOT = fileURLToPath(new URL('../..', import.meta.url));
const PLATE_AI_ICON_PATH = path.join(
  REPO_ROOT,
  'apps/www/src/registry/components/editor/plate-ai-icon.tsx'
);

const CANONICAL_IDLE_MARK = {
  leftEye: { cx: '8.2', cy: '9.3', r: '1.85' },
  plate: { d: 'M4.25 16.25h15.5', strokeWidth: '2.25' },
  rightEye: { cx: '15.8', cy: '9.3', r: '1.85' },
};

const assertCanonicalPlateAiIcon = () => {
  const source = readFileSync(PLATE_AI_ICON_PATH, 'utf-8');
  const expectedSnippets = [
    `cx={${CANONICAL_IDLE_MARK.leftEye.cx}} cy={${CANONICAL_IDLE_MARK.leftEye.cy}} fill="currentColor" r={${CANONICAL_IDLE_MARK.leftEye.r}}`,
    `cx={${CANONICAL_IDLE_MARK.rightEye.cx}} cy={${CANONICAL_IDLE_MARK.rightEye.cy}} fill="currentColor" r={${CANONICAL_IDLE_MARK.rightEye.r}}`,
    `d="${CANONICAL_IDLE_MARK.plate.d}"`,
    `strokeWidth={${CANONICAL_IDLE_MARK.plate.strokeWidth}}`,
  ];
  for (const snippet of expectedSnippets) {
    if (!source.includes(snippet)) {
      throw new Error(
        `Canonical PlateAiIcon idle geometry drifted in ${PLATE_AI_ICON_PATH}: missing ${snippet}`
      );
    }
  }
};

const loadSharp = () => {
  const rootRequire = createRequire(import.meta.url);
  const nextPkg = rootRequire.resolve('next/package.json', {
    paths: [path.join(REPO_ROOT, 'apps/www'), REPO_ROOT],
  });
  const nextRequire = createRequire(nextPkg);
  return nextRequire('sharp');
};

export const buildAdaptiveFaviconSvg =
  () => `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none">
  <style>
    .bg { fill: #111111; }
    .fg { fill: #fafafa; }
    .fg-stroke { stroke: #fafafa; }
    @media (prefers-color-scheme: dark) {
      .bg { fill: #fafafa; }
      .fg { fill: #111111; }
      .fg-stroke { stroke: #111111; }
    }
  </style>
  <rect class="bg" width="24" height="24" rx="6" />
  <g transform="translate(1.44 1.132) scale(0.88)">
    <circle class="fg" cx="${CANONICAL_IDLE_MARK.leftEye.cx}" cy="${CANONICAL_IDLE_MARK.leftEye.cy}" r="${CANONICAL_IDLE_MARK.leftEye.r}" />
    <circle class="fg" cx="${CANONICAL_IDLE_MARK.rightEye.cx}" cy="${CANONICAL_IDLE_MARK.rightEye.cy}" r="${CANONICAL_IDLE_MARK.rightEye.r}" />
    <path class="fg-stroke" d="${CANONICAL_IDLE_MARK.plate.d}" stroke-linecap="round" stroke-width="${CANONICAL_IDLE_MARK.plate.strokeWidth}" />
  </g>
</svg>
`;

export const buildBadgeSvg = (size, { opaque = false, scale = 0.88 } = {}) => {
  const offset = (24 * (1 - scale)) / 2;
  const ring = opaque
    ? ''
    : '\n  <rect x="0.25" y="0.25" width="23.5" height="23.5" rx="5.75" stroke="#ffffff" stroke-opacity="0.14" stroke-width="0.5" />';
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}" viewBox="0 0 24 24" fill="none">
  <rect width="24" height="24" rx="${opaque ? 0 : 6}" fill="#111111" />${ring}
  <g transform="translate(${offset.toFixed(3)} ${(offset - 0.35 * scale).toFixed(3)}) scale(${scale})">
    <circle cx="${CANONICAL_IDLE_MARK.leftEye.cx}" cy="${CANONICAL_IDLE_MARK.leftEye.cy}" r="${CANONICAL_IDLE_MARK.leftEye.r}" fill="#fafafa" />
    <circle cx="${CANONICAL_IDLE_MARK.rightEye.cx}" cy="${CANONICAL_IDLE_MARK.rightEye.cy}" r="${CANONICAL_IDLE_MARK.rightEye.r}" fill="#fafafa" />
    <path d="${CANONICAL_IDLE_MARK.plate.d}" stroke="#fafafa" stroke-linecap="round" stroke-width="${CANONICAL_IDLE_MARK.plate.strokeWidth}" />
  </g>
</svg>
`;
};

const encodePngIco = (frames) => {
  const header = Buffer.alloc(6);
  header.writeUInt16LE(0, 0);
  header.writeUInt16LE(1, 2);
  header.writeUInt16LE(frames.length, 4);

  const entries = [];
  let offset = 6 + frames.length * 16;
  for (const { data, size } of frames) {
    const entry = Buffer.alloc(16);
    entry.writeUInt8(size >= 256 ? 0 : size, 0);
    entry.writeUInt8(size >= 256 ? 0 : size, 1);
    entry.writeUInt8(0, 2);
    entry.writeUInt8(0, 3);
    entry.writeUInt16LE(1, 4);
    entry.writeUInt16LE(32, 6);
    entry.writeUInt32LE(data.length, 8);
    entry.writeUInt32LE(offset, 12);
    entries.push(entry);
    offset += data.length;
  }

  return Buffer.concat([header, ...entries, ...frames.map((f) => f.data)]);
};

const renderPng = (sharp, svg, size, { flatten = false } = {}) => {
  let image = sharp(Buffer.from(svg), {
    density: Math.max(288, size * 4),
  }).resize(size, size);
  if (flatten) {
    image = image.flatten({ background: '#111111' });
  }
  return image.png({ compressionLevel: 9 }).toBuffer();
};

const buildAssets = async () => {
  assertCanonicalPlateAiIcon();
  const sharp = loadSharp();

  const adaptiveFaviconSvg = Buffer.from(buildAdaptiveFaviconSvg(), 'utf-8');
  const logoSvg = Buffer.from(buildBadgeSvg(512, { scale: 0.88 }), 'utf-8');

  const png16 = await renderPng(sharp, buildBadgeSvg(16, { scale: 0.92 }), 16);
  const png32 = await renderPng(sharp, buildBadgeSvg(32, { scale: 0.9 }), 32);
  const png48 = await renderPng(sharp, buildBadgeSvg(48, { scale: 0.9 }), 48);
  const appleTouchPng = await renderPng(
    sharp,
    buildBadgeSvg(180, { opaque: true, scale: 0.84 }),
    180,
    { flatten: true }
  );
  const android192 = await renderPng(
    sharp,
    buildBadgeSvg(192, { scale: 0.88 }),
    192
  );
  const android512 = await renderPng(
    sharp,
    buildBadgeSvg(512, { scale: 0.88 }),
    512
  );
  const faviconIco = encodePngIco([
    { data: png16, size: 16 },
    { data: png32, size: 32 },
    { data: png48, size: 48 },
  ]);

  return {
    adaptiveFaviconSvg,
    android192,
    android512,
    appleTouchPng,
    faviconIco,
    logoSvg,
    png16,
    png32,
  };
};

const main = async () => {
  const checkOnly = process.argv.includes('--check');
  const assets = await buildAssets();

  const targets = [
    ...['private-apps/potion', 'private-apps/paper'].flatMap((dir) =>
      existsSync(path.join(REPO_ROOT, dir))
        ? [
            [`${dir}/public/favicon.svg`, assets.adaptiveFaviconSvg],
            [`${dir}/public/favicon.ico`, assets.faviconIco],
            [`${dir}/public/favicon-16x16.png`, assets.png16],
            [`${dir}/public/favicon-32x32.png`, assets.png32],
            [`${dir}/public/apple-touch-icon.png`, assets.appleTouchPng],
            [`${dir}/public/android-chrome-192x192.png`, assets.android192],
            [`${dir}/public/android-chrome-512x512.png`, assets.android512],
            [`${dir}/public/assets/icons/logo.svg`, assets.logoSvg],
            [`${dir}/public/assets/logo.png`, assets.android512],
          ]
        : []
    ),
    ...(existsSync(path.join(REPO_ROOT, 'private-apps/agent'))
      ? [['private-apps/agent/src/app/icon.svg', assets.adaptiveFaviconSvg]]
      : []),
  ];

  const stale = [];
  for (const [rel, expected] of targets) {
    const abs = path.join(REPO_ROOT, rel);
    if (checkOnly) {
      if (!existsSync(abs) || !readFileSync(abs).equals(expected)) {
        stale.push(rel);
      }
      continue;
    }
    mkdirSync(path.dirname(abs), { recursive: true });
    writeFileSync(abs, expected);
  }

  if (checkOnly) {
    if (stale.length > 0) {
      console.error(
        `Template brand assets are out of sync with PlateAiIcon:\n${stale.map((f) => `  - ${f}`).join('\n')}\nRun: node tooling/scripts/generate-template-logos.mjs`
      );
      process.exitCode = 1;
      return;
    }
    console.info(`Template brand assets verified (${targets.length} files).`);
    return;
  }

  console.info(
    `Generated ${targets.length} canonical PlateAiIcon brand assets.`
  );
};

if (
  process.argv[1] &&
  path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)
) {
  await main();
}
