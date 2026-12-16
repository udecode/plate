import {
  BaseFieldPlugin,
  type FieldAccess,
  type FieldRead,
  readFields,
} from '../../../features/field';
import { toReactPlugin, useEditorSelector } from '../../react';

export type { FieldAccess };

export const FieldPlugin = toReactPlugin(BaseFieldPlugin);

export function useFieldRead(
  fieldId: string
): (FieldRead & FieldAccess) | null {
  return useEditorSelector(
    (ed) => {
      const match = readFields(ed.read.value()).find(
        (entry) => entry.fieldId === fieldId
      );
      if (!match) return null;
      return {
        ...match,
        locked: false,
        waitsForReview: false,
      };
    },
    { dependsOn: 'document' }
  );
}
