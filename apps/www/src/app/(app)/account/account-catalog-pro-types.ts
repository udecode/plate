export type ProSliceCategory =
  | 'collaboration'
  | 'governance'
  | 'publishing'
  | 'workspace';

export type ProSliceOutcome =
  | 'agents'
  | 'collab'
  | 'data'
  | 'governance'
  | 'platform'
  | 'publishing'
  | 'verification';

export type ProSliceItem = {
  category: ProSliceCategory;
  demoHref?: string;
  description: string;
  docHref: string;
  files: readonly string[];
  infra: string;
  name: string;
  outcome: ProSliceOutcome;
  registryDependencies: readonly string[];
  relatedPluginHref: string;
  title: string;
};
