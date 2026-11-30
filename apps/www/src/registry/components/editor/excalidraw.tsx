'use client';

import type {
  OrderedExcalidrawElement,
  Theme,
} from '@excalidraw/excalidraw/element/types';
import type {
  AppState,
  BinaryFiles,
  ExcalidrawImperativeAPI,
} from '@excalidraw/excalidraw/types';
import { cn } from 'cn';
import { ExcalidrawPlugin, useExcalidrawSync } from 'platejs/excalidraw/react';
import {
  type EditorElementProps,
  EditorElement,
  useEditorReadOnly,
  useElementSelected,
} from 'platejs/react';
import * as React from 'react';

import '@excalidraw/excalidraw/index.css';

const subscribeToTheme = (onChange: () => void) => {
  const observer = new MutationObserver(onChange);
  observer.observe(document.documentElement, { attributeFilter: ['class'] });
  return () => observer.disconnect();
};

const getTheme = () =>
  document.documentElement.classList.contains('dark') ? 'dark' : 'light';

export function ExcalidrawElement(
  props: EditorElementProps<typeof ExcalidrawPlugin>
) {
  const { children, element } = props;
  const [excalidraw, setExcalidraw] = React.useState<
    typeof import('@excalidraw/excalidraw') | null
  >(null);
  const [api, setApi] = React.useState<ExcalidrawImperativeAPI | null>(null);
  const readOnly = useEditorReadOnly();
  const selected = useElementSelected({ mode: 'text' });
  const theme = React.useSyncExternalStore<Theme>(
    subscribeToTheme,
    getTheme,
    () => 'light'
  );
  const Excalidraw = excalidraw?.Excalidraw;
  useExcalidrawSync({ api, excalidraw });

  React.useEffect(() => {
    let active = true;
    void import('@excalidraw/excalidraw').then((module) => {
      if (active) setExcalidraw(module);
    });
    return () => {
      active = false;
    };
  }, []);

  // Excalidraw treats initialData as an initialization boundary and mutates it.
  const [initialData] = React.useState(() => ({
    appState: element.data?.state
      ? (structuredClone(element.data.state) as Partial<AppState>)
      : undefined,
    elements: element.data?.elements
      ? (structuredClone(
          element.data.elements
        ) as unknown as readonly OrderedExcalidrawElement[])
      : [],
    files: element.data?.files
      ? (structuredClone(element.data.files) as unknown as BinaryFiles)
      : undefined,
    libraryItems: [],
    scrollToContent: true,
  }));

  return (
    <EditorElement {...props}>
      <div contentEditable={false} data-editor-root-chrome-ignore="true">
        {/* Excalidraw's unlayered CSS outranks Tailwind's layer, hence `!`. Its
            mobile toolbar is one row wider than a narrow canvas, so it wraps
            inside the canvas width and clears the right tool column. The cap
            uses `cqw` because `%` resolves against a min-content grid track.
            Desktop chrome starts at a 730px canvas but its top bar needs about
            830px, so narrower canvases drop the Library label and tighten the
            bar's gaps. */}
        <div
          className={cn(
            '@container h-[520px] w-full overflow-hidden rounded-sm border data-[selected=true]:ring-2 data-[selected=true]:ring-ring',
            '[&_.App-toolbar--mobile]:w-max! [&_.App-toolbar--mobile]:max-w-[calc(100cqw-5.25rem)]! [&_.App-toolbar--mobile>.Stack]:flex! [&_.App-toolbar--mobile>.Stack]:flex-wrap [&_.App-toolbar--mobile>.Stack]:justify-center',
            '@max-[52rem]:[&_.default-sidebar-trigger>:last-child]:hidden! @max-[52rem]:[&_:has(>.shapes-section)]:gap-3!'
          )}
          data-selected={selected}
        >
          {Excalidraw ? (
            <Excalidraw
              autoFocus={false}
              excalidrawAPI={setApi}
              initialData={initialData}
              theme={theme}
              viewModeEnabled={readOnly}
            />
          ) : (
            <div className="flex size-full items-center justify-center text-sm text-muted-foreground">
              Loading drawing…
            </div>
          )}
        </div>
      </div>
      {children}
    </EditorElement>
  );
}

export const ExcalidrawKit = [
  ExcalidrawPlugin.configure({ component: ExcalidrawElement }),
];
