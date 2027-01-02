import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

import {
  createEditor,
  insertText,
  MentionPlugin,
  rootsReplace,
  select,
} from 'platejs';
import {
  createPromptQueueState,
  formatPromptCite,
  formatPromptMention,
  formatPromptTitle,
  parsePromptMessage,
  parsePromptTurnMetadata,
  reducePromptQueue,
} from 'platejs/agent/prompt';
import {
  PromptEditorPlugin,
  promptEditorIsTriggerActive,
  promptEditorMessage,
  promptEditorSyncValue,
} from 'platejs/labs/prompt-editor';

import {
  assertCalibration,
  assertReached,
} from '../../../../tooling/scripts/oracle-assertions';
import {
  type PromptContextMode,
  resolveDisplayedPromptContext,
} from '../../src/registry/blocks/editor-prompt/components/editor/prompt-composer-context';
import {
  type CheckFn,
  MAX_PROD_LOC,
  scanStaticLaws,
  WWW_EDITOR,
} from './static-checks';

type ContextContractExpectation = Readonly<{
  itemCount: number;
  mode: PromptContextMode;
  quoteTexts?: readonly string[];
  title: string;
  triggerCount: number | null;
  triggerLabel: 'Context' | 'Last context';
  triggerMuted: boolean;
}>;

const assertPromptContextContract = (
  actual: ReturnType<typeof resolveDisplayedPromptContext>,
  expected: ContextContractExpectation
) => {
  if (actual.mode !== expected.mode || actual.title !== expected.title) {
    throw new Error(
      `PRM-CONTEXT-RAIL-STATE: expected (${expected.mode}, "${expected.title}"), got (${actual.mode}, "${actual.title}")`
    );
  }
  if (actual.items.length !== expected.itemCount) {
    throw new Error(
      `PRM-CONTEXT-RAIL-STATE: expected ${expected.itemCount} items, got ${actual.items.length}`
    );
  }
  if (
    actual.trigger.label !== expected.triggerLabel ||
    actual.trigger.count !== expected.triggerCount ||
    actual.trigger.muted !== expected.triggerMuted
  ) {
    throw new Error(
      `PRM-CONTEXT-RAIL-STATE: trigger drift expected (${expected.triggerLabel}, ${expected.triggerCount}, muted=${expected.triggerMuted}), got (${actual.trigger.label}, ${actual.trigger.count}, muted=${actual.trigger.muted})`
    );
  }
  if (expected.quoteTexts) {
    const quoteTexts = actual.items
      .filter((item) => item.icon === 'quote')
      .map((item) => item.content);
    if (
      quoteTexts.length !== expected.quoteTexts.length ||
      expected.quoteTexts.some((text, index) => quoteTexts[index] !== text)
    ) {
      throw new Error(
        `PRM-CONTEXT-RAIL-STATE: expected quote cards ${JSON.stringify(expected.quoteTexts)}, got ${JSON.stringify(quoteTexts)}`
      );
    }
  }
};

export const runRuntimeChecks = (check: CheckFn) => {
  const editor = createEditor({
    initialValue: [{ children: [{ text: '' }], type: 'paragraph' }],
    plugins: [MentionPlugin, PromptEditorPlugin],
  });
  editor.update((tx) => {
    const start = tx.state.doc.point([0, 0], 0);
    if (start) insertText(tx, 'Check @sp', { anchor: start, focus: start });
    const caret = tx.state.doc.point([0, 0], 9);
    if (caret) select(tx, caret);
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
    rootsReplace(tx, undefined, [
      { children: [{ text: 'a@b.com' }], type: 'paragraph' },
    ]);
    const caret = tx.state.doc.point([0, 0], 7);
    if (caret) select(tx, caret);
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
    'Keep single wire/turn-metadata codec in platejs/agent/prompt'
  );

  const initialCite = formatPromptCite({
    end: 12,
    prefix: '',
    source: 'assistant',
    sourceId: 'm1',
    start: 0,
    suffix: '',
    text: 'Initial cite',
  });
  const replacementCite = formatPromptCite({
    end: 16,
    prefix: '',
    source: 'assistant',
    sourceId: 'm2',
    start: 0,
    suffix: '',
    text: 'Replacement cite',
  });
  const secondCite = formatPromptCite({
    end: 11,
    prefix: '',
    source: 'assistant',
    sourceId: 'm3',
    start: 0,
    suffix: '',
    text: 'Second cite',
  });
  const initialDraft = `${initialCite} Check ${mention}`;
  const presetContext = [
    { content: 'spec body', icon: 'code' as const, id: 'spec', title: '@Spec' },
    {
      content: 'Initial cite',
      icon: 'quote' as const,
      id: 'cite',
      title: 'Cited reply',
    },
  ];
  const baseContextArgs = {
    contextItems: presetContext,
    contextTitle: 'In context',
    initialFiles: [] as readonly File[],
    initialValue: initialDraft,
    items: [
      {
        description: 'Spec doc',
        group: 'Docs',
        label: 'Spec',
        ref: 'docs/spec.md',
      },
    ],
  };

  const ctxDraft = resolveDisplayedPromptContext({
    ...baseContextArgs,
    draftFiles: [],
    draftText: initialDraft,
    lastSent: null,
  });
  const ctxLastSent = resolveDisplayedPromptContext({
    ...baseContextArgs,
    draftFiles: [],
    draftText: '',
    lastSent: { files: [], text: initialDraft },
  });
  const ctxNextDraft = resolveDisplayedPromptContext({
    ...baseContextArgs,
    draftFiles: [],
    draftText: `Follow up ${mention}`,
    lastSent: { files: [], text: initialDraft },
  });
  const ctxEmpty = resolveDisplayedPromptContext({
    ...baseContextArgs,
    draftFiles: [],
    draftText: '',
    lastSent: { files: [], text: 'Plain follow-up' },
  });
  const ctxReplacedMultiCite = resolveDisplayedPromptContext({
    ...baseContextArgs,
    draftFiles: [],
    draftText: `${replacementCite} ${secondCite}`,
    lastSent: null,
  });
  const ctxReactNodeQuoteAndSharedRef = resolveDisplayedPromptContext({
    contextItems: [
      {
        content: { kind: 'react-node-quote' } as never,
        icon: 'quote',
        id: 'cite-node',
        title: 'Cited reply',
      },
    ],
    contextTitle: 'In context',
    draftFiles: [],
    draftText: `${secondCite} ${formatPromptMention({ label: 'Auth A', ref: 'file:auth.ts' })} ${formatPromptMention({ label: 'Auth B', ref: 'file:auth.ts' })}`,
    initialFiles: [],
    initialValue: `${initialCite} ${secondCite}`,
    lastSent: null,
  });

  const contextCases: ReadonlyArray<
    readonly [
      string,
      ReturnType<typeof resolveDisplayedPromptContext>,
      ContextContractExpectation,
    ]
  > = [
    [
      'draft',
      ctxDraft,
      {
        itemCount: 2,
        mode: 'draft',
        quoteTexts: ['Initial cite'],
        title: 'In context',
        triggerCount: 2,
        triggerLabel: 'Context',
        triggerMuted: false,
      },
    ],
    [
      'last-sent',
      ctxLastSent,
      {
        itemCount: 2,
        mode: 'last-sent',
        quoteTexts: ['Initial cite'],
        title: 'Used in last prompt',
        triggerCount: 2,
        triggerLabel: 'Last context',
        triggerMuted: true,
      },
    ],
    [
      'last-sent-to-draft',
      ctxNextDraft,
      {
        itemCount: 1,
        mode: 'draft',
        quoteTexts: [],
        title: 'In context',
        triggerCount: 1,
        triggerLabel: 'Context',
        triggerMuted: false,
      },
    ],
    [
      'empty',
      ctxEmpty,
      {
        itemCount: 0,
        mode: 'empty',
        quoteTexts: [],
        title: 'In context',
        triggerCount: null,
        triggerLabel: 'Context',
        triggerMuted: true,
      },
    ],
    [
      'replaced-and-multi-cite',
      ctxReplacedMultiCite,
      {
        itemCount: 2,
        mode: 'draft',
        quoteTexts: ['Replacement cite', 'Second cite'],
        title: 'In context',
        triggerCount: 2,
        triggerLabel: 'Context',
        triggerMuted: false,
      },
    ],
  ];

  let allContextTransitionsOk = true;
  for (const [caseName, actual, expected] of contextCases) {
    let ok = false;
    let detail = '';
    try {
      assertPromptContextContract(actual, expected);
      ok = true;
    } catch (error) {
      allContextTransitionsOk = false;
      detail = error instanceof Error ? error.message : String(error);
    }
    check(
      'PRM-CONTEXT-RAIL-STATE',
      `context-rail:${caseName}`,
      ok,
      detail || `Context rail contract failed for ${caseName}`,
      'Keep resolveDisplayedPromptContext rail + trigger state aligned in prompt-composer-context.tsx'
    );
  }

  const sharedRefMentionIds = ctxReactNodeQuoteAndSharedRef.items
    .filter((item) => item.id.startsWith('mention:'))
    .map((item) => item.id);
  const reactNodeQuoteTexts = ctxReactNodeQuoteAndSharedRef.items
    .filter((item) => item.icon === 'quote')
    .map((item) => item.content);
  check(
    'PRM-CONTEXT-RAIL-STATE',
    'context-rail:react-node-quote-and-shared-ref',
    reactNodeQuoteTexts.length === 1 &&
      reactNodeQuoteTexts[0] === 'Second cite' &&
      sharedRefMentionIds.length === 2 &&
      new Set(sharedRefMentionIds).size === 2,
    `Expected non-string preset quote dropped on first-cite removal and unique mention ids, got quotes=${JSON.stringify(reactNodeQuoteTexts)} ids=${JSON.stringify(sharedRefMentionIds)}`,
    'Bind non-string preset quote cards to first initial cite only and key dynamic mentions by title+ref'
  );

  assertReached('headless-trigger', activeHit);
  assertReached(
    'slash-steer-rejected',
    slashReject.effect?.type === 'rejected'
  );
  assertReached('context-rail-state-transitions', allContextTransitionsOk);
};

export const runCalibrations = (): number => {
  let count = 0;
  const calibrate = (
    name: string,
    expectedLaw: string,
    runCorrupted: () => void
  ) => {
    assertCalibration(name, expectedLaw, runCorrupted);
    count += 1;
  };
  calibrate('loc-ceiling-mutant', 'PRM-MAX-FILE-LOC', () => {
    const found = scanStaticLaws([
      {
        path: resolve(WWW_EDITOR, 'prompt-mutant.tsx'),
        source: 'const x = 1;\n'.repeat(MAX_PROD_LOC + 5),
      },
    ]);
    if (found.length > 0) throw new Error(found[0].law);
  });
  calibrate('dom-scrape-mutant', 'PRM-ZERO-DOM-SCRAPING', () => {
    const found = scanStaticLaws([
      {
        path: resolve(WWW_EDITOR, 'prompt-mutant.tsx'),
        source: "const id = el.getAttribute('aria-controls');",
      },
    ]);
    if (found.length > 0) throw new Error(found[0].law);
  });
  calibrate('menuitem-scrape-mutant', 'PRM-ZERO-DOM-SCRAPING', () => {
    const found = scanStaticLaws([
      {
        path: resolve(WWW_EDITOR, 'prompt-mutant.tsx'),
        source: 'el.querySelectorAll(\'[role^="menuitem"]\');',
      },
    ]);
    if (found.length > 0) throw new Error(found[0].law);
  });
  calibrate('duplicate-codec-mutant', 'PRM-SINGLE-CODEC', () => {
    const found = scanStaticLaws([
      {
        path: resolve(WWW_EDITOR, 'prompt-mutant.ts'),
        source: 'const re = /<mention ref="([^"]+)">/g;',
      },
    ]);
    if (found.length > 0) throw new Error(found[0].law);
  });
  calibrate('duplicate-paste-mutant', 'PRM-SINGLE-PASTE-FOLDER', () => {
    const found = scanStaticLaws([
      {
        path: resolve(WWW_EDITOR, 'prompt-mutant.ts'),
        source: 'const LARGE_PASTE_CHARS = 2000;',
      },
    ]);
    if (found.length > 0) throw new Error(found[0].law);
  });
  calibrate(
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
  calibrate('touch-target-stripped-mutant', 'PRM-TOUCH-TARGETS', () => {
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
  calibrate('non-canonical-cache-mutant', 'PRM-RUNTIME-HEADLESS', () => {
    const mutantEditor = createEditor({
      initialValue: [{ children: [{ text: '' }], type: 'paragraph' }],
      plugins: [MentionPlugin, PromptEditorPlugin],
    });
    promptEditorSyncValue(mutantEditor, '<mention ref="u1"></mention>');
    if (promptEditorMessage(mutantEditor) !== '<mention ref="u1"></mention>') {
      throw new Error('PRM-RUNTIME-HEADLESS');
    }
  });

  const sampleMention = formatPromptMention({
    label: 'Spec',
    ref: 'docs/spec.md',
  });
  const sampleInitialCite = formatPromptCite({
    end: 12,
    prefix: '',
    source: 'assistant',
    sourceId: 'm1',
    start: 0,
    suffix: '',
    text: 'Initial cite',
  });
  const sampleDraft = `${sampleInitialCite} Check ${sampleMention}`;
  const sampleLastSent = resolveDisplayedPromptContext({
    contextItems: [
      { content: 'spec body', icon: 'code', id: 'spec', title: '@Spec' },
      {
        content: 'Initial cite',
        icon: 'quote',
        id: 'cite',
        title: 'Cited reply',
      },
    ],
    contextTitle: 'In context',
    draftFiles: [],
    draftText: '',
    initialFiles: [],
    initialValue: sampleDraft,
    lastSent: { files: [], text: sampleDraft },
  });
  const expectedLastSent: ContextContractExpectation = {
    itemCount: 2,
    mode: 'last-sent',
    quoteTexts: ['Initial cite'],
    title: 'Used in last prompt',
    triggerCount: 2,
    triggerLabel: 'Last context',
    triggerMuted: true,
  };

  calibrate('context-empty-on-send-mutant', 'PRM-CONTEXT-RAIL-STATE', () => {
    const cleared = resolveDisplayedPromptContext({
      contextItems: [
        { content: 'spec body', icon: 'code', id: 'spec', title: '@Spec' },
      ],
      contextTitle: 'In context',
      draftFiles: [],
      draftText: '',
      initialFiles: [],
      initialValue: sampleDraft,
      lastSent: null,
    });
    assertPromptContextContract(cleared, expectedLastSent);
  });
  calibrate(
    'context-trigger-unlabeled-mutant',
    'PRM-CONTEXT-RAIL-STATE',
    () => {
      assertPromptContextContract(
        {
          ...sampleLastSent,
          trigger: {
            ...sampleLastSent.trigger,
            label: 'Context',
            muted: false,
          },
        },
        expectedLastSent
      );
    }
  );
  calibrate('stale-cite-context-mutant', 'PRM-CONTEXT-RAIL-STATE', () => {
    assertPromptContextContract(
      {
        ...sampleLastSent,
        items: [
          {
            content: 'Initial cite',
            icon: 'quote',
            id: 'cite',
            title: 'Cited reply',
          },
        ],
        mode: 'draft',
        title: 'In context',
        trigger: {
          ariaLabel: 'Show context (1)',
          count: 1,
          label: 'Context',
          muted: false,
        },
      },
      {
        itemCount: 1,
        mode: 'draft',
        quoteTexts: ['Replacement cite'],
        title: 'In context',
        triggerCount: 1,
        triggerLabel: 'Context',
        triggerMuted: false,
      }
    );
  });

  return count;
};
