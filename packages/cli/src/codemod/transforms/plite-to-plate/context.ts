import type { AstNode } from '../../ast';
import { type BindingMap, collectImports } from '../../imports';
import type { CodemodDiagnostic } from '../../types';

export type AddedImportRequest = {
  importKind: 'type' | 'value';
  importedName: string;
  localName: string;
  targetModule: string;
};

export type PassContext = {
  addedImports: AddedImportRequest[];
  diagnostics: CodemodDiagnostic[];
  filePath: string;
  migratedPliteLocalNames: Set<string>;
};

export type PassResult = Readonly<{
  code: string;
  editsCount: number;
}>;

export const CONTENT_COMPONENT_NAMES = new Set([
  'Editable',
  'EditorContent',
  'VirtualizedEditable',
  'VirtualizedEditorContent',
]);

export const CONTENT_COMPONENT_MODULES = new Set([
  'platejs/react',
  'platejs/react/virtualized',
  'plitejs/react',
  'plitejs/react/virtualized',
]);

export const isPliteModule = (specifier: string): boolean =>
  specifier === 'plitejs' || specifier.startsWith('plitejs/');

export const isPliteOrPlateModule = (specifier: string): boolean =>
  isPliteModule(specifier) ||
  specifier === 'platejs' ||
  specifier.startsWith('platejs/');

export const collectPliteImports = (ast: AstNode): BindingMap =>
  collectImports(ast, isPliteModule);
