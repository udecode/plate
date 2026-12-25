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

export type RegistryItemMetadata = {
  files?: Array<{ path?: string; type?: string }>;
  meta?: { registry?: boolean };
  name: string;
  type?: string;
};

export type RegistryMetadataFile = {
  registries: {
    base?: {
      items?: RegistryItemMetadata[];
    };
  };
};

export function hasComponentDocsPage(item: RegistryItemMetadata) {
  return item.type === 'registry:component' && item.meta?.registry !== false;
}
