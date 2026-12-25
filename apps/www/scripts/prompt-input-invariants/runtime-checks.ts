import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

import { createEditor, selectionSet, textInsert, valueReplace } from 'platejs';
import {
  createPromptQueueState,
  formatPromptCite,
  formatPromptMention,
  formatPromptTitle,
  parsePromptMessage,
  parsePromptTurnMetadata,
  reducePromptQueue,
} from 'platejs/ai/prompt';
import { MentionPlugin } from 'platejs/mention';
import {
  PromptEditorPlugin,
  promptEditorIsTriggerActive,
  promptEditorMessage,
  promptEditorSyncValue,
} from 'platejs/prompt-editor';

import {
  assertCalibration,
  assertReached,
} from '../../../../tooling/scripts/oracle-assertions';
import {
  type CheckFn,
  MAX_PROD_LOC,
  scanStaticLaws,
  WWW_EDITOR,
} from './static-checks';

export const runRuntimeChecks = (check: CheckFn) => {
  const editor = createEditor({
    initialValue: [{ children: [{ text: '' }], type: 'paragraph' }],
    plugins: [MentionPlugin, PromptEditorPlugin],
  });
  editor.update((tx) => {
    textInsert(tx, 'Check @sp', { at: { offset: 0, path: [0, 0] } });
    selectionSet(tx, { offset: 9, path: [0, 0] });
  });
  const activeHit = promptEditorIsTriggerActive(editor);
  check(
    'PRM-RUNTIME-HEADLESS',
    'headless-trigger-active',
    activeHit,
    'Headless PromptEditorPlugin failed to detect active @sp trigger',
    'Keep caret-based defaultIsTriggerActive fallback in runtime.ts'
  );

  editor.update((tx) => {
    valueReplace(tx, {
      children: [{ children: [{ text: 'a@b.com' }], type: 'paragraph' }],
    });
    selectionSet(tx, { offset: 7, path: [0, 0] });
  });
  check(
    'PRM-RUNTIME-HEADLESS',
    'headless-trigger-email-rejected',
    !promptEditorIsTriggerActive(editor),
    'Headless PromptEditorPlugin falsely matched email address as trigger',
    'Require start-of-block or whitespace before @'
  );

  const nonCanonical = '<mention ref="u1"></mention>';
  const firstSync = promptEditorSyncValue(editor, nonCanonical);
  const secondSync = promptEditorSyncValue(editor, nonCanonical);
  const canonicalMsg = promptEditorMessage(editor);
  check(
    'PRM-RUNTIME-HEADLESS',
    'canonical-cache-no-echo-loop',
    firstSync &&
      !secondSync &&
      canonicalMsg === '<mention ref="u1">u1</mention>',
    `Expected sync=(true,false) and canonical="<mention ref="u1">u1</mention>", got (${firstSync},${secondSync},"${canonicalMsg}")`,
    'Track lastSyncedRawByRoot separately from lastSerializedByRoot in runtime.ts'
  );

  let state = createPromptQueueState('queue');
  ({ state } = reducePromptQueue(state, {
    runId: 'run-1',
    type: 'run-started',
  }));
  const slashReject = reducePromptQueue(state, {
    item: {
      createdAt: 1,
      id: 's1',
      message: '/help',
      pinnedSkillIds: [],
    },
    mode: 'steer',
    type: 'submit',
  });
  check(
    'PRM-RUNTIME-REDUCER',
    'slash-steer-rejected',
    slashReject.effect?.type === 'rejected' &&
      slashReject.effect.reason === 'slash-command',
    'Slash command steer was not rejected with slash-command',
    'Enforce slash-command rejection in reducePromptQueue'
  );

  ({ state } = reducePromptQueue(state, {
    item: {
      createdAt: 2,
      id: 'q1',
      message: 'Follow up',
      pinnedSkillIds: ['review'],
      slotValues: { env: 'prod' },
    },
    mode: 'queue',
    type: 'submit',
  }));
  ({ state } = reducePromptQueue(state, {
    itemId: 'q1',
    message: 'Edited follow up',
    pinnedSkillIds: ['tdd'],
    slotValues: { env: 'staging' },
    type: 'update-item',
  }));
  check(
    'PRM-RUNTIME-REDUCER',
    'update-item-preserves-skills-and-slots',
    state.items[0]?.message === 'Edited follow up' &&
      state.items[0]?.pinnedSkillIds[0] === 'tdd' &&
      state.items[0]?.slotValues?.env === 'staging',
    'update-item dropped pinnedSkillIds or slotValues',
    'Preserve pinnedSkillIds and slotValues in queue.ts update-item'
  );

  const stopped = reducePromptQueue(state, {
    runId: 'run-1',
    type: 'stop-reached-run',
  }).state;
  const endedAfterStop = reducePromptQueue(stopped, {
    runId: 'run-1',
    type: 'run-ended',
  });
  check(
    'PRM-RUNTIME-REDUCER',
    'stop-blocks-auto-drain',
    endedAfterStop.effect === undefined &&
      endedAfterStop.state.items.length === 1,
    'run-ended auto-drained queued item after stop-reached-run',
    'Honor stopReachedRun in reducePromptQueue run-ended'
  );

  const mention = formatPromptMention({ label: 'Spec', ref: 'docs/spec.md' });
  const cite = formatPromptCite({
    end: 5,
    prefix: '',
    source: 'assistant',
    sourceId: 'm1',
    start: 0,
    suffix: '',
    text: 'Hello',
  });
  const parsed = parsePromptMessage(`[web-search] ${mention} ${cite}`);
  const meta = parsePromptTurnMetadata(
    `[web-search] [skills:review] ${mention}`
  );
  const title = formatPromptTitle(`[web-search] **Fix** ${mention}`);
  check(
    'PRM-RUNTIME-CODEC',
    'codec-and-metadata-roundtrip',
    parsed.some((p) => p.type === 'mention' && p.ref === 'docs/spec.md') &&
      parsed.some((p) => p.type === 'cite') &&
      meta.webSearch &&
      meta.skills[0] === 'review' &&
      title === 'Fix @Spec',
    `Unexpected codec/metadata output: title="${title}"`,
    'Keep single wire/turn-metadata codec in platejs/ai/prompt'
  );

  assertReached('headless-trigger', activeHit);
  assertReached(
    'slash-steer-rejected',
    slashReject.effect?.type === 'rejected'
  );
};

export const runCalibrations = () => {
  assertCalibration('loc-ceiling-mutant', 'PRM-MAX-FILE-LOC', () => {
    const found = scanStaticLaws([
      {
        path: resolve(WWW_EDITOR, 'prompt-mutant.tsx'),
        source: 'const x = 1;\n'.repeat(MAX_PROD_LOC + 5),
      },
    ]);
    if (found.length > 0) throw new Error(found[0].law);
  });
  assertCalibration('dom-scrape-mutant', 'PRM-ZERO-DOM-SCRAPING', () => {
    const found = scanStaticLaws([
      {
        path: resolve(WWW_EDITOR, 'prompt-mutant.tsx'),
        source: "const id = el.getAttribute('aria-controls');",
      },
    ]);
    if (found.length > 0) throw new Error(found[0].law);
  });
  assertCalibration('menuitem-scrape-mutant', 'PRM-ZERO-DOM-SCRAPING', () => {
    const found = scanStaticLaws([
      {
        path: resolve(WWW_EDITOR, 'prompt-mutant.tsx'),
        source: 'el.querySelectorAll(\'[role^="menuitem"]\');',
      },
    ]);
    if (found.length > 0) throw new Error(found[0].law);
  });
  assertCalibration('duplicate-codec-mutant', 'PRM-SINGLE-CODEC', () => {
    const found = scanStaticLaws([
      {
        path: resolve(WWW_EDITOR, 'prompt-mutant.ts'),
        source: 'const re = /<mention ref="([^"]+)">/g;',
      },
    ]);
    if (found.length > 0) throw new Error(found[0].law);
  });
  assertCalibration('duplicate-paste-mutant', 'PRM-SINGLE-PASTE-FOLDER', () => {
    const found = scanStaticLaws([
      {
        path: resolve(WWW_EDITOR, 'prompt-mutant.ts'),
        source: 'const LARGE_PASTE_CHARS = 2000;',
      },
    ]);
    if (found.length > 0) throw new Error(found[0].law);
  });
  assertCalibration(
    'duplicate-attachment-classifier-mutant',
    'PRM-SINGLE-ATTACHMENT-CLASSIFIER',
    () => {
      const found = scanStaticLaws([
        {
          path: resolve(WWW_EDITOR, 'prompt-mutant.tsx'),
          source: 'const CODE_FILE = /\\.ts$/i;',
        },
      ]);
      if (found.length > 0) throw new Error(found[0].law);
    }
  );
  assertCalibration('touch-target-stripped-mutant', 'PRM-TOUCH-TARGETS', () => {
    const stripped = readFileSync(
      resolve(WWW_EDITOR, 'prompt-editor-chips.tsx'),
      'utf-8'
    ).replaceAll('extend-touch-target ', '');
    if (
      !/extend-touch-target[^"]*size-4[^"]*"\s+data-slot="prompt-cite-remove"/u.test(
        stripped
      )
    ) {
      throw new Error('PRM-TOUCH-TARGETS');
    }
  });
  assertCalibration(
    'non-canonical-cache-mutant',
    'PRM-RUNTIME-HEADLESS',
    () => {
      const mutantEditor = createEditor({
        initialValue: [{ children: [{ text: '' }], type: 'paragraph' }],
        plugins: [MentionPlugin, PromptEditorPlugin],
      });
      if (
        promptEditorMessage(mutantEditor) !== '<mention ref="u1">u1</mention>'
      ) {
        throw new Error('PRM-RUNTIME-HEADLESS');
      }
    }
  );
};
