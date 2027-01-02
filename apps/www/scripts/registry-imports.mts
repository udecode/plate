import {
  type AstNode,
  getLocation,
  isAstNode,
  type ModuleImport,
  parseModuleImportsPairWithBabel,
  parseModuleImportsWithBabel,
} from './registry-imports/babel-imports.mts';
import {
  type ExplicitAnyOccurrence,
  findExplicitAny,
  findNonComponentRegistryReexports,
  findNumericInputValueProps,
  findUnusedReactImports,
  type NonComponentRegistryReexport,
  type NumericInputValueProp,
  type UnusedReactImport,
} from './registry-imports/buyer-compat-checks.mts';
import { scanLeadingEsmImports } from './registry-imports/fast-esm-scanner.mts';

const IMPORTABLE_SOURCE_FILE_REGEX = /\.[cm]?[jt]sx?$/;

export type {
  AstNode,
  ExplicitAnyOccurrence,
  ModuleImport,
  NonComponentRegistryReexport,
  NumericInputValueProp,
  UnusedReactImport,
};
export {
  findExplicitAny,
  findNonComponentRegistryReexports,
  findNumericInputValueProps,
  findUnusedReactImports,
  getLocation,
  isAstNode,
  parseModuleImportsPairWithBabel,
  parseModuleImportsWithBabel,
};

export function isImportableRegistrySource(filePath: string) {
  return IMPORTABLE_SOURCE_FILE_REGEX.test(filePath);
}

export function parseModuleImports(
  source: string,
  options: { filePath?: string; runtimeOnly?: boolean } = {}
): ModuleImport[] {
  const fast = scanLeadingEsmImports(source, options.runtimeOnly ?? false);
  if (fast !== null) return fast;
  return parseModuleImportsWithBabel(source, options);
}
