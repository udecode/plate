import {
  type AuthoredDocumentReview,
  type Path,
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
  let read: Partial<OptionalAuthoredRead> | undefined;

  if (compiled) {
    const { installed, read: pluginRead } = editor.plugin(
      compiled
    ) as Readonly<{
      installed?: boolean;
      read?: Partial<OptionalAuthoredRead>;
    }>;

    if (!installed) return null;
    read = pluginRead;
  } else if (readAuthoredView(editor) !== undefined) {
    read = Reflect.get(editor.read, 'authored') as
      | Partial<OptionalAuthoredRead>
      | undefined;
  } else {
    return null;
  }

  if (
    !read ||
    typeof read.view !== 'function' ||
    typeof read.gridLocked !== 'function' ||
    typeof read.reviewOf !== 'function'
  ) {
    return null;
  }

  return read as OptionalAuthoredRead;
};
