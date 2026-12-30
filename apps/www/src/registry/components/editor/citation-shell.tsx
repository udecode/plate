'use no memo';

import { valueOf } from 'platejs';
import {
  type BibliographyEntry,
  type CitationDocumentLike,
  type CitationStyleId,
  type DocumentCitationIndex,
  formatCitationCluster,
  indexDocumentCitations,
  isValidCitationKeys,
} from 'platejs/labs/citations';
import { type EditorElementProps, EditorElement } from 'platejs/static';
import * as React from 'react';

import {
  BaseCitationPlugin,
  BaseCitationTargetPlugin,
} from './citation-plugin';

export type CitationStaticContextValue = Readonly<{
  bibliography: readonly BibliographyEntry[];
  index?: DocumentCitationIndex;
  style: CitationStyleId;
}>;

const EMPTY_BIBLIOGRAPHY: readonly BibliographyEntry[] = [];

const staticIndexCache = new WeakMap<
  CitationDocumentLike,
  WeakMap<readonly BibliographyEntry[], DocumentCitationIndex>
>();

function getCachedStaticCitationIndex(
  doc: CitationDocumentLike,
  bibliography: readonly BibliographyEntry[]
): DocumentCitationIndex {
  let byBib = staticIndexCache.get(doc);
  if (!byBib) {
    byBib = new WeakMap();
    staticIndexCache.set(doc, byBib);
  }
  let cached = byBib.get(bibliography);
  if (!cached) {
    cached = indexDocumentCitations(doc, bibliography);
    byBib.set(bibliography, cached);
  }
  return cached;
}

const CitationStaticContext = React.createContext<CitationStaticContextValue>({
  bibliography: EMPTY_BIBLIOGRAPHY,
  style: 'apa',
});

/**
 * Server-safe provider supplying bibliography entries and CSL style to
 * `CitationElementStatic` during `EditorStatic` and `renderStaticHtml`.
 */
export function CitationStaticProvider({
  bibliography = EMPTY_BIBLIOGRAPHY,
  children,
  index,
  style = 'apa',
}: {
  bibliography?: readonly BibliographyEntry[];
  children: React.ReactNode;
  index?: DocumentCitationIndex;
  style?: CitationStyleId;
}) {
  const value = React.useMemo<CitationStaticContextValue>(
    () => ({ bibliography, index, style }),
    [bibliography, index, style]
  );

  return (
    <CitationStaticContext.Provider value={value}>
      {children}
    </CitationStaticContext.Provider>
  );
}

export function CitationElementStatic(props: EditorElementProps) {
  const {
    bibliography,
    index: providedIndex,
    style,
  } = React.useContext(CitationStaticContext);
  const { element } = props;
  const keys = isValidCitationKeys(element.keys) ? element.keys : [];
  const doc = valueOf(props.editor) as CitationDocumentLike;
  const index =
    providedIndex ?? getCachedStaticCitationIndex(doc, bibliography);
  const form = element.form === 'narrative' ? 'narrative' : 'parenthetical';
  const formatted = formatCitationCluster(
    {
      form,
      keys,
      locator:
        typeof element.locator === 'string' ? element.locator : undefined,
      prefix: typeof element.prefix === 'string' ? element.prefix : undefined,
      suffix: typeof element.suffix === 'string' ? element.suffix : undefined,
    },
    index,
    { style }
  );

  const firstKey = keys[0];
  const target = firstKey ? index.targets.get(firstKey) : undefined;
  const href = formatted.hasCollision
    ? undefined
    : target
      ? `#${target.label}`
      : firstKey && index.bibliography.has(firstKey)
        ? `#bib-${firstKey}`
        : undefined;

  return (
    <EditorElement
      {...props}
      as="span"
      className={
        formatted.hasUnresolved || formatted.hasCollision
          ? 'inline-flex items-baseline rounded border border-dashed border-amber-500/70 bg-amber-500/10 px-1 text-xs font-medium text-amber-800 dark:text-amber-300'
          : 'inline-flex items-baseline rounded border border-border/60 bg-secondary px-1 text-sm font-medium text-secondary-foreground'
      }
      data-slot="citation-static"
    >
      {props.children}
      {href ? (
        <a className="no-underline hover:underline" href={href}>
          {formatted.text}
        </a>
      ) : (
        <span>{formatted.text}</span>
      )}
    </EditorElement>
  );
}

export const BaseCitationKit = [
  BaseCitationTargetPlugin,
  BaseCitationPlugin.configure({
    component: CitationElementStatic,
  }),
];
