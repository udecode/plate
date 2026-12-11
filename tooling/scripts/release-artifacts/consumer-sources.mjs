import { createSsrRuntimeProofSource } from '../../entrypoints/entrypoint-runtime.mjs';
import {
  PLATE_DOM_EXPORTS,
  PLATE_FACADE_DIFFS,
} from '../plate-facade-diffs.mjs';
import { javascriptExtensionPattern } from './release-utils.mjs';

const PAIRED_DIFF_SUBPATHS = [
  ['', 'Root', 'platejs'],
  ['/authored', 'Authored', 'platejs/authored'],
  ['/react', 'React', 'platejs/react'],
  ['/history', 'History', 'platejs/history'],
  ['/pagination/react', 'LayoutReact', 'platejs/pagination/react'],
  ['/react/virtualized', 'ReactVirtualized', 'platejs/react/virtualized'],
  ['/sync', 'Sync', 'platejs/sync'],
  ['/sync/local', 'SyncLocal', 'platejs/sync/local'],
  ['/sync/react', 'SyncReact', 'platejs/sync/react'],
];

const PAIRED_IDENTICAL_SUBPATHS = [
  ['/compiler', 'Compiler'],
  ['/context', 'Context'],
  ['/diff', 'Diff'],
  ['/hyperscript', 'Hyperscript'],
  ['/interchange', 'Interchange'],
  ['/pagination', 'Layout'],
  ['/search', 'Search'],
  ['/spatial', 'Spatial'],
  ['/sync/cloudflare', 'SyncCloudflare'],
  ['/sync/postgres', 'SyncPostgres'],
  ['/sync/server', 'SyncServer'],
  ['/testing', 'Testing'],
  ['/testing/sim', 'TestingSim'],
  ['/timeline', 'Timeline'],
  ['/worker', 'Worker'],
  ['/workspace', 'Workspace'],
  ['/workspace/blobs', 'WorkspaceBlobs'],
  ['/workspace/context', 'WorkspaceContext'],
  ['/workspace/diagnostics', 'WorkspaceDiagnostics'],
  ['/workspace/fs', 'WorkspaceFs'],
  ['/workspace/history', 'WorkspaceHistory'],
  ['/workspace/local', 'WorkspaceLocal'],
  ['/workspace/multibuffer', 'WorkspaceMultiBuffer'],
  ['/workspace/query', 'WorkspaceQuery'],
  ['/workspace/react', 'WorkspaceReact'],
  ['/workspace/search', 'WorkspaceSearch'],
  ['/workspace/server', 'WorkspaceServer'],
  ['/workspace/skeleton', 'WorkspaceSkeleton'],
  ['/workspace/transclusion', 'WorkspaceTransclusion'],
];

const ALL_PAIRED_SUBPATHS = [
  ...PAIRED_DIFF_SUBPATHS.map(([subpath, alias]) => [subpath, alias]),
  ['/dom', 'DOM'],
  ...PAIRED_IDENTICAL_SUBPATHS,
];

function createPliteRuntimeIdentityConsumerSource() {
  return [
    "import { strictEqual as releaseIdentityEqual } from 'node:assert/strict';",
    "import * as releaseRoot from 'plitejs';",
    "import { dom as createReleaseDOMPlugin } from 'plitejs/dom';",
    "import * as releaseLayout from 'plitejs/pagination';",
    "import * as releaseLayoutReact from 'plitejs/pagination/react';",
    "import * as releaseReact from 'plitejs/react';",
    '',
    'releaseIdentityEqual(releaseRoot.definePlugin, releaseReact.definePlugin);',
    'releaseIdentityEqual(releaseRoot.schema, releaseReact.schema);',
    'releaseIdentityEqual(',
    '  releaseLayout.pageSettingsCodec,',
    '  releaseLayoutReact.pageSettingsCodec',
    ');',
    'const releaseDOMPlugin = createReleaseDOMPlugin();',
    'const releaseReactPlugin = releaseReact.react({',
    '  dom: releaseDOMPlugin,',
    '});',
    'releaseIdentityEqual(',
    '  releaseReactPlugin.dependencies[0],',
    '  releaseDOMPlugin',
    ');',
  ].join('\n');
}

function createPlateRuntimeIdentityConsumerSource() {
  const sortedPaired = [...ALL_PAIRED_SUBPATHS].sort(([a], [b]) =>
    a.localeCompare(b)
  );
  return [
    "import { deepStrictEqual as releasePlateDeepEqual, strictEqual as releasePlateIdentityEqual } from 'node:assert/strict';",
    ...sortedPaired.map(
      ([subpath, alias]) =>
        `import * as releasePlite${alias} from 'plitejs${subpath}';`
    ),
    ...sortedPaired.map(
      ([subpath, alias]) =>
        `import * as releasePlate${alias} from 'platejs${subpath}';`
    ),
    '',
    'const releaseFacadeDiff = (substrate, facade) => ({',
    '  dropped: Object.keys(substrate)',
    '    .filter((name) => !(name in facade))',
    '    .sort(),',
    '  rebound: Object.keys(substrate)',
    '    .filter((name) => name in facade && substrate[name] !== facade[name])',
    '    .sort(),',
    '});',
    ...PAIRED_DIFF_SUBPATHS.slice(0, 3).map(
      ([, alias, key]) =>
        `releasePlateDeepEqual(releaseFacadeDiff(releasePlite${alias}, releasePlate${alias}), ${JSON.stringify(PLATE_FACADE_DIFFS[key])});`
    ),
    `releasePlateDeepEqual(Object.keys(releasePlateDOM).sort(), ${JSON.stringify(PLATE_DOM_EXPORTS)});`,
    'for (const name of Object.keys(releasePlateDOM)) {',
    '  releasePlateIdentityEqual(releasePlateDOM[name], releasePliteDOM[name]);',
    '}',
    'for (const [substrate, facade] of [',
    ...PAIRED_IDENTICAL_SUBPATHS.map(
      ([, alias]) => `  [releasePlite${alias}, releasePlate${alias}],`
    ),
    ']) {',
    '  releasePlateDeepEqual(releaseFacadeDiff(substrate, facade), {',
    '    dropped: [],',
    '    rebound: [],',
    '  });',
    '}',
    ...PAIRED_DIFF_SUBPATHS.slice(3).map(
      ([, alias, key]) =>
        `releasePlateDeepEqual(releaseFacadeDiff(releasePlite${alias}, releasePlate${alias}), ${JSON.stringify(PLATE_FACADE_DIFFS[key])});`
    ),
    "releasePlateIdentityEqual(typeof releasePlateSync.SyncPlugin, 'object');",
    "releasePlateIdentityEqual(typeof releasePlateSyncLocal.LocalSyncPlugin, 'object');",
    "releasePlateIdentityEqual(typeof releasePlateSyncReact.SyncReactPlugin, 'object');",
    "releasePlateIdentityEqual(typeof releasePlateLayoutReact.PaginationPlugin, 'object');",
    "releasePlateIdentityEqual(typeof releasePlateLayoutReact.PaginationContent, 'function');",
    "releasePlateIdentityEqual(typeof releasePlateReactVirtualized.useGridWindow, 'function');",
    'releasePlateIdentityEqual(releasePlateRoot.definePlugin === releasePliteRoot.definePlugin, false);',
    'releasePlateIdentityEqual(releasePlateRoot.schema, releasePliteRoot.schema);',
    'releasePlateIdentityEqual(releasePlateReact.definePlugin === releasePliteReact.definePlugin, false);',
    'releasePlateIdentityEqual(releasePlateRoot.definePlugin === releasePlateReact.definePlugin, false);',
    'releasePlateIdentityEqual(releasePlateHistory.History, releasePliteHistory.History);',
    'releasePlateIdentityEqual(',
    '  releasePlateLayout.pageSettingsCodec,',
    '  releasePliteLayout.pageSettingsCodec',
    ');',
  ].join('\n');
}

function createPliteSchemaConsumerSource({ typed }) {
  return [
    "import { deepStrictEqual as releaseAssertDeepEqual, equal as releaseAssertEqual } from 'node:assert/strict';",
    'import {',
    '  createEditor as createReleaseEditor,',
    '  defineEditorSchema as defineReleaseEditorSchema,',
    '  property as releaseProperty,',
    '  schema as releaseSchemaApi,',
    "} from 'plitejs';",
    ...(typed
      ? [
          "import type { SchemaElementFor as ReleaseSchemaElementFor } from 'plitejs';",
        ]
      : []),
    '',
    "const ReleaseArtifactSchema = defineReleaseEditorSchema('schema:release-consumer', {",
    '  elements: {',
    '    paragraph: {',
    "      content: releaseSchemaApi.content.text({ default: 'text', min: 1 }),",
    '      properties: {',
    "        tone: releaseProperty.string({ default: 'body' }),",
    '      },',
    '    },',
    '  },',
    "  id: 'release-consumer-schema',",
    "  root: releaseSchemaApi.content.type('paragraph', {",
    "      default: { type: 'paragraph' },",
    '      min: 1,',
    '    }),',
    "  unknown: 'reject',",
    '  version: 1,',
    '});',
    'const releaseEditor = createReleaseEditor({',
    '  plugins: [ReleaseArtifactSchema],',
    '  initialValue: [',
    '    {',
    "      children: [{ text: 'installed tarball' }],",
    "      tone: 'body',",
    "      type: 'paragraph',",
    '    },',
    '  ],',
    '});',
    'const releaseIdentity = releaseEditor.read.schema.identity();',
    "if (releaseIdentity?.kind !== 'named') {",
    "  throw new Error('Expected a named release schema identity.');",
    '}',
    "releaseAssertEqual(releaseIdentity?.id, 'release-consumer-schema');",
    'releaseAssertEqual(releaseIdentity?.version, 1);',
    'const releaseParagraphHandle = releaseSchemaApi.handle.element(',
    '  ReleaseArtifactSchema,',
    "  'paragraph'",
    ');',
    'const releaseCanonicalParagraph =',
    '  releaseEditor.read.schema.create(releaseParagraphHandle);',
    typed
      ? "const releaseTypedParagraph: ReleaseSchemaElementFor<typeof ReleaseArtifactSchema, 'paragraph'> = releaseCanonicalParagraph;"
      : 'const releaseTypedParagraph = releaseCanonicalParagraph;',
    'const { id: releaseParagraphId, ...releaseParagraphFields } = releaseCanonicalParagraph;',
    "releaseAssertEqual(typeof releaseParagraphId === 'string' && releaseParagraphId.length > 0, true);",
    'releaseAssertDeepEqual(releaseParagraphFields, {',
    "  tone: 'body',",
    "  children: [{ text: '' }],",
    "  type: 'paragraph',",
    '});',
    'void releaseTypedParagraph;',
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
          "const releaseNestedElementName: 'releaseArtifactElement' =",
          '  ReleaseParentPlugin.dependencies[0].name;',
          "const releaseNestedMarkName: 'releaseArtifactMark' =",
          '  ReleaseParentPlugin.dependencies[1].name;',
          'const releaseConfiguredLabel: string = ReleaseElementPlugin.initialState.label;',
          'void releaseNestedElementName;',
          'void releaseNestedMarkName;',
          'void releaseConfiguredLabel;',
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
    'const releaseHeldPlugin = releasePlateEditor.plugin(ReleaseElementPlugin);',
    'const releasePlateIdentityBefore =',
    '  releasePlateEditor.read.schema.identity();',
    "if (releasePlateIdentityBefore?.kind !== 'named') {",
    "  throw new Error('Expected a named Plate schema identity.');",
    '}',
    'const releasePlateElementBefore =',
    '  releasePlateEditor.read.schema.create(ReleaseElementPlugin);',
    ...(typed
      ? [
          "const releaseCreatedElementType: 'release-artifact-paragraph' = releasePlateElementBefore.type;",
          'const releaseCreatedElementTone: string | undefined =',
          '  releasePlateElementBefore.tone;',
          'void releaseCreatedElementType;',
          'void releaseCreatedElementTone;',
        ]
      : []),
    'const { id: releasePlateElementBeforeId, ...releasePlateElementBeforeFields } = releasePlateElementBefore;',
    "releasePlateAssertEqual(typeof releasePlateElementBeforeId === 'string' && releasePlateElementBeforeId.length > 0, true);",
    'releasePlateAssertDeepEqual(releasePlateElementBeforeFields, {',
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
    '  releasePlateEditor.read.schema.create(ReleaseElementPlugin);',
    'const { id: releasePlateElementAfterId, ...releasePlateElementAfterFields } = releasePlateElementAfter;',
    "releasePlateAssertEqual(typeof releasePlateElementAfterId === 'string' && releasePlateElementAfterId.length > 0, true);",
    'releasePlateAssertEqual(releasePlateElementAfterId === releasePlateElementBeforeId, false);',
    'releasePlateAssertDeepEqual(releasePlateElementAfterFields, {',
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
    "releasePlateAssertEqual(ReleaseElementPlugin.initialState.label, 'draft');",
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
    '  const names: readonly [',
    "    'paragraph',",
    "    'bold',",
    "    'textAlign',",
    "    'list',",
    "    'indent',",
    "    'lineHeight',",
    '  ] = [',
    '    editor.plugin(ReleasePortalParagraphPlugin).name,',
    '    editor.plugin(ReleasePortalBoldPlugin).name,',
    '    editor.plugin(ReleasePortalTextAlignPlugin).name,',
    '    editor.plugin(ReleasePortalListPlugin).name,',
    '    editor.plugin(ReleasePortalIndentPlugin).name,',
    '    editor.plugin(ReleasePortalLineHeightPlugin).name,',
    '  ];',
    '  return names;',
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

  if (consumesRoot('plitejs')) {
    typeImports.push(createPliteSchemaConsumerSource({ typed: true }));
    runtimeImports.push(createPliteSchemaConsumerSource({ typed: false }));
    runtimeImports.push(createPliteRuntimeIdentityConsumerSource());
  }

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
