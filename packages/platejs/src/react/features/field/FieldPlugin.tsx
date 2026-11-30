import { hasAuthoredRuntime } from '../../../facade';
import { BaseFieldPlugin, type FieldRead } from '../../../features/field/lib';
import {
  type FieldAccess,
  isFieldLockInstalled,
  readWithFieldAccess,
} from '../../../features/field/lib/fieldCache.internal';
import {
  toReactPlugin,
  useEditor,
  useEditorSelector,
  usePluginStore,
} from '../../core';

export type { FieldAccess } from '../../../features/field/lib/fieldCache.internal';

/** The field plugin for a React editor. */
export const FieldPlugin = toReactPlugin(BaseFieldPlugin);

const FIELD_DEPENDENCIES = Object.freeze([
  'properties',
  'structure',
  'replace',
] as const);
const FIELD_AUTHORED_DEPENDENCIES = Object.freeze(['document'] as const);

const sameRead = (
  a: (FieldRead & FieldAccess) | null,
  b: (FieldRead & FieldAccess) | null
) =>
  a === b ||
  (a !== null &&
    b !== null &&
    a.node === b.node &&
    a.applies === b.applies &&
    a.locked === b.locked &&
    a.waitsForReview === b.waitsForReview &&
    a.problems.length === b.problems.length &&
    a.problems.every((problem, index) => problem === b.problems[index]));

/**
 * Read the field with this id, its problems, whether it applies, and its live
 * editor access state (`locked`, `waitsForReview`). Subscribes only to the
 * commit kinds the field needs and renders again only when the field, its
 * problems, whether it applies, or its access state changed.
 */
export const useFieldRead = (
  fieldId: string
): (FieldRead & FieldAccess) | null => {
  const editor = useEditor();
  const fillRole = usePluginStore(BaseFieldPlugin, 'fillRole') ?? null;
  const watchAuthored =
    hasAuthoredRuntime(editor) &&
    (fillRole !== null || isFieldLockInstalled(editor));

  return useEditorSelector(
    (current) =>
      readWithFieldAccess(() =>
        current.plugin(BaseFieldPlugin).read.field(fieldId)
      ),
    {
      dependsOn: watchAuthored
        ? FIELD_AUTHORED_DEPENDENCIES
        : FIELD_DEPENDENCIES,
      equalityFn: sameRead,
    }
  );
};
