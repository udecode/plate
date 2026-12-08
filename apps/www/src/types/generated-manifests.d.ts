declare module '@/generated/api-reference-manifest.json' {
  import type { ApiReferenceManifest } from '@/lib/docs-reference-markdown';

  const manifest: ApiReferenceManifest;

  export default manifest;
}

declare module '@/generated/component-props-manifest.json' {
  import type { ComponentPropsManifest } from '@/lib/docs-reference-markdown';

  const manifest: ComponentPropsManifest;

  export default manifest;
}
