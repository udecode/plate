'use client';

import {
  CheckCheckIcon,
  CheckIcon,
  GitBranchIcon,
  RotateCcwIcon,
  SlidersHorizontalIcon,
} from 'lucide-react';
import type { PersistedDocument } from 'platejs';
import {
  defineDocumentMigrations,
  migrateDocument,
  migrateV54,
} from 'platejs/migrations';
import { EditorRoot, useCreateEditor } from 'platejs/react';
import * as React from 'react';

import { Button } from '@/components/ui/button';
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from '@/components/ui/popover';
import { AlignKit } from '@/registry/components/editor/align';
import { BasicBlocksKit } from '@/registry/components/editor/basic-blocks';
import { BasicMarksKit } from '@/registry/components/editor/basic-marks';
import { CodeBlockKit } from '@/registry/components/editor/code-block';
import {
  Editor,
  EditorContainer,
  EditorFrame,
} from '@/registry/components/editor/editor';
import { ListKit } from '@/registry/components/editor/list';
import { MediaKit } from '@/registry/components/editor/media';
import { TableKit } from '@/registry/components/editor/table';
import {
  migrationFacts,
  paymentsBriefV53,
} from '@/registry/examples/values/document-migration-value';

const MigrationDemoKit = [
  ...BasicBlocksKit,
  ...BasicMarksKit,
  ...AlignKit,
  ...CodeBlockKit,
  ...ListKit,
  ...MediaKit,
  ...TableKit,
] as const;

const MigrationDemoSchema = {
  id: 'document-migration-demo',
  version: 54,
} as const;

const MigrationDemoMigrations = defineDocumentMigrations({
  plugins: MigrationDemoKit,
  schema: MigrationDemoSchema,
  sourceFingerprints: { 53: 'plate-v53' },
  steps: { 54: migrateV54 },
});

// The stored v53 brief is upgraded before the editor ever sees it.
const upgradeLegacyBrief = () =>
  migrateDocument(paymentsBriefV53, {
    migrations: MigrationDemoMigrations,
    source: 53,
  });

const pill =
  'inline-flex h-7 items-center gap-1.5 rounded-full border bg-background px-2.5 text-xs font-medium text-muted-foreground tabular-nums data-[state=reopened]:border-emerald-500/30 data-[state=reopened]:bg-emerald-500/10 data-[state=reopened]:text-emerald-700 data-[state=saved]:border-emerald-500/30 data-[state=saved]:bg-emerald-500/10 data-[state=saved]:text-emerald-700 dark:data-[state=reopened]:text-emerald-400 dark:data-[state=saved]:text-emerald-400 [&>svg]:size-3.5';

export default function DocumentMigrationDemo() {
  const [run, setRun] = React.useState(upgradeLegacyBrief);
  const [snapshot, setSnapshot] = React.useState<PersistedDocument | null>(
    null
  );
  const [stage, setStage] = React.useState<'reopened' | 'saved' | 'upgraded'>(
    'upgraded'
  );
  const editor = useCreateEditor(
    {
      initialValue: run.output,
      plugins: MigrationDemoKit,
      schema: MigrationDemoSchema,
      userId: 'migration-demo',
    },
    [run.output]
  );
  const steps = run.applied.length;
  const stepLabel = `${steps} ${steps === 1 ? 'step' : 'steps'}`;

  const save = () => {
    setSnapshot(editor.read.persisted({ selection: true }));
    setStage('saved');
  };

  const reopen = () => {
    if (!snapshot) return;

    setRun(migrateDocument(snapshot, { migrations: MigrationDemoMigrations }));
    setStage('reopened');
  };

  const replayLegacy = () => {
    setRun(upgradeLegacyBrief());
    setSnapshot(null);
    setStage('upgraded');
  };

  return (
    <div
      className="@container mx-auto w-full max-w-4xl p-3 sm:p-4"
      data-slot="document-migration-demo"
    >
      <div className="overflow-hidden rounded-xl border bg-background shadow-xs">
        <div className="flex flex-wrap items-center gap-2 border-b bg-muted/30 px-3 py-2">
          <span
            aria-live="polite"
            className={pill}
            data-slot="migration-status"
            data-state={stage}
          >
            {stage === 'upgraded' && (
              <>
                <GitBranchIcon />v{run.source} → v{MigrationDemoSchema.version}{' '}
                · {stepLabel}
              </>
            )}
            {stage === 'saved' && (
              <>
                <CheckIcon />
                Saved v{MigrationDemoSchema.version}
              </>
            )}
            {stage === 'reopened' && (
              <>
                <CheckCheckIcon />
                Reopened v{MigrationDemoSchema.version} · {stepLabel}
              </>
            )}
          </span>
          <Popover>
            <PopoverTrigger asChild>
              <Button
                className="h-7 px-2 text-xs text-muted-foreground"
                size="sm"
                variant="ghost"
              >
                <SlidersHorizontalIcon />
                Schema
              </Button>
            </PopoverTrigger>
            <PopoverContent align="start" className="w-72 p-3 text-sm">
              <dl className="flex flex-col gap-1.5">
                {migrationFacts({
                  schema: MigrationDemoSchema,
                  snapshot,
                  source: run.source,
                  steps,
                }).map((fact) => (
                  <div className="flex justify-between gap-3" key={fact.label}>
                    <dt className="text-muted-foreground">{fact.label}</dt>
                    <dd className="text-end font-medium tabular-nums">
                      {fact.value}
                    </dd>
                  </div>
                ))}
              </dl>
            </PopoverContent>
          </Popover>

          <div className="ms-auto flex flex-wrap items-center gap-2">
            {snapshot && (
              <Button
                className="text-muted-foreground"
                onClick={replayLegacy}
                size="sm"
                variant="ghost"
              >
                <RotateCcwIcon />
                Legacy v53
              </Button>
            )}
            <Button
              className="rounded-full px-3.5"
              onClick={save}
              size="sm"
              variant={snapshot ? 'outline' : 'default'}
            >
              Save snapshot
            </Button>
            <Button
              className="rounded-full px-3.5"
              disabled={!snapshot}
              onClick={reopen}
              size="sm"
              variant={snapshot ? 'default' : 'outline'}
            >
              Reopen snapshot
            </Button>
          </div>
        </div>

        <EditorRoot editor={editor} key={editor.id}>
          <EditorFrame className="min-h-[380px] [&_h2]:mt-0 [&_h2]:mb-3">
            <EditorContainer>
              <Editor
                aria-label="Migrated document"
                className="pt-6 pb-8"
                placeholder="Type something..."
                variant="demo"
              />
            </EditorContainer>
          </EditorFrame>
        </EditorRoot>
      </div>
    </div>
  );
}
