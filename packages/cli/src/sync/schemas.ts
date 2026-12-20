import { z } from 'zod';

export const DEFAULT_STATE_FILE = '.plate-ui-sync/last-sync.json';
export const DEFAULT_REVIEW_DIR = '.plate-ui-sync/review';

const RegistryFileSchema = z.object({
  content: z.string(),
  path: z.string().min(1),
  target: z.string().optional(),
  type: z.string().optional(),
});

export const ShadcnRegistryItemSchema = z.object({
  dependencies: z.array(z.string()).optional(),
  description: z.string().optional(),
  devDependencies: z.array(z.string()).optional(),
  files: z.array(RegistryFileSchema).min(1),
  name: z.string().min(1),
  registryDependencies: z.array(z.string()).optional(),
  title: z.string().optional(),
  type: z.string().min(1),
});

const ComponentsJsonRegistryObjectSchema = z.object({
  headers: z.record(z.string(), z.string()).optional(),
  params: z.record(z.string(), z.string()).optional(),
  url: z.string().min(1),
});

export const ComponentsJsonSchema = z.object({
  aliases: z
    .object({
      components: z.string().optional(),
      hooks: z.string().optional(),
      lib: z.string().optional(),
      ui: z.string().optional(),
      utils: z.string().optional(),
    })
    .optional(),
  iconLibrary: z.string().optional(),
  registries: z
    .record(
      z.string(),
      z.union([z.string(), ComponentsJsonRegistryObjectSchema])
    )
    .optional(),
  style: z.string().optional(),
  tsx: z.boolean().optional(),
});

const TrackedItemSourceSchema = z.object({
  registry: z.string().optional(),
  registryDir: z.string().optional(),
  style: z.string().optional(),
});

export const UiSyncStateV1Schema = z.object({
  files: z.record(
    z.string(),
    z.object({
      item: z.string().min(1),
      sha256: z.string().regex(/^[0-9a-f]{64}$/),
    })
  ),
  items: z.record(z.string(), TrackedItemSourceSchema).optional(),
  registry: z.string().min(1),
  style: z.string().optional(),
  version: z.literal(1),
});

export type ComponentsJson = z.infer<typeof ComponentsJsonSchema>;
export type ShadcnRegistryItem = z.infer<typeof ShadcnRegistryItemSchema>;
export type TrackedItemSource = z.infer<typeof TrackedItemSourceSchema>;
export type UiSyncStateV1 = z.infer<typeof UiSyncStateV1Schema>;

export type UiSyncFileStatus =
  | 'added'
  | 'merged'
  | 'review'
  | 'synced'
  | 'unchanged'
  | 'updated';

export type UiSyncFileReport = {
  diff?: string;
  item: string;
  path: string;
  patchPath?: string;
  status: UiSyncFileStatus;
  upstreamPath?: string;
};

export type SyncRegistryOptions = Readonly<{
  accept?: boolean;
  check?: boolean;
  cwd?: string;
  diff?: boolean;
  dir?: string;
  dryRun?: boolean;
  fetchImpl?: typeof fetch;
  items?: readonly string[];
  registry?: string;
  registryDir?: string;
  reviewDir?: string;
  stateFile?: string;
  style?: string;
  tokenEnv?: string;
}>;

export type SyncRegistryResult = {
  changed: boolean;
  files: UiSyncFileReport[];
  hasReviews: boolean;
  items: string[];
  registryDependencies: string[];
};
