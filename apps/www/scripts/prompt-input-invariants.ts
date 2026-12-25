import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { basename, relative, resolve } from 'node:path';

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
import { BaseMentionPlugin } from 'platejs/mention';
import {
  PromptEditorPlugin,
  promptEditorIsTriggerActive,
  promptEditorMessage,
  promptEditorSyncValue,
} from 'platejs/prompt-editor';

import {
  assertCalibration,
  assertReached,
} from '../../../tooling/scripts/oracle-assertions';

const light = process.argv.includes('--light');
const caseArg = process.argv.find((arg) => arg.startsWith('--case='));
const caseFilter = caseArg ? caseArg.slice('--case='.length) : null;

const REPO_ROOT = resolve(import.meta.dir, '../../..');
const WWW_EDITOR = resolve(
  REPO_ROOT,
  'apps/www/src/registry/components/editor'
);
const BLOCK_EDITOR = resolve(
  REPO_ROOT,
  'apps/www/src/registry/blocks/editor-prompt/components/editor'
);
const MAX_PROD_LOC = 500;

type Violation = Readonly<{
  caseId: string;
  detail: string;
  fix: string;
  law: string;
}>;

const violations: Violation[] = [];
const lawCounts = new Map<string, number>();

const check = (
  law: string,
  caseId: string,
  condition: boolean,
  detail: string,
  fix: string
) => {
  if (caseFilter && !caseId.includes(caseFilter) && !law.includes(caseFilter)) {
    return;
  }
  lawCounts.set(law, (lawCounts.get(law) ?? 0) + 1);
  if (!condition) {
    violations.push({ caseId, detail, fix, law });
  }
};

const isProdTs = (name: string) =>
  /\.tsx?$/u.test(name) && !/\.(?:spec|test|d)\.tsx?$/u.test(name);

const listFiles = (dir: string, filter: (name: string) => boolean): string[] =>
  existsSync(dir)
    ? readdirSync(dir)
        .filter(filter)
        .sort()
        .map((name) => resolve(dir, name))
    : [];

const countLines = (source: string) =>
  source.length === 0 ? 0 : source.split('\n').length;

const DOM_SCRAPE_PATTERNS: ReadonlyArray<readonly [string, RegExp]> = [
  ['aria-controls-scrape', /getAttribute\(['"]aria-controls['"]\)/u],
  ['role-option-query', /querySelector(?:All)?\(['"][^'"]*role=["']?option/u],
  [
    'role-menuitem-query',
    /querySelector(?:All)?\(['"][^'"]*role\^?=["']?menuitem/u,
  ],
  ['dataset-raw-paste', /dataset\.rawPaste|data-raw-paste/u],
  [
    'synthetic-beforeinput',
    /new InputEvent\(['"]beforeinput['"]|dispatchEvent\(new InputEvent\(['"]beforeinput['"]/u,
  ],
];

const DUPLICATE_CODEC_RE =
  /new RegExp\([^)]*<(?:mention|cite)|\/<(?:mention|cite)\b/u;

const scanStaticLaws = (
  files: ReadonlyArray<Readonly<{ path: string; source: string }>>
): Violation[] => {
  const found: Violation[] = [];
  for (const file of files) {
    const rel = relative(REPO_ROOT, file.path);
    const lines = countLines(file.source);
    if (lines > MAX_PROD_LOC) {
      found.push({
        caseId: `loc:${rel}`,
        detail: `${rel} has ${lines} LOC (max ${MAX_PROD_LOC})`,
        fix: `Split ${rel} into cohesive <=${MAX_PROD_LOC} LOC modules`,
        law: 'PRM-MAX-FILE-LOC',
      });
    }
    for (const [id, re] of DOM_SCRAPE_PATTERNS) {
      if (re.test(file.source)) {
        found.push({
          caseId: `dom-scrape:${id}:${rel}`,
          detail: `${rel} matches forbidden DOM scraping pattern ${id}`,
          fix: 'Use Plate selection/store state, ComboboxOwner, or DropdownMenu primitives instead of DOM scraping',
          law: 'PRM-ZERO-DOM-SCRAPING',
        });
      }
    }
    if (
      !rel.startsWith('packages/platejs/src/ai/prompt/') &&
      DUPLICATE_CODEC_RE.test(file.source)
    ) {
      found.push({
        caseId: `dup-codec:${rel}`,
        detail: `${rel} defines a duplicate <mention>/<cite> regex outside platejs/ai/prompt`,
        fix: 'Import codec helpers from platejs/ai/prompt',
        law: 'PRM-SINGLE-CODEC',
      });
    }
    if (
      !rel.startsWith('packages/platejs/src/ai/prompt/') &&
      /\bLARGE_PASTE_CHARS\b/u.test(file.source)
    ) {
      found.push({
        caseId: `dup-paste:${rel}`,
        detail: `${rel} defines a duplicate LARGE_PASTE_CHARS paste-folding engine`,
        fix: 'Use classifyPromptPaste from platejs/ai/prompt',
        law: 'PRM-SINGLE-PASTE-FOLDER',
      });
    }
    if (
      !rel.endsWith('/prompt-composer-attachments.ts') &&
      /\b(?:CODE_FILE|ATTACHMENT_CODE_FILE_RE)\s*=/u.test(file.source)
    ) {
      found.push({
        caseId: `dup-attachment-classifier:${rel}`,
        detail: `${rel} defines a duplicate code-attachment regex outside prompt-composer-attachments.ts`,
        fix: 'Use isPromptCodeAttachment from prompt-composer-attachments.ts or PromptAttachmentChipIcon from prompt-token-chip.tsx',
        law: 'PRM-SINGLE-ATTACHMENT-CLASSIFIER',
      });
    }
  }
  return found;
};

const importSpecifier = (line: string) =>
  /from\s+'([^']+)'/u.exec(line)?.[1] ?? line;

const sortAdjacentAliasImports = (source: string) =>
  source.replace(
    /(?:^import [^\n]+ from '@\/[^\n]+;\n){2,}/gmu,
    (block) =>
      `${block
        .trimEnd()
        .split('\n')
        .sort((a, b) => importSpecifier(a).localeCompare(importSpecifier(b)))
        .join('\n')}\n`
  );

// oxfmt sorts Tailwind class tokens differently between apps/www and private-apps.
// Sorting whitespace-separated class tokens inside single-quoted class literals keeps
// class membership exact while ignoring cross-app oxfmt class-order drift.
const sortTailwindStringTokens = (source: string) =>
  source.replace(/'([^'\n]*\s[^'\n]*)'/gu, (full, body: string) => {
    if (
      !/(?:^|\s)(?:\[&_|data-|ring-|text-|bg-|px-|py-|flex|inline-|block|grid|rounded|border|transition)/u.test(
        body
      )
    ) {
      return full;
    }
    return `'${body.trim().split(/\s+/u).sort().join(' ')}'`;
  });

const normalizeMirror = (
  source: string,
  mode: 'agent' | 'agent-popover' | 'registry-ui'
) => {
  const base = sortTailwindStringTokens(
    sortAdjacentAliasImports(
      mode === 'registry-ui'
        ? source.replaceAll('@/components/ui/', '@/registry/ui/')
        : source
    )
  );
  if (mode !== 'agent-popover') return base;
  // Agent uses Base UI PopoverTrigger render={...} for Popover-backed controls.
  return base
    .replace(/\s+/gu, ' ')
    .replace(
      /<PopoverTrigger[^>]*>.*?<\/PopoverTrigger>/gu,
      '<PopoverTrigger/>'
    );
};

const runStaticChecks = () => {
  const prodPaths = [
    ...listFiles(
      resolve(REPO_ROOT, 'packages/platejs/src/features/prompt-editor'),
      isProdTs
    ),
    ...listFiles(
      resolve(REPO_ROOT, 'packages/platejs/src/ai/prompt'),
      isProdTs
    ),
    ...listFiles(
      WWW_EDITOR,
      (name) => isProdTs(name) && /^(?:prompt-|use-prompt-)/u.test(name)
    ),
    ...listFiles(BLOCK_EDITOR, isProdTs),
  ];

  const loaded = prodPaths.map((path) => ({
    path,
    source: readFileSync(path, 'utf-8'),
  }));

  const staticViolations = scanStaticLaws(loaded);
  for (const v of staticViolations) {
    check(v.law, v.caseId, false, v.detail, v.fix);
  }
  const violatedLaws = new Set(staticViolations.map((v) => v.law));
  for (const [law, caseId] of [
    ['PRM-MAX-FILE-LOC', 'all-prod-files-checked'],
    ['PRM-ZERO-DOM-SCRAPING', 'zero-dom-scraping-across-prod'],
    ['PRM-SINGLE-CODEC', 'single-codec-across-prod'],
    ['PRM-SINGLE-PASTE-FOLDER', 'single-paste-folder-across-prod'],
    [
      'PRM-SINGLE-ATTACHMENT-CLASSIFIER',
      'single-attachment-classifier-across-prod',
    ],
  ] as const) {
    if (!violatedLaws.has(law)) {
      check(
        law,
        caseId,
        loaded.length >= 20,
        `Expected >=20 prompt-input prod files, found ${loaded.length}`,
        'Verify prompt-input file paths'
      );
    }
  }

  // Deleted legacy owners must stay deleted.
  const deletedOwners = [
    'apps/www/src/registry/components/editor/prompt-message.ts',
    'apps/www/src/registry/components/editor/prompt-markdown-reveal.ts',
    'apps/www/src/registry/components/editor/use-prompt-queue.ts',
    'apps/www/src/registry/components/editor/chat-turn-metadata.ts',
    'packages/platejs/src/ai/prompt/prompt-01.ts',
    'private-apps/agent/src/components/agent-composer-queue.ts',
    'private-apps/agent/src/registry/components/editor/chat-turn-metadata.ts',
    'private-apps/paper/src/registry/components/editor/chat-turn-metadata.ts',
    'private-apps/paper/src/registry/components/editor/use-prompt-queue.ts',
    'private-apps/space/apps/web/src/registry/components/editor/chat-turn-metadata.ts',
    'private-apps/space/apps/web/src/registry/components/editor/use-prompt-queue.ts',
  ];
  for (const rel of deletedOwners) {
    check(
      'PRM-SINGLE-OWNER-DELETIONS',
      `deleted:${rel}`,
      !existsSync(resolve(REPO_ROOT, rel)),
      `Deleted legacy file reappeared: ${rel}`,
      `Remove ${rel} and use the single unified owner`
    );
  }

  // Single PromptQueueRail & single usePromptComposer & no PromptVoiceControl in registry.
  const queueRailOwners = loaded.filter((f) =>
    /export function PromptQueueRail\b/u.test(f.source)
  );
  check(
    'PRM-SINGLE-QUEUE-AND-COMPOSER',
    'single-PromptQueueRail',
    queueRailOwners.length === 1 &&
      basename(queueRailOwners[0].path) === 'prompt-queue.tsx',
    `Expected exactly 1 PromptQueueRail owner (prompt-queue.tsx), found ${queueRailOwners.map((f) => relative(REPO_ROOT, f.path)).join(', ')}`,
    'Keep PromptQueueRail solely in prompt-queue.tsx'
  );

  const composerOwners = loaded.filter((f) =>
    /export function usePromptComposer\b/u.test(f.source)
  );
  check(
    'PRM-SINGLE-QUEUE-AND-COMPOSER',
    'single-usePromptComposer',
    composerOwners.length === 1 &&
      basename(composerOwners[0].path) === 'use-prompt-composer.ts',
    `Expected exactly 1 usePromptComposer owner (use-prompt-composer.ts), found ${composerOwners.map((f) => relative(REPO_ROOT, f.path)).join(', ')}`,
    'Keep usePromptComposer solely in use-prompt-composer.ts'
  );

  const voiceDemoLeaks = loaded.filter((f) =>
    /export function PromptVoiceControl\b/u.test(f.source)
  );
  check(
    'PRM-NEUTRALITY-BOUNDARY',
    'no-demo-PromptVoiceControl-in-registry',
    voiceDemoLeaks.length === 0,
    `Demo-only PromptVoiceControl leaked back into ${voiceDemoLeaks.map((f) => relative(REPO_ROOT, f.path)).join(', ')}`,
    'Keep sample voice control inside demo hosts only'
  );

  // Neutrality check on prompt-editor registry manifest.
  const registryEditorSrc = readFileSync(
    resolve(REPO_ROOT, 'apps/www/src/registry/registry-editor.ts'),
    'utf-8'
  );
  const beforePromptEditor =
    registryEditorSrc.split("name: 'prompt-editor'")[0] ?? '';
  const filesIdx = beforePromptEditor.lastIndexOf('files:');
  const promptEditorBlock =
    filesIdx !== -1 ? beforePromptEditor.slice(filesIdx) : '';
  check(
    'PRM-NEUTRALITY-BOUNDARY',
    'prompt-editor-manifest-present',
    promptEditorBlock.includes('components/editor/prompt-editor.tsx') &&
      promptEditorBlock.includes('components/editor/use-prompt-composer.ts'),
    'prompt-editor manifest missing prompt-editor.tsx or use-prompt-composer.ts',
    'Keep prompt-editor manifest entries aligned in registry-editor.ts'
  );
  for (const banned of [
    'chat-turn-metadata.ts',
    'chat-scroll-pin.ts',
    'chat-cite-reader.tsx',
    'prompt-markdown-reveal.ts',
    'use-prompt-queue.ts',
  ]) {
    check(
      'PRM-NEUTRALITY-BOUNDARY',
      `prompt-editor-manifest-excludes:${banned}`,
      !promptEditorBlock.includes(banned),
      `prompt-editor manifest must not include ${banned}`,
      `Remove ${banned} from prompt-editor in registry-editor.ts`
    );
  }

  // agent-starter.tsx must not maintain a duplicate reducePromptQueue state machine.
  const agentStarterSrc = readFileSync(
    resolve(WWW_EDITOR, 'agent-starter.tsx'),
    'utf-8'
  );
  check(
    'PRM-SINGLE-QUEUE-AND-COMPOSER',
    'agent-starter-uses-usePromptComposer',
    !/\breducePromptQueue\b/u.test(agentStarterSrc) &&
      !/\bcreatePromptQueueState\b/u.test(agentStarterSrc),
    'agent-starter.tsx maintains a duplicate reducePromptQueue state machine',
    'Route agent-starter.tsx queue state through usePromptComposer'
  );

  // Compact inline prompt chip/strip/queue controls must keep extend-touch-target.
  const touchTargetChecks: ReadonlyArray<readonly [string, string, RegExp]> = [
    [
      'prompt-editor-chips.tsx',
      'prompt-cite-comment-trigger',
      /extend-touch-target[^"]*size-4[^"]*"\s+data-slot="prompt-cite-comment-trigger"/u,
    ],
    [
      'prompt-editor-chips.tsx',
      'prompt-cite-remove',
      /extend-touch-target[^"]*size-4[^"]*"\s+data-slot="prompt-cite-remove"/u,
    ],
    [
      'prompt-composer-bar.tsx',
      'dismissClass',
      /const dismissClass =\s*'extend-touch-target\b/u,
    ],
    [
      'prompt-composer-menus.tsx',
      'prompt-tools-trigger',
      /extend-touch-target[^']*size-7[^']*'[\s\S]{0,120}data-slot="prompt-tools-trigger"/u,
    ],
    [
      'prompt-composer-menus.tsx',
      'prompt-model-effort-trigger',
      /extend-touch-target[^']*h-7[^']*'[\s\S]{0,120}data-slot="prompt-model-effort-trigger"/u,
    ],
    [
      'prompt-voice-button.tsx',
      'prompt-voice-button',
      /extend-touch-target[^']*size-7[^']*'[\s\S]{0,200}data-slot="prompt-voice-button"/u,
    ],
    [
      'prompt-queue.tsx',
      'prompt-queue-steer',
      /extend-touch-target[^"]*"\s+data-slot="prompt-queue-steer"/u,
    ],
    [
      'prompt-queue.tsx',
      'prompt-queue-edit',
      /extend-touch-target[^"]*"\s+data-slot="prompt-queue-edit"/u,
    ],
    [
      'prompt-queue.tsx',
      'prompt-queue-remove',
      /extend-touch-target[^"]*"\s+data-slot="prompt-queue-remove"/u,
    ],
  ];
  for (const [fileName, slot, re] of touchTargetChecks) {
    const src = readFileSync(resolve(WWW_EDITOR, fileName), 'utf-8');
    check(
      'PRM-TOUCH-TARGETS',
      `touch-target:${fileName}:${slot}`,
      re.test(src),
      `${fileName} compact control ${slot} is missing extend-touch-target`,
      `Add extend-touch-target to ${slot} in ${fileName}`
    );
  }

  // Template mirror parity (when private-apps exist in checkout).
  const sharedMirrorFiles = [
    'prompt-editor.tsx',
    'prompt-editor-types.ts',
    'prompt-editor-chips.tsx',
    'prompt-editor-menus.tsx',
    'prompt-editor-source-menus.tsx',
    'use-prompt-async-search.ts',
    'use-prompt-editor-controller.ts',
    'prompt-cite.tsx',
    'prompt-cite-dom.ts',
    'prompt-token-chip.tsx',
    'prompt-queue.tsx',
    'prompt-composer-attachments.ts',
    'prompt-composer-state.ts',
    'use-prompt-composer.ts',
    'chat-cite-reader.tsx',
    'chat-scroll-pin.ts',
  ];
  const mirrorTargets: ReadonlyArray<
    Readonly<{
      dir: string;
      extra: readonly string[];
      mode: 'agent' | 'registry-ui';
      name: string;
    }>
  > = [
    {
      dir: resolve(
        REPO_ROOT,
        'private-apps/agent/src/registry/components/editor'
      ),
      extra: [
        'prompt-composer-bar.tsx',
        'prompt-composer-menus.tsx',
        'prompt-voice-button.tsx',
        'artifact-turn-controller.ts',
      ],
      mode: 'agent',
      name: 'agent',
    },
    {
      dir: resolve(
        REPO_ROOT,
        'private-apps/paper/src/registry/components/editor'
      ),
      extra: [
        'chat-inline-citations.tsx',
        'workspace-ai-drawer-controller.tsx',
      ],
      mode: 'registry-ui',
      name: 'paper',
    },
    {
      dir: resolve(
        REPO_ROOT,
        'private-apps/space/apps/web/src/registry/components/editor'
      ),
      extra: [
        'chat-inline-citations.tsx',
        'workspace-ai-drawer-controller.tsx',
      ],
      mode: 'registry-ui',
      name: 'space',
    },
  ];
  for (const target of mirrorTargets) {
    if (!existsSync(target.dir)) continue;
    for (const fileName of [...sharedMirrorFiles, ...target.extra]) {
      const canonical = readFileSync(resolve(WWW_EDITOR, fileName), 'utf-8');
      const mirrorPath = resolve(target.dir, fileName);
      const exists = existsSync(mirrorPath);
      check(
        'PRM-MIRROR-PARITY',
        `mirror-exists:${target.name}:${fileName}`,
        exists,
        `Missing mirror ${relative(REPO_ROOT, mirrorPath)}`,
        `Sync ${fileName} from apps/www into private-apps/${target.name}`
      );
      if (!exists) continue;
      const mirrored = readFileSync(mirrorPath, 'utf-8');
      const isAgentPopoverFile =
        target.mode === 'agent' &&
        (fileName === 'prompt-composer-bar.tsx' ||
          fileName === 'prompt-composer-menus.tsx');
      const normMode = isAgentPopoverFile ? 'agent-popover' : target.mode;
      const ok =
        normalizeMirror(canonical, normMode) ===
        normalizeMirror(mirrored, normMode);
      check(
        'PRM-MIRROR-PARITY',
        `mirror-parity:${target.name}:${fileName}`,
        ok,
        `Mirror drift in ${relative(REPO_ROOT, mirrorPath)}`,
        `Resync ${fileName} from apps/www into private-apps/${target.name}`
      );
    }
  }
};

const runRuntimeChecks = () => {
  // Headless PromptEditorPlugin trigger detection + canonical non-canonical caching.
  const editor = createEditor({
    initialValue: [{ children: [{ text: '' }], type: 'paragraph' }],
    plugins: [BaseMentionPlugin, PromptEditorPlugin],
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

  // Queue reducer core invariants.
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

  // Wire codec + turn-metadata round-trip.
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

const runCalibrations = () => {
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
        plugins: [BaseMentionPlugin, PromptEditorPlugin],
      });
      // Mutant skips promptEditorSyncValue and asserts canonical mention output.
      if (
        promptEditorMessage(mutantEditor) !== '<mention ref="u1">u1</mention>'
      ) {
        throw new Error('PRM-RUNTIME-HEADLESS');
      }
    }
  );
};

runStaticChecks();
runRuntimeChecks();
runCalibrations();

const totalChecks = [...lawCounts.values()].reduce((a, b) => a + b, 0);
if (violations.length > 0) {
  for (const v of violations) {
    console.error(`[${v.law}] ${v.caseId}: ${v.detail}\n  fix: ${v.fix}`);
  }
  process.exit(1);
}

console.log(
  `prompt-input-invariants: ok (${totalChecks} checks across ${lawCounts.size} laws, 8/8 calibrations passed, ${light ? 'light' : 'full'})`
);
