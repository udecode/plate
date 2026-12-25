import { assertValidSyntax, parseSource } from '../ast';
import type {
  CodemodDefinition,
  CodemodDiagnostic,
  CodemodTransformOptions,
  CodemodTransformResult,
} from '../types';
import { runPass2 } from './v53-to-v54/ast-pass';
import { runPass1 } from './v53-to-v54/imports-pass';

const QUICK_V53_CHECK =
  /(?:@platejs\/|@udecode\/plate(?:[-/'"]|$)|['"]platejs(?:\/[^'"]+)?['"]|\b(?:usePlateEditor|createPlateEditor|createSlateEditor|createPlatePlugin|createSlatePlugin|toPlatePlugin|usePluginOption|usePluginOptions|useEditorPlugin|PlateContent|PlateElement|PlateLeaf|PlateText|PlateStatic|SlateElement|SlateLeaf|serializePlainText)\b|\.withComponent\s*\(|\.tf\b|\??\.(?:getOption|setOption|getOptions)\s*\(|\b[A-Za-z0-9_$]*[Ee]ditor\??\.api\.)/;

export const transformV53ToV54 = ({
  filePath,
  source,
}: CodemodTransformOptions): CodemodTransformResult => {
  if (!QUICK_V53_CHECK.test(source)) {
    return {
      changed: false,
      code: source,
      diagnostics: [],
      editsApplied: 0,
      skipped: true,
    };
  }

  const diagnostics: CodemodDiagnostic[] = [];
  const p1Ast = parseSource(source, filePath);
  const p1 = runPass1(source, p1Ast, filePath, diagnostics);
  const p2Ast = p1.editsCount > 0 ? parseSource(p1.code, filePath) : p1Ast;
  const p2 = runPass2(p1.code, p2Ast, filePath, p1, diagnostics);
  const changed = p2.code !== source;

  if (changed) {
    // Reparse guard: never emit syntactically invalid code.
    assertValidSyntax(p2.code, filePath);
  }

  return {
    changed,
    code: p2.code,
    diagnostics,
    editsApplied: p1.editsCount + p2.editsCount,
  };
};

export const v53ToV54Codemod: CodemodDefinition = {
  description:
    'Migrate a Plate v53 (@platejs/*) or pre-GA v54 codebase to the final v54 surface (platejs/* subpaths, EditorRoot/PlateView/Plate, canonical *Plugin names, useCreateEditor, .configure({ component }), literal element types, and structured TODOs).',
  id: 'v53-to-v54',
  packageJsonPolicy: 'v53-to-v54',
  transform: transformV53ToV54,
  updatesPackageJson: true,
};
