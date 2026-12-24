import { assertValidSyntax, parseSource } from '../ast';
import type {
  CodemodDefinition,
  CodemodTransformOptions,
  CodemodTransformResult,
} from '../types';
import type { PassContext } from './plite-to-plate/context';
import { runPass4 } from './plite-to-plate/diagnostics-pass';
import { runPass1 } from './plite-to-plate/dom-and-generics';
import { runPass3 } from './plite-to-plate/imports-pass';
import { runPass2 } from './plite-to-plate/jsx-rewrites';

export { getBabelPluginsForFile } from '../ast';

const QUICK_PLITE_CHECK = /['"]plitejs(?:\/[^'"]*)?['"]/;

export const transformPliteToPlate = ({
  filePath,
  source,
}: CodemodTransformOptions): CodemodTransformResult => {
  if (!QUICK_PLITE_CHECK.test(source)) {
    return {
      changed: false,
      code: source,
      diagnostics: [],
      editsApplied: 0,
      skipped: true,
    };
  }

  const ctx: PassContext = {
    addedImports: [],
    diagnostics: [],
    filePath,
    migratedPliteLocalNames: new Set<string>(),
  };

  let current = source;
  let ast = parseSource(current, filePath);
  let totalEdits = 0;

  for (const runPass of [runPass1, runPass2, runPass3, runPass4]) {
    const result = runPass(current, ast, ctx);
    if (result.editsCount > 0) {
      current = result.code;
      totalEdits += result.editsCount;
      if (runPass !== runPass4) {
        ast = parseSource(current, filePath);
      }
    }
  }

  const changed = current !== source;
  if (changed) {
    // Reparse guard: never emit syntactically invalid code.
    assertValidSyntax(current, filePath);
  }

  return {
    changed,
    code: current,
    diagnostics: ctx.diagnostics,
    editsApplied: totalEdits,
  };
};

export const pliteToPlateCodemod: CodemodDefinition = {
  description:
    'Migrate a Plite React codebase to Plate (imports, EditorContent, DOMEditor -> platejs DOM helpers, history/dom/authored plugins, and structured TODOs).',
  id: 'plite-to-plate',
  transform: transformPliteToPlate,
  updatesPackageJson: true,
};
