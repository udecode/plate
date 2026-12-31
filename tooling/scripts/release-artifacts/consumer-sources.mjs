import { createSsrRuntimeProofSource } from '../../entrypoints/entrypoint-runtime.mjs';
import { javascriptExtensionPattern } from './release-utils.mjs';

export function createPlateRuntimeIdentityConsumerSource() {
  return [
    "import { strictEqual as releasePlateIdentityEqual } from 'node:assert/strict';",
    "import * as releasePlateRoot from 'platejs';",
    "import * as releasePlateDOM from 'platejs/dom';",
    "import * as releasePlateHistory from 'platejs/history';",
    "import * as releasePlatePageChrome from 'platejs/page-chrome';",
    "import * as releasePlateLayout from 'platejs/pagination';",
    "import * as releasePlateLayoutReact from 'platejs/pagination/react';",
    "import * as releasePlateReact from 'platejs/react';",
    "import * as releasePlateSync from 'platejs/sync';",
    "import * as releasePlateSyncE2ee from 'platejs/sync/e2ee';",
    "import * as releasePlateSyncReact from 'platejs/sync/react';",
    "import * as releasePlateVirtualized from 'platejs/virtualized';",
    '',
    'releasePlateIdentityEqual(releasePlateRoot.HistoryPlugin, releasePlateReact.HistoryPlugin);',
    'releasePlateIdentityEqual(releasePlateRoot.ParagraphPlugin, releasePlateReact.ParagraphPlugin);',
    'releasePlateIdentityEqual(releasePlateDOM.lineKeys, releasePlateReact.lineKeys);',
    "releasePlateIdentityEqual(typeof releasePlateDOM.isComposingKeyEvent, 'function');",
    "releasePlateIdentityEqual(typeof releasePlateDOM.isHotkey, 'function');",
    "releasePlateIdentityEqual(typeof releasePlateDOM.ariaKeyShortcuts, 'function');",
    "releasePlateIdentityEqual(typeof releasePlateHistory.HistoryPlugin, 'object');",
    "releasePlateIdentityEqual(typeof releasePlatePageChrome.compilePageChromeBrowserPrintCss, 'function');",
    'releasePlateIdentityEqual(releasePlatePageChrome.compilePageChromeBrowserPrintCss in releasePlateLayout, false);',
    "releasePlateIdentityEqual(typeof releasePlateLayout.pageSettingsCodec, 'object');",
    "releasePlateIdentityEqual(typeof releasePlateLayoutReact.PaginationPlugin, 'object');",
    "releasePlateIdentityEqual(typeof releasePlateLayoutReact.PaginationContent, 'function');",
    "releasePlateIdentityEqual(typeof releasePlateVirtualized.useGridWindow, 'function');",
    "releasePlateIdentityEqual(typeof releasePlateSync.SyncPlugin, 'object');",
    "releasePlateIdentityEqual(typeof releasePlateSyncE2ee.encryptedTransport, 'function');",
    "releasePlateIdentityEqual(typeof releasePlateSyncReact.SyncReactPlugin, 'object');",
  ].join('\n');
}

export function createPlateSchemaConsumerSource({ typed }) {
  return [
    "import { deepStrictEqual as releasePlateAssertDeepEqual, equal as releasePlateAssertEqual } from 'node:assert/strict';",
    'import {',
    '  createEditor as createReleaseBaseEditor,',
    '  definePlugin as defineReleaseBasePlugin,',
    '  facet as releaseFacet,',
    '  getPluginStore as getReleasePluginStore,',
    '  hasPlugin as hasReleasePlugin,',
    '  markSchema as releaseMarkSchema,',
    '  pluginStoreFacet as releasePluginStoreFacet,',
    '  provide as releaseProvide,',
    '  schemaContribution as releaseSchemaContribution,',
    '  schemaFacet as releaseSchemaFacet,',
    "} from 'platejs';",
    '',
    'const ReleaseElementPlugin = defineReleaseBasePlugin({',
    "  key: 'releaseArtifactElement',",
    '  build: () => [',
    '    releaseProvide(releasePluginStoreFacet, {',
    '      initialState: {',
    "        label: String('draft'),",
    "        prefix: String('draft:'),",
    '      },',
    "      key: 'releaseArtifactElement',",
    '    }),',
    '    releaseSchemaContribution(',
    '      {',
    '        element: {',
    "          content: 'text*',",
    "          defaults: { tone: 'draft' },",
    '          properties: {',
    "            tone: { kind: 'string' },",
    '          },',
    "          type: 'release-artifact-paragraph',",
    '        },',
    '      },',
    "      'releaseArtifactElement'",
    '    ),',
    '  ],',
    '});',
    'const ReleaseMarkPlugin = defineReleaseBasePlugin({',
    "  key: 'releaseArtifactMark',",
    '  build: () => [',
    "    releaseMarkSchema('release-artifact-strong', { kind: 'boolean' }),",
    '  ],',
    '});',
    'const ReleaseParentPlugin = defineReleaseBasePlugin({',
    "  key: 'releaseArtifactParent',",
    '  requires: [ReleaseElementPlugin, ReleaseMarkPlugin],',
    '  build: () => [],',
    '});',
    ...(typed
      ? [
          'const releaseElementPluginKey: string = ReleaseElementPlugin.key;',
          'const releaseMarkPluginKey: string = ReleaseMarkPlugin.key;',
          'const releaseParentPluginKey: string = ReleaseParentPlugin.key;',
          'void releaseElementPluginKey;',
          'void releaseMarkPluginKey;',
          'void releaseParentPluginKey;',
        ]
      : []),
    'const releasePlateEditor = createReleaseBaseEditor({',
    '  plugins: [ReleaseParentPlugin],',
    '  initialValue: [',
    '    {',
    "      children: [{ text: 'packed core' }],",
    "      tone: 'draft',",
    "      type: 'release-artifact-paragraph',",
    '    },',
    '  ],',
    '});',
    'releasePlateAssertEqual(hasReleasePlugin(releasePlateEditor, ReleaseElementPlugin), true);',
    'releasePlateAssertEqual(hasReleasePlugin(releasePlateEditor, ReleaseMarkPlugin), true);',
    'releasePlateAssertEqual(hasReleasePlugin(releasePlateEditor, ReleaseParentPlugin), true);',
    'const releaseElementStore = getReleasePluginStore(releasePlateEditor, ReleaseElementPlugin);',
    'const releasePlateSchema = releaseFacet(releasePlateEditor, releaseSchemaFacet);',
    'const releasePlateElementSchema =',
    "  releasePlateSchema.nodes.get('release-artifact-paragraph');",
    "releasePlateAssertEqual(releasePlateElementSchema?.type, 'release-artifact-paragraph');",
    "releasePlateAssertDeepEqual(releasePlateElementSchema?.defaults, { tone: 'draft' });",
    'releasePlateAssertEqual(',
    "  releasePlateSchema.marks.get('release-artifact-strong')?.kind,",
    "  'boolean'",
    ');',
    'releasePlateAssertDeepEqual(',
    '  releasePlateSchema.invalid(releasePlateSchema, {',
    "    children: [{ text: '' }],",
    "    tone: 'draft',",
    "    type: 'release-artifact-paragraph',",
    '  }),',
    '  []',
    ');',
    'releasePlateAssertDeepEqual(',
    '  releasePlateSchema.invalid(releasePlateSchema, {',
    "    children: [{ text: '' }],",
    '    tone: 123,',
    "    type: 'release-artifact-paragraph',",
    '  }),',
    "  ['tone']",
    ');',
    'releasePlateAssertEqual(releaseElementStore.get("label"), "draft");',
    'releasePlateAssertEqual(',
    '  releaseElementStore.get("prefix") + releaseElementStore.get("label"),',
    "  'draft:draft'",
    ');',
    'releaseElementStore.set({',
    "  label: 'published',",
    "  prefix: 'published:',",
    '});',
    "releasePlateAssertEqual(releaseElementStore.get('label'), 'published');",
    'releasePlateAssertEqual(',
    "  releaseElementStore.get('prefix') + releaseElementStore.get('label'),",
    "  'published:published'",
    ');',
  ].join('\n');
}

export function createPlatePortalConsumerSource() {
  return [
    "import { hasPlugin as hasReleasePortalPlugin } from 'platejs';",
    'import {',
    '  BoldPlugin as ReleasePortalBoldPlugin,',
    '  IndentPlugin as ReleasePortalIndentPlugin,',
    '  LineHeightPlugin as ReleasePortalLineHeightPlugin,',
    '  ListPlugin as ReleasePortalListPlugin,',
    '  ParagraphPlugin as ReleasePortalParagraphPlugin,',
    '  TextAlignPlugin as ReleasePortalTextAlignPlugin,',
    '  useEditor as useReleasePortalEditor,',
    "} from 'platejs/react';",
    '',
    'const readReleasePortalNames = () => {',
    '  const editor = useReleasePortalEditor();',
    '  const plugins = [',
    '    ReleasePortalParagraphPlugin,',
    '    ReleasePortalBoldPlugin,',
    '    ReleasePortalTextAlignPlugin,',
    '    ReleasePortalListPlugin,',
    '    ReleasePortalIndentPlugin,',
    '    ReleasePortalLineHeightPlugin,',
    '  ];',
    '  const keys: readonly string[] = plugins',
    '    .filter((plugin) => hasReleasePortalPlugin(editor, plugin))',
    '    .map((plugin) => plugin.key);',
    '  return keys;',
    '};',
    'void readReleasePortalNames;',
  ].join('\n');
}

export function createConsumerSources(packages) {
  const typeImports = [];
  const runtimeImports = [];
  const bareImports = [];
  const namedImports = [];
  let importIndex = 0;

  for (const packedPackage of packages) {
    for (const packageExport of packedPackage.publicExports) {
      const alias = `packageExport${importIndex}`;

      if (packageExport.subpath === './package.json') {
        const jsonImport = `import ${alias} from ${JSON.stringify(packageExport.specifier)} with { type: 'json' };`;
        typeImports.push(jsonImport, `void ${alias}.name;`);
        runtimeImports.push(jsonImport, `void ${alias}.name;`);
        importIndex += 1;
        continue;
      }

      if (!javascriptExtensionPattern.test(packageExport.importTarget ?? '')) {
        typeImports.push(
          `import * as ${alias} from ${JSON.stringify(packageExport.specifier)};`,
          `void ${alias};`
        );
        importIndex += 1;
        continue;
      }

      typeImports.push(
        `import * as ${alias} from ${JSON.stringify(packageExport.specifier)};`,
        `void ${alias};`
      );
      packageExport.runtimeExportNames.forEach((name, runtimeIndex) => {
        const runtimeAlias = `${alias}Runtime${runtimeIndex}`;

        typeImports.push(
          `import { ${name} as ${runtimeAlias} } from ${JSON.stringify(packageExport.specifier)};`,
          `void ${runtimeAlias};`
        );
      });
      runtimeImports.push(
        `import * as ${alias} from ${JSON.stringify(packageExport.specifier)};`,
        `Object.values(${alias}).forEach((value) => void value);`
      );
      bareImports.push(`import ${JSON.stringify(packageExport.specifier)};`);

      const namedExport = packageExport.runtimeExportNames[0];
      if (namedExport) {
        namedImports.push(
          `import { ${namedExport} as unused${importIndex} } from ${JSON.stringify(packageExport.specifier)};`
        );
      }

      importIndex += 1;
    }
  }

  const consumesRoot = (name) =>
    packages.some((packedPackage) =>
      packedPackage.publicExports.some(
        (packageExport) =>
          packageExport.specifier === name && packageExport.subpath === '.'
      )
    );

  if (consumesRoot('platejs')) {
    typeImports.push(createPlateSchemaConsumerSource({ typed: true }));
    typeImports.push(createPlatePortalConsumerSource());
    runtimeImports.push(createPlateSchemaConsumerSource({ typed: false }));
    runtimeImports.push(createPlateRuntimeIdentityConsumerSource());
  }

  const runtimeRows = packages.flatMap((packedPackage) =>
    packedPackage.publicExports
      .filter((packageExport) => packageExport.runtime !== undefined)
      .map(({ runtime, runtimeProof, specifier }) => ({
        runtime,
        runtimeProof,
        specifier,
      }))
  );

  const sentinel = 'globalThis.__EDITOR_RELEASE_ARTIFACT_SENTINEL__ = 1;';

  return {
    bare: [...bareImports, sentinel, ''].join('\n'),
    baseline: `${sentinel}\n`,
    named: [...namedImports, sentinel, ''].join('\n'),
    namedImportCount: namedImports.length,
    runtime: [...runtimeImports, ''].join('\n'),
    runtimeRows,
    ssr: createSsrRuntimeProofSource(runtimeRows),
    types: [...typeImports, ''].join('\n'),
  };
}
