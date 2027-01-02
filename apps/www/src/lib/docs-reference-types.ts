export type ApiReferenceSymbol = {
  aliases: string[];
  documentation: string;
  entrypoint: string;
  kind: string;
  name: string;
  runtime: boolean;
  signature: string;
  source: string | null;
  typeParameters: string[];
};

export type ApiReferenceManifest = {
  packages: {
    platejs: {
      symbols: Record<string, ApiReferenceSymbol>;
    };
  };
};

export type ExtractedProp = {
  default?: string;
  deprecated?: boolean;
  description?: string;
  experimental?: boolean;
  name: string;
  required: boolean;
  type: string;
};

export type ExtractedDataAttribute = {
  name: string;
  values?: string[];
};

export type ExtractedComponentExport = {
  dataAttributes?: ExtractedDataAttribute[];
  description?: string;
  extends?: string[];
  name: string;
  props: ExtractedProp[];
  source: string;
};

export type ComponentPropsManifest = {
  components: Record<string, ExtractedComponentExport[]>;
  schemaVersion: 1;
};

export type SpecEvidenceItem = {
  id: string;
  text: string;
};

export type SpecEvidenceGroup = {
  items: SpecEvidenceItem[];
  title: string;
};

export type SpecEvidenceDomain = {
  count: number;
  groups: SpecEvidenceGroup[];
};

export type SpecEvidenceManifest = {
  schemaVersion: 1;
  specs: Record<string, SpecEvidenceDomain>;
};

export type ApiReferenceQuery = {
  entrypoint?: string;
  kind?: string;
  prefix?: string;
  runtimeOnly?: boolean;
  symbols?: string[];
};

export type ToolbarButtonCatalogItem = {
  description?: string;
  name: string;
  title?: string;
};
