import { promises as fs } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { transformStyle } from 'shadcn/utils';

import {
  PLATE_DEFAULT_REGISTRY_STYLE,
  PLATE_REGISTRY_BASES,
  PLATE_REGISTRY_STYLE_NAMES,
  type PlateRegistryStyleName,
} from '@/lib/plate-registry-styles';

import { loadRegistryStyleMaps } from './registry-style-transform.mts';

const args = process.argv.slice(2);
const styleIndex = args.indexOf('--style');
const style =
  styleIndex !== -1 && args[styleIndex + 1]
    ? args[styleIndex + 1]
    : PLATE_DEFAULT_REGISTRY_STYLE;

const base = PLATE_REGISTRY_BASES.find((candidate) =>
  style.startsWith(`${candidate}-`)
);
const styleName = base
  ? (style.slice(base.length + 1) as PlateRegistryStyleName)
  : undefined;

if (!base || !styleName || !PLATE_REGISTRY_STYLE_NAMES.includes(styleName)) {
  throw new Error(`Unsupported registry style: ${style}`);
}

const scriptDir = path.dirname(fileURLToPath(import.meta.url));
const uiDir = path.resolve(scriptDir, `../src/registry/bases/${base}/ui`);
const styleMaps = await loadRegistryStyleMaps();
const baseStyleMap = styleMaps[styleName];
// `@ui-sdk/react/command` keeps `CommandEmpty` mounted as an empty live region
// while items match; hide it while empty so `py-6` does not reserve a blank gap.
const styleMap =
  base === 'ui-sdk' && baseStyleMap['cn-command-empty']
    ? {
        ...baseStyleMap,
        'cn-command-empty': `${baseStyleMap['cn-command-empty']} empty:hidden`,
      }
    : baseStyleMap;

// Strip unmapped/install-only `cn-*` markers (like empty Nova hooks or
// `cn-font-heading`) from string literals after `transformStyle` expands all
// mapped markers.
const stripUnmappedMarkers = (source: string) =>
  source.replaceAll(/( +)?\bcn-[a-z0-9-]+\b( +)?/g, (_match, lead, trail) =>
    lead && trail ? ' ' : ''
  );

const dirEntries = await fs.readdir(uiDir);
const entries = dirEntries.filter((name) => name.endsWith('.tsx')).sort();

const compiled: Record<string, string> = {};

for (const fileName of entries) {
  const source = await fs.readFile(path.join(uiDir, fileName), 'utf-8');
  let styled = source;

  // Upstream deduplicates a marker within one pass; loop until fixed point.
  for (let pass = 0; pass < 8; pass += 1) {
    const next = await transformStyle(styled, { styleMap });

    if (next === styled) break;
    styled = next;
  }

  compiled[fileName] = stripUnmappedMarkers(styled);
}

process.stdout.write(`${JSON.stringify(compiled)}\n`);
