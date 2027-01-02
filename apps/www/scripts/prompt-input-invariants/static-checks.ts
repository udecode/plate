import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { basename, relative, resolve } from 'node:path';

export const REPO_ROOT = resolve(import.meta.dir, '../../../..');
export const WWW_EDITOR = resolve(
  REPO_ROOT,
  'apps/www/src/registry/components/editor'
);
const BLOCK_EDITOR = resolve(
  REPO_ROOT,
  'apps/www/src/registry/blocks/editor-prompt/components/editor'
);
export const MAX_PROD_LOC = 500;

export type Violation = Readonly<{
  caseId: string;
  detail: string;
  fix: string;
  law: string;
}>;

export type CheckFn = (
  law: string,
  caseId: string,
  condition: boolean,
  detail: string,
  fix: string
) => void;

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

export const scanStaticLaws = (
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
      !rel.startsWith('packages/platejs/src/agent/prompt/') &&
      DUPLICATE_CODEC_RE.test(file.source)
    ) {
      found.push({
        caseId: `dup-codec:${rel}`,
        detail: `${rel} defines a duplicate <mention>/<cite> regex outside platejs/agent/prompt`,
        fix: 'Import codec helpers from platejs/agent/prompt',
        law: 'PRM-SINGLE-CODEC',
      });
    }
    if (
      !rel.startsWith('packages/platejs/src/agent/prompt/') &&
      /\bLARGE_PASTE_CHARS\b/u.test(file.source)
    ) {
      found.push({
        caseId: `dup-paste:${rel}`,
        detail: `${rel} defines a duplicate LARGE_PASTE_CHARS paste-folding engine`,
        fix: 'Use classifyPromptPaste from platejs/agent/prompt',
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

export const runStaticChecks = (check: CheckFn) => {
  const prodPaths = [
    ...listFiles(
      resolve(REPO_ROOT, 'packages/platejs/src/features/prompt-editor'),
      isProdTs
    ),
    ...listFiles(
      resolve(REPO_ROOT, 'packages/platejs/src/agent/prompt'),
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

  const deletedOwners = [
    'apps/www/src/registry/components/editor/prompt-message.ts',
    'apps/www/src/registry/components/editor/prompt-markdown-reveal.ts',
    'apps/www/src/registry/components/editor/use-prompt-queue.ts',
    'apps/www/src/registry/components/editor/chat-turn-metadata.ts',
    'packages/platejs/src/agent/prompt/prompt-01.ts',
    'private-apps/agent/src/components/agent-composer-queue.ts',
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

  const registryAgentSrc = readFileSync(
    resolve(REPO_ROOT, 'apps/www/src/registry/registry-verticals-agent.ts'),
    'utf-8'
  );
  const beforePromptEditor =
    registryAgentSrc.split("name: 'prompt-editor'")[0] ?? '';
  const filesIdx = beforePromptEditor.lastIndexOf('files:');
  const promptEditorBlock =
    filesIdx !== -1 ? beforePromptEditor.slice(filesIdx) : '';
  check(
    'PRM-NEUTRALITY-BOUNDARY',
    'prompt-editor-manifest-present',
    promptEditorBlock.includes('components/editor/prompt-editor.tsx') &&
      promptEditorBlock.includes('components/editor/use-prompt-composer.ts'),
    'prompt-editor manifest missing prompt-editor.tsx or use-prompt-composer.ts',
    'Keep prompt-editor manifest entries aligned in registry-verticals-agent.ts'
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
      `Remove ${banned} from prompt-editor in registry-verticals-agent.ts`
    );
  }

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
};
