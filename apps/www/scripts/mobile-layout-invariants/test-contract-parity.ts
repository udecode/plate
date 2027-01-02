import fs from 'node:fs';
import path from 'node:path';

import ts from '@typescript/typescript6';

import { lineOf } from './source-invariants-ast';
import { parseMobileSpecContracts } from './test-contract-spec-parser';
import type { MobileLayoutViolation } from './types';

export const MOBILE_OVERFLOW_SPEC_PATH =
  'apps/www/tests/browser/suites/mobile-invariants/mobile-viewport-overflow-invariants.ts';

export const MOBILE_OVERFLOW_CONTRACT_UI_FILES = [
  'apps/www/src/components/code-block-command.tsx',
  'apps/www/src/components/demo-hosts/pagination-host.tsx',
  'apps/www/src/components/ui/alert.tsx',
  'apps/www/src/registry/components/editor/document-tabs.tsx',
  'apps/www/src/registry/components/editor/draw-toolbar-button.tsx',
  'apps/www/src/registry/components/editor/editor.tsx',
  'apps/www/src/registry/components/editor/html-export.tsx',
  'apps/www/src/registry/components/editor/ink-dock.tsx',
  'apps/www/src/registry/components/editor/page-chrome.tsx',
  'apps/www/src/registry/examples/document-tabs-demo.tsx',
  'apps/www/src/registry/examples/ink-demo.tsx',
  'apps/www/src/registry/examples/markdown-streaming-demo.tsx',
  'apps/www/src/registry/examples/pagination-demo.tsx',
] as const;

const INTERACTIVE_TAGS = new Set([
  'a',
  'button',
  'input',
  'select',
  'textarea',
  'Button',
  'ToolbarButton',
]);
const INTERACTIVE_ROLES = new Set([
  'button',
  'checkbox',
  'combobox',
  'link',
  'menuitem',
  'menuitemcheckbox',
  'menuitemradio',
  'option',
  'radio',
  'switch',
  'tab',
]);
const DESKTOP_SHOW_PREFIX_RE =
  /^(?:sm|md|lg|xl|2xl):(?:inline-flex|flex|block|inline-block|grid|inline)$/u;
const DYNAMIC_COUNT_LABEL_RE = /,\s*\d+\s+\w+$/u;

type TestIdTarget = Readonly<{
  file: string;
  interactive: boolean;
  line: number;
  role: string | null;
  subtreeStrings: ReadonlySet<string>;
  tag: string;
  testId: string;
}>;

type ButtonMatch = Readonly<{
  desktopOnly: boolean;
  file: string;
  line: number;
}>;

type UiContractIndex = Readonly<{
  allStringLiterals: ReadonlySet<string>;
  buttonsByName: ReadonlyMap<string, ButtonMatch[]>;
  slots: ReadonlySet<string>;
  testIds: ReadonlyMap<string, TestIdTarget[]>;
}>;

const collectStringsInNode = (node: ts.Node, out: Set<string>): void => {
  const visit = (cur: ts.Node) => {
    if (ts.isStringLiteral(cur) || ts.isNoSubstitutionTemplateLiteral(cur)) {
      const trimmed = cur.text.trim();
      if (trimmed) out.add(trimmed);
    } else if (ts.isJsxText(cur)) {
      const trimmed = cur.text.trim();
      if (trimmed) out.add(trimmed);
    }
    ts.forEachChild(cur, visit);
  };
  visit(node);
};

const getAttrInitializer = (attrs: ts.JsxAttributes, name: string) =>
  attrs.properties.find(
    (p): p is ts.JsxAttribute =>
      ts.isJsxAttribute(p) && p.name.getText() === name
  )?.initializer;

const getLiteralAttrValue = (attrs: ts.JsxAttributes, name: string) => {
  const init = getAttrInitializer(attrs, name);
  if (!init) return null;
  if (ts.isStringLiteral(init)) return init.text;
  if (
    ts.isJsxExpression(init) &&
    init.expression &&
    (ts.isStringLiteral(init.expression) ||
      ts.isNoSubstitutionTemplateLiteral(init.expression))
  ) {
    return init.expression.text;
  }
  return null;
};

const getClassStrings = (attrs: ts.JsxAttributes): string => {
  const init = getAttrInitializer(attrs, 'className');
  if (!init) return '';
  const parts: string[] = [];
  const visit = (node: ts.Node) => {
    if (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)) {
      parts.push(node.text);
    }
    ts.forEachChild(node, visit);
  };
  visit(init);
  return parts.join(' ');
};

const isDesktopOnlyClass = (classStr: string): boolean => {
  const tokens = classStr.split(/\s+/u).filter(Boolean);
  return (
    tokens.includes('max-sm:hidden') ||
    (tokens.includes('hidden') &&
      tokens.some((token) => DESKTOP_SHOW_PREFIX_RE.test(token)))
  );
};

const isInteractiveElement = (tag: string, role: string | null): boolean =>
  role !== null
    ? INTERACTIVE_ROLES.has(role)
    : INTERACTIVE_TAGS.has(tag) || tag.endsWith('Button');

export const indexUiContracts = (
  files: ReadonlyArray<Readonly<{ path: string; source: string }>>
): UiContractIndex => {
  const slots = new Set<string>();
  const allStringLiterals = new Set<string>();
  const testIds = new Map<string, TestIdTarget[]>();
  const buttonsByName = new Map<string, ButtonMatch[]>();
  const forwardedTestIds: Array<{
    componentName: string;
    file: string;
    interactive: boolean;
    line: number;
    propName: string;
    role: string | null;
    subtreeStrings: Set<string>;
    tag: string;
  }> = [];
  const forwardedSlots: Array<{ componentName: string; propName: string }> = [];
  const parsedFiles: Array<{ file: string; sourceFile: ts.SourceFile }> = [];

  const addTestId = (target: TestIdTarget) => {
    const list = testIds.get(target.testId) ?? [];
    list.push(target);
    testIds.set(target.testId, list);
  };

  const addButton = (name: string, match: ButtonMatch) => {
    const list = buttonsByName.get(name) ?? [];
    list.push(match);
    buttonsByName.set(name, list);
  };

  for (const entry of files) {
    const normalized = entry.path.replaceAll('\\', '/');
    const sourceFile = ts.createSourceFile(
      normalized,
      entry.source,
      ts.ScriptTarget.Latest,
      true,
      ts.ScriptKind.TSX
    );
    parsedFiles.push({ file: normalized, sourceFile });
    collectStringsInNode(sourceFile, allStringLiterals);

    const visit = (node: ts.Node, currentFnName: string | null) => {
      let fnName = currentFnName;
      if (ts.isFunctionDeclaration(node) && node.name) {
        fnName = node.name.text;
      } else if (
        ts.isVariableDeclaration(node) &&
        ts.isIdentifier(node.name) &&
        node.initializer &&
        (ts.isArrowFunction(node.initializer) ||
          ts.isFunctionExpression(node.initializer))
      ) {
        fnName = node.name.text;
      }

      if (ts.isJsxElement(node) || ts.isJsxSelfClosingElement(node)) {
        const opening = ts.isJsxElement(node) ? node.openingElement : node;
        const tag = opening.tagName.getText(sourceFile);
        const attrs = opening.attributes;

        const slotInit = getAttrInitializer(attrs, 'data-slot');
        const slotVal = getLiteralAttrValue(attrs, 'data-slot');
        if (slotVal) {
          slots.add(slotVal);
        } else if (
          fnName &&
          slotInit &&
          ts.isJsxExpression(slotInit) &&
          slotInit.expression &&
          ts.isIdentifier(slotInit.expression)
        ) {
          forwardedSlots.push({
            componentName: fnName,
            propName: slotInit.expression.text,
          });
        }

        const role = getLiteralAttrValue(attrs, 'role');
        const interactive = isInteractiveElement(tag, role);
        const testIdInit = getAttrInitializer(attrs, 'data-testid');

        if (testIdInit) {
          const subtreeStrings = new Set<string>();
          collectStringsInNode(node, subtreeStrings);
          const literalTestId = getLiteralAttrValue(attrs, 'data-testid');
          if (literalTestId) {
            addTestId({
              file: normalized,
              interactive,
              line: lineOf(sourceFile, opening),
              role,
              subtreeStrings,
              tag,
              testId: literalTestId,
            });
          } else if (
            fnName &&
            ts.isJsxExpression(testIdInit) &&
            testIdInit.expression &&
            ts.isIdentifier(testIdInit.expression)
          ) {
            forwardedTestIds.push({
              componentName: fnName,
              file: normalized,
              interactive,
              line: lineOf(sourceFile, opening),
              propName: testIdInit.expression.text,
              role,
              subtreeStrings,
              tag,
            });
          }
        }

        if (
          tag === 'button' ||
          tag === 'Button' ||
          tag === 'ToolbarButton' ||
          role === 'button'
        ) {
          const classInit = getAttrInitializer(attrs, 'className');
          const hasConditionalMaxSmHidden = Boolean(
            classInit?.getText(sourceFile).includes('&&') &&
            classInit.getText(sourceFile).includes('max-sm:hidden')
          );
          const match: ButtonMatch = {
            desktopOnly:
              !hasConditionalMaxSmHidden &&
              isDesktopOnlyClass(getClassStrings(attrs)),
            file: normalized,
            line: lineOf(sourceFile, opening),
          };
          const labelInit = getAttrInitializer(attrs, 'aria-label');
          if (labelInit) {
            const labelStrings = new Set<string>();
            collectStringsInNode(labelInit, labelStrings);
            for (const name of labelStrings) addButton(name, match);
          }
          if (ts.isJsxElement(node)) {
            const text = node.children
              .filter(ts.isJsxText)
              .map((c) => c.text.trim())
              .filter(Boolean)
              .join(' ');
            if (text) addButton(text, match);
          }
        }
      }

      ts.forEachChild(node, (child) => visit(child, fnName));
    };

    visit(sourceFile, null);
  }

  // Resolve one-hop forwarded testId and data-slot props (e.g., <PageLayoutModeToggle testId="pagination-toggle" />).
  if (forwardedTestIds.length > 0 || forwardedSlots.length > 0) {
    for (const { file, sourceFile } of parsedFiles) {
      const visit = (node: ts.Node) => {
        if (ts.isJsxElement(node) || ts.isJsxSelfClosingElement(node)) {
          const opening = ts.isJsxElement(node) ? node.openingElement : node;
          const tag = opening.tagName.getText(sourceFile);
          for (const fwd of forwardedSlots) {
            if (fwd.componentName !== tag) continue;
            const passed = getLiteralAttrValue(
              opening.attributes,
              fwd.propName
            );
            if (passed) slots.add(passed);
          }
          for (const fwd of forwardedTestIds) {
            if (fwd.componentName !== tag) continue;
            const passed = getLiteralAttrValue(
              opening.attributes,
              fwd.propName
            );
            if (!passed) continue;
            addTestId({
              file: `${file} -> ${fwd.file}`,
              interactive: fwd.interactive,
              line: lineOf(sourceFile, opening),
              role: fwd.role,
              subtreeStrings: fwd.subtreeStrings,
              tag: fwd.tag,
              testId: passed,
            });
          }
        }
        ts.forEachChild(node, visit);
      };
      visit(sourceFile);
    }
  }

  return { allStringLiterals, buttonsByName, slots, testIds };
};

export const checkMobileTestContractParity = ({
  specPath = MOBILE_OVERFLOW_SPEC_PATH,
  specSource,
  uiFiles,
}: {
  specPath?: string;
  specSource: string;
  uiFiles: ReadonlyArray<Readonly<{ path: string; source: string }>>;
}): MobileLayoutViolation[] => {
  const violations: MobileLayoutViolation[] = [];
  const ui = indexUiContracts(uiFiles);
  const spec = parseMobileSpecContracts(specPath, specSource);

  for (const query of spec.slotQueries) {
    if (!ui.slots.has(query.slot)) {
      violations.push({
        caseId: `mobile-test-contract:slot:${query.slot}`,
        detail: `${specPath}:${query.line} queries [data-slot="${query.slot}"], but no guarded mobile UI source renders data-slot="${query.slot}".`,
        file: specPath,
        fix: `Keep data-slot="${query.slot}" in the owning UI component or update ${specPath}:${query.line} alongside the UI change.`,
        law: 'MOBILE-TEST-CONTRACT-PARITY',
        line: query.line,
      });
    }
  }

  for (const query of spec.testIdQueries) {
    const targets = ui.testIds.get(query.id) ?? [];
    if (targets.length === 0) {
      violations.push({
        caseId: `mobile-test-contract:testid-missing:${query.id}`,
        detail: `${specPath}:${query.line} queries data-testid="${query.id}", but no guarded mobile UI source renders it.`,
        file: specPath,
        fix: `Preserve data-testid="${query.id}" in the owning UI component or update ${specPath}:${query.line} in the same change.`,
        law: 'MOBILE-TEST-CONTRACT-PARITY',
        line: query.line,
      });
      continue;
    }

    if (query.clickedDirectly && !targets.some((t) => t.interactive)) {
      const sample = targets[0];
      violations.push({
        caseId: `mobile-test-contract:testid-click-target:${query.id}`,
        detail: `${specPath}:${query.line} clicks getByTestId('${query.id}') directly, but ${sample.file}:${sample.line} renders it on non-interactive <${sample.tag}${sample.role ? ` role="${sample.role}"` : ''}>.`,
        file: sample.file,
        fix: `Update ${specPath}:${query.line} to click the child button inside getByTestId('${query.id}') (or render data-testid="${query.id}" on a clickable button).`,
        law: 'MOBILE-TEST-CONTRACT-PARITY',
        line: sample.line,
      });
    }

    for (const expected of query.expectedLiterals) {
      if (!targets.some((t) => t.subtreeStrings.has(expected.text))) {
        const sample = targets[0];
        violations.push({
          caseId: `mobile-test-contract:testid-text:${query.id}:${expected.text}`,
          detail: `${specPath}:${expected.line} asserts getByTestId('${query.id}').toHaveText('${expected.text}'), but ${sample.file}:${sample.line} does not render '${expected.text}' inside data-testid="${query.id}".`,
          file: sample.file,
          fix: `Update ${specPath}:${expected.line} to match the new rendered state of data-testid="${query.id}" (or restore '${expected.text}' inside it).`,
          law: 'MOBILE-TEST-CONTRACT-PARITY',
          line: sample.line,
        });
      }
    }
  }

  for (const query of spec.buttonQueries) {
    const matches = ui.buttonsByName.get(query.name);
    if (matches && matches.length > 0) {
      if (matches.every((m) => m.desktopOnly)) {
        const sample = matches[0];
        violations.push({
          caseId: `mobile-test-contract:button-mobile-hidden:${query.name}`,
          detail: `${specPath}:${query.line} queries button "${query.name}" at 390px, but every matching button in guarded UI sources (e.g. ${sample.file}:${sample.line}) is hidden on mobile (hidden md:* or max-sm:hidden).`,
          file: sample.file,
          fix: `Expose a mobile-visible trigger for "${query.name}" or update ${specPath}:${query.line} to locate the mobile trigger.`,
          law: 'MOBILE-TEST-CONTRACT-PARITY',
          line: sample.line,
        });
      }
    } else if (
      !DYNAMIC_COUNT_LABEL_RE.test(query.name) &&
      !ui.allStringLiterals.has(query.name)
    ) {
      violations.push({
        caseId: `mobile-test-contract:button-missing:${query.name}`,
        detail: `${specPath}:${query.line} queries button "${query.name}", which does not appear in any guarded mobile UI source.`,
        file: specPath,
        fix: `Preserve the "${query.name}" button label in the owning UI component or update ${specPath}:${query.line} alongside the UI change.`,
        law: 'MOBILE-TEST-CONTRACT-PARITY',
        line: query.line,
      });
    }
  }

  return violations;
};

export const runMobileTestContractParityCheck = (
  rootDir: string
): { checked: boolean; violations: MobileLayoutViolation[] } => {
  const absSpec = path.join(rootDir, MOBILE_OVERFLOW_SPEC_PATH);
  if (!fs.existsSync(absSpec)) {
    return { checked: false, violations: [] };
  }

  const specSource = fs.readFileSync(absSpec, 'utf-8');
  const uiFiles = MOBILE_OVERFLOW_CONTRACT_UI_FILES.filter((rel) =>
    fs.existsSync(path.join(rootDir, rel))
  ).map((rel) => ({
    path: rel,
    source: fs.readFileSync(path.join(rootDir, rel), 'utf-8'),
  }));

  return {
    checked: true,
    violations: checkMobileTestContractParity({
      specPath: MOBILE_OVERFLOW_SPEC_PATH,
      specSource,
      uiFiles,
    }),
  };
};
