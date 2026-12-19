import { createSsrRuntimeProofSource } from '../../entrypoints/entrypoint-runtime.mjs';
import { javascriptExtensionPattern } from './release-utils.mjs';

function createPlateRuntimeIdentityConsumerSource() {
  return [
    "import { strictEqual as releasePlateIdentityEqual } from 'node:assert/strict';",
    "import * as releasePlateRoot from 'platejs';",
    "import * as releasePlateDOM from 'platejs/dom';",
    "import * as releasePlateHistory from 'platejs/history';",
    "import * as releasePlateLayout from 'platejs/pagination';",
    "import * as releasePlateLayoutReact from 'platejs/pagination/react';",
    "import * as releasePlateReact from 'platejs/react';",
    "import * as releasePlateReactVirtualized from 'platejs/react/virtualized';",
    "import * as releasePlateSync from 'platejs/sync';",
    "import * as releasePlateSyncLocal from 'platejs/sync/local';",
    "import * as releasePlateSyncReact from 'platejs/sync/react';",
    '',
    'releasePlateIdentityEqual(releasePlateRoot.schema, releasePlateReact.schema);',
    'releasePlateIdentityEqual(releasePlateDOM.isComposingKeyEvent, releasePlateReact.isComposingKeyEvent);',
    "releasePlateIdentityEqual(typeof releasePlateDOM.isHotkey, 'function');",
    "releasePlateIdentityEqual(typeof releasePlateDOM.ariaKeyShortcuts, 'function');",
    "releasePlateIdentityEqual(typeof releasePlateHistory.HistoryPlugin, 'object');",
    "releasePlateIdentityEqual(typeof releasePlateLayout.pageSettingsCodec, 'object');",
    "releasePlateIdentityEqual(typeof releasePlateLayoutReact.PaginationPlugin, 'object');",
    "releasePlateIdentityEqual(typeof releasePlateLayoutReact.PaginationContent, 'function');",
    "releasePlateIdentityEqual(typeof releasePlateReactVirtualized.useGridWindow, 'function');",
    "releasePlateIdentityEqual(typeof releasePlateSync.SyncPlugin, 'object');",
    "releasePlateIdentityEqual(typeof releasePlateSyncLocal.LocalSyncPlugin, 'object');",
    "releasePlateIdentityEqual(typeof releasePlateSyncReact.SyncReactPlugin, 'object');",
  ].join('\n');
}

function createPlateSchemaConsumerSource({ typed }) {
  return [
    "import { deepStrictEqual as releasePlateAssertDeepEqual, equal as releasePlateAssertEqual } from 'node:assert/strict';",
    'import {',
    '  createEditor as createReleaseBaseEditor,',
    '  definePlugin as defineReleaseBasePlugin,',
    '  property as releasePlateProperty,',
    '  schema as releasePlateSchemaApi,',
    "} from 'platejs';",
    '',
    "const ReleaseElementPlugin = defineReleaseBasePlugin('releaseArtifactElement', {",
    '  api: ({ store }) => ({',
    '    formatConfiguredLabel: () =>',
    "      store.get('prefix') + store.get('label'),",
    "    readConfiguredLabel: () => store.get('label'),",
    '  }),',
    '  initialState: {',
    "    label: 'draft',",
    "    prefix: 'draft:',",
    '  },',
    '  schema: {',
    '    element: {',
    "      content: releasePlateSchemaApi.content.text({ default: 'text', min: 1 }),",
    '      properties: {',
    "        tone: releasePlateProperty.string({ default: 'draft' }),",
    '      },',
    "      type: 'release-artifact-paragraph',",
    '    },',
    '  },',
    '});',
    "const ReleaseMarkPlugin = defineReleaseBasePlugin('releaseArtifactMark', {",
    '  schema: {',
    '    mark: {',
    "      key: 'release-artifact-strong',",
    '      property: releasePlateProperty.boolean({',
    '        default: false,',
    '        omitDefault: true,',
    '      }),',
    '    },',
    '  },',
    '});',
    "const ReleaseParentPlugin = defineReleaseBasePlugin('releaseArtifactParent', {",
    '  dependencies: [ReleaseElementPlugin, ReleaseMarkPlugin],',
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
    'releasePlateAssertEqual(ReleaseParentPlugin.spec.dependencies?.length, 2);',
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
    'const releaseHeldPlugin = releasePlateEditor.plugin(ReleaseElementPlugin);',
    'const releasePlateIdentityBefore =',
    '  releasePlateEditor.read.schema.identity();',
    "if (releasePlateIdentityBefore?.kind !== 'named') {",
    "  throw new Error('Expected a named Plate schema identity.');",
    '}',
    'const releasePlateElementSchema =',
    "  releasePlateEditor.read.schema.element('release-artifact-paragraph');",
    "releasePlateAssertEqual(releasePlateElementSchema?.type, 'release-artifact-paragraph');",
    'const releasePlateElementBefore =',
    '  releasePlateEditor.read.schema.applyNodePropertyDefaults?.({',
    "    children: [{ text: '' }],",
    "    type: 'release-artifact-paragraph',",
    '  });',
    'releasePlateAssertDeepEqual(releasePlateElementBefore, {',
    "  children: [{ text: '' }],",
    "  tone: 'draft',",
    "  type: 'release-artifact-paragraph',",
    '});',
    'releasePlateAssertEqual(',
    '  releasePlateEditor.read.schema.property({',
    "    key: 'release-artifact-strong',",
    "    placement: 'text',",
    '  })?.key,',
    "  'release-artifact-strong'",
    ');',
    'releasePlateAssertEqual(',
    '  releasePlateEditor.read.schema.property({',
    "    key: 'release-artifact-strong',",
    "    placement: 'text',",
    '  })?.placement,',
    "  'text'",
    ');',
    'releasePlateAssertEqual(releaseHeldPlugin.api.readConfiguredLabel(), "draft");',
    'releasePlateAssertEqual(',
    '  releaseHeldPlugin.api.formatConfiguredLabel(),',
    "  'draft:draft'",
    ');',
    'releaseHeldPlugin.store.set({',
    "    label: 'published',",
    "    prefix: 'published:',",
    '});',
    'const releasePlateIdentityAfter = releasePlateEditor.read.schema.identity();',
    "if (releasePlateIdentityAfter?.kind !== 'named') {",
    "  throw new Error('Expected a named Plate schema identity.');",
    '}',
    'const releasePlateElementAfter =',
    '  releasePlateEditor.read.schema.applyNodePropertyDefaults?.({',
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
    typed
      ? "releasePlateAssertEqual((ReleaseElementPlugin.spec.initialState as { readonly label: string } | undefined)?.label, 'draft');"
      : "releasePlateAssertEqual(ReleaseElementPlugin.spec.initialState?.label, 'draft');",
    "releasePlateAssertEqual(releaseHeldPlugin.api.readConfiguredLabel(), 'published');",
    'releasePlateAssertEqual(',
    '  releaseHeldPlugin.api.formatConfiguredLabel(),',
    "  'published:published'",
    ');',
  ].join('\n');
}

function createPlatePortalConsumerSource() {
  return [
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
    '  const keys: readonly string[] = [',
    '    editor.plugin(ReleasePortalParagraphPlugin).key,',
    '    editor.plugin(ReleasePortalBoldPlugin).key,',
    '    editor.plugin(ReleasePortalTextAlignPlugin).key,',
    '    editor.plugin(ReleasePortalListPlugin).key,',
    '    editor.plugin(ReleasePortalIndentPlugin).key,',
    '    editor.plugin(ReleasePortalLineHeightPlugin).key,',
    '  ];',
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
