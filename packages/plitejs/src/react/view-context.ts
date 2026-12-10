import { createContext, useContext } from 'react';

import type { PliteContentRootContextValue } from './context';
import type { PliteDecorationStore } from './decoration-context';
import type { NestedEditorHostBinding } from './foreign-surface';
import type { ReadOnlyScope } from './hooks/use-editor-read-only';
import type { EditorSelectorContextValue } from './hooks/use-editor-selector';
import type { PliteHydrationState } from './hooks/use-hydrated';
import type {
  PliteRuntimeContextValue,
  PliteRuntimeProviderValue,
} from './hooks/use-plite-runtime';
import type { EditorContextValue } from './plugin/with-react';

export type PliteViewContextValue = Readonly<{
  contentRoot?: PliteContentRootContextValue;
  decorationManager: PliteDecorationStore;
  editor: EditorContextValue;
  hasViewSelection?: boolean;
  hydration?: PliteHydrationState;
  nestedHost?: NestedEditorHostBinding | null;
  provider: PliteRuntimeProviderValue;
  readOnlyScope?: ReadOnlyScope;
  runtimeScope?: PliteRuntimeContextValue;
  selectorContext: EditorSelectorContextValue;
}>;

export const PliteViewContext = createContext<PliteViewContextValue | null>(
  null
);

export const useOptionalPliteViewContext = () => useContext(PliteViewContext);
