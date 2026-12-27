import { createSsrRuntimeProofSource } from '../../entrypoints/entrypoint-runtime.mjs';
import { javascriptExtensionPattern } from './release-utils.mjs';

export function createPlateRuntimeIdentityConsumerSource() {
  return [
    "import { strictEqual as releasePlateIdentityEqual } from 'node:assert/strict';",
    "import * as releasePlateRoot from 'platejs';",
    "import * as releasePlateDOM from 'platejs/dom';",
    "import * as releasePlateHistory from 'platejs/history';",
    "import * as releasePlateLayout from 'platejs/pagination';",
    "import * as releasePlateLayoutReact from 'platejs/pagination/react';",
    "import * as releasePlateReact from 'platejs/react';",
    "import * as releasePlateSync from 'platejs/sync';",
    "import * as releasePlateSyncLocal from 'platejs/sync/local';",
    "import * as releasePlateSyncReact from 'platejs/sync/react';",
    "import * as releasePlateVirtualized from 'platejs/virtualized';",
    '',
    'releasePlateIdentityEqual(releasePlateRoot.schema, releasePlateReact.schema);',
    'releasePlateIdentityEqual(releasePlateDOM.isComposingKeyEvent, releasePlateReact.isComposingKeyEvent);',
    "releasePlateIdentityEqual(typeof releasePlateDOM.isHotkey, 'function');",
    "releasePlateIdentityEqual(typeof releasePlateDOM.ariaKeyShortcuts, 'function');",
    "releasePlateIdentityEqual(typeof releasePlateHistory.HistoryPlugin, 'object');",
    "releasePlateIdentityEqual(typeof releasePlateLayout.pageSettingsCodec, 'object');",
    "releasePlateIdentityEqual(typeof releasePlateLayoutReact.PaginationPlugin, 'object');",
    "releasePlateIdentityEqual(typeof releasePlateLayoutReact.PaginationContent, 'function');",
    "releasePlateIdentityEqual(typeof releasePlateVirtualized.useGridWindow, 'function');",
    "releasePlateIdentityEqual(typeof releasePlateSync.SyncPlugin, 'object');",
    "releasePlateIdentityEqual(typeof releasePlateSyncLocal.LocalSyncPlugin, 'object');",
    "releasePlateIdentityEqual(typeof releasePlateSyncReact.SyncReactPlugin, 'object');",
  ].join('\n');
}

export function createPlateSchemaConsumerSource({ typed }) {
  return [
    "import { deepStrictEqual as releasePlateAssertDeepEqual, equal as releasePlateAssertEqual } from 'node:assert/strict';",
    'import {',
    '  createEditor as createReleaseBaseEditor,',
    '  definePlugin as defineReleaseBasePlugin,',
    '  getPluginStore as getReleasePluginStore,',
    '  hasPlugin as hasReleasePlugin,',
    '  markSchema as releaseMarkSchema,',
    '  pluginStoreFacet as releasePluginStoreFacet,',
    '  property as releasePlateProperty,',
    '  provide as releaseProvide,',
    '  schema as releasePlateSchemaApi,',
    '  schemaContribution as releaseSchemaContribution,',
    '  schemaElement as releaseSchemaElement,',
    '  schemaGet as releaseSchemaGet,',
    '  schemaIdentity as releaseSchemaIdentity,',
    "} from 'platejs';",
    '',
    'const ReleaseElementPlugin = defineReleaseBasePlugin({',
    "  key: 'releaseArtifactElement',",
    '  build: () => [',
    '    releaseProvide(releasePluginStoreFacet, {',
    '      initialState: {',
    "        label: 'draft',",
    "        prefix: 'draft:',",
    '      },',
    "      key: 'releaseArtifactElement',",
    '    }),',
    '    releaseSchemaContribution(',
    '      {',
    '        element: {',
    "          content: releasePlateSchemaApi.content.text({ default: 'text', min: 1 }),",
    '          properties: {',
    "            tone: releasePlateProperty.string({ default: 'draft' }),",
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
    "    releaseMarkSchema('release-artifact-strong', {",
    '      property: releasePlateProperty.boolean({',
    '        default: false,',
    '        omitDefault: true,',
    '      }),',
    '    }),',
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
    '  schema: {',
    "    id: 'release-consumer-plate-schema',",
    '    version: 1,',
    '  },',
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
    typed
      ? 'const releaseElementStore = getReleasePluginStore<{ readonly label: string; readonly prefix: string }>(releasePlateEditor, ReleaseElementPlugin);'
      : 'const releaseElementStore = getReleasePluginStore(releasePlateEditor, ReleaseElementPlugin);',
    'const releasePlateIdentityBefore =',
    '  releaseSchemaIdentity(releasePlateEditor);',
    "if (releasePlateIdentityBefore?.kind !== 'named') {",
    "  throw new Error('Expected a named Plate schema identity.');",
    '}',
    'const releasePlateElementSchema =',
    "  releaseSchemaElement(releasePlateEditor, 'release-artifact-paragraph');",
    "releasePlateAssertEqual(releasePlateElementSchema?.type, 'release-artifact-paragraph');",
    'const releasePlateElementBefore =',
    '  releaseSchemaGet(releasePlateEditor).applyNodePropertyDefaults?.({',
    "    children: [{ text: '' }],",
    "    type: 'release-artifact-paragraph',",
    '  });',
    'releasePlateAssertDeepEqual(releasePlateElementBefore, {',
    "  children: [{ text: '' }],",
    "  tone: 'draft',",
    "  type: 'release-artifact-paragraph',",
    '});',
    'releasePlateAssertEqual(',
    '  releaseSchemaGet(releasePlateEditor).property({',
    "    key: 'release-artifact-strong',",
    "    placement: 'text',",
    '  })?.key,',
    "  'release-artifact-strong'",
    ');',
    'releasePlateAssertEqual(',
    '  releaseSchemaGet(releasePlateEditor).property({',
    "    key: 'release-artifact-strong',",
    "    placement: 'text',",
    '  })?.placement,',
    "  'text'",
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
    'const releasePlateIdentityAfter = releaseSchemaIdentity(releasePlateEditor);',
    "if (releasePlateIdentityAfter?.kind !== 'named') {",
    "  throw new Error('Expected a named Plate schema identity.');",
    '}',
    'const releasePlateElementAfter =',
    '  releaseSchemaGet(releasePlateEditor).applyNodePropertyDefaults?.({',
    "    children: [{ text: '' }],",
    "    type: 'release-artifact-paragraph',",
    '  });',
    'releasePlateAssertDeepEqual(releasePlateElementAfter, {',
    "  children: [{ text: '' }],",
    "  tone: 'draft',",
    "  type: 'release-artifact-paragraph',",
    '});',
    'releasePlateAssertEqual(releasePlateIdentityAfter?.id, releasePlateIdentityBefore?.id);',
    'releasePlateAssertEqual(',
    '  releasePlateIdentityAfter?.fingerprint ===',
    '    releasePlateIdentityBefore?.fingerprint,',
    '  true',
    ');',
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
