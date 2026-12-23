import { promises as fs } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { transformStyle } from 'shadcn/utils';

import {
  PLATE_DEFAULT_REGISTRY_STYLE,
  PLATE_REGISTRY_BASES,
  PLATE_REGISTRY_STYLE_NAMES,
  type PlateRegistryBase,
  type PlateRegistryStyleName,
} from '@/lib/plate-registry-styles';

import { loadRegistryStyleMaps } from './registry-style-transform.mts';

const TRANSITION_ALL_PATTERN = /\btransition-all\b(\s+duration-\d+)?/g;

const GPU_TRANSITION_BY_FILE: Record<string, string> = {
  'badge.tsx': 'transition-colors',
  'button.tsx':
    'transition-[color,background-color,border-color,box-shadow,transform]',
  'switch.tsx': 'transition-[color,background-color,border-color,box-shadow]',
  'tabs.tsx': 'transition-[color,background-color,border-color,box-shadow]',
  'toggle.tsx': 'transition-colors',
};

const DEFAULT_GPU_TRANSITION =
  'transition-[color,background-color,border-color,box-shadow]';

const UI_SDK_FLOATING_POPUP_MARKERS = [
  'cn-context-menu-content',
  'cn-dropdown-menu-content',
  'cn-hover-card-content',
  'cn-popover-content',
  'cn-select-content',
  'cn-tooltip-content',
] as const;

const UI_SDK_SELECT_RELATIVE_PATTERN =
  /\brelative (?=max-h-\(--available-height\))/g;

const UI_SDK_RING_ALPHA_PATTERN = /\bfocus-visible:ring-ring\/50\b/g;

const UI_SDK_ICON_TOUCH_EXTEND =
  'relative pointer-coarse:touch-manipulation pointer-coarse:after:absolute pointer-coarse:after:-inset-2';

const applyUiSdkStyleTokens = (
  styleMap: Record<string, string>
): Record<string, string> => {
  const next: Record<string, string> = {};

  for (const [marker, classes] of Object.entries(styleMap)) {
    let value = classes.replaceAll(
      UI_SDK_RING_ALPHA_PATTERN,
      'focus-visible:ring-ring'
    );

    if (marker === 'cn-button-size-default') {
      value = value.replace(/\bh-8\b/, 'h-(--control-h-default,2rem)');
    } else if (marker === 'cn-button-size-sm') {
      value = value.replace(/\bh-7\b/, 'h-(--control-h-sm,1.75rem)');
    } else if (marker === 'cn-button-size-lg') {
      value = value.replace(/\bh-9\b/, 'h-(--control-h-lg,2.25rem)');
    } else if (
      marker === 'cn-button-size-icon' ||
      marker === 'cn-button-size-icon-sm' ||
      marker === 'cn-button-size-icon-xs'
    ) {
      value = `${UI_SDK_ICON_TOUCH_EXTEND} ${value}`;
    } else if (marker === 'cn-input') {
      value = value.replace(/\bh-8\b/, 'h-(--control-h-default,2rem)');
    } else if (marker === 'cn-select-trigger') {
      value = value
        .replace(
          /\bdata-\[size=default\]:h-8\b/,
          'data-[size=default]:h-(--control-h-default,2rem)'
        )
        .replace(
          /\bdata-\[size=sm\]:h-7\b/,
          'data-[size=sm]:h-(--control-h-sm,1.75rem)'
        );
    }

    next[marker] = value;
  }

  return next;
};

const STYLE_MARKER_PATTERN = /\bcn-[\w-]+\b/g;

function hasMappedStyleMarker(
  source: string,
  styleMap: Record<string, string>
) {
  STYLE_MARKER_PATTERN.lastIndex = 0;
  let match = STYLE_MARKER_PATTERN.exec(source);

  while (match !== null) {
    if (Object.hasOwn(styleMap, match[0])) return true;
    match = STYLE_MARKER_PATTERN.exec(source);
  }

  return false;
}

const baseUiSourceCache = new Map<
  PlateRegistryBase,
  { files: Array<{ fileName: string; source: string }>; signature: string }
>();

async function loadBaseUiSources(base: PlateRegistryBase, uiDir: string) {
  const dirEntries = await fs.readdir(uiDir);
  const entries = dirEntries.filter((name) => name.endsWith('.tsx')).sort();
  const stats = await Promise.all(
    entries.map(async (fileName) => {
      const filePath = path.join(uiDir, fileName);
      const stat = await fs.stat(filePath);

      return {
        fileName,
        filePath,
        sig: `${fileName}:${stat.mtimeMs}:${stat.size}`,
      };
    })
  );
  const signature = stats.map((entry) => entry.sig).join('|');
  const cached = baseUiSourceCache.get(base);

  if (cached?.signature === signature) {
    return cached.files;
  }

  const files = await Promise.all(
    stats.map(async ({ fileName, filePath }) => ({
      fileName,
      source: await fs.readFile(filePath, 'utf-8'),
    }))
  );

  baseUiSourceCache.set(base, { files, signature });

  return files;
}

// Strip unmapped/install-only `cn-*` markers (like empty Nova hooks or
// `cn-font-heading`) from string literals after `transformStyle` expands all
// mapped markers.
const stripUnmappedMarkers = (source: string) =>
  source.replaceAll(/( +)?\bcn-[a-z0-9-]+\b( +)?/g, (_match, lead, trail) =>
    lead && trail ? ' ' : ''
  );

// Vendored shadcn primitives and styles stay byte-exact for provenance checks;
// replace layout-animating `transition-all` here so template syncs never relapse.
export function replaceTransitionAllWithGpuTransition(
  fileName: string,
  source: string
) {
  const transition = GPU_TRANSITION_BY_FILE[fileName] ?? DEFAULT_GPU_TRANSITION;

  return source.replaceAll(
    TRANSITION_ALL_PATTERN,
    (_match, duration: string | undefined) =>
      duration ? `${transition}${duration}` : `${transition} duration-150`
  );
}

export function resolveBaseUiStyle(style: string): {
  base: PlateRegistryBase;
  styleName: PlateRegistryStyleName;
} {
  const base = PLATE_REGISTRY_BASES.find((candidate) =>
    style.startsWith(`${candidate}-`)
  );
  const styleName = base
    ? (style.slice(base.length + 1) as PlateRegistryStyleName)
    : undefined;

  if (!base || !styleName || !PLATE_REGISTRY_STYLE_NAMES.includes(styleName)) {
    throw new Error(`Unsupported registry style: ${style}`);
  }

  return { base, styleName };
}

export async function compileBaseUi(
  style: string = PLATE_DEFAULT_REGISTRY_STYLE
) {
  const { base, styleName } = resolveBaseUiStyle(style);
  const scriptDir = path.dirname(fileURLToPath(import.meta.url));
  const uiDir = path.resolve(scriptDir, `../src/registry/bases/${base}/ui`);
  const styleMaps = await loadRegistryStyleMaps();
  const baseStyleMap = styleMaps[styleName];
  // `@ui-sdk/react/command` keeps `CommandEmpty` mounted as an empty live region
  // while items match; hide it while empty so `py-6` does not reserve a blank gap.
  // Inline top-layer `@ui-sdk` popups mount inside their trigger's layout parent
  // before `showPopover()` runs; `fixed` keeps them out of flex flow so WebKit
  // never caches an inflated preferred width on `shrink-0` ancestors.
  const styleMap =
    base === 'ui-sdk'
      ? applyUiSdkStyleTokens({
          ...baseStyleMap,
          ...(baseStyleMap['cn-command-empty']
            ? {
                'cn-command-empty': `${baseStyleMap['cn-command-empty']} empty:hidden`,
              }
            : {}),
          ...Object.fromEntries(
            UI_SDK_FLOATING_POPUP_MARKERS.flatMap((marker) =>
              baseStyleMap[marker]
                ? [[marker, `fixed ${baseStyleMap[marker]}`]]
                : []
            )
          ),
        })
      : baseStyleMap;

  const files = await loadBaseUiSources(base, uiDir);

  const compiled: Record<string, string> = {};

  for (const { fileName, source } of files) {
    let styled =
      base === 'ui-sdk' && fileName === 'select.tsx'
        ? source.replaceAll(UI_SDK_SELECT_RELATIVE_PATTERN, '')
        : source;

    // Upstream deduplicates a marker within one pass; loop until fixed point.
    for (let pass = 0; pass < 8; pass += 1) {
      if (!hasMappedStyleMarker(styled, styleMap)) break;

      const next = await transformStyle(styled, { styleMap });

      if (next === styled) break;
      styled = next;
    }

    const normalized =
      base === 'ui-sdk'
        ? styled.replaceAll(
            UI_SDK_RING_ALPHA_PATTERN,
            'focus-visible:ring-ring'
          )
        : styled;

    compiled[fileName] = replaceTransitionAllWithGpuTransition(
      fileName,
      stripUnmappedMarkers(normalized)
    );
  }

  return compiled;
}

const isMain =
  process.argv[1] &&
  path.resolve(process.argv[1]) ===
    path.resolve(fileURLToPath(import.meta.url));

if (isMain) {
  const args = process.argv.slice(2);
  const styleIndex = args.indexOf('--style');
  const style =
    styleIndex !== -1 && args[styleIndex + 1]
      ? args[styleIndex + 1]
      : PLATE_DEFAULT_REGISTRY_STYLE;
  const compiled = await compileBaseUi(style);

  process.stdout.write(`${JSON.stringify(compiled)}\n`);
}
