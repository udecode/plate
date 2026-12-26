import { z } from 'zod';

const text = z.string().trim().min(1);
const bytes = z.int().nonnegative();
const duration = z.number().nonnegative();
const revision = z.object({
  publishedAt: z.iso.datetime({ offset: true }),
  commit: z.string().regex(/^[a-f\d]{7,40}$/i),
  dirty: z.boolean(),
  bun: text,
});

const provenance = revision.extend({
  draft: z.boolean(),
  cpu: text,
  memoryBytes: bytes.positive(),
  os: text,
  chrome: text,
  versions: z.record(text, text),
  packageSha256: z.string().regex(/^[a-f\d]{64}$/i),
  conditions: z.array(text).min(1),
});

const surface = z.object({
  id: text,
  editor: z.enum([
    'plate',
    'tiptap',
    'lexical',
    'prosemirror',
    'slate',
    'wordgard',
    'blocknote',
    'quill',
    'ckeditor',
  ]),
  label: text,
  group: z.enum(['React', 'Vanilla']),
  mode: text,
  package: text,
});

const measurement = z.object({
  syncMs: duration,
  frameMs: duration,
  gap: duration,
  retainedHeapBytes: z.int().optional(),
  grossAllocBytes: bytes.optional(),
  stages: z
    .object({
      baseline: bytes,
      ready: bytes,
      input: bytes,
      firstCall: bytes,
      holdingOutput: bytes,
      releasedOutput: bytes,
    })
    .optional(),
});

const option = z.object({ id: text, label: text, description: text });
const lane = option.extend({
  results: z
    .record(text, measurement)
    .refine((rows) => Object.keys(rows).length > 0),
});
const suiteId = z.enum([
  'mount',
  'hooks',
  'editing',
  'table',
  'multi-editor',
  'extended',
]);
const suite = option.extend({
  id: suiteId,
  lanes: z.array(lane).min(1),
});

const download = z.object({
  surface: text,
  tier: text,
  gzipBytes: bytes,
  cssGzipBytes: bytes,
});

export const benchmarkSchema = z
  .object({
    rawUrl: z.literal('/bench/benchmark-raw.json'),
    provenance,
    methodology: z
      .record(text, text)
      .refine((rows) => Object.keys(rows).length > 0),
    surfaces: z.array(surface).min(1),
    suites: z.array(suite).length(suiteId.options.length),
    downloadRun: revision.extend({ conditions: z.array(text).min(1) }),
    downloads: z.array(download).min(1),
  })
  .superRefine((data, ctx) => {
    const ids = new Set(data.surfaces.map((row) => row.id));
    const invalid = (message: string) =>
      ctx.addIssue({ code: 'custom', message });
    if (ids.size !== data.surfaces.length) invalid('Duplicate surface');
    if (new Set(data.suites.map((row) => row.id)).size !== data.suites.length) {
      invalid('Expected one entry per suite');
    }
    for (const row of data.surfaces) {
      if (!Object.hasOwn(data.provenance.versions, row.package)) {
        invalid(`Missing version for ${row.package}`);
      }
    }
    for (const group of data.suites) {
      if (
        new Set(group.lanes.map((row) => row.id)).size !== group.lanes.length
      ) {
        invalid(`Duplicate lane in ${group.id}`);
      }
      for (const row of group.lanes) {
        for (const id of Object.keys(row.results)) {
          if (!ids.has(id)) {
            invalid(`Unknown surface in ${row.id} / ${id}`);
          }
        }
      }
    }
    const bundles = new Set<string>();
    for (const row of data.downloads) {
      const key = JSON.stringify([row.surface, row.tier]);
      if (bundles.has(key) || !ids.has(row.surface)) {
        invalid(`Invalid download ${key}`);
      }
      bundles.add(key);
    }
  });

export type Benchmark = z.infer<typeof benchmarkSchema>;
export type Surface = z.infer<typeof surface>;
export type Suite = z.infer<typeof suite>;
export type Lane = z.infer<typeof lane>;
export type Measurement = z.infer<typeof measurement>;

export type Peer = {
  id: Exclude<Surface['editor'], 'plate' | 'wordgard'>;
  name: string;
  model: string;
  ui: string;
  collaboration: string;
  strength: string;
  tradeoff: string;
  migration: string;
  source: string;
};
