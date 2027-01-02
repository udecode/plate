import { useInsertionEffect, useLayoutEffect, useState } from 'react';

import {
  type Editor,
  type EditorOptions,
  openEditor,
  startEditor,
} from '../core/editor';

/**
 * Makes an editor that lives as long as the component. It makes another one when `id`, `userId` or one of `deps`
 * changes, and leaves other changes to the options alone. Its plugins mount when the component shows for the first time,
 * and clean up when it is gone. Hiding it in an `<Activity>` leaves them on.
 */
export function useCreateEditor(
  options: EditorOptions = {},
  deps: readonly unknown[] = []
): Editor {
  const { id, userId } = options;
  const key = [id, userId, ...deps];
  const make = () => ({ key, editor: openEditor(options) });
  const [made, setMade] = useState(make);
  let { editor } = made;
  const isSame =
    key.length === made.key.length &&
    key.every((value, at) => Object.is(value, made.key[at]));
  if (!isSame) {
    const next = make();
    ({ editor } = next);
    setMade(next);
  }
  useLayoutEffect(() => startEditor(editor), [editor]);
  // Layout effects run again when a hidden <Activity> shows, and this one does not. Views and hooks clean up first.
  useInsertionEffect(
    () => () => queueMicrotask(() => editor.destroy()),
    [editor]
  );
  return editor;
}
