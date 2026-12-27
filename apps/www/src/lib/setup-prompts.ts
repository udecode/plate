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
export type QuickstartMode = 'migrate' | 'new';
export type QuickstartMigrateFrom =
  | 'blocknote'
  | 'editorjs'
  | 'lexical'
  | 'prosemirror'
  | 'quill'
  | 'slate'
  | 'textarea'
  | 'tiptap'
  | 'v53';

export const QUICKSTART_MODES: ReadonlyArray<{
  id: QuickstartMode;
  label: string;
}> = [
  { id: 'new', label: 'New' },
  { id: 'migrate', label: 'Migrate' },
];

export const QUICKSTART_MIGRATE_SOURCES: ReadonlyArray<{
  id: QuickstartMigrateFrom;
  label: string;
}> = [
  { id: 'v53', label: 'Plate v53' },
  { id: 'tiptap', label: 'Tiptap' },
  { id: 'prosemirror', label: 'ProseMirror' },
  { id: 'lexical', label: 'Lexical' },
  { id: 'blocknote', label: 'BlockNote' },
  { id: 'quill', label: 'Quill' },
  { id: 'editorjs', label: 'Editor.js' },
  { id: 'slate', label: 'Slate' },
  { id: 'textarea', label: 'Textarea' },
];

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

type JsonEditorId = Exclude<QuickstartMigrateFrom, 'textarea' | 'v53'>;

const JSON_EDITORS: Record<
  JsonEditorId,
  { importer: string; label: string; readJson: string }
> = {
  blocknote: {
    importer: 'importBlockNote',
    label: 'BlockNote',
    readJson: 'editor.document',
  },
  editorjs: {
    importer: 'importEditorJs',
    label: 'Editor.js',
    readJson: 'editor.save()',
  },
  lexical: {
    importer: 'importLexical',
    label: 'Lexical',
    readJson: 'editor.getEditorState().toJSON()',
  },
  prosemirror: {
    importer: 'importProseMirror',
    label: 'ProseMirror',
    readJson: 'state.doc.toJSON()',
  },
  quill: {
    importer: 'importQuillDelta',
    label: 'Quill',
    readJson: 'quill.getContents()',
  },
  slate: {
    importer: 'importSlate',
    label: 'Slate',
    readJson: 'editor.children',
  },
  tiptap: {
    importer: 'importTiptap',
    label: 'Tiptap',
    readJson: 'editor.getJSON()',
  },
};

const getChannelMeta = (channel: QuickstartChannel) => {
  const isBeta = channel === 'beta';
  const docsOrigin = isBeta
    ? 'https://beta.platejs.org'
    : 'https://platejs.org';

  return {
    aliasSpec: isBeta ? 'npm:platejs@beta' : 'npm:platejs@latest',
    cliSpec: isBeta ? '@platejs/cli@beta' : '@platejs/cli',
    docsOrigin,
    isBeta,
    packageSpec: isBeta ? 'platejs@beta' : 'platejs',
    registryUrl: `${docsOrigin}/r/{style}/{name}.json`,
  };
};

type ChannelMeta = ReturnType<typeof getChannelMeta>;

const REQUIREMENTS: Record<QuickstartSetupId, string> = {
  headless: 'It needs React 19.2+ and TypeScript moduleResolution "bundler".',
  'plate-ui': 'It needs React 19.2+, Tailwind CSS v4, and shadcn/ui.',
};
const AGENTS_STEP =
  'Add a note to AGENTS.md, creating it if needed: before writing Plate editor code, read node_modules/platejs/dist/docs/llms.txt and the pages it lists so you target the installed version.';
const SKILL_STEP =
  'If you support skills, run: npx skills add udecode/plate --skill plate';

const getInstallStep = ({ packageSpec }: ChannelMeta) =>
  `If platejs is already installed, keep the project's installed version. Otherwise install ${packageSpec} with the project's package manager.`;

const numberSteps = (steps: readonly string[]) =>
  steps.map((step, index) => `${index + 1}. ${step}`);

function buildV53UpgradePrompt(meta: ChannelMeta, setup: QuickstartSetupId) {
  const { aliasSpec, cliSpec, docsOrigin, packageSpec, registryUrl } = meta;
  const codemod = `npx ${cliSpec} codemod v53-to-v54 ./src`;
  const uiStep =
    setup === 'headless'
      ? 'Keep your own UI. Create the editor with useCreateEditor, render it with EditorRoot and PlateView, and attach each component with nodeView from platejs/react, domLeafSpecFacet from platejs, or .configure({ component }) on its plugin.'
      : `Commit the codemod result, then replace the copied Plate UI. v53 put it in components/ui (such as table-node.tsx) and components/editor/plugins (such as table-kit.tsx). v54 kits are flat files in components/editor.
   - Point @plate in components.json to "${registryUrl}". ${docsOrigin}/r/registry.json lists the v54 names.
   - Reinstall each kit you use: npx shadcn@latest add @plate/<kit> --overwrite
   - --overwrite also updates plain shadcn primitives (button, select, switch, sheet). Diff modified primitives instead of blindly restoring them from git: keep new shadcn v4 props (such as size and showCloseButton) and restore only your own styling customizations.
   - Wrap your app layout with TooltipProvider from @/components/ui/tooltip so SSR prerendering succeeds with v54 kits.
   - Find your own changes in the git diff and history of the old files, reapply them to the new files, then delete the v53 files that nothing imports.`;

  return [
    `Upgrade this project from Plate v53 to v54. ${REQUIREMENTS[setup]}`,
    '',
    ...numberSteps([
      `Start from a clean git tree, because the codemod will not write over uncommitted changes. Use your source folder if it is not ./src. Preview the codemod and read every entry in "diagnostics":
   ${codemod} --dry --json
   Then apply it (--no-install avoids running postinstall scripts that need env vars):
   ${codemod} --no-install --json
   To upgrade one folder at a time instead, install "platejs-v54": "${aliasSpec}" beside v53, run the codemod on that folder with --no-package-json, and import from platejs-v54 there.`,
      `Install ${packageSpec} with the project's package manager (if the codemod kept platejs unbumped due to residual @platejs/* packages, install ${packageSpec} explicitly first so v54 docs and exports are present). Read ${docsOrigin}/docs/migration-v54.md and node_modules/platejs/dist/docs/llms.txt (node_modules/platejs-v54/dist/docs/llms.txt with the alias), then fix the remaining manual diagnostics and check non-Plate files for literal type: 'p' document factories.`,
      SKILL_STEP,
      uiStep,
      `If you store v53 documents, migrate a copy of real ones with platejs/migrations before you touch production data.
   - Call defineDocumentMigrations with your plugins, a schema at version 54, and migrateV54 as step 54. Then call migrateDocument(document, { migrations, source: 53 }).
   - If text has comment_* marks, run extractLegacyCommentRanges first and pass its document and ranges to migrateDocument.
   - If documents hold suggestions, add AuthoredPlugin from platejs/authored to the migration plugins.
   - If you use @slate-yjs/core, decode each snapshot to JSON, migrate it, and seed a new platejs/sync room with the result.`,
      AGENTS_STEP,
      'Run the project typecheck and production build and make sure both pass. Then check in a browser that a migrated document loads, that typing, undo, paste, and shortcuts work, and that it saves and reloads without console errors.',
    ]),
    '',
    "When you're done, list the diagnostics you fixed by hand and anything you could not migrate.",
  ].join('\n');
}

function buildJsonImportPrompt(
  meta: ChannelMeta,
  setup: QuickstartSetupId,
  from: JsonEditorId
) {
  const { docsOrigin, registryUrl } = meta;
  const { importer, label, readJson } = JSON_EDITORS[from];
  const createStep = `Replace each ${label} editor. Create the Plate editor with useCreateEditor from platejs/react, pass result.document as initialValue, and add a plugin for every node and mark your documents use.`;

  return [
    `Move this project from ${label} to Plate. ${REQUIREMENTS[setup]}`,
    '',
    ...numberSteps([
      getInstallStep(meta),
      `Read ${docsOrigin}/docs/migrate/${from}.md for the node and mark mapping, and node_modules/platejs/dist/docs/llms.txt for the installed API.`,
      SKILL_STEP,
      ...(setup === 'plate-ui'
        ? [
            `Point @plate in components.json to "${registryUrl}", then run: npx shadcn@latest add @plate/${PLATE_DEFAULT_CREATE_EDITOR}`,
          ]
        : []),
      `Convert a copy of your stored ${label} JSON (${readJson}) with ${importer} from platejs/migrations. Pass { lossPolicy: 'reject' } first, so a document that would lose content fails and its diagnostics name each loss. Map your custom nodes and marks with customNodes and customMarks. Switch to 'allow' only for losses you accept.`,
      setup === 'plate-ui'
        ? `${createStep} Render it with EditorRoot and the copied EditorContainer and Editor from components/editor/editor. Install missing kits with npx shadcn@latest add @plate/<kit>. The installed MarkdownEditor takes Markdown strings, not imported documents.`
        : `${createStep} Render it with EditorRoot, PlateView, and your own UI.`,
      `Save valueGet(editor) from platejs through your existing save code, and load that JSON back as initialValue. Remove the ${label} packages once nothing imports them.`,
      AGENTS_STEP,
      'Run the project typecheck and build and make sure both pass. Then check in a browser that a converted document loads, edits, saves, and reloads without console errors.',
    ]),
    '',
    "When you're done, list any content or feature that did not carry over.",
  ].join('\n');
}

function buildTextareaPrompt(meta: ChannelMeta, setup: QuickstartSetupId) {
  const { docsOrigin, registryUrl } = meta;
  const isPlateUi = setup === 'plate-ui';

  return [
    `Replace a <textarea> in this project with a Plate editor. If there are several, ask me which one. ${REQUIREMENTS[setup]}`,
    '',
    ...numberSteps([
      getInstallStep(meta),
      `Read ${docsOrigin}/docs/form.md for form wiring, ${docsOrigin}/docs/serializing.md for string conversion, and node_modules/platejs/dist/docs/llms.txt for the installed API.`,
      SKILL_STEP,
      isPlateUi
        ? `Point @plate in components.json to "${registryUrl}", then add the editor that fits the field.
   - Markdown: npx shadcn@latest add @plate/${PLATE_DEFAULT_CREATE_EDITOR}
   - Plain text or HTML: npx shadcn@latest add @plate/editor-basic`
        : 'Build the field with useCreateEditor, EditorRoot, and PlateView from platejs/react. Add only the plugins for the formatting this field allows.',
      `Keep storing the same string format.
   - Markdown: ${isPlateUi ? 'MarkdownEditor takes and returns a Markdown string (defaultValue and onChange), so it needs no conversion. Elsewhere, use' : 'use'} parseMarkdown on load and serializeMarkdown on save, from platejs/markdown.
   - HTML: use parseHtml on load and serializeHtml on save, from platejs/html (platejs/html/server in Node.js).
   - Plain text: make one paragraph per line on load, and save serializePlainText(editor).data from platejs.
   Pass the editor's plugins to the Markdown and HTML functions, and check result.ok before you use the result.`,
      'Keep the form behavior. Load the initial content once and leave the editor uncontrolled. Write the serialized string to the same form field on change, or on blur for long text. Label, validation, submit, and reset must work as before.',
      AGENTS_STEP,
      'Run the project typecheck and build and make sure both pass. Then type, submit, and reload in a browser, and check that the saved string is correct and the console has no errors.',
    ]),
    '',
    "When you're done, tell me which fields you converted and which string format each one stores.",
  ].join('\n');
}

function buildNewProjectPrompt(
  meta: ChannelMeta,
  setup: QuickstartSetupId,
  framework: QuickstartFrameworkId
) {
  const { docsOrigin, isBeta, packageSpec, registryUrl } = meta;
  const frameworkMeta =
    QUICKSTART_FRAMEWORKS.find((item) => item.id === framework) ??
    QUICKSTART_FRAMEWORKS[0];

  if (setup === 'headless') {
    return [
      `Set up headless Plate in this ${frameworkMeta.label} project. ${REQUIREMENTS.headless}`,
      '',
      `1. ${getInstallStep(meta)}`,
      `2. Read node_modules/platejs/dist/docs/installation.md (or ${docsOrigin}/docs/installation.md if not yet installed) and wire a minimal useCreateEditor + EditorRoot + PlateView page.`,
      `3. ${AGENTS_STEP}`,
      `4. ${SKILL_STEP}`,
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
    `Set up Plate UI in this ${frameworkMeta.label} project. ${REQUIREMENTS['plate-ui']}`,
    `If the folder is empty, scaffold the starter first: ${createCommand}`,
    '',
    `1. In an existing project, keep any already-installed platejs version, configure @plate in components.json, and add the markdown editor: npx shadcn@latest add @plate/${createConfig.editor}`,
    betaStep,
    `2. ${AGENTS_STEP}`,
    `3. ${SKILL_STEP}`,
    '4. Run the project typecheck and build and make sure both pass.',
    '',
    "When you're done, ask me what editor features I'd like to build.",
  ].join('\n');
}

export function buildSetupPrompt({
  channel = 'beta',
  framework = 'next',
  from = 'v53',
  mode = 'new',
  setup = 'plate-ui',
}: {
  channel?: QuickstartChannel;
  framework?: QuickstartFrameworkId;
  from?: QuickstartMigrateFrom;
  mode?: QuickstartMode;
  setup?: QuickstartSetupId;
} = {}): string {
  const meta = getChannelMeta(channel);

  if (mode === 'new') return buildNewProjectPrompt(meta, setup, framework);
  if (from === 'v53') return buildV53UpgradePrompt(meta, setup);
  if (from === 'textarea') return buildTextareaPrompt(meta, setup);

  return buildJsonImportPrompt(meta, setup, from);
}
