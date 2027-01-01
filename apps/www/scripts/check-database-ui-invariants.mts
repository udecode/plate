import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import ts from '@typescript/typescript6';

import {
  auditDatabaseJsxNode,
  type DatabaseUiViolation,
} from './check-database-ui-invariants/jsx-rules.mts';
import {
  auditDatabaseModuleNode,
  auditDatabasePostChecks,
  createDatabaseFileFlags,
} from './check-database-ui-invariants/module-rules.mts';

export type { DatabaseUiViolation };

const REPO_ROOT = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  '../../..'
);

const MIT_DATABASE_FILES = [
  'database.tsx',
  'database-autofill.tsx',
  'database-board.tsx',
  'database-board-dnd.ts',
  'database-calendar.tsx',
  'database-cell.tsx',
  'database-chart.tsx',
  'database-gallery.tsx',
  'database-list.tsx',
  'database-pickers.tsx',
  'database-row-properties.tsx',
  'database-shell.tsx',
  'database-table.tsx',
  'database-table-parts.tsx',
  'database-timeline.tsx',
  'database-toolbar.tsx',
  'database-toolbar-filters.tsx',
  'database-views.tsx',
] as const;

const DATABASE_DIR = 'apps/www/src/registry/components/editor';

export function auditDatabaseUiSource(
  relPath: string,
  content: string
): DatabaseUiViolation[] {
  const violations: DatabaseUiViolation[] = [];
  const baseName = path.basename(relPath);
  const kind = relPath.endsWith('.tsx') ? ts.ScriptKind.TSX : ts.ScriptKind.TS;
  const sf = ts.createSourceFile(
    relPath,
    content,
    ts.ScriptTarget.Latest,
    true,
    kind
  );
  const flags = createDatabaseFileFlags();

  const visit = (node: ts.Node) => {
    auditDatabaseModuleNode({ baseName, flags, node, relPath, sf, violations });
    auditDatabaseJsxNode({ baseName, node, relPath, sf, violations });
    ts.forEachChild(node, visit);
  };

  visit(sf);
  auditDatabasePostChecks({ baseName, content, flags, relPath, violations });

  return violations;
}

export function runDatabaseUiInvariants(
  repoRoot = REPO_ROOT
): DatabaseUiViolation[] {
  const violations: DatabaseUiViolation[] = [];

  for (const file of MIT_DATABASE_FILES) {
    const rel = `${DATABASE_DIR}/${file}`;
    const abs = path.join(repoRoot, rel);
    if (!fs.existsSync(abs)) {
      violations.push({
        file: rel,
        fix: `Restore the missing database module ${file}.`,
        invariant: 'template-module-completeness',
        line: 1,
      });
      continue;
    }
    violations.push(
      ...auditDatabaseUiSource(rel, fs.readFileSync(abs, 'utf-8'))
    );
  }

  const barrelRel = 'packages/platejs/src/database/index.ts';
  const barrelAbs = path.join(repoRoot, barrelRel);
  if (fs.existsSync(barrelAbs)) {
    violations.push(
      ...auditDatabaseUiSource(barrelRel, fs.readFileSync(barrelAbs, 'utf-8'))
    );
  }

  return violations;
}

if (
  process.argv[1] &&
  path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)
) {
  const violations = runDatabaseUiInvariants();
  if (violations.length > 0) {
    for (const v of violations) {
      console.error(
        `[database-ui-invariants] ${v.file}:${v.line} (${v.invariant}): ${v.fix}`
      );
    }
    process.exit(1);
  }
  console.log('[database-ui-invariants] passed (0 violations)');
}
