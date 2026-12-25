#!/usr/bin/env node
/**
 * Deterministic ts-morph codemod for AX-First Wave W9 + W10 (Cut 2 Hard Delete).
 *
 * Rewrites legacy React plugin / node-view / overlay patterns onto native `platejs/react`:
 * - `toReactPlugin(Base)` -> `Base`
 * - `toReactPlugin(Base, cfg)` / `toReactPlugin(Base).configure(cfg)` / `P.withComponent(Comp)`
 *   / `P.configure({ component, shortcuts, inputRules, rules, slots, on, decorate, inject, render, editOnly, lifecycle, extra })`
 *   -> native `nodeView({ type, spec?, component?, hydrate? })`, `markView({ mark, spec?, component? })`,
 *      `keymap(...)`, `provide(inputRuleFacet | editingRuleFacet | slotFacet | domEventFacet | decorationFacet | injectFacet | reactRenderFacet | editOnlyFacet | lifecycleFacet, ...)`.
 * - Pure-DOM structural elements (`ParagraphElement`, `HeadingElement`, `BlockquoteElement`,
 *   `HugeDocumentPlateParagraph`, `HugeDocumentPlateHeading`) and pure-DOM marks (`CodeLeaf`, `HighlightLeaf`, `KbdLeaf`)
 *   lower to zero-fiber Tier 0 `spec`-only `nodeView` / `markView`.
 * - `overlays()` -> `decorations()`, `EditorViewStages` -> `EditorViewFeatures`,
 *   `PlateViewStage` -> `ViewFeature`, `editorViewStages` -> `editorViewFeatures`,
 *   JSX `stages={...}` -> `features={...}` on Plate view hosts.
 * - Legacy relative imports (`subpaths/react`, `subpaths/node-view/react`, `subpaths/overlays/react`) -> `react` / `platejs/react`.
 * - Never rewrites code inside `page.evaluate(...)` / `locator.evaluate(...)` / `page.addInitScript(...)` browser closures.
 * - Supports `.ts`, `.tsx`, `.mts`, `.cts`, `.js`, `.jsx`, `.mjs`, and `.mdx`/`.md` fenced code blocks.
 *
 * Usage:
 *   node tooling/scripts/codemods/ax-w9-react-views.mjs --check [paths...]
 *   node tooling/scripts/codemods/ax-w9-react-views.mjs --write [paths...]
 */

import fs from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const REPO_ROOT = path.resolve(__dirname, '../../..');

function loadTsMorph() {
  const candidates = [
    path.join(REPO_ROOT, 'apps/www/package.json'),
    path.join(REPO_ROOT, 'package.json'),
  ];
  for (const pkg of candidates) {
    if (!fs.existsSync(pkg)) continue;
    try {
      const req = createRequire(pkg);
      return req('ts-morph');
    } catch {
      // try next
    }
  }
  throw new Error('Could not resolve ts-morph from repo workspace.');
}

const { Project, SyntaxKind, QuoteKind } = loadTsMorph();

const DEFAULT_SCAN_DIRS = [
  'packages',
  'apps',
  'private-apps',
  'business',
  'api',
  'plate-verify',
  'benchmarks',
  'tooling',
  'content/docs',
];

const SKIP_REL_PREFIXES = [
  'apps/www/src/__registry__/',
  'tooling/scripts/codemods/',
  'tooling/oxlint/',
  'tooling/scripts/doc-contracts/',
  'tooling/scripts/check-retired-api-teaching',
  'packages/cli/src/codemod/',
  'packages/platejs/src/react/',
  'packages/platejs/src/core/',
  'packages/platejs/src/dom/',
  'packages/platejs/src/subpaths/',
  'packages/platejs/src/features/',
];

const SKIP_REL_FILES = new Set([
  'content/docs/(guides)/plugin-components.mdx',
  'packages/cli/CHANGELOG.md',
  'packages/cli/test/codemod.test.ts',
  'packages/platejs/CHANGELOG.md',
  'packages/platejs/src/docx/export/lib/authoredDocx.spec.ts',
  'packages/platejs/src/lib/editor/withPlite.schema-plugins.spec.ts',
  'packages/platejs/src/react/utils/resolveDomSpec.spec.tsx',
  'packages/platejs/src/subpaths/board/react/boardExport.spec.tsx',
  'packages/platejs/test/ax-w8-browser-app.tsx',
  'packages/platejs/test/ax-w8-native-react.spec.tsx',
  'packages/test/CHANGELOG.md',
  'tooling/scripts/check-plate-doc-code-contracts.test.mjs',
  'tooling/scripts/verify-vnext-benchmarks.mjs',
  'tooling/scripts/check-vnext-dag.mjs',
  'tooling/entrypoints/dag/platejs.mjs',
]);

const SKIP_DIRS = new Set([
  '.generated',
  '.git',
  '.git-private',
  '.next',
  '.plate-ui-sync',
  '.registry-build',
  '.source',
  '.source-dev',
  '.tmp',
  '.turbo',
  'build',
  'coverage',
  'dist',
  'node_modules',
  'out',
  'public',
  'test-results',
  'tmp',
]);

const CODE_EXTS = new Set([
  '.cjs',
  '.cts',
  '.js',
  '.jsx',
  '.mjs',
  '.mts',
  '.ts',
  '.tsx',
]);
const DOC_EXTS = new Set(['.md', '.mdx']);

const REACT_SYMBOL_RENAMES = new Map([
  ['EditorViewStages', 'EditorViewFeatures'],
  ['overlays', 'decorations'],
  ['PlateViewStage', 'ViewFeature'],
  ['registryWidgetAdapter', 'nodeViews'],
  ['nodeWrappersFeature', 'nodeViews'],
]);

const PURE_DOM_ZERO_ARG_COMPONENTS = new Set([
  'BlockquoteElement',
  'HrElement',
  'HugeDocumentPlateParagraph',
  'ParagraphElement',
]);

const PURE_DOM_ELEMENT_ARG_COMPONENTS = new Set([
  'HeadingElement',
  'HugeDocumentPlateHeading',
]);

const PURE_DOM_MARK_COMPONENTS = new Set([
  'CodeLeaf',
  'HighlightLeaf',
  'KbdLeaf',
]);

const DOM_SPEC_WIDGET_COMPONENTS = new Set([
  'TableCellElement',
  'TableElement',
  'TableRowElement',
]);

const MARK_PLUGIN_RE =
  /(?:Bold|Italic|Underline|Strikethrough|Code|Highlight|Kbd|Script|Subscript|Superscript|FontColor|FontBackgroundColor|FontFamily|FontSize|Comment|Suggestion)Plugin$/;

const VIEW_HOST_JSX_TAGS = new Set([
  'Editor',
  'EditorContent',
  'EditorPreview',
  'EditorView',
  'PlateView',
]);

const LOWERABLE_CONFIG_KEYS = new Set([
  'component',
  'decorate',
  'editOnly',
  'extra',
  'inject',
  'lifecycle',
  'on',
  'render',
  'rules',
  'shortcuts',
  'slots',
]);

const REACT_FACET_IMPORTS = new Set([
  'decorations',
  'EditorViewFeatures',
  'markView',
  'nodeView',
  'nodeViews',
  'reactRenderFacet',
  'ViewFeature',
  'withReactExtensions',
]);

const CORE_FACET_IMPORTS = new Set([
  'decorationFacet',
  'domEventFacet',
  'editingRuleFacet',
  'editOnlyFacet',
  'injectFacet',
  'inputRuleFacet',
  'keymap',
  'lifecycleFacet',
  'provide',
  'slotFacet',
]);

const PLATE_REACT_MODULE_RE =
  /^(?:platejs\/react|(?:\.\.?\/)+react(?:\/index)?|(?:\.\.?\/)+subpaths\/react(?:\/index)?)$/;
const PLATE_CORE_MODULE_RE =
  /^(?:platejs|platejs\/core|(?:\.\.?\/)+core(?:\/index)?|(?:\.\.?\/)+subpaths\/root(?:\/index)?)$/;

function isInsideBrowserEvaluate(node) {
  let cur = node.getParent();
  while (cur) {
    if (cur.isKind(SyntaxKind.CallExpression)) {
      const expr = cur.getExpression();
      if (expr.isKind(SyntaxKind.PropertyAccessExpression)) {
        const name = expr.getName();
        if (
          name === 'evaluate' ||
          name === 'evaluateAll' ||
          name === 'evaluateHandle' ||
          name === 'addInitScript' ||
          name === '$eval' ||
          name === '$$eval'
        ) {
          return true;
        }
      }
    }
    cur = cur.getParent();
  }
  return false;
}

function isPlateReactSpec(spec) {
  return (
    PLATE_REACT_MODULE_RE.test(spec) ||
    /(?:^|\/)subpaths\/(?:react|node-view\/react|overlays\/react)(?:\/.*)?$/.test(
      spec
    )
  );
}

function isPlateCoreSpec(spec) {
  return PLATE_CORE_MODULE_RE.test(spec);
}

function hasLocalImport(sourceFile, symbolName) {
  for (const decl of sourceFile.getImportDeclarations()) {
    for (const named of decl.getNamedImports()) {
      const local = named.getAliasNode()?.getText() ?? named.getName();
      if (local === symbolName) return true;
    }
  }
  return false;
}

function ensureImport(sourceFile, symbolName, kind) {
  if (hasLocalImport(sourceFile, symbolName)) return;
  const decls = sourceFile.getImportDeclarations();
  const isTypeOnly = symbolName === 'ViewFeature';

  if (kind === 'react') {
    const reactDecl = decls.find(
      (d) =>
        !d.isTypeOnly() &&
        PLATE_REACT_MODULE_RE.test(d.getModuleSpecifierValue())
    );
    if (reactDecl) {
      reactDecl.addNamedImport(
        isTypeOnly ? { isTypeOnly: true, name: symbolName } : symbolName
      );
      return;
    }
    sourceFile.addImportDeclaration({
      moduleSpecifier: 'platejs/react',
      namedImports: [
        isTypeOnly ? { isTypeOnly: true, name: symbolName } : symbolName,
      ],
    });
    return;
  }

  const coreDecl = decls.find(
    (d) => !d.isTypeOnly() && isPlateCoreSpec(d.getModuleSpecifierValue())
  );
  if (coreDecl) {
    coreDecl.addNamedImport(symbolName);
    return;
  }
  sourceFile.addImportDeclaration({
    moduleSpecifier: 'platejs',
    namedImports: [symbolName],
  });
}

function unwrapExpr(expr) {
  let cur = expr;
  while (
    cur &&
    (cur.isKind(SyntaxKind.ParenthesizedExpression) ||
      cur.isKind(SyntaxKind.AsExpression) ||
      cur.isKind(SyntaxKind.SatisfiesExpression))
  ) {
    cur = cur.getExpression();
  }
  return cur;
}

function inferPluginKeyExpr(baseExprText) {
  const trimmed = baseExprText.trim();
  if (/^[A-Za-z_$][\w$.]*$/.test(trimmed)) {
    return `${trimmed}.key`;
  }
  const cfgMatch = /^([A-Za-z_$][\w$.]*)\.configure\s*\(/.exec(trimmed);
  if (cfgMatch) return `${cfgMatch[1]}.key`;
  return `(${trimmed}).key`;
}

function isMarkComponentOrPlugin(baseExprText, compText) {
  const compIdent = compText.trim();
  if (PURE_DOM_MARK_COMPONENTS.has(compIdent)) return true;
  if (compIdent.endsWith('Leaf')) return true;
  const baseIdent = baseExprText.trim().split('.').pop() ?? '';
  return MARK_PLUGIN_RE.test(baseIdent);
}

function isCopilotPluginExpr(baseExprText) {
  return /\bCopilotPlugin$/.test(baseExprText.trim());
}

function getPropNameAndValue(prop) {
  if (prop.isKind(SyntaxKind.PropertyAssignment)) {
    const rawName = prop.getName();
    const name = rawName.replace(/^['"]|['"]$/g, '');
    return {
      init: prop.getInitializer(),
      name,
      text: prop.getInitializer()?.getText() ?? '',
    };
  }
  if (prop.isKind(SyntaxKind.ShorthandPropertyAssignment)) {
    const name = prop.getName();
    return { init: prop.getNameNode(), name, text: name };
  }
  if (prop.isKind(SyntaxKind.MethodDeclaration)) {
    const name = prop.getName();
    const params = prop
      .getParameters()
      .map((p) => p.getText())
      .join(', ');
    const body = prop.getBody()?.getText() ?? '{}';
    return { init: prop, name, text: `(${params}) => ${body}` };
  }
  return null;
}

function lowerComponentEntry(
  baseExprText,
  keyExpr,
  compText,
  neededReact,
  localDomSpecFns,
  localPlainDecls
) {
  const compIdent = compText.trim();
  const canUseDomSpec =
    !localPlainDecls.has(compIdent) || localDomSpecFns.has(compIdent);
  if (canUseDomSpec && PURE_DOM_ZERO_ARG_COMPONENTS.has(compIdent)) {
    neededReact.add('nodeView');
    return `nodeView({ spec: () => ${compIdent}.domSpec(), type: ${keyExpr} })`;
  }
  if (canUseDomSpec && PURE_DOM_ELEMENT_ARG_COMPONENTS.has(compIdent)) {
    neededReact.add('nodeView');
    return `nodeView({ spec: (element) => ${compIdent}.domSpec({ element }), type: ${keyExpr} })`;
  }
  if (canUseDomSpec && PURE_DOM_MARK_COMPONENTS.has(compIdent)) {
    neededReact.add('markView');
    return `markView({ mark: ${keyExpr}, spec: () => ${compIdent}.domSpec() })`;
  }
  if (canUseDomSpec && DOM_SPEC_WIDGET_COMPONENTS.has(compIdent)) {
    neededReact.add('nodeView');
    return `nodeView({ component: ${compIdent}, hydrate: 'eager', spec: (element) => ${compIdent}.domSpec({ element }), type: ${keyExpr} })`;
  }
  if (isMarkComponentOrPlugin(baseExprText, compText)) {
    neededReact.add('markView');
    return `markView({ component: ${compText}, mark: ${keyExpr} })`;
  }
  neededReact.add('nodeView');
  const compProp =
    compText.trim() === 'component' ? 'component' : `component: ${compText}`;
  return `nodeView({ ${compProp}, hydrate: 'eager', type: ${keyExpr} })`;
}

function isStaticComponentExpr(text, hasStaticElementImport) {
  const trimmed = text.trim();
  return (
    /Static(?:Leaf|Element|Props)?$/.test(trimmed) ||
    /\bStatic(?:Leaf|Element)\b/.test(trimmed) ||
    trimmed.endsWith('Static()') ||
    (hasStaticElementImport &&
      (/EditorElementProps/.test(trimmed) || /\bPrintField\b/.test(trimmed)))
  );
}

function lowerPluginConfig({
  baseExprText,
  configObj,
  hasStaticElementImport,
  keepComponentOnConfigure,
  localDomSpecFns,
  localPlainDecls,
  neededCore,
  neededReact,
}) {
  const props = configObj.getProperties();
  if (props.some((p) => p.isKind(SyntaxKind.SpreadAssignment))) {
    return null;
  }

  const keyExpr = inferPluginKeyExpr(baseExprText);
  const isCopilot = isCopilotPluginExpr(baseExprText);
  const remainingProps = [];
  const loweredItems = [];
  let didLowerAny = false;

  for (const prop of props) {
    const info = getPropNameAndValue(prop);
    if (!info) {
      remainingProps.push(prop.getText());
      continue;
    }
    const { init, name, text } = info;
    if (!LOWERABLE_CONFIG_KEYS.has(name)) {
      remainingProps.push(prop.getText());
      continue;
    }
    if (name === 'shortcuts' && isCopilot) {
      remainingProps.push(prop.getText());
      continue;
    }
    if (
      name === 'component' &&
      (keepComponentOnConfigure ||
        isStaticComponentExpr(text, hasStaticElementImport))
    ) {
      remainingProps.push(prop.getText());
      continue;
    }

    didLowerAny = true;
    switch (name) {
      case 'component': {
        loweredItems.push(
          lowerComponentEntry(
            baseExprText,
            keyExpr,
            text,
            neededReact,
            localDomSpecFns,
            localPlainDecls
          )
        );
        break;
      }
      case 'shortcuts': {
        neededCore.add('keymap');
        loweredItems.push(`keymap(${keyExpr}, ${text})`);
        break;
      }
      case 'rules': {
        neededCore.add('provide');
        neededCore.add('editingRuleFacet');
        if (init && init.isKind(SyntaxKind.ObjectLiteralExpression)) {
          const inner = init
            .getProperties()
            .map((p) => p.getText())
            .join(', ');
          loweredItems.push(
            `provide(editingRuleFacet, { ${inner}${inner ? ', ' : ''}pluginKey: ${keyExpr}, type: ${keyExpr} })`
          );
        } else {
          loweredItems.push(
            `provide(editingRuleFacet, { ...${text}, pluginKey: ${keyExpr}, type: ${keyExpr} })`
          );
        }
        break;
      }
      case 'slots': {
        neededCore.add('provide');
        neededCore.add('slotFacet');
        if (init && init.isKind(SyntaxKind.ObjectLiteralExpression)) {
          for (const sp of init.getProperties()) {
            const sInfo = getPropNameAndValue(sp);
            if (!sInfo) continue;
            loweredItems.push(
              `provide(slotFacet, { component: ${sInfo.text}, name: '${sInfo.name}', pluginKey: ${keyExpr} })`
            );
          }
        } else {
          loweredItems.push(
            `...Object.entries(${text}).map(([name, component]) => provide(slotFacet, { component, name, pluginKey: ${keyExpr} }))`
          );
        }
        break;
      }
      case 'on': {
        neededCore.add('provide');
        neededCore.add('domEventFacet');
        loweredItems.push(
          `provide(domEventFacet, { on: ${text}, pluginKey: ${keyExpr} })`
        );
        break;
      }
      case 'decorate': {
        neededCore.add('provide');
        neededCore.add('decorationFacet');
        loweredItems.push(
          `provide(decorationFacet, { decorate: ${text}, pluginKey: ${keyExpr} })`
        );
        break;
      }
      case 'inject': {
        neededCore.add('provide');
        neededCore.add('injectFacet');
        loweredItems.push(
          `provide(injectFacet, { inject: ${text}, pluginKey: ${keyExpr} })`
        );
        break;
      }
      case 'render': {
        neededCore.add('provide');
        neededReact.add('reactRenderFacet');
        loweredItems.push(
          `provide(reactRenderFacet, { pluginKey: ${keyExpr}, render: ${text}, type: ${keyExpr} })`
        );
        break;
      }
      case 'editOnly': {
        neededCore.add('provide');
        neededCore.add('editOnlyFacet');
        loweredItems.push(
          `provide(editOnlyFacet, { key: ${keyExpr}, policy: ${text} })`
        );
        break;
      }
      case 'lifecycle': {
        neededCore.add('provide');
        neededCore.add('lifecycleFacet');
        loweredItems.push(
          `provide(lifecycleFacet, { key: ${keyExpr}, mount: ${text} })`
        );
        break;
      }
      case 'extra': {
        if (init && init.isKind(SyntaxKind.ArrayLiteralExpression)) {
          for (const el of init.getElements()) {
            loweredItems.push(el.getText());
          }
        } else {
          loweredItems.push(`...${text}`);
        }
        break;
      }
      default: {
        remainingProps.push(prop.getText());
      }
    }
  }

  if (!didLowerAny) return null;

  const baseItem =
    remainingProps.length > 0
      ? `${baseExprText}.configure({ ${remainingProps.join(', ')} })`
      : baseExprText;

  return [baseItem, ...loweredItems];
}

function isLikelyPluginExpr(expr) {
  const u = unwrapExpr(expr);
  if (!u) return false;
  const text = u.getText();
  if (text.endsWith('Plugin')) return true;
  if (/^toReactPlugin\s*\(/.test(text)) return true;
  return false;
}

function replaceExprWithItems(expr, items, baseExprText, neededReact) {
  const parent = expr.getParent();
  if (parent && parent.isKind(SyntaxKind.ArrayLiteralExpression)) {
    const idx = parent.getElements().indexOf(expr);
    if (idx !== -1) {
      if (items.length === 1) {
        expr.replaceWithText(items[0]);
      } else {
        parent.insertElements(idx + 1, items.slice(1));
        parent.getElements()[idx].replaceWithText(items[0]);
      }
      return;
    }
  }
  if (items.length === 1) {
    expr.replaceWithText(items[0]);
  } else if (
    baseExprText &&
    neededReact &&
    /^[A-Za-z_$][\w$.]*$/.test(baseExprText.trim())
  ) {
    neededReact.add('withReactExtensions');
    const trimmedBase = baseExprText.trim();
    const rest = items[0].trim() === trimmedBase ? items.slice(1) : items;
    expr.replaceWithText(
      `withReactExtensions(${trimmedBase}, () => [${rest.join(', ')}])`
    );
  } else {
    expr.replaceWithText(`[${items.join(', ')}]`);
  }
}

export function transformCode(code, filePath = 'input.tsx') {
  const project = new Project({
    compilerOptions: {
      allowJs: true,
      jsx: 1,
      target: 99,
    },
    manipulationSettings: { quoteKind: QuoteKind.Single },
    useInMemoryFileSystem: true,
  });
  const sourceFile = project.createSourceFile(filePath, code, {
    overwrite: true,
  });

  const warnings = [];
  const neededCore = new Set();
  const neededReact = new Set();

  const hasReactImport = sourceFile
    .getImportDeclarations()
    .some((d) => isPlateReactSpec(d.getModuleSpecifierValue()));
  const hasStaticElementImport = sourceFile
    .getImportDeclarations()
    .some(
      (d) =>
        d.getModuleSpecifierValue() === 'platejs/static' &&
        d
          .getNamedImports()
          .some((n) =>
            /^(?:EditorElement|EditorElementProps|EditorLeaf|EditorLeafProps)$/.test(
              n.getName()
            )
          )
    );
  const keepComponentOnConfigure =
    (!hasReactImport &&
      !filePath.endsWith('.tsx') &&
      !filePath.endsWith('.jsx')) ||
    (/-static\.tsx?$/.test(filePath) && !hasReactImport) ||
    (hasStaticElementImport && !hasReactImport);

  // Track local declarations & local .domSpec assignments so test stubs named ParagraphElement don't get .domSpec calls.
  const localPlainDecls = new Set();
  for (const fn of sourceFile.getFunctions()) {
    const n = fn.getName();
    if (n) localPlainDecls.add(n);
  }
  for (const v of sourceFile.getVariableDeclarations()) {
    localPlainDecls.add(v.getName());
  }
  const localDomSpecFns = new Set();
  for (const m of code.matchAll(/\b([A-Za-z_$]\w*)\.domSpec\s*=/g)) {
    localDomSpecFns.add(m[1]);
  }

  // 1. Track imported local bindings for retired React symbols.
  const renamedLocals = new Map();
  let toReactPluginLocal = null;
  const reactImportDecls = [];
  const normFile = filePath.replaceAll('\\', '/');
  const isSubpathSpec = /packages\/platejs\/src\/subpaths\/[^/]+\/react\//.test(
    normFile
  );

  for (const decl of sourceFile.getImportDeclarations()) {
    const spec = decl.getModuleSpecifierValue();

    // Rewrite legacy relative subpath imports to react / platejs/react.
    if (isSubpathSpec && spec === '../../react') {
      decl.setModuleSpecifier('../../../react');
    } else if (
      /subpaths\/(?:react|node-view\/react|overlays\/react)(?:\/.*)?$/.test(
        spec
      )
    ) {
      const nextSpec = spec
        .replace(/subpaths\/node-view\/react(?:\/.*)?$/, 'react')
        .replace(/subpaths\/overlays\/react(?:\/.*)?$/, 'react')
        .replace(/subpaths\/react\/selectors$/, 'react/selectors')
        .replace(/subpaths\/react(?:\/.*)?$/, 'react');
      if (nextSpec !== spec) {
        decl.setModuleSpecifier(nextSpec);
      }
    }

    if (isPlateReactSpec(decl.getModuleSpecifierValue())) {
      reactImportDecls.push(decl);
      for (const named of [...decl.getNamedImports()]) {
        const name = named.getName();
        const alias = named.getAliasNode()?.getText();
        const local = alias ?? name;

        if (name === 'toReactPlugin') {
          toReactPluginLocal = local;
        } else if (REACT_SYMBOL_RENAMES.has(name)) {
          const nextName = REACT_SYMBOL_RENAMES.get(name);
          named.setName(nextName);
          if (!alias) renamedLocals.set(local, nextName);
        }
      }
    }

    // Rename editorViewStages imports from registry editor component.
    for (const named of decl.getNamedImports()) {
      if (named.getName() === 'editorViewStages') {
        const alias = named.getAliasNode()?.getText();
        named.setName('editorViewFeatures');
        if (!alias) renamedLocals.set('editorViewStages', 'editorViewFeatures');
      }
    }
  }

  // Rename exported const editorViewStages -> editorViewFeatures
  for (const stmt of sourceFile.getVariableStatements()) {
    for (const decl of stmt.getDeclarations()) {
      if (decl.getName() === 'editorViewStages') {
        decl.rename('editorViewFeatures');
      }
    }
  }

  // Rename local identifier usages for renamed React symbols (outside browser evaluate closures).
  if (renamedLocals.size > 0) {
    for (const id of sourceFile.getDescendantsOfKind(SyntaxKind.Identifier)) {
      if (isInsideBrowserEvaluate(id)) continue;
      const parent = id.getParent();
      if (
        parent?.isKind(SyntaxKind.ImportSpecifier) ||
        (parent?.isKind(SyntaxKind.PropertyAccessExpression) &&
          parent.getNameNode() === id) ||
        (parent?.isKind(SyntaxKind.PropertyAssignment) &&
          parent.getNameNode() === id)
      ) {
        continue;
      }
      const next = renamedLocals.get(id.getText());
      if (next) {
        id.replaceWithText(next);
      }
    }
  }

  // 2. Rename JSX stages={...} -> features={...} on Plate view hosts.
  for (const attr of sourceFile.getDescendantsOfKind(SyntaxKind.JsxAttribute)) {
    if (isInsideBrowserEvaluate(attr)) continue;
    if (attr.getNameNode().getText() !== 'stages') continue;
    const jsxParent = attr.getParent()?.getParent();
    if (!jsxParent) continue;
    let tagName = '';
    if (
      jsxParent.isKind(SyntaxKind.JsxOpeningElement) ||
      jsxParent.isKind(SyntaxKind.JsxSelfClosingElement)
    ) {
      tagName = jsxParent.getTagNameNode().getText();
    }
    if (VIEW_HOST_JSX_TAGS.has(tagName)) {
      const initText = attr.getInitializer()?.getText() ?? '';
      if (/\bevent\s*:\s*['"]/.test(initText)) continue;
      attr.getNameNode().replaceWithText('features');
    }
  }

  // 3. Rewrite toReactPlugin(...).configure(...), toReactPlugin(...).withComponent(...), toReactPlugin(...).
  if (toReactPluginLocal) {
    // Process outer chained calls first (bottom-up would strip inner first; outer-first handles chains cleanly).
    let madeProgress = true;
    while (madeProgress) {
      madeProgress = false;
      const calls = sourceFile.getDescendantsOfKind(SyntaxKind.CallExpression);
      for (const call of calls) {
        if (call.wasForgotten() || isInsideBrowserEvaluate(call)) continue;
        const expr = call.getExpression();

        // Case A: toReactPlugin(Base).configure(cfg) or toReactPlugin(Base).withComponent(Comp)
        if (expr.isKind(SyntaxKind.PropertyAccessExpression)) {
          const method = expr.getName();
          const recv = unwrapExpr(expr.getExpression());
          if (
            (method === 'configure' || method === 'withComponent') &&
            recv?.isKind(SyntaxKind.CallExpression) &&
            recv.getExpression().getText() === toReactPluginLocal
          ) {
            const recvArgs = recv.getArguments();
            if (recvArgs.length === 1) {
              const baseText = recvArgs[0].getText();
              const callArgs = call.getArguments();
              if (method === 'withComponent' && callArgs.length === 1) {
                const keyExpr = inferPluginKeyExpr(baseText);
                const viewItem = lowerComponentEntry(
                  baseText,
                  keyExpr,
                  callArgs[0].getText(),
                  neededReact,
                  localDomSpecFns,
                  localPlainDecls
                );
                replaceExprWithItems(
                  call,
                  [baseText, viewItem],
                  baseText,
                  neededReact
                );
                madeProgress = true;
                break;
              }
              if (
                method === 'configure' &&
                callArgs.length === 1 &&
                callArgs[0].isKind(SyntaxKind.ObjectLiteralExpression)
              ) {
                const items = lowerPluginConfig({
                  baseExprText: baseText,
                  configObj: callArgs[0],
                  hasStaticElementImport,
                  keepComponentOnConfigure,
                  localDomSpecFns,
                  localPlainDecls,
                  neededCore,
                  neededReact,
                });
                if (items) {
                  replaceExprWithItems(call, items, baseText, neededReact);
                } else {
                  call.replaceWithText(
                    `${baseText}.configure(${callArgs[0].getText()})`
                  );
                }
                madeProgress = true;
                break;
              }
            }
          }
        }

        // Case B: direct toReactPlugin(Base) or toReactPlugin(Base, cfg)
        if (expr.getText() === toReactPluginLocal) {
          const args = call.getArguments();
          if (args.length === 1) {
            call.replaceWithText(args[0].getText());
            madeProgress = true;
            break;
          }
          if (
            args.length === 2 &&
            args[1].isKind(SyntaxKind.ObjectLiteralExpression)
          ) {
            const baseText = args[0].getText();
            const items = lowerPluginConfig({
              baseExprText: baseText,
              configObj: args[1],
              hasStaticElementImport,
              keepComponentOnConfigure,
              localDomSpecFns,
              localPlainDecls,
              neededCore,
              neededReact,
            });
            if (items) {
              replaceExprWithItems(call, items, baseText, neededReact);
              madeProgress = true;
              break;
            }
          }
          warnings.push(
            `${filePath}: manual-review complex toReactPlugin call: ${call.getText().slice(0, 80)}`
          );
        }
      }
    }
  }

  // 4. Rewrite P.withComponent(Comp) and P.configure({ component/shortcuts/inputRules/rules/slots/on/decorate/inject/render/editOnly/lifecycle/extra }).
  let madeProgress = true;
  while (madeProgress) {
    madeProgress = false;
    const calls = sourceFile.getDescendantsOfKind(SyntaxKind.CallExpression);
    for (const call of calls) {
      if (call.wasForgotten() || isInsideBrowserEvaluate(call)) continue;
      const expr = call.getExpression();
      if (!expr.isKind(SyntaxKind.PropertyAccessExpression)) continue;
      const method = expr.getName();
      const recv = expr.getExpression();

      if (method === 'withComponent' && call.getArguments().length === 1) {
        if (!isLikelyPluginExpr(recv)) continue;
        const compText = call.getArguments()[0].getText();
        if (
          keepComponentOnConfigure ||
          isStaticComponentExpr(compText, hasStaticElementImport)
        ) {
          continue;
        }
        const baseText = recv.getText();
        const keyExpr = inferPluginKeyExpr(baseText);
        const viewItem = lowerComponentEntry(
          baseText,
          keyExpr,
          compText,
          neededReact,
          localDomSpecFns,
          localPlainDecls
        );
        replaceExprWithItems(call, [baseText, viewItem], baseText, neededReact);
        madeProgress = true;
        break;
      }

      if (method === 'configure' && call.getArguments().length === 1) {
        const arg0 = call.getArguments()[0];
        if (!arg0.isKind(SyntaxKind.ObjectLiteralExpression)) continue;
        if (!isLikelyPluginExpr(recv)) continue;
        const baseText = recv.getText();
        const items = lowerPluginConfig({
          baseExprText: baseText,
          configObj: arg0,
          hasStaticElementImport,
          keepComponentOnConfigure,
          localDomSpecFns,
          localPlainDecls,
          neededCore,
          neededReact,
        });
        if (items) {
          replaceExprWithItems(call, items, baseText, neededReact);
          madeProgress = true;
          break;
        }
      }
    }
  }

  // 5. Remove now-unused toReactPlugin / registryWidgetAdapter imports.
  const removeIfUnused = (localName, origName) => {
    if (!localName) return;
    const refs = sourceFile
      .getDescendantsOfKind(SyntaxKind.Identifier)
      .filter((id) => {
        if (id.getText() !== localName) return false;
        const parent = id.getParent();
        return !parent?.isKind(SyntaxKind.ImportSpecifier);
      });
    if (refs.length > 0) return;
    for (const decl of reactImportDecls) {
      if (decl.wasForgotten()) continue;
      for (const named of [...decl.getNamedImports()]) {
        if (named.getName() === origName) {
          named.remove();
        }
      }
      if (
        !decl.getDefaultImport() &&
        !decl.getNamespaceImport() &&
        decl.getNamedImports().length === 0
      ) {
        decl.remove();
      }
    }
  };
  removeIfUnused(toReactPluginLocal, 'toReactPlugin');

  // 6. Add required native imports.
  for (const sym of neededReact) {
    if (REACT_FACET_IMPORTS.has(sym)) {
      ensureImport(sourceFile, sym, 'react');
    }
  }
  for (const sym of neededCore) {
    if (CORE_FACET_IMPORTS.has(sym)) {
      ensureImport(sourceFile, sym, 'core');
    }
  }

  const output = sourceFile.getFullText();
  return {
    changed: output !== code,
    code: output,
    warnings,
  };
}

const FENCE_RE = /^([ \t]*)(`{3,}|~{3,})([^\n]*)\n([\s\S]*?)^\1\2[ \t]*$/gm;

export function transformMarkdown(markdown, filePath = 'doc.mdx') {
  let changed = false;
  const warnings = [];
  const next = markdown.replace(FENCE_RE, (full, indent, ticks, info, body) => {
    const lang = info.trim().split(/\s+/)[0]?.toLowerCase() ?? '';
    if (!['js', 'jsx', 'ts', 'tsx'].includes(lang)) return full;
    if (/\b(?:v53|legacy|before)\b/i.test(info)) return full;
    const ext = lang === 'tsx' || lang === 'jsx' ? '.tsx' : '.ts';
    const dedented = indent
      ? body.replaceAll(new RegExp(`^${indent}`, 'gm'), '')
      : body;
    const res = transformCode(dedented, `${filePath}${ext}`);
    warnings.push(...res.warnings);
    if (!res.changed) return full;
    changed = true;
    const reindented = indent
      ? res.code
          .split('\n')
          .map((line) => (line.length > 0 ? `${indent}${line}` : line))
          .join('\n')
      : res.code;
    return `${indent}${ticks}${info}\n${reindented}${indent}${ticks}`;
  });
  return { changed: changed && next !== markdown, code: next, warnings };
}

export function shouldSkipRelPath(relPath) {
  const norm = relPath.replaceAll('\\', '/');
  if (SKIP_REL_FILES.has(norm) || /(?:^|\/)CHANGELOG\.md$/i.test(norm)) {
    return true;
  }
  // Allow spec/test files inside packages/platejs/src/ to be transformed!
  if (/\.(?:spec|test)\.[cm]?[jt]sx?$/.test(norm)) return false;
  return SKIP_REL_PREFIXES.some((prefix) => norm.startsWith(prefix));
}

function collectFiles(targets) {
  const out = [];
  const walk = (absPath) => {
    if (!fs.existsSync(absPath)) return;
    const stat = fs.statSync(absPath);
    if (stat.isFile()) {
      const rel = path.relative(REPO_ROOT, absPath);
      if (shouldSkipRelPath(rel)) return;
      const ext = path.extname(absPath);
      if (CODE_EXTS.has(ext) || DOC_EXTS.has(ext)) out.push(absPath);
      return;
    }
    if (!stat.isDirectory()) return;
    for (const entry of fs.readdirSync(absPath, { withFileTypes: true })) {
      if (entry.isDirectory()) {
        if (
          SKIP_DIRS.has(entry.name) ||
          entry.name.startsWith('.next') ||
          entry.name.startsWith('.turbo')
        ) {
          continue;
        }
        walk(path.join(absPath, entry.name));
      } else if (entry.isFile()) {
        const full = path.join(absPath, entry.name);
        const rel = path.relative(REPO_ROOT, full);
        if (shouldSkipRelPath(rel)) continue;
        const ext = path.extname(entry.name);
        if (CODE_EXTS.has(ext) || DOC_EXTS.has(ext)) out.push(full);
      }
    }
  };
  for (const t of targets) {
    walk(path.resolve(REPO_ROOT, t));
  }
  out.sort((a, b) => a.localeCompare(b));
  return out;
}

const QUICK_NEEDLE_RE =
  /\b(?:toReactPlugin|withComponent|registryWidgetAdapter|nodeWrappersFeature|EditorViewStages|PlateViewStage|editorViewStages|overlays)\b|subpaths\/(?:react|node-view|overlays)|from\s+['"]\.\.\/\.\.\/react['"]|stages\s*=|\.configure\s*\(\s*\{[\s\S]{0,600}?\b(?:component|shortcuts|rules|slots|on|decorate|inject|render|editOnly|lifecycle|extra)\s*:/;

function main() {
  const args = process.argv.slice(2);
  const check = args.includes('--check');
  const write = args.includes('--write');
  const positional = args.filter((a) => !a.startsWith('--'));
  const targets = positional.length > 0 ? positional : DEFAULT_SCAN_DIRS;

  if (!check && !write) {
    console.error(
      'Usage: node tooling/scripts/codemods/ax-w9-react-views.mjs [--check|--write] [paths...]'
    );
    process.exit(2);
  }

  const files = collectFiles(targets);
  const dirty = [];
  const allWarnings = [];

  for (const absFile of files) {
    const src = fs.readFileSync(absFile, 'utf-8');
    if (!QUICK_NEEDLE_RE.test(src)) continue;
    const rel = path.relative(REPO_ROOT, absFile);
    const ext = path.extname(absFile);
    const res = DOC_EXTS.has(ext)
      ? transformMarkdown(src, rel)
      : transformCode(src, rel);
    for (const w of res.warnings) allWarnings.push(w);
    if (res.changed) {
      dirty.push(rel);
      if (write) fs.writeFileSync(absFile, res.code, 'utf-8');
    }
  }

  if (allWarnings.length > 0) {
    console.warn(`[ax-w9-react-views] ${allWarnings.length} warning(s):`);
    for (const w of allWarnings.slice(0, 30)) console.warn(`  - ${w}`);
  }

  if (check) {
    if (dirty.length > 0) {
      console.error(
        `[ax-w9-react-views] --check FAILED: ${dirty.length} file(s) need migration:`
      );
      for (const f of dirty.slice(0, 50)) console.error(`  - ${f}`);
      process.exit(1);
    }
    console.log(
      `[ax-w9-react-views] --check OK (0 pending rewrites across ${files.length} scanned files)`
    );
    return;
  }

  console.log(
    `[ax-w9-react-views] --write updated ${dirty.length} file(s) (scanned ${files.length})`
  );
}

if (
  process.argv[1] &&
  path.resolve(process.argv[1]) === path.resolve(__filename)
) {
  main();
}
