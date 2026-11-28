import { getCompiledPlateContainerTypes } from '../../internal/plugin/compilePlateModel';
import {
  getFragmentProp,
  type GetFragmentPropOptions,
} from '../../lib/utils/getFragmentProp';
import { useEditorSelector } from '../stores/plate/useEditorSelector';

const SELECTION_FRAGMENT_DEPENDS_ON = ['selection', 'document'] as const;

export const useSelectionFragmentProp = (
  options: GetFragmentPropOptions = {}
) =>
  useEditorSelector(
    (editor) =>
      getFragmentProp(
        editor.read.fragment({
          unwrap: getCompiledPlateContainerTypes(editor),
        }),
        options
      ),
    { dependsOn: SELECTION_FRAGMENT_DEPENDS_ON }
  );
