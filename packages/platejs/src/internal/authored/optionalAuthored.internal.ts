import type {
  AuthoredDocumentReview,
  Path,
  readAuthoredView,
} from '../../facade';
import type { Editor } from '../../lib/editor';
import { getCompiledPlatePlugin } from '../plugin/compilePlateModel';

type OptionalAuthoredView = NonNullable<ReturnType<typeof readAuthoredView>>;

type OptionalAuthoredGroup = Readonly<{
  id: string;
  revision: number | string;
}>;

export type OptionalAuthoredRead = Readonly<{
  gridLocked: (node: unknown) => boolean;
  groups: (query?: Readonly<{ at?: Path }>) => readonly OptionalAuthoredGroup[];
  reviewOf: (node: unknown) => AuthoredDocumentReview;
  view: () => OptionalAuthoredView;
}>;

/**
 * Probe an installed `authored` plugin without statically importing
 * `AuthoredPlugin` or `plitejs/authored`, keeping authored tracking tree-shakable
 * for editors that do not install it.
 */
export const getOptionalAuthoredRead = (
  editor: Editor
): OptionalAuthoredRead | null => {
  const compiled = getCompiledPlatePlugin(editor, 'authored');

  if (!compiled) return null;

  const handle = editor.plugin(compiled) as Readonly<{
    installed?: boolean;
    read?: Partial<OptionalAuthoredRead>;
  }>;

  if (
    !handle.installed ||
    !handle.read ||
    typeof handle.read.view !== 'function' ||
    typeof handle.read.gridLocked !== 'function' ||
    typeof handle.read.reviewOf !== 'function'
  ) {
    return null;
  }

  return handle.read as OptionalAuthoredRead;
};
