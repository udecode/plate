'use client';

import { closeBrackets, closeBracketsKeymap } from '@codemirror/autocomplete';
import {
  copyLineDown,
  copyLineUp,
  cursorMatchingBracket,
  indentLess,
  indentMore,
  moveLineDown,
  moveLineUp,
  standardKeymap,
  toggleComment,
} from '@codemirror/commands';
import {
  bracketMatching,
  HighlightStyle,
  indentUnit,
  LanguageDescription,
  syntaxHighlighting,
} from '@codemirror/language';
import { languages } from '@codemirror/language-data';
import { search, searchKeymap } from '@codemirror/search';
// oxlint-disable-next-line react-doctor/prefer-dynamic-import -- This opt-in component is the loading boundary; extensions must exist when its adapter mounts.
import { EditorState } from '@codemirror/state';
// oxlint-disable-next-line react-doctor/prefer-dynamic-import -- This opt-in component is the loading boundary; extensions must exist when its adapter mounts.
import { EditorView, keymap, runScopeHandlers } from '@codemirror/view';
import { tags } from '@lezer/highlight';
import { cn } from 'cn';
import { createCodeMirrorAdapter } from 'platejs/code-block/codemirror';
import { isComposingKeyEvent } from 'platejs/dom';
import { useForeignSurface } from 'platejs/react';
import * as React from 'react';

import {
  CodeBlockContainer,
  type CodeBlockElementProps,
} from '@/registry/components/editor/code-block-container';
import {
  findCodeBlockLanguage,
  resolveCodeBlockLanguage,
} from '@/registry/components/editor/code-block-languages';

const syntaxColors = syntaxHighlighting(
  HighlightStyle.define([
    { tag: tags.keyword, class: 'hljs-keyword' },
    { tag: [tags.string, tags.regexp], class: 'hljs-string' },
    { tag: [tags.number, tags.bool, tags.null], class: 'hljs-number' },
    { tag: tags.comment, class: 'hljs-comment' },
    { tag: tags.function(tags.variableName), class: 'hljs-title function_' },
    { tag: [tags.typeName, tags.className], class: 'hljs-type' },
    { tag: tags.propertyName, class: 'hljs-attr' },
  ])
);

const toCodeMirrorSlug = (name: string, aliases: readonly string[]) => {
  const lower = name.toLowerCase();

  if (!lower.includes(' ')) return lower;

  const singleWordAlias = aliases.find(
    (alias) => alias.length > 0 && !/\s/.test(alias)
  );

  if (singleWordAlias) return singleWordAlias.toLowerCase();

  return lower.replace(/[^a-z0-9+#.-]+/g, '-').replace(/^-|-$/g, '');
};

const codeMirrorLanguages = [
  { label: 'Plain Text', value: 'plaintext' },
  ...languages.map(({ alias, name }) => ({
    aliases: alias,
    label: name,
    value: toCodeMirrorSlug(name, alias),
  })),
];

// Fences store catalog values such as `objectivec`, `docker`, or `wasm`, and
// space-free CodeMirror slugs such as `mariadb-sql`, which CodeMirror only
// knows by value, label, or alias.
const languageDescription = (name?: string) => {
  if (!name) return null;

  const option = findCodeBlockLanguage(name, codeMirrorLanguages);

  for (const candidate of [
    name,
    ...(option ? [option.value, option.label, ...(option.aliases ?? [])] : []),
  ]) {
    const description = LanguageDescription.matchLanguageName(
      languages,
      candidate,
      false
    );

    if (description) return description;
  }

  return null;
};

/**
 * Normalize a typed fence language for CodeMirror, keeping languages that
 * CodeMirror parses separately (`tsx`, `jsx`, `sass`, `webassembly`) while
 * still mapping shared aliases (`ts` to `typescript`, `py` to `python`) and
 * keeping single-word fence slugs (such as `lisp`, `ini`, `properties`).
 */
export function resolveCodeMirrorLanguage(raw: string) {
  const normalized = raw.trim().toLowerCase();

  if (!normalized) return undefined;

  const matched = findCodeBlockLanguage(normalized, codeMirrorLanguages);

  if (
    matched &&
    codeMirrorLanguages.includes(matched) &&
    matched.label.includes(' ') &&
    !normalized.includes(' ') &&
    matched.aliases?.some((alias) => alias.toLowerCase() === normalized)
  ) {
    return normalized;
  }

  if (matched) return matched.value;

  return resolveCodeBlockLanguage(normalized);
}

const codeMirrorBaseExtensions = [
  syntaxColors,
  indentUnit.of('  '),
  EditorState.tabSize.of(2),
  search({ top: true }),
  closeBrackets(),
  bracketMatching(),
  keymap.of(searchKeymap),
  keymap.of(
    [
      { key: 'Tab', run: indentMore, shift: indentLess },
      { key: 'Alt-ArrowUp', run: moveLineUp },
      { key: 'Alt-ArrowDown', run: moveLineDown },
      { key: 'Shift-Alt-ArrowUp', run: copyLineUp },
      { key: 'Shift-Alt-ArrowDown', run: copyLineDown },
      { key: 'Mod-/', run: toggleComment },
      { key: 'Shift-Mod-\\', run: cursorMatchingBracket },
      ...closeBracketsKeymap,
      ...standardKeymap,
    ].map((binding) => ({ ...binding, scope: 'code-block' }))
  ),
  EditorView.domEventHandlers({
    keydown(event, view) {
      // Composition starts before CodeMirror observes its first text mutation.
      if (isComposingKeyEvent(event) || view.compositionStarted) return false;
      return runScopeHandlers(view, event, 'code-block');
    },
  }),
  EditorView.theme({
    '&': {
      backgroundColor: 'transparent',
      color: 'inherit',
    },
    '&.cm-focused': { outline: 'none' },
    '.cm-content': {
      caretColor: 'currentColor',
      fontFamily:
        'var(--font-mono, ui-monospace, SFMono-Regular, Menlo, monospace)',
      fontFeatureSettings: '"liga" 0, "calt" 0',
      fontSize: '0.875rem',
      fontVariantLigatures: 'none',
      lineHeight: 'normal',
      padding: '1rem',
    },
    '.cm-line': { padding: '0' },
    '.cm-scroller': {
      maxHeight: 'min(80vh, 48rem)',
      overflow: 'auto',
    },
    '[data-code-block-model-selection]': {
      backgroundColor:
        'color-mix(in srgb, var(--editor-primary, var(--primary)) 25%, transparent)',
    },
    '.cm-search': {
      alignItems: 'center',
      backgroundColor: 'var(--background)',
      borderBottom: '1px solid var(--border)',
      display: 'flex',
      flexWrap: 'wrap',
      gap: '0.25rem',
      padding: '0.375rem',
    },
    '.cm-search input': {
      backgroundColor: 'var(--background)',
      border: '1px solid var(--input)',
      borderRadius: '0.375rem',
      color: 'inherit',
      padding: '0.25rem 0.5rem',
    },
    '.cm-search button': {
      border: '1px solid var(--border)',
      borderRadius: '0.375rem',
      padding: '0.25rem 0.5rem',
    },
    '@media print': {
      '.cm-scroller': {
        maxHeight: 'none',
        overflow: 'visible',
      },
    },
  }),
];

const loadLanguage = (name: string) => {
  const description = languageDescription(name);

  return description?.support ?? description?.load() ?? [];
};

const codeMirrorAdapter = createCodeMirrorAdapter({
  extensions: codeMirrorBaseExtensions,
  loadLanguage,
});

export function ExternalTextFallbackSurface({
  ariaLabel,
  children,
  fallback,
}: {
  ariaLabel: string;
  children?: React.ReactNode;
  fallback: (children: React.ReactNode) => React.ReactNode;
}) {
  const { attach, surfaceProps } = useForeignSurface({ exitOnEscape: 'block' });
  return (
    <div
      {...surfaceProps}
      aria-label={ariaLabel}
      data-editor-external-text="true"
      ref={attach}
    >
      {fallback(children)}
    </div>
  );
}

export function CodeBlockCodeMirrorElement({
  addon,
  defaultLineWrap = false,
  showLanguageLabel = true,
  ...props
}: CodeBlockElementProps) {
  const [lineWrap, setLineWrap] = React.useState(defaultLineWrap);
  void codeMirrorAdapter;

  return (
    <CodeBlockContainer
      addon={addon}
      elementProps={props}
      languageOptions={codeMirrorLanguages}
      lineWrap={lineWrap}
      onLineWrapChange={setLineWrap}
      showLanguageLabel={showLanguageLabel}
    >
      <div className="relative z-0 overflow-hidden">
        <ExternalTextFallbackSurface
          ariaLabel="Code block"
          fallback={(children) => (
            <pre
              className={cn(
                'p-4 font-mono text-sm leading-[normal] [font-feature-settings:"liga"_0,"calt"_0] [font-variant-ligatures:none] [tab-size:2] print:break-inside-avoid',
                lineWrap
                  ? 'whitespace-pre-wrap wrap-break-word'
                  : 'overflow-x-auto'
              )}
              spellCheck={false}
            >
              <code className='[font-feature-settings:"liga"_0,"calt"_0] [font-variant-ligatures:none]'>
                {children}
              </code>
            </pre>
          )}
        >
          {props.children}
        </ExternalTextFallbackSurface>
      </div>
    </CodeBlockContainer>
  );
}
