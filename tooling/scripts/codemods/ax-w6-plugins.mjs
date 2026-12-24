#!/usr/bin/env node
/**
 * Deterministic ts-morph codemod for AX-First Wave W6 + W7 (Cut 1 Hard Delete).
 *
 * Rewrites:
 * - Owner Naming Lock: `defineExtension`/`Extension*`/`setExtensions`/`createEditor({ extensions })`
 *   -> `definePlugin`/`Plugin*`/`setPlugins`/`createEditor({ plugins })`
 * - `createEditorView(...)` -> `createView(...)`
 * - `createEditor(createKit([...]), val?, opts?)` -> `createEditor({ plugins: [...], value?, ...opts })`
 * - Legacy 45-field `definePlugin(...)` -> lean AX `definePlugin({ key, options?, requires?, conflicts?, build({ options }) { return [...]; } })`
 * - Legacy bag accesses:
 *   - `editor.plugin(P).installed` -> `hasPlugin(editor, P)`
 *   - `editor.plugin(P).store` -> `getPluginStore(editor, P)`
 *   - `editor.plugin(P).viewStore` -> `getPluginViewStore(editor, P)`
 *   - `editor.plugin(P).options` -> `pluginOptions(editor, P)`
 *   - `editor.plugin(P).schema.type` -> `pluginElementType(editor, P)`
 *   - `editor.update.result(...)` -> `updateResult(editor, ...)`
 *   - `tx.effects.emit(...)` -> `tx.emit(...)`
 *   - `tx.records.{get,set,patch,delete,has,entries}(...)` -> `record{Get,Set,Patch,Delete,Has,Entries}(tx, ...)`
 * - Supports `.ts`, `.tsx`, `.mts`, `.cts`, `.js`, `.jsx`, `.mjs`, and `.mdx`/`.md` fenced code blocks.
 *
 * Usage:
 *   node tooling/scripts/codemods/ax-w6-plugins.mjs --check [paths...]
 *   node tooling/scripts/codemods/ax-w6-plugins.mjs --write [paths...]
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

const EXTENSION_RENAMES = new Map([
  ['CompiledExtensions', 'CompiledPlugins'],
  ['compileExtensions', 'compilePlugins'],
  ['createEditorView', 'createView'],
  ['defineExtension', 'definePlugin'],
  ['Extension', 'Plugin'],
  ['ExtensionHandle', 'PluginHandle'],
  ['ExtensionNode', 'PluginNode'],
  ['ExtensionSpec', 'PluginSpec'],
  ['isExtension', 'isPlugin'],
  ['setExtensions', 'setPlugins'],
]);

const PLATE_MODULE_RE =
  /^(?:platejs(?:\/.*)?|(?:\.\.?\/)+core(?:\/.*)?|(?:\.\.?\/)+subpaths\/(?:root|react|authored\/react)(?:\/.*)?)$/;

const LEGACY_PLUGIN_FIELDS = new Set([
  'activate',
  'afterPublish',
  'api',
  'capabilities',
  'commands',
  'component',
  'contributions',
  'corrections',
  'decorate',
  'dom',
  'editOnly',
  'formats',
  'initialState',
  'initialViewState',
  'inject',
  'inputRules',
  'invariants',
  'node',
  'normalize',
  'on',
  'renderStatic',
  'rules',
  'schema',
  'shortcuts',
  'slots',
]);

const RECORD_METHODS = new Map([
  ['delete', 'recordDelete'],
  ['entries', 'recordEntries'],
  ['get', 'recordGet'],
  ['has', 'recordHas'],
  ['patch', 'recordPatch'],
  ['set', 'recordSet'],
]);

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
  'tooling/scripts/codemods/',
  'tooling/oxlint/',
  'tooling/scripts/doc-contracts/',
  'packages/cli/src/codemod/',
];

const SKIP_REL_FILES = new Set([
  'packages/cli/test/codemod.test.ts',
  'tooling/scripts/check-plate-doc-code-contracts.test.mjs',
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

function isPlateSpecifier(spec) {
  return PLATE_MODULE_RE.test(spec);
}

function ensureImport(sourceFile, symbolName, preferredSpecifier = 'platejs') {
  const existingDecls = sourceFile.getImportDeclarations();
  for (const decl of existingDecls) {
    for (const named of decl.getNamedImports()) {
      const localName = named.getAliasNode()?.getText() ?? named.getName();
      if (localName === symbolName) return;
    }
  }
  const plateDecl = existingDecls.find(
    (d) =>
      !d.isTypeOnly() &&
      isPlateSpecifier(d.getModuleSpecifierValue()) &&
      !d.getModuleSpecifierValue().endsWith('/react')
  );
  if (plateDecl) {
    plateDecl.addNamedImport(symbolName);
    return;
  }
  const anyPlateDecl = existingDecls.find(
    (d) => !d.isTypeOnly() && isPlateSpecifier(d.getModuleSpecifierValue())
  );
  if (anyPlateDecl) {
    anyPlateDecl.addNamedImport(symbolName);
    return;
  }
  sourceFile.addImportDeclaration({
    moduleSpecifier: preferredSpecifier,
    namedImports: [symbolName],
  });
}

function getPropertyText(objLit, name) {
  const prop = objLit.getProperty(name);
  if (!prop) return null;
  if (prop.isKind(SyntaxKind.PropertyAssignment)) {
    return prop.getInitializer()?.getText() ?? null;
  }
  if (prop.isKind(SyntaxKind.ShorthandPropertyAssignment)) {
    return prop.getName();
  }
  if (prop.isKind(SyntaxKind.MethodDeclaration)) {
    const params = prop
      .getParameters()
      .map((p) => p.getText())
      .join(', ');
    const body = prop.getBody()?.getText() ?? '{}';
    return `(${params}) => ${body}`;
  }
  return null;
}

function transformLegacyDefinePlugin(callExpr, neededImports, warnings) {
  const args = callExpr.getArguments();
  if (!args.length) return false;

  let keyExprText = null;
  let specObj = null;

  if (
    args.length === 2 &&
    (args[0].isKind(SyntaxKind.StringLiteral) ||
      args[0].isKind(SyntaxKind.NoSubstitutionTemplateLiteral) ||
      args[0].isKind(SyntaxKind.TemplateExpression)) &&
    args[1].isKind(SyntaxKind.ObjectLiteralExpression)
  ) {
    keyExprText = args[0].getText();
    specObj = args[1];
  } else if (
    args.length === 1 &&
    args[0].isKind(SyntaxKind.ObjectLiteralExpression)
  ) {
    specObj = args[0];
    keyExprText = getPropertyText(specObj, 'key');
  } else {
    return false;
  }

  if (!keyExprText || !specObj) return false;
  if (specObj.getProperty('build')) return false;

  const propNames = specObj
    .getProperties()
    .map((p) =>
      p.isKind(SyntaxKind.PropertyAssignment) ||
      p.isKind(SyntaxKind.ShorthandPropertyAssignment) ||
      p.isKind(SyntaxKind.MethodDeclaration)
        ? p.getName()
        : null
    )
    .filter(Boolean);

  const hasLegacyField =
    args.length === 2 || propNames.some((n) => LEGACY_PLUGIN_FIELDS.has(n));
  if (!hasLegacyField) return false;

  // Hand-review guard: skip automatic rewrite if legacy `api` or `commands` (`around`/`handle`) is present
  if (propNames.includes('api') || propNames.includes('commands')) {
    warnings.push(
      `manual-review: definePlugin(${keyExprText}) uses legacy api/commands`
    );
    return false;
  }

  const facetItems = [];
  const optionsText = getPropertyText(specObj, 'options');
  const requiresText = getPropertyText(specObj, 'requires');
  const conflictsText = getPropertyText(specObj, 'conflicts');

  const nodeText = getPropertyText(specObj, 'node');
  if (nodeText) {
    neededImports.add('nodeSchema');
    facetItems.push(`nodeSchema(${keyExprText}, ${nodeText})`);
  }

  const schemaText = getPropertyText(specObj, 'schema');
  if (schemaText) {
    neededImports.add('schemaContribution');
    facetItems.push(`schemaContribution(${schemaText}, ${keyExprText})`);
  }

  const capsText = getPropertyText(specObj, 'capabilities');
  if (capsText) {
    neededImports.add('provide');
    neededImports.add('capabilityFacet');
    const prop = specObj.getProperty('capabilities');
    const init = prop?.isKind(SyntaxKind.PropertyAssignment)
      ? prop.getInitializer()
      : null;
    if (init?.isKind(SyntaxKind.ArrayLiteralExpression)) {
      for (const el of init.getElements()) {
        facetItems.push(`provide(capabilityFacet, ${el.getText()})`);
      }
    } else {
      facetItems.push(
        `...(typeof (${capsText}) === 'function' ? (${capsText})(options) : (${capsText})).map((slot: any) => provide(capabilityFacet, slot))`
      );
    }
  }

  const corrText = getPropertyText(specObj, 'corrections');
  const normText = getPropertyText(specObj, 'normalize');
  if (corrText || normText) {
    neededImports.add('provide');
    neededImports.add('correctionFacet');
    const parts = [];
    if (corrText) parts.push(`correct: ${corrText}`);
    if (normText) parts.push(`normalize: ${normText}`);
    facetItems.push(`provide(correctionFacet, { ${parts.join(', ')} })`);
  }

  const invText = getPropertyText(specObj, 'invariants');
  if (invText) {
    neededImports.add('provide');
    neededImports.add('invariantFacet');
    facetItems.push(
      `provide(invariantFacet, { check: ${invText}, key: ${keyExprText} })`
    );
  }

  const rulesText = getPropertyText(specObj, 'rules');
  if (rulesText) {
    neededImports.add('provide');
    neededImports.add('editingRuleFacet');
    facetItems.push(
      `provide(editingRuleFacet, { pluginKey: ${keyExprText}, rules: ${rulesText}, type: ${keyExprText} })`
    );
  }

  const editOnlyText = getPropertyText(specObj, 'editOnly');
  if (editOnlyText) {
    neededImports.add('provide');
    neededImports.add('editOnlyFacet');
    facetItems.push(
      `provide(editOnlyFacet, { editOnly: ${editOnlyText}, pluginKey: ${keyExprText} })`
    );
  }

  const shortcutsText = getPropertyText(specObj, 'shortcuts');
  if (shortcutsText) {
    neededImports.add('keymap');
    facetItems.push(`keymap(${keyExprText}, ${shortcutsText})`);
  }

  const inputRulesText = getPropertyText(specObj, 'inputRules');
  if (inputRulesText) {
    neededImports.add('provide');
    neededImports.add('inputRuleFacet');
    const prop = specObj.getProperty('inputRules');
    const init = prop?.isKind(SyntaxKind.PropertyAssignment)
      ? prop.getInitializer()
      : null;
    if (init?.isKind(SyntaxKind.ArrayLiteralExpression)) {
      for (const el of init.getElements()) {
        facetItems.push(`provide(inputRuleFacet, ${el.getText()})`);
      }
    } else {
      facetItems.push(
        `...(${inputRulesText}).map((rule: any) => provide(inputRuleFacet, rule))`
      );
    }
  }

  const initStateText = getPropertyText(specObj, 'initialState');
  const initViewStateText = getPropertyText(specObj, 'initialViewState');
  if (initStateText || initViewStateText) {
    neededImports.add('provide');
    neededImports.add('pluginStoreFacet');
    const parts = [`key: ${keyExprText}`];
    if (initStateText) parts.push(`initialState: ${initStateText}`);
    if (initViewStateText) parts.push(`initialViewState: ${initViewStateText}`);
    facetItems.push(`provide(pluginStoreFacet, { ${parts.join(', ')} })`);
  }

  const onText = getPropertyText(specObj, 'on');
  if (onText) {
    neededImports.add('provide');
    neededImports.add('domEventFacet');
    facetItems.push(
      `provide(domEventFacet, { on: ${onText}, pluginKey: ${keyExprText} })`
    );
  }

  const activateText = getPropertyText(specObj, 'activate');
  if (activateText) {
    neededImports.add('provide');
    neededImports.add('lifecycleFacet');
    facetItems.push(`provide(lifecycleFacet, { mount: ${activateText} })`);
  }

  const afterPublishText = getPropertyText(specObj, 'afterPublish');
  if (afterPublishText) {
    neededImports.add('provide');
    neededImports.add('commitListener');
    facetItems.push(`provide(commitListener, ${afterPublishText})`);
  }

  const compText = getPropertyText(specObj, 'component');
  if (compText) {
    neededImports.add('provide');
    neededImports.add('componentFacet');
    facetItems.push(
      `provide(componentFacet, { component: ${compText}, pluginKey: ${keyExprText}, type: ${keyExprText} })`
    );
  }

  const decorateText = getPropertyText(specObj, 'decorate');
  if (decorateText) {
    neededImports.add('provide');
    neededImports.add('decorationFacet');
    facetItems.push(
      `provide(decorationFacet, { decorate: ${decorateText}, pluginKey: ${keyExprText} })`
    );
  }

  const injectText = getPropertyText(specObj, 'inject');
  if (injectText) {
    neededImports.add('provide');
    neededImports.add('injectFacet');
    facetItems.push(
      `provide(injectFacet, { inject: ${injectText}, pluginKey: ${keyExprText} })`
    );
  }

  const renderStaticText = getPropertyText(specObj, 'renderStatic');
  if (renderStaticText) {
    neededImports.add('provide');
    neededImports.add('renderStaticFacet');
    facetItems.push(
      `provide(renderStaticFacet, { options, render: ${renderStaticText}, type: ${keyExprText} })`
    );
  }

  const outFields = [`key: ${keyExprText}`];
  if (optionsText) outFields.push(`options: ${optionsText}`);
  if (requiresText) outFields.push(`requires: ${requiresText}`);
  if (conflictsText) outFields.push(`conflicts: ${conflictsText}`);
  const usesOptions = facetItems.some((s) => /\boptions\b/.test(s));
  const buildSig = usesOptions ? 'build({ options })' : 'build()';
  outFields.push(`${buildSig} { return [${facetItems.join(', ')}]; }`);

  callExpr.replaceWithText(`definePlugin({ ${outFields.join(', ')} })`);
  return true;
}

const SHARED_PROJECT = new Project({
  compilerOptions: { allowJs: true, jsx: 1 },
  manipulationSettings: { quoteKind: QuoteKind.Single },
  useInMemoryFileSystem: true,
});

const FAST_CANDIDATE_RE =
  /\b(?:CompiledExtensions|compileExtensions|createEditorView|defineCommand|defineExtension|editorCommands|editorReads|Extension|ExtensionHandle|ExtensionNode|ExtensionSpec|isExtension|setExtensions|createKit|definePlugin|extensions)\b|\.extend\(|\.plugin\(|\.read(?:\(|\.)|\.update\.|\.kit\.pluginsByKey|\.effects\.emit|\.records\.|\btx\.(?:changes|plugins)\b/;

const LEGACY_TO_REACT_KEYS = new Set([
  'api',
  'commands',
  'dependencies',
  'handlers',
  'node',
  'read',
  'readMiddleware',
  'reads',
  'schema',
  'surfaces',
  'transforms',
  'update',
]);

const FN_PROTOTYPE_METHODS = new Set(['apply', 'bind', 'call', 'toString']);

function isPluginLikeExtendReceiver(exprText) {
  const cleaned = exprText.replace(/\s+/g, '');
  if (
    /Schema$/i.test(cleaned) ||
    /(?:^|\.)(?:schema|expect|test|baseTest|z|zod|sel|selection|innerSelection|domSelection|asAny\(\))$/i.test(
      cleaned
    ) ||
    cleaned.endsWith('Input') ||
    /^require\(['"]@playwright\/test['"]\)$/.test(cleaned)
  ) {
    return false;
  }
  return (
    /Plugin\b/.test(cleaned) ||
    /^(?:definePlugin|toReactPlugin)\(/.test(cleaned)
  );
}

function collectResidualLegacyIssues(sf, warnings) {
  const add = (msg) => {
    if (!warnings.includes(msg)) warnings.push(msg);
  };

  for (const call of sf.getDescendantsOfKind(SyntaxKind.CallExpression)) {
    if (call.wasForgotten()) continue;
    const expr = call.getExpression();
    const args = call.getArguments();

    if (expr.isKind(SyntaxKind.Identifier)) {
      const fnName = expr.getText();
      if (fnName === 'definePlugin') {
        if (args.length >= 2) {
          add(
            `unmigrated: legacy 2-arg definePlugin(${args[0].getText()}, ...)`
          );
        } else if (
          args.length === 1 &&
          args[0].isKind(SyntaxKind.ObjectLiteralExpression) &&
          !args[0].getProperty('build')
        ) {
          const props = args[0]
            .getProperties()
            .map((p) =>
              p.isKind(SyntaxKind.PropertyAssignment) ||
              p.isKind(SyntaxKind.ShorthandPropertyAssignment) ||
              p.isKind(SyntaxKind.MethodDeclaration)
                ? p.getName()
                : null
            )
            .filter(Boolean);
          const legacy = props.filter((n) => LEGACY_PLUGIN_FIELDS.has(n));
          if (legacy.length) {
            add(
              `unmigrated: definePlugin() has legacy fields (${legacy.join(', ')})`
            );
          }
        }
      } else if (
        fnName === 'defineCommand' &&
        args.length === 2 &&
        args[1].isKind(SyntaxKind.ObjectLiteralExpression) &&
        args[1].getProperty('build')
      ) {
        add(
          `unmigrated: legacy defineCommand(${args[0].getText()}, { build }) overload`
        );
      } else if (
        fnName === 'toReactPlugin' &&
        args.length >= 2 &&
        args[1].isKind(SyntaxKind.ObjectLiteralExpression)
      ) {
        for (const p of args[1].getProperties()) {
          const propName =
            p.isKind(SyntaxKind.PropertyAssignment) ||
            p.isKind(SyntaxKind.ShorthandPropertyAssignment) ||
            p.isKind(SyntaxKind.MethodDeclaration)
              ? p.getName()
              : null;
          if (propName && LEGACY_TO_REACT_KEYS.has(propName)) {
            add(`unmigrated: removed v53 key "${propName}" in toReactPlugin()`);
          }
        }
      }
      continue;
    }

    if (expr.isKind(SyntaxKind.PropertyAccessExpression)) {
      const method = expr.getName();
      const recv = expr.getExpression().getText();
      if (method === 'extend' && isPluginLikeExtendReceiver(recv)) {
        add(`unmigrated: removed plugin .extend() on ${recv}`);
      } else if (
        method === 'plugin' &&
        (recv === 'editor' || /(?:^|\.)editor$/i.test(recv))
      ) {
        add(`unmigrated: removed ${recv}.plugin() bag call`);
      } else if (
        method === 'read' &&
        (recv === 'editor' || /(?:^|\.)editor$/i.test(recv))
      ) {
        add(`unmigrated: removed ${recv}.read() call`);
      }
    }
  }

  for (const prop of sf.getDescendantsOfKind(
    SyntaxKind.PropertyAccessExpression
  )) {
    if (prop.wasForgotten()) continue;
    const name = prop.getName();
    const recv = prop.getExpression().getText();
    if (recv === 'editor.read' || recv.endsWith('.editor.read')) {
      add(`unmigrated: removed ${recv}.${name} bag access`);
    } else if (
      (recv === 'editor.update' || recv.endsWith('.editor.update')) &&
      !FN_PROTOTYPE_METHODS.has(name)
    ) {
      add(`unmigrated: removed ${recv}.${name} bag access`);
    } else if (
      (recv === 'tx' || recv.endsWith('.tx')) &&
      (name === 'changes' || name === 'plugins')
    ) {
      add(`unmigrated: removed tx.${name} bag access`);
    }
  }

  const localVarNames = new Set(
    sf
      .getDescendantsOfKind(SyntaxKind.VariableDeclaration)
      .map((d) => d.getName())
  );
  for (const id of sf.getDescendantsOfKind(SyntaxKind.Identifier)) {
    if (id.wasForgotten()) continue;
    const name = id.getText();
    if (name !== 'editorCommands' && name !== 'editorReads') continue;
    if (localVarNames.has(name)) continue;
    const parent = id.getParent();
    if (
      parent?.isKind(SyntaxKind.VariableDeclaration) &&
      parent.getNameNode() === id
    ) {
      continue;
    }
    if (
      parent?.isKind(SyntaxKind.PropertyAccessExpression) &&
      parent.getNameNode() === id &&
      !isPlateSpecifier(parent.getExpression().getText())
    ) {
      continue;
    }
    add(`unmigrated: removed ${name} symbol`);
  }
}

export function transformCode(code, filePath = 'file.tsx') {
  if (!FAST_CANDIDATE_RE.test(code)) {
    return { changed: false, code, warnings: [] };
  }
  const sf = SHARED_PROJECT.createSourceFile(filePath, code, {
    overwrite: true,
  });
  try {
    const warnings = [];
    const neededImports = new Set();
    let changed = false;

    // 1. Rename Plate imports (Extension* -> Plugin*, createEditorView -> createView, drop createKit if rewritten)
    const plateImportedRenames = new Map();
    for (const decl of sf.getImportDeclarations()) {
      const spec = decl.getModuleSpecifierValue();
      if (!isPlateSpecifier(spec)) continue;
      for (const named of decl.getNamedImports()) {
        const orig = named.getName();
        const renamed = EXTENSION_RENAMES.get(orig);
        if (renamed) {
          const alias = named.getAliasNode()?.getText();
          const alreadyHas = decl
            .getNamedImports()
            .some((other) => other !== named && other.getName() === renamed);
          if (alreadyHas && !alias) {
            named.remove();
          } else {
            named.setName(renamed);
          }
          if (!alias) plateImportedRenames.set(orig, renamed);
          changed = true;
        }
      }
    }

    // Update identifier references for renamed imports
    if (plateImportedRenames.size > 0) {
      for (const id of sf.getDescendantsOfKind(SyntaxKind.Identifier)) {
        const name = id.getText();
        const target = plateImportedRenames.get(name);
        if (!target) continue;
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
        id.replaceWithText(target);
        changed = true;
      }
    }

    // Also rename standalone `defineExtension(...)`, `setExtensions(...)`, `createEditorView(...)` calls
    for (const call of sf.getDescendantsOfKind(SyntaxKind.CallExpression)) {
      if (call.wasForgotten()) continue;
      const expr = call.getExpression();
      if (!expr.isKind(SyntaxKind.Identifier)) continue;
      const name = expr.getText();
      if (
        name === 'defineExtension' ||
        name === 'setExtensions' ||
        name === 'createEditorView' ||
        name === 'compileExtensions' ||
        name === 'isExtension'
      ) {
        expr.replaceWithText(EXTENSION_RENAMES.get(name));
        changed = true;
      }
    }

    // 2. Rewrite `createEditor({ extensions: ... })` -> `createEditor({ plugins: ... })`
    //    and `createEditor(createKit(P), val?, opts?)` -> `createEditor({ plugins: P, ... })`
    for (const call of sf.getDescendantsOfKind(SyntaxKind.CallExpression)) {
      if (call.wasForgotten()) continue;
      const expr = call.getExpression();
      const fnName = expr.isKind(SyntaxKind.Identifier) ? expr.getText() : null;
      if (fnName !== 'createEditor' && fnName !== 'useCreateEditor') continue;
      const args = call.getArguments();
      if (
        args.length === 1 &&
        args[0].isKind(SyntaxKind.ObjectLiteralExpression)
      ) {
        const extProp = args[0].getProperty('extensions');
        const plugProp = args[0].getProperty('plugins');
        if (extProp && !plugProp) {
          if (extProp.isKind(SyntaxKind.PropertyAssignment)) {
            extProp.getNameNode().replaceWithText('plugins');
            changed = true;
          } else if (extProp.isKind(SyntaxKind.ShorthandPropertyAssignment)) {
            extProp.replaceWithText('plugins: extensions');
            changed = true;
          }
        } else if (
          extProp?.isKind(SyntaxKind.PropertyAssignment) &&
          plugProp?.isKind(SyntaxKind.PropertyAssignment)
        ) {
          const extInit = extProp.getInitializer();
          const plugInit = plugProp.getInitializer();
          if (extInit && plugInit) {
            const extPart = extInit.isKind(SyntaxKind.ArrayLiteralExpression)
              ? extInit
                  .getElements()
                  .map((e) => e.getText())
                  .join(', ')
              : `...(${extInit.getText()} ?? [])`;
            const plugPart = plugInit.isKind(SyntaxKind.ArrayLiteralExpression)
              ? plugInit
                  .getElements()
                  .map((e) => e.getText())
                  .join(', ')
              : `...(${plugInit.getText()} ?? [])`;
            const merged = [plugPart, extPart].filter(Boolean).join(', ');
            plugInit.replaceWithText(`[${merged}]`);
            extProp.remove();
            changed = true;
          }
        }
      } else if (
        args.length >= 1 &&
        args[0].isKind(SyntaxKind.CallExpression) &&
        args[0].getExpression().getText() === 'createKit'
      ) {
        const kitArgs = args[0].getArguments();
        const pluginsText = kitArgs[0]?.getText() ?? '[]';
        const fields = [`plugins: ${pluginsText}`];
        if (args[1] && args[1].getText() !== 'undefined') {
          fields.push(`value: ${args[1].getText()}`);
        }
        if (args[2] && args[2].getText() !== 'undefined') {
          fields.push(`...(${args[2].getText()})`);
        }
        call.replaceWithText(`${fnName}({ ${fields.join(', ')} })`);
        changed = true;
      }
    }

    // 3. Rewrite legacy `definePlugin(...)`
    const pluginCalls = sf
      .getDescendantsOfKind(SyntaxKind.CallExpression)
      .filter((c) => c.getExpression().getText() === 'definePlugin');
    for (const call of pluginCalls) {
      if (call.wasForgotten()) continue;
      if (transformLegacyDefinePlugin(call, neededImports, warnings)) {
        changed = true;
      }
    }

    // 4. Rewrite legacy bag expressions (`editor.plugin(P).{installed,store,viewStore,options,shortcuts,schema.type}`,
    //    destructured/variable-bound `const x = editor.plugin(P)`,
    //    `editor.update.result(...)`, `tx.effects.emit(...)`, `tx.records.*(...)`)
    const PLUGIN_PROP_TO_HELPER = new Map([
      ['installed', 'hasPlugin'],
      ['options', 'pluginOptions'],
      ['shortcuts', 'pluginShortcuts'],
      ['store', 'getPluginStore'],
      ['viewStore', 'getPluginViewStore'],
    ]);

    const isEditorPluginCall = (node) => {
      if (!node?.isKind(SyntaxKind.CallExpression)) return false;
      const expr = node.getExpression();
      if (!expr.isKind(SyntaxKind.PropertyAccessExpression)) return false;
      if (expr.getName() !== 'plugin') return false;
      if (node.getArguments().length !== 1) return false;
      const recvText = expr.getExpression().getText();
      if (recvText === 'Bun' || recvText === 'tailwind') return false;
      return true;
    };

    // 4a. Direct property access: `editor.plugin(P).schema.type` and `editor.plugin(P).<prop>`
    for (const propAccess of sf
      .getDescendantsOfKind(SyntaxKind.PropertyAccessExpression)
      .reverse()) {
      if (propAccess.wasForgotten()) continue;
      const propName = propAccess.getName();
      const expr = propAccess.getExpression();

      if (
        propName === 'type' &&
        expr.isKind(SyntaxKind.PropertyAccessExpression) &&
        expr.getName() === 'schema'
      ) {
        const inner = expr.getExpression();
        if (isEditorPluginCall(inner)) {
          const recv = inner.getExpression().getExpression().getText();
          const pluginArg = inner.getArguments()[0].getText();
          neededImports.add('pluginElementType');
          propAccess.replaceWithText(
            `pluginElementType(${recv}, ${pluginArg})`
          );
          changed = true;
          continue;
        }
      }

      const helper = PLUGIN_PROP_TO_HELPER.get(propName);
      if (helper && isEditorPluginCall(expr)) {
        const recv = expr.getExpression().getExpression().getText();
        const pluginArg = expr.getArguments()[0].getText();
        neededImports.add(helper);
        propAccess.replaceWithText(`${helper}(${recv}, ${pluginArg})`);
        changed = true;
      }
    }

    // 4b. Destructured / variable-bound `const x = editor.plugin(P)`
    for (const decl of sf
      .getDescendantsOfKind(SyntaxKind.VariableDeclaration)
      .reverse()) {
      if (decl.wasForgotten()) continue;
      const init = decl.getInitializer();
      if (!isEditorPluginCall(init)) continue;
      const recv = init.getExpression().getExpression().getText();
      const pluginArg = init.getArguments()[0].getText();
      const nameNode = decl.getNameNode();

      if (nameNode.isKind(SyntaxKind.ObjectBindingPattern)) {
        const stmt = decl.getVariableStatement();
        if (!stmt || stmt.getDeclarations().length !== 1) continue;
        const elements = nameNode.getElements();
        if (elements.length === 0) continue;
        const lines = [];
        const helpersUsed = [];
        let allSafe = true;
        for (const el of elements) {
          if (el.getDotDotDotToken() || el.getInitializer()) {
            allSafe = false;
            break;
          }
          const propName = el.getPropertyNameNode()?.getText() ?? el.getName();
          const localName = el.getNameNode();
          if (!localName.isKind(SyntaxKind.Identifier)) {
            allSafe = false;
            break;
          }
          const helper = PLUGIN_PROP_TO_HELPER.get(propName);
          if (!helper) {
            allSafe = false;
            break;
          }
          helpersUsed.push(helper);
          lines.push(
            `const ${localName.getText()} = ${helper}(${recv}, ${pluginArg});`
          );
        }
        if (!allSafe) continue;
        for (const h of helpersUsed) neededImports.add(h);
        stmt.replaceWithText(lines.join('\n'));
        changed = true;
        continue;
      }

      if (nameNode.isKind(SyntaxKind.Identifier)) {
        const stmt = decl.getVariableStatement();
        if (!stmt) continue;
        const varName = nameNode.getText();
        const scope =
          decl.getFirstAncestorByKind(SyntaxKind.Block) ??
          decl.getFirstAncestorByKind(SyntaxKind.CaseClause) ??
          decl.getFirstAncestorByKind(SyntaxKind.DefaultClause) ??
          sf;
        const declStart = decl.getEnd();

        // Check for shadowing or unsafe usages after declaration
        let safe = true;
        const replacements = [];
        for (const id of scope.getDescendantsOfKind(SyntaxKind.Identifier)) {
          if (id === nameNode || id.getText() !== varName) continue;
          if (id.getStart() < declStart) continue;
          const parent = id.getParent();
          if (!parent) continue;
          // Skip non-reference positions (property names in member access / object literals / type positions)
          if (
            (parent.isKind(SyntaxKind.PropertyAccessExpression) &&
              parent.getNameNode() === id) ||
            (parent.isKind(SyntaxKind.PropertyAssignment) &&
              parent.getNameNode() === id) ||
            parent.isKind(SyntaxKind.PropertySignature) ||
            parent.isKind(SyntaxKind.MethodSignature) ||
            parent.isKind(SyntaxKind.TypeReference) ||
            parent.isKind(SyntaxKind.ImportSpecifier) ||
            parent.isKind(SyntaxKind.BindingElement)
          ) {
            // If shadowed by another binding element, bail out conservatively
            if (
              parent.isKind(SyntaxKind.BindingElement) &&
              parent.getNameNode() === id
            ) {
              safe = false;
              break;
            }
            continue;
          }
          // Shadowed by nested variable or parameter
          if (
            (parent.isKind(SyntaxKind.VariableDeclaration) &&
              parent.getNameNode() === id) ||
            (parent.isKind(SyntaxKind.Parameter) &&
              parent.getNameNode() === id) ||
            (parent.isKind(SyntaxKind.FunctionDeclaration) &&
              parent.getNameNode() === id)
          ) {
            safe = false;
            break;
          }
          // Must be `x.<prop>` where `<prop>` is in PLUGIN_PROP_TO_HELPER or `x.schema.type`
          if (
            parent.isKind(SyntaxKind.PropertyAccessExpression) &&
            parent.getExpression() === id
          ) {
            const propName = parent.getName();
            const grand = parent.getParent();
            if (
              propName === 'schema' &&
              grand?.isKind(SyntaxKind.PropertyAccessExpression) &&
              grand.getExpression() === parent &&
              grand.getName() === 'type'
            ) {
              replacements.push({
                helper: 'pluginElementType',
                node: grand,
                text: `pluginElementType(${recv}, ${pluginArg})`,
              });
              continue;
            }
            const helper = PLUGIN_PROP_TO_HELPER.get(propName);
            if (helper) {
              // Do not rewrite assignment targets like `x.store = ...`
              if (
                grand?.isKind(SyntaxKind.BinaryExpression) &&
                grand.getLeft() === parent &&
                grand.getOperatorToken().getText().endsWith('=') &&
                grand.getOperatorToken().getText() !== '==' &&
                grand.getOperatorToken().getText() !== '===' &&
                grand.getOperatorToken().getText() !== '!=' &&
                grand.getOperatorToken().getText() !== '!==' &&
                grand.getOperatorToken().getText() !== '<=' &&
                grand.getOperatorToken().getText() !== '>='
              ) {
                safe = false;
                break;
              }
              replacements.push({
                helper,
                node: parent,
                text: `${helper}(${recv}, ${pluginArg})`,
              });
              continue;
            }
          }
          safe = false;
          break;
        }

        if (!safe || replacements.length === 0) continue;
        for (const r of replacements.reverse()) {
          if (!r.node.wasForgotten()) {
            neededImports.add(r.helper);
            r.node.replaceWithText(r.text);
          }
        }
        if (stmt.getDeclarations().length === 1) {
          stmt.remove();
        } else {
          decl.remove();
        }
        changed = true;
      }
    }

    for (const call of sf
      .getDescendantsOfKind(SyntaxKind.CallExpression)
      .reverse()) {
      if (call.wasForgotten()) continue;
      const expr = call.getExpression();
      if (!expr.isKind(SyntaxKind.PropertyAccessExpression)) continue;
      const method = expr.getName();
      const target = expr.getExpression();

      // `editor.update.plugins.reconfigure(...)` -> `reconfigurePlugins(editor, ...)`
      if (
        method === 'reconfigure' &&
        target.isKind(SyntaxKind.PropertyAccessExpression) &&
        target.getName() === 'plugins' &&
        target.getExpression().isKind(SyntaxKind.PropertyAccessExpression) &&
        target.getExpression().getName() === 'update'
      ) {
        const recv = target.getExpression().getExpression().getText();
        const argText = call
          .getArguments()
          .map((a) => a.getText())
          .join(', ');
        neededImports.add('reconfigurePlugins');
        call.replaceWithText(
          argText
            ? `reconfigurePlugins(${recv}, ${argText})`
            : `reconfigurePlugins(${recv})`
        );
        changed = true;
        continue;
      }

      // `editor.kit.pluginsByKey.has(K)` -> `hasPlugin(editor, K)`
      if (
        method === 'has' &&
        target.isKind(SyntaxKind.PropertyAccessExpression) &&
        target.getName() === 'pluginsByKey' &&
        target.getExpression().isKind(SyntaxKind.PropertyAccessExpression) &&
        target.getExpression().getName() === 'kit' &&
        call.getArguments().length === 1
      ) {
        const recv = target.getExpression().getExpression().getText();
        const argText = call.getArguments()[0].getText();
        neededImports.add('hasPlugin');
        call.replaceWithText(`hasPlugin(${recv}, ${argText})`);
        changed = true;
        continue;
      }

      // `editor.update.result(...)` -> `updateResult(editor, ...)`
      if (
        method === 'result' &&
        target.isKind(SyntaxKind.PropertyAccessExpression) &&
        target.getName() === 'update'
      ) {
        const recv = target.getExpression().getText();
        const argText = call
          .getArguments()
          .map((a) => a.getText())
          .join(', ');
        neededImports.add('updateResult');
        call.replaceWithText(
          argText
            ? `updateResult(${recv}, ${argText})`
            : `updateResult(${recv})`
        );
        changed = true;
        continue;
      }

      // `tx.effects.emit(...)` -> `tx.emit(...)`
      if (
        method === 'emit' &&
        target.isKind(SyntaxKind.PropertyAccessExpression) &&
        target.getName() === 'effects'
      ) {
        const recv = target.getExpression().getText();
        const argText = call
          .getArguments()
          .map((a) => a.getText())
          .join(', ');
        call.replaceWithText(`${recv}.emit(${argText})`);
        changed = true;
        continue;
      }

      // `tx.records.{get,set,patch,delete,has,entries}(...)` -> `record*(tx, ...)`
      const recordFn = RECORD_METHODS.get(method);
      if (
        recordFn &&
        target.isKind(SyntaxKind.PropertyAccessExpression) &&
        target.getName() === 'records' &&
        target.getExpression().getText() !== 'this'
      ) {
        const recv = target.getExpression().getText();
        const argText = call
          .getArguments()
          .map((a) => a.getText())
          .join(', ');
        neededImports.add(recordFn);
        call.replaceWithText(
          argText ? `${recordFn}(${recv}, ${argText})` : `${recordFn}(${recv})`
        );
        changed = true;
      }
    }

    // Clean up unused `createKit` import if no `createKit` identifiers remain
    for (const decl of sf.getImportDeclarations()) {
      if (!isPlateSpecifier(decl.getModuleSpecifierValue())) continue;
      const kitSpec = decl
        .getNamedImports()
        .find((n) => n.getName() === 'createKit');
      if (kitSpec) {
        const refs = sf
          .getDescendantsOfKind(SyntaxKind.Identifier)
          .filter(
            (id) =>
              id.getText() === 'createKit' &&
              !id.getParent()?.isKind(SyntaxKind.ImportSpecifier)
          );
        if (refs.length === 0) {
          kitSpec.remove();
          changed = true;
        }
      }
    }

    if (neededImports.size > 0) {
      for (const sym of [...neededImports].sort((a, b) => a.localeCompare(b))) {
        ensureImport(sf, sym);
      }
    }

    collectResidualLegacyIssues(sf, warnings);

    return {
      changed,
      code: changed ? sf.getFullText() : code,
      warnings,
    };
  } finally {
    SHARED_PROJECT.removeSourceFile(sf);
  }
}

const FENCE_RE =
  /^(```|~~~)(ts|tsx|js|jsx|typescript|javascript)([^\n]*)\n([\s\S]*?)^\1[ \t]*$/gm;

export function transformMarkdown(markdown, filePath = 'doc.mdx') {
  let changed = false;
  const warnings = [];
  const out = markdown.replace(FENCE_RE, (full, fence, lang, meta, body) => {
    const ext = lang === 'tsx' || lang === 'jsx' ? '.tsx' : '.ts';
    try {
      const res = transformCode(body, `${filePath}.fence${ext}`);
      warnings.push(...res.warnings);
      if (res.changed) {
        changed = true;
        return `${fence}${lang}${meta}\n${res.code}${res.code.endsWith('\n') ? '' : '\n'}${fence}`;
      }
    } catch {
      // Ignore non-parseable prose snippet fences
    }
    return full;
  });
  return { changed, code: out, warnings };
}

function collectFiles(roots) {
  const files = [];
  const walk = (p) => {
    if (!fs.existsSync(p)) return;
    const st = fs.statSync(p);
    if (st.isFile()) {
      const ext = path.extname(p);
      if (CODE_EXTS.has(ext) || DOC_EXTS.has(ext)) files.push(p);
      return;
    }
    if (!st.isDirectory()) return;
    for (const entry of fs.readdirSync(p, { withFileTypes: true })) {
      if (SKIP_DIRS.has(entry.name) || entry.name.startsWith('.next')) continue;
      walk(path.join(p, entry.name));
    }
  };
  for (const r of roots) walk(path.resolve(REPO_ROOT, r));
  return files.sort((a, b) => a.localeCompare(b));
}

export function runCli(argv = process.argv.slice(2)) {
  const modeWrite = argv.includes('--write');
  const rawTargets = argv.filter((a) => !a.startsWith('--'));
  const targets = rawTargets.length ? rawTargets : DEFAULT_SCAN_DIRS;
  const files = collectFiles(targets);

  const dirty = [];
  const allWarnings = [];

  for (const file of files) {
    const rel = path.relative(REPO_ROOT, file);
    if (SKIP_REL_FILES.has(rel)) continue;
    if (SKIP_REL_PREFIXES.some((prefix) => rel.startsWith(prefix))) continue;
    const src = fs.readFileSync(file, 'utf-8');
    const ext = path.extname(file);
    const res = DOC_EXTS.has(ext)
      ? transformMarkdown(src, file)
      : transformCode(src, file);
    for (const w of res.warnings) allWarnings.push(`${rel}: ${w}`);
    if (res.changed && res.code !== src) {
      dirty.push(rel);
      if (modeWrite) {
        fs.writeFileSync(file, res.code, 'utf-8');
      }
    }
  }

  if (modeWrite) {
    if (allWarnings.length) {
      console.warn(`Manual-review / unmigrated items (${allWarnings.length}):`);
      for (const w of allWarnings.slice(0, 50)) console.warn(`  ${w}`);
    }
    console.log(
      `Rewrote ${dirty.length} file(s) across ${files.length} scanned.`
    );
    return 0;
  }
  if (dirty.length || allWarnings.length) {
    if (dirty.length) {
      console.error(
        `ax-w6-plugins --check failed: ${dirty.length} file(s) need migration:`
      );
      for (const f of dirty.slice(0, 50)) console.error(`  ${f}`);
    }
    if (allWarnings.length) {
      console.error(
        `ax-w6-plugins --check failed: ${allWarnings.length} unmigrated legacy residue(s):`
      );
      for (const w of allWarnings.slice(0, 50)) console.error(`  ${w}`);
    }
    return 1;
  }
  console.log(`ax-w6-plugins --check passed (${files.length} files clean).`);
  return 0;
}

if (process.argv[1] && path.resolve(process.argv[1]) === __filename) {
  process.exit(runCli());
}
