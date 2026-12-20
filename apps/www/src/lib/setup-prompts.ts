import {
  PLATE_DEFAULT_CREATE_EDITOR,
  type PlateCreateTemplate,
  createPlateCreateConfig,
  getPlateCreateCommand,
} from './plate-create.ts';
import { PLATE_DEFAULT_REGISTRY_STYLE } from './plate-registry-styles.ts';

export type QuickstartFrameworkId = 'next' | 'react-router' | 'start' | 'vite';
export type QuickstartSetupId = 'headless' | 'plate-ui';
export type QuickstartChannel = 'beta' | 'stable';

export const QUICKSTART_FRAMEWORKS: ReadonlyArray<{
  id: QuickstartFrameworkId;
  label: string;
  template: PlateCreateTemplate;
}> = [
  { id: 'next', label: 'Next.js', template: 'next' },
  { id: 'vite', label: 'Vite', template: 'vite' },
  { id: 'start', label: 'TanStack Start', template: 'start' },
  { id: 'react-router', label: 'React Router', template: 'react-router' },
];

export const QUICKSTART_SETUPS: ReadonlyArray<{
  description: string;
  id: QuickstartSetupId;
  label: string;
}> = [
  {
    description: 'Copied shadcn/ui components and starter editor.',
    id: 'plate-ui',
    label: 'Plate UI',
  },
  {
    description: 'Headless platejs runtime with your own UI.',
    id: 'headless',
    label: 'Headless',
  },
];

export const QUICKSTART_VERIFY_PROMPT =
  'Add an /editor page with headings, bold and italic shortcuts, and a / slash menu using the installed Plate setup. Run the project typecheck and build, then verify in the browser that typing "# Title", toggling bold with Cmd/Ctrl+B, and opening "/" all work.';

export function buildSetupPrompt({
  channel = 'beta',
  framework = 'next',
  setup = 'plate-ui',
}: {
  channel?: QuickstartChannel;
  framework?: QuickstartFrameworkId;
  setup?: QuickstartSetupId;
} = {}): string {
  const frameworkMeta =
    QUICKSTART_FRAMEWORKS.find((item) => item.id === framework) ??
    QUICKSTART_FRAMEWORKS[0];
  const isBeta = channel === 'beta';
  const packageSpec = isBeta ? 'platejs@beta' : 'platejs';
  const registryUrl = isBeta
    ? 'https://beta.platejs.org/r/{style}/{name}.json'
    : 'https://platejs.org/r/{style}/{name}.json';
  const docsOrigin = isBeta
    ? 'https://beta.platejs.org'
    : 'https://platejs.org';

  if (setup === 'headless') {
    return [
      `Set up headless Plate in this ${frameworkMeta.label} project. It needs React 19.2+ and TypeScript moduleResolution "bundler".`,
      '',
      `1. If platejs is already installed, keep the project's installed version. Otherwise install ${packageSpec} with the project's package manager.`,
      `2. Read node_modules/platejs/dist/docs/installation.md (or ${docsOrigin}/docs/installation.md if not yet installed) and wire a minimal useCreateEditor + EditorRoot + EditorContent page.`,
      '3. Add a note to AGENTS.md, creating it if needed: before writing Plate editor code, read node_modules/platejs/dist/docs/llms.txt and the pages it lists so you target the installed version.',
      '4. If you support skills, run: npx skills add udecode/plate --skill plate',
      '5. Run the project typecheck and build and make sure both pass.',
      '',
      "When you're done, ask me what editor features I'd like to build.",
    ].join('\n');
  }

  const createConfig = createPlateCreateConfig({
    editor: PLATE_DEFAULT_CREATE_EDITOR,
  });
  const createCommand = isBeta
    ? getPlateCreateCommand(createConfig, {
        template: frameworkMeta.template,
      }).replace(
        `@plate/${createConfig.editor}`,
        `https://beta.platejs.org/r/${PLATE_DEFAULT_REGISTRY_STYLE}/${createConfig.editor}.json`
      )
    : getPlateCreateCommand(createConfig, {
        template: frameworkMeta.template,
      });

  const betaStep = isBeta
    ? `   If this is a new Plate beta project, install ${packageSpec} so node_modules/platejs/dist/docs/llms.txt is available, and point @plate in components.json to "${registryUrl}".`
    : `   Point @plate in components.json to "${registryUrl}".`;

  return [
    `Set up Plate UI in this ${frameworkMeta.label} project. It needs React 19.2+, Tailwind CSS v4, and shadcn/ui.`,
    `If the folder is empty, scaffold the starter first: ${createCommand}`,
    '',
    `1. In an existing project, keep any already-installed platejs version, configure @plate in components.json, and add the markdown editor: npx shadcn@latest add @plate/${createConfig.editor}`,
    betaStep,
    '2. Add a note to AGENTS.md, creating it if needed: before writing Plate editor code, read node_modules/platejs/dist/docs/llms.txt and the pages it lists so you target the installed version.',
    '3. If you support skills, run: npx skills add udecode/plate --skill plate',
    '4. Run the project typecheck and build and make sure both pass.',
    '',
    "When you're done, ask me what editor features I'd like to build.",
  ].join('\n');
}
