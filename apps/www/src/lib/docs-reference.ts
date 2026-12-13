import apiReferenceData from '@/generated/api-reference-manifest.json';
import componentPropsData from '@/generated/component-props-manifest.json';
import specEvidenceData from '@/generated/spec-evidence-manifest.json';

import {
  type ApiReferenceQuery,
  type ApiReferenceSymbol,
  type ExtractedComponentExport,
  type SpecEvidenceDomain,
  type SpecEvidenceManifest,
  getApiSymbolFlags,
  queryApiReferenceSymbolsFromList,
  renderApiReferenceMarkdownFromSymbols,
  renderComponentPropsMarkdownFromExports,
  renderSpecListMarkdownFromDomain,
} from './docs-reference-markdown';

export type {
  ApiReferenceQuery,
  ApiReferenceSymbol,
  ExtractedComponentExport,
  ExtractedDataAttribute,
  ExtractedProp,
  SpecEvidenceDomain,
  SpecEvidenceGroup,
  SpecEvidenceItem,
} from './docs-reference-markdown';
export { getApiSymbolFlags };

const specManifest = specEvidenceData as SpecEvidenceManifest;

const ALL_API_SYMBOLS = Object.values(
  apiReferenceData.packages.platejs.symbols
);
const ALL_API_ENTRYPOINTS = new Set(
  ALL_API_SYMBOLS.map((symbol) => symbol.entrypoint)
);

export function getApiReferenceEntrypoints(): ReadonlySet<string> {
  return ALL_API_ENTRYPOINTS;
}

export function queryApiReferenceSymbols(
  query: ApiReferenceQuery
): ApiReferenceSymbol[] {
  return queryApiReferenceSymbolsFromList(ALL_API_SYMBOLS, query);
}

export function renderApiReferenceMarkdown(query: ApiReferenceQuery): string {
  return renderApiReferenceMarkdownFromSymbols(ALL_API_SYMBOLS, query);
}

export function getComponentPropsExports(
  name: string
): ExtractedComponentExport[] {
  return componentPropsData.components[name] ?? [];
}

export function renderComponentPropsMarkdown(name: string): string {
  return renderComponentPropsMarkdownFromExports(
    getComponentPropsExports(name)
  );
}

export function getSpecEvidenceDomain(
  spec: string
): SpecEvidenceDomain | undefined {
  return specManifest.specs[spec];
}

export function renderSpecListMarkdown(spec: string): string {
  return renderSpecListMarkdownFromDomain(getSpecEvidenceDomain(spec));
}
