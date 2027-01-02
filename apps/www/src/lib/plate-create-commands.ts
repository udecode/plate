import {
  getAvailablePlateCreateAddonKits,
  type PLATE_CREATE_ADDON_KITS,
  PLATE_CREATE_EDITORS,
  PLATE_CREATE_TEMPLATES,
  type PlateCreateAddonKit,
  type PlateCreatePackageManager,
  type PlateCreateTemplate,
} from './plate-create-catalog.ts';
import {
  getPlateCreatePreset,
  PLATE_DEFAULT_CREATE_CONFIG,
  type PlateCreateConfig,
} from './plate-create-config.ts';

const PACKAGE_MANAGER_RUNNERS: Record<PlateCreatePackageManager, string> = {
  bun: 'bunx --bun',
  npm: 'npx',
  pnpm: 'pnpm dlx',
  yarn: 'yarn dlx',
};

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
  const availableKits = getAvailablePlateCreateAddonKits(config.editor);
  const addonItems = (options?.addonKits ?? [])
    .map((name) => availableKits.find((kit) => kit.name === name))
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
