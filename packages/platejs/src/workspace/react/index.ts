import {
  createContext,
  createElement,
  type ReactElement,
  type ReactNode,
  useContext,
  useSyncExternalStore,
} from 'react';

import type { Editor } from '../../core';
import type { DocSource } from '../../internal/doc-source';
import type {
  WorkspaceTransclusionController,
  WorkspaceTransclusionSnapshot,
} from '../transclusion';

const DocSourceContext = createContext<DocSource | null>(null);

/** Gives the components below it the open documents of a host. */
export function WorkspaceProvider({
  children,
  source,
}: {
  readonly children?: ReactNode;
  readonly source: DocSource;
}): ReactElement {
  return createElement(DocSourceContext.Provider, { value: source }, children);
}

/** Returns the open documents of the nearest `WorkspaceProvider`. */
export function useDocSource(): DocSource<Editor> {
  const source = useContext(DocSourceContext);
  if (!source) {
    throw new Error(
      'useDocSource must be called inside a <WorkspaceProvider>.'
    );
  }
  return source as DocSource<Editor>;
}

/** Follows the transclusions of a controller. The controller copies edits between documents while this is mounted. */
export function useWorkspaceTransclusion(
  controller: WorkspaceTransclusionController
): WorkspaceTransclusionSnapshot {
  return useSyncExternalStore(
    controller.subscribe,
    controller.snapshot,
    controller.snapshot
  );
}
