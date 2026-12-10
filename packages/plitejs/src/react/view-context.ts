import { createContext, useContext } from 'react';

import type { PliteDecorationStore } from './decoration-context';
import type { NestedEditorHostBinding } from './foreign-surface';
import type { EditorSelectorContextValue } from './hooks/use-editor-selector';
import type { PliteRuntimeProviderValue } from './hooks/use-plite-runtime';
import type { EditorContextValue } from './plugin/with-react';

export type PliteViewContextValue = Readonly<{
  decorationManager: PliteDecorationStore;
  editor: EditorContextValue;
  nestedHost?: NestedEditorHostBinding | null;
  provider: PliteRuntimeProviderValue;
  selectorContext: EditorSelectorContextValue;
}>;

export const PliteViewContext = createContext<PliteViewContextValue | null>(
  null
);

export const useOptionalPliteViewContext = () => useContext(PliteViewContext);
