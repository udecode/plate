import {
  DEFAULT_PRESET_CONFIG,
  decodePreset,
  encodePreset,
  PRESET_BASE_COLORS,
  PRESET_FONT_HEADINGS,
  PRESET_FONTS,
  PRESET_ICON_LIBRARIES,
  PRESET_MENU_ACCENTS,
  PRESET_MENU_COLORS,
  PRESET_RADII,
  PRESET_THEMES,
  type PresetConfig,
} from 'shadcn/preset';

import {
  type PlateRegistryBase,
  PLATE_DEFAULT_REGISTRY_BASE,
  PLATE_REGISTRY_BASES,
  PLATE_REGISTRY_STYLE_NAMES,
} from './plate-registry-styles.ts';

export const PLATE_CREATE_EDITORS = [
  {
    description:
      'Lossless CommonMark and GFM editor with a Rich/Source toggle.',
    name: 'editor-markdown',
    shortTitle: 'Markdown',
    title: 'Markdown editor',
  },
  {
    description:
      'Full block editor with AI, Copilot, comments, and suggestions.',
    name: 'editor-ai',
    shortTitle: 'AI',
    title: 'AI editor',
  },
  {
    description:
      'Paginated document editor with ruler, headers, footers, and export.',
    name: 'editor-paged',
    shortTitle: 'Paged',
    title: 'Paged editor',
  },
  {
    description:
      'AI chat and agent composer with @ context, / commands, and queue.',
    name: 'editor-prompt',
    shortTitle: 'Prompt',
    title: 'Prompt editor',
  },
  {
    description:
      'Compact comment box with @mentions, :emoji:, links, and attachments.',
    name: 'editor-comment',
    shortTitle: 'Comment',
    title: 'Comment editor',
  },
  {
    description: 'Classic fixed-toolbar rich-text field inside a shadcn card.',
    name: 'editor-basic',
    shortTitle: 'Basic',
    title: 'Basic editor',
  },
] as const;

export type PlateCreateEditor = (typeof PLATE_CREATE_EDITORS)[number]['name'];

export const PLATE_DEFAULT_CREATE_EDITOR: PlateCreateEditor = 'editor-markdown';

export const PLATE_CREATE_PRO_TEMPLATES = [
  {
    description: 'Multi-page workspace with databases and real-time sync.',
    href: 'https://space.platejs.org',
    name: 'space',
    pricingHref: '/pricing',
    title: 'Space',
  },
  {
    description: 'Collaborative redlines, multi-tab dossiers, and DOCX/PDF.',
    href: 'https://paper.platejs.org',
    name: 'paper',
    pricingHref: '/pricing',
    title: 'Paper',
  },
  {
    description: 'Persistent AI threads, Live Blocks, and MCP Apps.',
    href: 'https://agent.platejs.org',
    name: 'agent',
    pricingHref: '/pricing',
    title: 'Agent',
  },
] as const;

export const PLATE_CREATE_ADDON_KITS = [
  { kitExport: 'TableKit', label: 'Table', name: 'table' },
  { kitExport: 'MathKit', label: 'Math', name: 'math' },
  { kitExport: 'CodeBlockKit', label: 'Code Block', name: 'code-block' },
  { kitExport: 'MediaKit', label: 'Media', name: 'media' },
  { kitExport: 'MentionKit', label: 'Mention', name: 'mention' },
  { kitExport: 'CalloutKit', label: 'Callout', name: 'callout' },
  { kitExport: 'FootnoteKit', label: 'Footnote', name: 'footnote' },
  { kitExport: 'DndKit', label: 'Drag & Drop', name: 'dnd' },
  { kitExport: 'TocKit', label: 'TOC', name: 'toc' },
  { kitExport: 'DocxKit', label: 'DOCX', name: 'docx' },
] as const;

export type PlateCreateAddonKit =
  (typeof PLATE_CREATE_ADDON_KITS)[number]['name'];

export const PLATE_CREATE_TEMPLATES = [
  { label: 'Next.js', value: 'next' },
  { label: 'Vite', value: 'vite' },
  { label: 'TanStack Start', value: 'start' },
  { label: 'React Router', value: 'react-router' },
  { label: 'Astro', value: 'astro' },
] as const;

export type PlateCreateTemplate =
  (typeof PLATE_CREATE_TEMPLATES)[number]['value'];

export const PLATE_CREATE_PACKAGE_MANAGERS = [
  'pnpm',
  'npm',
  'yarn',
  'bun',
] as const;

export type PlateCreatePackageManager =
  (typeof PLATE_CREATE_PACKAGE_MANAGERS)[number];

const PACKAGE_MANAGER_RUNNERS: Record<PlateCreatePackageManager, string> = {
  bun: 'bunx --bun',
  npm: 'npx',
  pnpm: 'pnpm dlx',
  yarn: 'yarn dlx',
};

export type PlateCreateConfig = PresetConfig & {
  base: PlateRegistryBase;
  editor: PlateCreateEditor;
  rtl: boolean;
};

type BaseColor = PresetConfig['baseColor'];
type Theme = PresetConfig['theme'];

// shadcn's theme service rejects these colors and its create page dropped
// them, but its preset codec keeps them so old codes still decode.
const RETIRED_COLORS = new Set(['gray']);

const BASE_COLORS = PRESET_BASE_COLORS.filter(
  (baseColor) => !RETIRED_COLORS.has(baseColor)
);

const THEMES = PRESET_THEMES.filter((theme) => !RETIRED_COLORS.has(theme));

const isBaseColor = (value: string) =>
  BASE_COLORS.some((baseColor) => baseColor === value);

function getPlateCreateThemes(baseColor: BaseColor): Theme[] {
  return THEMES.filter((theme) => theme === baseColor || !isBaseColor(theme));
}

function getPlateCreateRadius({
  radius,
  style,
}: PresetConfig): PresetConfig['radius'] {
  if (style === 'lyra' || style === 'sera') return 'none';
  if (style === 'rhea' && radius === 'large') return 'default';

  return radius;
}

// shadcn's create page normalizes its params with these pairings before it
// encodes them, so Plate writes the same code that page writes.
function normalizePlateCreateConfig(
  config: PlateCreateConfig
): PlateCreateConfig {
  const baseColor = RETIRED_COLORS.has(config.baseColor)
    ? DEFAULT_PRESET_CONFIG.baseColor
    : config.baseColor;
  const themes = getPlateCreateThemes(baseColor);
  const fits = (color: string | undefined) =>
    themes.some((theme) => theme === color);

  return {
    ...config,
    baseColor,
    chartColor: fits(config.chartColor) ? config.chartColor : baseColor,
    fontHeading:
      config.fontHeading === config.font ? 'inherit' : config.fontHeading,
    menuAccent: config.menuColor.endsWith('-translucent')
      ? 'subtle'
      : config.menuAccent,
    radius: getPlateCreateRadius(config),
    theme: fits(config.theme) ? config.theme : baseColor,
  };
}

export function createPlateCreateConfig(
  config: Partial<PlateCreateConfig> = {}
): PlateCreateConfig {
  return normalizePlateCreateConfig({
    ...DEFAULT_PRESET_CONFIG,
    base: PLATE_DEFAULT_REGISTRY_BASE,
    editor: PLATE_DEFAULT_CREATE_EDITOR,
    rtl: false,
    ...config,
  });
}

export const PLATE_DEFAULT_CREATE_CONFIG = createPlateCreateConfig();

export function readPlateCreateConfig({
  base,
  editor,
  preset,
  rtl,
}: Record<string, unknown>): PlateCreateConfig {
  const hasValidEditor =
    typeof editor === 'string' && isPlateCreateEditor(editor);

  return createPlateCreateConfig({
    ...(typeof preset === 'string' ? decodePreset(preset) : null),
    ...(typeof base === 'string' && isPlateCreateBase(base) ? { base } : null),
    ...(hasValidEditor ? { editor } : null),
    ...(rtl === true || rtl === 'true' || rtl === '1' ? { rtl: true } : null),
  });
}

export function getPlateCreatePreset({
  base: _base,
  editor: _editor,
  rtl: _rtl,
  ...preset
}: PlateCreateConfig) {
  return encodePreset(preset);
}

export function getPlateCreateCommand(
  config: PlateCreateConfig = PLATE_DEFAULT_CREATE_CONFIG,
  options?: {
    packageManager?: PlateCreatePackageManager;
    template?: PlateCreateTemplate;
  }
) {
  const runner = PACKAGE_MANAGER_RUNNERS[options?.packageManager ?? 'npm'];
  const parts = [
    `${runner} shadcn@latest create @plate/${config.editor}`,
    `--preset ${getPlateCreatePreset(config)}`,
    `--base ${config.base}`,
  ];

  if (options?.template) {
    parts.push(`--template ${options.template}`);
  }
  if (config.rtl) {
    parts.push('--rtl');
  }

  return parts.join(' ');
}

export function getPlateApplyThemeCommand(
  config: PlateCreateConfig = PLATE_DEFAULT_CREATE_CONFIG,
  options?: {
    packageManager?: PlateCreatePackageManager;
  }
) {
  const runner = PACKAGE_MANAGER_RUNNERS[options?.packageManager ?? 'npm'];

  return `${runner} shadcn@latest apply ${getPlateCreatePreset(config)} --only theme`;
}

export function getPlateAddCommand(
  config: PlateCreateConfig = PLATE_DEFAULT_CREATE_CONFIG,
  options?: {
    applyTheme?: boolean;
    packageManager?: PlateCreatePackageManager;
  }
) {
  const runner = PACKAGE_MANAGER_RUNNERS[options?.packageManager ?? 'npm'];
  const addCommand = `${runner} shadcn@latest add @plate/${config.editor}`;

  if (options?.applyTheme) {
    return `${getPlateApplyThemeCommand(config, options)} && ${addCommand}`;
  }

  return addCommand;
}

export function getPlateCreatePrompt(
  config: PlateCreateConfig = PLATE_DEFAULT_CREATE_CONFIG,
  options?: {
    addonKits?: readonly PlateCreateAddonKit[];
    applyTheme?: boolean;
    mode?: 'add' | 'create';
    packageManager?: PlateCreatePackageManager;
    template?: PlateCreateTemplate;
  }
) {
  const mode = options?.mode ?? 'create';
  const packageManager = options?.packageManager ?? 'npm';
  const runner = PACKAGE_MANAGER_RUNNERS[packageManager];
  const templateMeta =
    PLATE_CREATE_TEMPLATES.find((item) => item.value === options?.template) ??
    PLATE_CREATE_TEMPLATES[0];
  const editorMeta =
    PLATE_CREATE_EDITORS.find((item) => item.name === config.editor) ??
    PLATE_CREATE_EDITORS[0];
  const addonItems = (options?.addonKits ?? [])
    .map((name) => PLATE_CREATE_ADDON_KITS.find((kit) => kit.name === name))
    .filter((kit): kit is (typeof PLATE_CREATE_ADDON_KITS)[number] =>
      Boolean(kit)
    );

  const primaryCommand =
    mode === 'create'
      ? getPlateCreateCommand(config, {
          packageManager,
          template: options?.template,
        })
      : getPlateAddCommand(config, {
          applyTheme: options?.applyTheme,
          packageManager,
        });

  const lines = [
    'Make sure the Plate skill is installed. If not, install it with:',
    '',
    'npx skills add udecode/plate --skill plate',
    '',
    mode === 'create'
      ? `Then create a new ${templateMeta.label} app with the ${editorMeta.title} using:`
      : `Then add the ${editorMeta.title} to this project using:`,
    '',
    primaryCommand,
  ];

  if (addonItems.length > 0) {
    const kitArgs = addonItems.map((kit) => `@plate/${kit.name}`).join(' ');
    const kitExports = addonItems.map((kit) => kit.kitExport).join(', ');

    lines.push(
      '',
      'Then install these additional MIT kits and wire their exported plugins into the editor:',
      '',
      `${runner} shadcn@latest add ${kitArgs}`,
      '',
      `Import and add ${kitExports} to the installed editor's plugins array following skills/plate and node_modules/platejs/dist/docs/llms.txt.`
    );
  }

  lines.push('', 'Run the project typecheck and build and verify both pass.');

  return lines.join('\n');
}

export function getPlateCreateOptions(config: PlateCreateConfig) {
  return {
    baseColor: BASE_COLORS,
    font: PRESET_FONTS,
    fontHeading: PRESET_FONT_HEADINGS,
    iconLibrary: PRESET_ICON_LIBRARIES,
    menuAccent: PRESET_MENU_ACCENTS,
    menuColor: PRESET_MENU_COLORS,
    radius: [
      ...new Set(
        PRESET_RADII.map((radius) =>
          getPlateCreateRadius({ ...config, radius })
        )
      ),
    ],
    style: PLATE_REGISTRY_STYLE_NAMES,
    theme: getPlateCreateThemes(config.baseColor),
  };
}

const getPlateCreateSearch = (config: PlateCreateConfig) => {
  const params = new URLSearchParams({
    base: config.base,
    editor: config.editor,
    preset: getPlateCreatePreset(config),
  });

  if (config.rtl) {
    params.set('rtl', 'true');
  }

  return params;
};

export function getPlateCreatePath(config: PlateCreateConfig) {
  return `/create?${getPlateCreateSearch(config)}`;
}

export function getPlateCreatePreviewPath(config: PlateCreateConfig) {
  return `/create-preview?${getPlateCreateSearch(config)}`;
}

export function isPlateCreateEditor(value: string): value is PlateCreateEditor {
  return PLATE_CREATE_EDITORS.some((editor) => editor.name === value);
}

export function isPlateCreateBase(value: string): value is PlateRegistryBase {
  return PLATE_REGISTRY_BASES.includes(value as PlateRegistryBase);
}
