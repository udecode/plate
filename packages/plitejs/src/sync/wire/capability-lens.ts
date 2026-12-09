import type { SyncAccess, SyncGrantScope } from '../../core/authored-runtime';
import { defineRecordLens } from '../../core/lens';
import { composeLenses, defineLens } from '../../core/lens-bootstrap';
import { verifyLensCanonicalTransition } from '../../core/lens-change-project';
import {
  DEFAULT_SENSITIVITY_LATTICE,
  type SensitivityLattice,
} from '../../core/sensitivity';
import { createSensitivityLens } from '../../core/sensitivity-lens';
import type { EditorLens } from '../../interfaces/lens';

export { composeLenses, verifyLensCanonicalTransition };

/**
 * Compiles a normalized `SyncGrantScope` into a monotonic `#4` `EditorLens`.
 *
 * - Returns `null` when `scope` carries no structural or clearance restriction
 *   (`roots`, `blocks`, `recordFields`, `clearance` all omitted; named `lens` is resolved by host).
 * - `roots` uses `'main'` for the primary document root (matching `MAIN_ROOT_KEY`).
 * - `blocks` restricts top-level blocks in visible roots with `canInsert: false`
 *   and `canRemove: false`.
 * - `recordFields` enforces patch-only access (`allowCreate: false`,
 *   `allowDelete: false`) on listed sets and fields, with `defaultAccess: 'deny'`.
 * - `clearance` composes `createSensitivityLens` as the final monotonic stage.
 */
export const capabilityScopeToLens = (
  scope: SyncGrantScope,
  access: SyncAccess,
  options?: Readonly<{ sensitivityLattice?: SensitivityLattice }>
): EditorLens | null => {
  const hasRoots = scope.roots !== undefined;
  const hasBlocks = scope.blocks !== undefined;
  const hasRecords = scope.recordFields !== undefined;
  const hasClearance = scope.clearance !== undefined;

  if (!hasRoots && !hasBlocks && !hasRecords && !hasClearance) {
    return null;
  }

  const readOnly = access === 'read';
  let structuralLens: EditorLens | null = null;

  if (hasRoots || hasBlocks || hasRecords) {
    const rootSet = hasRoots ? new Set(scope.roots) : null;
    const blockSet = hasBlocks ? new Set(scope.blocks) : null;
    const recordFieldMode = readOnly ? ('read' as const) : ('write' as const);

    const recordSets = scope.recordFields
      ? Object.entries(scope.recordFields).map(([setName, fields]) =>
          defineRecordLens(setName, {
            allowCreate: false,
            allowDelete: false,
            fields: Object.fromEntries(
              fields.map((field) => [field, recordFieldMode])
            ),
            readOnly,
          })
        )
      : undefined;

    structuralLens = defineLens({
      ...(blockSet
        ? {
            blocks: {
              canInsert: () => false,
              canRemove: () => false,
              readOnly,
              where: (block) =>
                typeof block.id === 'string' && blockSet.has(block.id),
            },
          }
        : {}),
      name: 'capability-scope',
      readOnly,
      ...(recordSets
        ? {
            records: {
              defaultAccess: 'deny' as const,
              sets: recordSets,
            },
          }
        : {}),
      ...(rootSet
        ? {
            roots: {
              allow: (root) => rootSet.has(root),
              allowCreate: false,
              allowDelete: false,
            },
          }
        : {}),
      stateFields: hasBlocks || hasRecords ? 'deny' : 'read-only',
    });
  }

  if (!hasClearance || !scope.clearance) {
    return structuralLens;
  }

  const sensitivityLens = createSensitivityLens({
    clearance: scope.clearance,
    lattice: options?.sensitivityLattice ?? DEFAULT_SENSITIVITY_LATTICE,
    name: 'capability-clearance',
    readOnly,
  });

  return structuralLens
    ? composeLenses(structuralLens, sensitivityLens)
    : sensitivityLens;
};
