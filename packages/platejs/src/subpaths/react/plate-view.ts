import { createContext, createElement, useContext, useMemo } from 'react';

import { type PlateViewProps, PlateView as CorePlateView } from '../../react';

/** Mount stages shared by every editor view in an application subtree. */
export const EditorViewStages =
  /*#__PURE__*/
  createContext<PlateViewProps['stages']>(undefined);

/** Mount an editor view with the React browser input and rendering drivers. */
export function PlateView(props: PlateViewProps) {
  const shared = useContext(EditorViewStages);
  const local = props.stages;
  const stages = useMemo(
    () => (shared && local ? [...shared, ...local] : (shared ?? local)),
    [shared, local]
  );
  return createElement(CorePlateView, {
    ...props,
    stages,
  });
}
