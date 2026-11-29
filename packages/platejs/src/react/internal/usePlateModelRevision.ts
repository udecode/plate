import { defineStateField } from '../../core';
import { getCompiledPlateModel } from '../../internal/plugin/compilePlateModel';
import type { Editor } from '../../lib';
import { useEditorSelector } from '../stores/plate/useEditorSelector';

const PLATE_MODEL_REVISION_DEPENDENCY = defineStateField<null>({
  initial: null,
  key: '$configuration',
});

export const usePlateModelRevision = (editor: Editor) =>
  useEditorSelector(editor, (current) => getCompiledPlateModel(current), {
    dependsOn: PLATE_MODEL_REVISION_DEPENDENCY,
    equalityFn: Object.is,
  });
