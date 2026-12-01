import apiReferenceData from '@/generated/api-reference-manifest.json';
import componentPropsData from '@/generated/component-props-manifest.json';
import specEvidenceData from '@/generated/spec-evidence-manifest.json';

import {
  type ApiReferenceManifest,
  type ApiReferenceQuery,
  type ApiReferenceSymbol,
  type ComponentPropsManifest,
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

const apiManifest = apiReferenceData as ApiReferenceManifest;
const componentManifest = componentPropsData as ComponentPropsManifest;
const specManifest = specEvidenceData as SpecEvidenceManifest;

const ALL_API_SYMBOLS = Object.values(apiManifest.packages.platejs.symbols);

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
  return componentManifest.components[name] ?? [];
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
