'use client';

import { EditorRoot, useCreateEditor } from 'platejs/react';
import * as React from 'react';

import { DirectionProvider } from '@/components/ui/direction';
import {
  Editor,
  EditorContainer,
  EditorFrame,
} from '@/registry/components/editor/editor';
import { FixedToolbar } from '@/registry/components/editor/fixed-toolbar';
import {
  FixedToolbarButtons,
  FixedToolbarPlugin,
} from '@/registry/components/editor/fixed-toolbar-buttons';
import { EditorKit } from '@/registry/components/editor/plugins';

import { rtlValues } from './values/rtl-value';

type Language = keyof typeof rtlValues;

const LANGUAGES: Array<{ label: string; value: Language }> = [
  { label: 'العربية', value: 'ar' },
  { label: 'עברית', value: 'he' },
  { label: 'English', value: 'en' },
];

const HINTS: Record<Language, string> = {
  ar: 'اكتب هنا بالعربية، or type in English...',
  en: 'Type here in English, العربية, or עברית...',
  he: 'כתבו כאן בעברית, or type in English...',
};

const rtlPlugins = EditorKit.filter((plugin) => plugin !== FixedToolbarPlugin);

export default function RtlDemo() {
  const [language, setLanguage] = React.useState<Language>('ar');
  // The toolbar mounts with the new editor, so a key press must hand focus to the new button.
  const [restoreFocus, setRestoreFocus] = React.useState(false);
  const dir = language === 'en' ? 'ltr' : 'rtl';
  const editor = useCreateEditor(
    {
      initialValue: rtlValues[language],
      plugins: rtlPlugins,
    },
    [language]
  );

  return (
    <DirectionProvider dir={dir}>
      {/* `system-ui` brings bold Arabic and Hebrew faces that Latin web fonts lack. */}
      <div
        className="h-[650px] font-[family-name:system-ui,'Noto_Sans_Arabic','Noto_Sans_Hebrew',sans-serif] in-data-[block-preview]:h-full"
        dir={dir}
        lang={language}
      >
        <EditorRoot editor={editor}>
          <EditorFrame>
            <div
              className="flex w-full shrink-0 items-center border-b border-border bg-background print:hidden"
              dir="ltr"
            >
              <div className="flex shrink-0 items-center ps-1">
                <div
                  aria-label="Document language"
                  className="flex h-7 items-center rounded-md bg-muted p-0.5"
                  role="group"
                >
                  {LANGUAGES.map(({ label, value }) => (
                    <button
                      key={value}
                      aria-pressed={language === value}
                      autoFocus={restoreFocus && language === value}
                      className="relative inline-flex h-6 cursor-pointer items-center justify-center rounded-sm px-1 text-xs font-medium text-foreground/75 transition-colors outline-none after:absolute after:inset-x-0 after:-inset-y-1.5 hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring aria-pressed:bg-background aria-pressed:text-foreground aria-pressed:shadow-xs sm:px-2"
                      lang={value}
                      type="button"
                      onClick={(event) => {
                        setLanguage(value);
                        setRestoreFocus(event.detail === 0);
                      }}
                    >
                      {label}
                    </button>
                  ))}
                </div>
                {dir === 'ltr' && (
                  <div className="ms-1 h-5 w-px bg-border" aria-hidden="true" />
                )}
              </div>
              <div className="min-w-0 flex-1" dir={dir}>
                <FixedToolbar className="rounded-none border-b-0">
                  <FixedToolbarButtons />
                </FixedToolbar>
              </div>
            </div>
            <EditorContainer>
              <Editor
                aria-label="Launch brief"
                className="[&_:is(h1,h2,h3)]:font-[family-name:inherit] [&_:is(h1,h2,h3)]:font-bold [&_:is(h1,h2,h3)]:tracking-normal [&>:nth-child(1_of_[data-node-type=paragraph]:has(>:only-child>*>br))]:before:absolute [&>:nth-child(1_of_[data-node-type=paragraph]:has(>:only-child>*>br))]:before:text-muted-foreground [&>:nth-child(1_of_[data-node-type=paragraph]:has(>:only-child>*>br))]:before:content-[var(--hint)] print:[&>:nth-child(1_of_[data-node-type=paragraph]:has(>:only-child>*>br))]:before:hidden"
                style={
                  { '--hint': `'${HINTS[language]}'` } as React.CSSProperties
                }
              />
            </EditorContainer>
          </EditorFrame>
        </EditorRoot>
      </div>
    </DirectionProvider>
  );
}
