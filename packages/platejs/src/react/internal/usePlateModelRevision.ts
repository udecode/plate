import React from 'react';

import { subscribePublishedCommits } from '../../facade';
import { getCompiledPlateModel } from '../../internal/plugin/compilePlateModel';
import type { Editor } from '../../lib';

export const usePlateModelRevision = (editor: Editor) => {
  const subscribe = React.useCallback(
    (listener: () => void) =>
      subscribePublishedCommits(editor, (commit) => {
        if (commit.changed.has('configuration')) listener();
      }),
    [editor]
  );
  const read = React.useCallback(() => getCompiledPlateModel(editor), [editor]);

  return React.useSyncExternalStore(subscribe, read, read);
};
