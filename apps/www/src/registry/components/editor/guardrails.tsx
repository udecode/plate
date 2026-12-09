'use client';

import { cn } from 'cn';
import {
  BaseCodeBlockPlugin,
  defineIndex,
  definePlugin,
  type Editor,
  type Value,
} from 'platejs';
import { projectAuthoredDocument } from 'platejs/authored';
import {
  type CompiledGuardrailRule,
  type CompiledGuardrailRulepack,
  type GuardrailDlpDetector,
  compileGuardrailRulepack,
  evaluateGuardrailDocument,
  evaluateGuardrailNodes,
  evaluateGuardrailText,
  type GuardrailDocumentReport,
  type GuardrailDocumentViolation,
  type GuardrailRulepack,
} from 'platejs/guardrails';
import { BaseLintPlugin, type LintRule } from 'platejs/lint';
import {
  type EditableSiblingProps,
  toReactPlugin,
  useEditor,
  useEditorIndex,
  useEditorSelector,
  usePluginStore,
} from 'platejs/react';
import * as React from 'react';

import { Button } from '@/components/ui/button';
import {
  applyPrimaryLintFix,
  fixAllLintFindings,
  isProse,
  LintPopover,
  useLintFindings,
} from '@/registry/components/editor/lint';

export const FINTECH_GUARDRAIL_PACK: GuardrailRulepack = {
  id: 'fintech-finra-2210',
  name: 'Fintech · FINRA',
  rules: [
    {
      category: 'claim',
      disclosureScope: 'document',
      dismissable: false,
      enforcement: 'block-commit',
      id: 'finra/promissory-claim',
      message:
        'Promising returns needs a risk disclosure or softer wording (FINRA Rule 2210).',
      phrases: [
        'guaranteed returns',
        'risk-free',
        'risk free',
        'never lose money',
        'guaranteed profit',
      ],
      fixes: [{ label: 'Soften claim', text: 'competitive returns' }],
      requireDisclosure: [
        'past performance is not indicative of future results',
        'investing involves risk of loss',
      ],
      scope: 'prose',
      severity: 'error',
      kind: 'banned-claim',
    },
    {
      category: 'dlp',
      detector: 'credit-card',
      dismissable: false,
      enforcement: 'block-commit',
      id: 'dlp/credit-card',
      kind: 'dlp',
      message: 'Remove Luhn-valid payment card numbers before committing.',
      redactionText: '[REDACTED CARD]',
      scope: 'all',
      severity: 'error',
    },
    {
      category: 'dlp',
      detector: 'ssn',
      dismissable: false,
      enforcement: 'block-commit',
      id: 'dlp/ssn',
      kind: 'dlp',
      message: 'Remove Social Security numbers before committing.',
      redactionText: '[REDACTED SSN]',
      scope: 'all',
      severity: 'error',
    },
    {
      category: 'dlp',
      detector: 'aws-key',
      dismissable: false,
      enforcement: 'block-commit',
      id: 'dlp/aws-key',
      kind: 'dlp',
      message: 'Remove AWS access keys before committing.',
      redactionText: '[REDACTED KEY]',
      scope: 'all',
      severity: 'error',
    },
    {
      category: 'dlp',
      detector: 'api-token',
      dismissable: false,
      enforcement: 'block-commit',
      id: 'dlp/api-token',
      kind: 'dlp',
      message: 'Remove API secrets before committing.',
      redactionText: '[REDACTED TOKEN]',
      scope: 'all',
      severity: 'error',
    },
    {
      category: 'terminology',
      enforcement: 'advisory',
      id: 'brand/terminology-email',
      kind: 'term',
      message: 'Use "email" instead of "e-mail".',
      replacement: 'email',
      scope: 'prose',
      severity: 'warning',
      terms: ['e-mail'],
    },
    {
      category: 'terminology',
      enforcement: 'advisory',
      id: 'brand/terminology-website',
      kind: 'term',
      message: 'Use "website" instead of "web site".',
      replacement: 'website',
      scope: 'prose',
      severity: 'info',
      terms: ['web site'],
    },
  ],
  version: '1.0.0',
};

export const HEALTHCARE_GUARDRAIL_PACK: GuardrailRulepack = {
  id: 'healthcare-hipaa-fda',
  name: 'Healthcare · HIPAA',
  rules: [
    {
      category: 'claim',
      disclosureScope: 'document',
      dismissable: false,
      enforcement: 'block-commit',
      id: 'fda/unapproved-efficacy',
      kind: 'banned-claim',
      message:
        'Unapproved clinical efficacy claims cannot be published without FDA-cleared substantiation.',
      phrases: [
        'clinically proven to cure',
        'guaranteed cure',
        'zero side effects',
        'no side effects',
      ],
      replacement: 'designed to support symptom management',
      scope: 'prose',
      severity: 'error',
    },
    {
      category: 'dlp',
      detector: 'ssn',
      dismissable: false,
      enforcement: 'block-commit',
      id: 'hipaa/ssn',
      kind: 'dlp',
      message: 'Remove patient SSN identifiers (HIPAA Safe Harbor).',
      redactionText: '[REDACTED PHI]',
      scope: 'all',
      severity: 'error',
    },
    {
      category: 'dlp',
      detector: 'email',
      dismissable: false,
      enforcement: 'block-export',
      id: 'hipaa/patient-email',
      kind: 'dlp',
      message: 'Remove personal email addresses before external export.',
      redactionText: '[REDACTED EMAIL]',
      requireContext: ['patient', 'chart', 'mrn', 'diagnosis'],
      scope: 'all',
      severity: 'warning',
    },
  ],
  version: '1.0.0',
};

export const BRAND_DLP_GUARDRAIL_PACK: GuardrailRulepack = {
  id: 'brand-dlp-default',
  name: 'Brand and secrets',
  rules: [
    {
      category: 'dlp',
      detector: 'api-token',
      dismissable: false,
      enforcement: 'block-commit',
      id: 'dlp/api-token',
      kind: 'dlp',
      message: 'Remove secret API tokens before committing.',
      redactionText: '[REDACTED TOKEN]',
      scope: 'all',
      severity: 'error',
    },
    {
      category: 'dlp',
      detector: 'private-key',
      dismissable: false,
      enforcement: 'block-commit',
      id: 'dlp/private-key',
      kind: 'dlp',
      message: 'Remove PEM private keys before committing.',
      redactionText: '[REDACTED KEY]',
      scope: 'all',
      severity: 'error',
    },
    {
      category: 'dlp',
      detector: 'iban',
      dismissable: false,
      enforcement: 'block-export',
      id: 'dlp/iban',
      kind: 'dlp',
      message: 'Remove IBAN account numbers before external export.',
      redactionText: '[REDACTED IBAN]',
      scope: 'all',
      severity: 'error',
    },
    {
      category: 'terminology',
      caseSensitive: true,
      enforcement: 'advisory',
      id: 'brand/product-name',
      kind: 'term',
      message: 'Write "Acme Docs" instead of "AcmeDocs".',
      replacement: 'Acme Docs',
      scope: 'prose',
      severity: 'warning',
      terms: ['AcmeDocs'],
    },
  ],
  version: '1.0.0',
};

export const GUARDRAIL_PRESETS: readonly GuardrailRulepack[] = [
  FINTECH_GUARDRAIL_PACK,
  HEALTHCARE_GUARDRAIL_PACK,
  BRAND_DLP_GUARDRAIL_PACK,
];

function ensureCompiled(
  pack: CompiledGuardrailRulepack | GuardrailRulepack
): CompiledGuardrailRulepack {
  return 'canonicalRulepackJson' in pack
    ? pack
    : compileGuardrailRulepack(pack);
}

export type EditorGuardrailReport = GuardrailDocumentReport &
  Readonly<{
    /**
     * True when `projectAuthoredDocument` refused `accepted` or `proposed`
     * projection; `ok` is forced `false` so UI gates fail closed.
     */
    projectionRefused: boolean;
  }>;

function evaluateDocumentValueGuardrails(
  rawDoc: ReturnType<Editor['read']['value']>,
  compiled: CompiledGuardrailRulepack,
  editor: Editor
): EditorGuardrailReport {
  const baseReport = evaluateGuardrailDocument(compiled, rawDoc);

  let projectionRefused = false;
  const views: GuardrailDocumentReport[] = [baseReport];
  for (const projection of ['accepted', 'proposed'] as const) {
    const projected = projectAuthoredDocument(rawDoc, {
      editor,
      projection,
    });
    if (projected.ok) {
      views.push(evaluateGuardrailDocument(compiled, projected.document));
    } else {
      projectionRefused = true;
    }
  }

  if (views.length === 1) {
    return {
      ...baseReport,
      ok: baseReport.ok && !projectionRefused,
      projectionRefused,
    };
  }

  const deduped = new Map<string, GuardrailDocumentViolation>();
  for (const view of views) {
    for (const violation of view.violations) {
      const key = `${violation.ruleId}:${violation.root}:${violation.location}:${violation.blockId ?? violation.blockIndex ?? ''}:${violation.propName ?? ''}:${violation.start}:${violation.end}:${violation.normalizedText}`;
      if (!deduped.has(key)) {
        deduped.set(key, violation);
      }
    }
  }

  const violations = [...deduped.values()];
  const blockingCommitViolations = violations.filter(
    (item) => item.enforcement === 'block-commit'
  );
  const blockingExportViolations = violations.filter(
    (item) =>
      item.enforcement === 'block-commit' || item.enforcement === 'block-export'
  );
  const advisoryFindings = violations.filter(
    (item) => item.enforcement === 'advisory'
  );
  const countsByCategory = {
    claim: 0,
    dlp: 0,
    style: 0,
    terminology: 0,
  };
  for (const item of violations) {
    countsByCategory[item.category] += 1;
  }

  return {
    advisoryFindings,
    blockingCommitViolations,
    blockingExportViolations,
    countsByCategory,
    ok:
      !projectionRefused &&
      blockingCommitViolations.length === 0 &&
      blockingExportViolations.length === 0,
    projectionRefused,
    satisfiedDocumentDisclosures: baseReport.satisfiedDocumentDisclosures,
    violations,
  };
}

/**
 * Evaluate a live Plate editor document across raw, accepted (pending rejected),
 * and proposed (pending accepted) authored projections so compliance status
 * stays authoritative even if a user calls `lint.api.dismiss()` or places
 * violations in metadata or pending proposals.
 */
export function evaluateEditorGuardrails(
  editor: Editor,
  pack: CompiledGuardrailRulepack | GuardrailRulepack
): EditorGuardrailReport {
  return evaluateDocumentValueGuardrails(
    editor.read.value(),
    ensureCompiled(pack),
    editor
  );
}

/**
 * Adapt any `GuardrailRulepack` into `BaseLintPlugin` `LintRule[]` while
 * honoring `scope: 'prose' | 'all' | 'code'` and optional document-level
 * disclosure state.
 */
export function createGuardrailLintRules(
  pack: CompiledGuardrailRulepack | GuardrailRulepack,
  options?: Readonly<{
    getSatisfiedDocumentDisclosures?: (editor: Editor) => ReadonlySet<string>;
  }>
): readonly LintRule[] {
  const compiled = ensureCompiled(pack);

  return compiled.rules.map((rule) => {
    const singleRulePack: CompiledGuardrailRulepack = {
      canonicalRulepackJson: compiled.canonicalRulepackJson,
      documentDisclosureRuleIds:
        rule.kind === 'banned-claim' && rule.disclosureScope === 'document'
          ? [rule.id]
          : [],
      id: compiled.id,
      nonDismissableRuleIds: compiled.nonDismissableRuleIds,
      rules: [rule],
      version: compiled.version,
    };

    const lintRule: LintRule = {
      check: (text, { block, editor }) => {
        const codeBlock = editor.plugin(BaseCodeBlockPlugin);
        const isCodeBlock =
          codeBlock.installed && block.type === codeBlock.schema.type;
        if (rule.scope === 'prose' && !isProse(editor, block)) return [];
        if (rule.scope === 'code' && !isCodeBlock) return [];

        const matches = evaluateGuardrailText(singleRulePack, text, {
          isCodeBlock,
          satisfiedDocumentDisclosures:
            options?.getSatisfiedDocumentDisclosures?.(editor),
        });

        return matches.map((match) => ({
          end: match.end,
          fixes: match.fixes,
          message: match.message,
          start: match.start,
        }));
      },
      id: rule.id,
      severity: rule.severity,
    };

    return lintRule;
  });
}

const EMPTY_DISCLOSURES: ReadonlySet<string> = new Set();

const sameStringSet = (
  previous: ReadonlySet<string>,
  next: ReadonlySet<string>
): boolean => {
  if (previous === next) return true;
  if (previous.size !== next.size) return false;
  for (const item of previous) {
    if (!next.has(item)) return false;
  }

  return true;
};

const guardrailsDocValueIndex = defineIndex('guardrails.docValue', {
  compute: (ctx) => ctx.value(),
});

/**
 * Create a copied Plate plugin kit wiring `BaseLintPlugin` with live guardrail
 * squiggles, non-dismissable popover rules, F8 navigation, and a commit
 * listener that re-runs cached blocks when cross-block document disclosures
 * appear or disappear.
 */
export function createGuardrailsKit(
  pack: CompiledGuardrailRulepack | GuardrailRulepack
) {
  const compiled = ensureCompiled(pack);
  let activeCompiledPack = compiled;
  let activePackVersion = 0;

  const satisfiedDisclosuresIndex = defineIndex(
    'guardrails.satisfiedDisclosures',
    {
      compute: (ctx, _packVersion: number): ReadonlySet<string> => {
        if (activeCompiledPack.documentDisclosureRuleIds.length === 0) {
          return EMPTY_DISCLOSURES;
        }

        const report = evaluateGuardrailDocument(
          activeCompiledPack,
          ctx.value(),
          {
            scanRecords: false,
          }
        );

        return new Set(report.satisfiedDocumentDisclosures);
      },
      equals: sameStringSet,
      keyed: true,
      maxEntries: 2,
    }
  );

  const disclosureSyncPlugin = definePlugin('guardrailsDisclosureSync', {
    initialState: {
      lastDisclosures: null as ReadonlySet<string> | null,
      rulepack: compiled,
    },
  }).extend(({ editor, store }) => ({
    api: () => ({
      setRulepack: (
        nextPack: CompiledGuardrailRulepack | GuardrailRulepack
      ) => {
        const nextCompiled = ensureCompiled(nextPack);

        activeCompiledPack = nextCompiled;
        activePackVersion += 1;
        const nextDisclosures = editor.read.index(
          satisfiedDisclosuresIndex,
          activePackVersion
        );
        store.set({
          lastDisclosures: nextDisclosures,
          rulepack: nextCompiled,
        });
        editor.plugin(BaseLintPlugin).api.run(
          createGuardrailLintRules(nextCompiled, {
            getSatisfiedDocumentDisclosures: (currentEditor) =>
              readActiveDisclosures(currentEditor),
          })
        );
      },
    }),
    on: {
      commit: ({ commit }) => {
        if (!commit.changed.has('document')) return;
        const activePack = store.get('rulepack');
        if (activePack.documentDisclosureRuleIds.length === 0) return;

        const nextDisclosures = editor.read.index(
          satisfiedDisclosuresIndex,
          activePackVersion
        );
        if (nextDisclosures !== store.get('lastDisclosures')) {
          store.set({ lastDisclosures: nextDisclosures });
          editor.plugin(BaseLintPlugin).api.run();
        }
      },
    },
  }));

  const readActiveDisclosures = (
    currentEditor: Editor
  ): ReadonlySet<string> => {
    const sync = currentEditor.plugin(disclosureSyncPlugin);

    if (sync.installed) {
      const syncedPack = sync.store.get('rulepack');

      if (syncedPack !== activeCompiledPack) {
        activeCompiledPack = syncedPack;
        activePackVersion += 1;
      }
    }

    return currentEditor.read.index(
      satisfiedDisclosuresIndex,
      activePackVersion
    );
  };

  const GuardrailsPopover = (props: EditableSiblingProps) => {
    const activeRulepack = usePluginStore(disclosureSyncPlugin, 'rulepack');
    return (
      <LintPopover
        {...props}
        nonDismissableRuleIds={activeRulepack.nonDismissableRuleIds}
      />
    );
  };

  const initialRules = createGuardrailLintRules(compiled, {
    getSatisfiedDocumentDisclosures: (currentEditor) =>
      readActiveDisclosures(currentEditor),
  });

  return [
    toReactPlugin(BaseLintPlugin).configure({
      decorate: {
        attributes: {
          className:
            'underline decoration-wavy decoration-from-font underline-offset-4 data-[lint-severity=error]:decoration-destructive data-[lint-severity=info]:decoration-sky-600 dark:data-[lint-severity=info]:decoration-sky-400 data-[lint-severity=warning]:decoration-amber-600 dark:data-[lint-severity=warning]:decoration-amber-400',
        },
      },
      initialState: { rules: initialRules },
      shortcuts: {
        fix: {
          handler: ({ editor }) => applyPrimaryLintFix(editor),
          keys: 'alt+enter',
        },
        next: {
          handler: ({ editor }) => {
            editor.plugin(BaseLintPlugin).update.move(1);
          },
          keys: 'f8',
        },
        previous: {
          handler: ({ editor }) => {
            editor.plugin(BaseLintPlugin).update.move(-1);
          },
          keys: 'shift+f8',
        },
      },
      slots: { afterEditable: GuardrailsPopover },
    }),
    toReactPlugin(disclosureSyncPlugin),
  ] as const;
}

const SEVERITY_DOT: Record<'error' | 'info' | 'warning', string> = {
  error: 'bg-destructive',
  info: 'bg-sky-600 dark:bg-sky-400',
  warning: 'bg-amber-600 dark:bg-amber-400',
};

/**
 * Evaluate a candidate AI draft (`AIPlugin.draftNodes` or preview `Value`)
 * before applying it into the editor, blocking Apply when `block-commit`
 * violations are present.
 */
export function GuardrailsDraftBanner({
  draftNodes,
  onApply,
  onInsertUnchecked,
  pack,
  satisfiedDocumentDisclosures,
}: Readonly<{
  draftNodes: Value;
  onApply?: () => void;
  onInsertUnchecked?: () => void;
  pack: CompiledGuardrailRulepack | GuardrailRulepack;
  satisfiedDocumentDisclosures?: ReadonlySet<string>;
}>) {
  const compiled = React.useMemo(() => ensureCompiled(pack), [pack]);
  const report = React.useMemo(
    () =>
      evaluateGuardrailNodes(compiled, draftNodes, {
        ...(satisfiedDocumentDisclosures
          ? { satisfiedDocumentDisclosures }
          : {}),
      }),
    [compiled, draftNodes, satisfiedDocumentDisclosures]
  );
  const blocked = report.blockingCommitViolations.length > 0;
  const exportBlocked = report.blockingExportViolations.length > 0;
  const exportCount = report.blockingExportViolations.length;
  const advisoryCount = report.advisoryFindings.length;
  const state = blocked
    ? 'blocked'
    : exportBlocked
      ? 'export-blocked'
      : 'clear';
  const dotClass = blocked
    ? 'bg-destructive'
    : exportBlocked
      ? 'bg-amber-600'
      : 'bg-emerald-600';
  const statusLabel = blocked
    ? `AI draft blocked (${report.blockingCommitViolations.length} blocking)`
    : exportBlocked
      ? `AI draft has ${exportCount} export-blocking ${exportCount === 1 ? 'finding' : 'findings'}`
      : advisoryCount > 0
        ? `AI draft ready (${advisoryCount} style ${advisoryCount === 1 ? 'warning' : 'warnings'})`
        : 'AI draft passes all guardrails';

  return (
    <div
      className="flex flex-col gap-2 rounded-md border bg-muted/30 p-3 text-sm"
      data-slot="guardrails-draft-banner"
      data-state={state}
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <span
            aria-hidden="true"
            className={`size-2 rounded-full ${dotClass}`}
          />
          <span className="font-medium">{statusLabel}</span>
        </div>
        <div className="flex flex-wrap gap-1.5">
          {onApply && (
            <Button
              disabled={blocked}
              onClick={onApply}
              size="sm"
              variant="default"
            >
              Apply AI draft
            </Button>
          )}
          {onInsertUnchecked && blocked && (
            <Button onClick={onInsertUnchecked} size="sm" variant="outline">
              Insert draft to fix in editor
            </Button>
          )}
        </div>
      </div>
      {report.violations.length > 0 && (
        <ul className="flex flex-col gap-1 text-xs text-muted-foreground">
          {report.violations.slice(0, 6).map((item) => (
            <li
              className="flex items-center gap-1.5"
              key={`${item.ruleId}:${item.root}:${item.location}:${item.blockId ?? item.blockIndex ?? ''}:${item.start}:${item.end}:${item.propName ?? ''}`}
            >
              <span
                aria-hidden="true"
                className={`size-1.5 shrink-0 rounded-full ${SEVERITY_DOT[item.severity]}`}
              />
              <span>{item.message}</span>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

type LintFindingMatchMeta = Readonly<{
  ancestorIds: ReadonlySet<string>;
  blockPath: string | undefined;
  blockStartOffset: number | undefined;
  finding: ReturnType<typeof useLintFindings>[number];
  topBlockIndex: number | undefined;
}>;

const INLINE_VOID_TYPES = new Set([
  'date',
  'emoji',
  'footnote',
  'footnote_reference',
  'inline_equation',
  'mention',
  'reference',
]);

function isTextNode(node: unknown): node is Readonly<{ text: string }> {
  return (
    typeof node === 'object' &&
    node !== null &&
    'text' in node &&
    typeof (node as { text?: unknown }).text === 'string'
  );
}

function isElementWithChildren(node: unknown): node is Readonly<{
  children: readonly unknown[];
  id?: unknown;
  type?: unknown;
}> {
  return (
    typeof node === 'object' &&
    node !== null &&
    'children' in node &&
    Array.isArray((node as { children?: unknown }).children)
  );
}

function measureInlineOffset(
  nodes: readonly unknown[],
  targetRelPath: readonly number[],
  targetOffset: number
): { found: boolean; length: number } {
  let total = 0;
  for (let i = 0; i < nodes.length; i += 1) {
    const node = nodes[i];
    if (i === targetRelPath[0]) {
      if (targetRelPath.length === 1) {
        return { found: true, length: total + targetOffset };
      }
      if (isElementWithChildren(node)) {
        const inner = measureInlineOffset(
          node.children,
          targetRelPath.slice(1),
          targetOffset
        );
        return { found: inner.found, length: total + inner.length };
      }
      return { found: false, length: total };
    }
    if (isTextNode(node)) {
      total += node.text.length;
    } else if (isElementWithChildren(node)) {
      const type = typeof node.type === 'string' ? node.type : '';
      if (INLINE_VOID_TYPES.has(type)) {
        total += 1;
      } else {
        total += measureInlineOffset(node.children, [], 0).length;
      }
    }
  }
  return { found: false, length: total };
}

function resolveAnchorMeta(
  children: readonly unknown[],
  path: readonly number[],
  offset: number
): Readonly<{
  ancestorIds: ReadonlySet<string>;
  blockPath: string | undefined;
  blockStartOffset: number | undefined;
}> {
  const ids = new Set<string>();
  let currentList: readonly unknown[] | undefined = children;
  let blockDepth = -1;
  let blockChildren: readonly unknown[] | undefined;

  for (let depth = 0; depth < path.length; depth += 1) {
    const idx = path[depth];
    if (!currentList || idx < 0 || idx >= currentList.length) break;
    const node: unknown = currentList[idx];
    if (!node || typeof node !== 'object') break;
    if ('id' in node && typeof node.id === 'string' && node.id.length > 0) {
      ids.add(node.id);
    }
    if (isElementWithChildren(node)) {
      if (
        blockDepth < 0 &&
        node.children.some(
          (child) =>
            isTextNode(child) ||
            (isElementWithChildren(child) &&
              typeof child.type === 'string' &&
              INLINE_VOID_TYPES.has(child.type))
        )
      ) {
        blockDepth = depth;
        blockChildren = node.children;
      }
      currentList = node.children;
    } else {
      currentList = undefined;
    }
  }

  if (blockDepth < 0 || !blockChildren) {
    return {
      ancestorIds: ids,
      blockPath: undefined,
      blockStartOffset: undefined,
    };
  }

  const relPath = path.slice(blockDepth + 1);
  const measured = measureInlineOffset(blockChildren, relPath, offset);
  return {
    ancestorIds: ids,
    blockPath: path.slice(0, blockDepth + 1).join('.'),
    blockStartOffset: measured.found ? measured.length : undefined,
  };
}

/**
 * Match panel rows to exact live `BaseLintPlugin` findings in main-root text
 * blocks by block identity and UTF-16 offset so repeated or dismissed
 * violations never target the wrong occurrence and metadata rows never attach
 * body fixes.
 */
export function resolveGuardrailLintMatches(
  editor: Editor,
  violations: readonly GuardrailDocumentViolation[],
  lintFindings: ReturnType<typeof useLintFindings>
): ReadonlyArray<ReturnType<typeof useLintFindings>[number] | undefined> {
  const lint = editor.plugin(BaseLintPlugin);
  const children = editor.read.children();
  const metaList: LintFindingMatchMeta[] = lintFindings.map((finding) => {
    const range = lint.api.range(finding.id);
    const resolved = range
      ? resolveAnchorMeta(children, range.anchor.path, range.anchor.offset)
      : {
          ancestorIds: new Set<string>(),
          blockPath: undefined,
          blockStartOffset: undefined,
        };
    return {
      ancestorIds: resolved.ancestorIds,
      blockPath: resolved.blockPath,
      blockStartOffset: resolved.blockStartOffset,
      finding,
      topBlockIndex: range?.anchor.path[0],
    };
  });

  const usedLintIds = new Set<string>();
  return violations.map((item) => {
    if (item.location !== 'block' || item.root !== 'main') return undefined;

    const candidates = metaList.filter(
      (entry) =>
        !usedLintIds.has(entry.finding.id) &&
        entry.finding.ruleId === item.ruleId &&
        entry.finding.text === item.matchedText &&
        (entry.blockStartOffset === undefined ||
          entry.blockStartOffset === item.start)
    );
    if (candidates.length === 0) return undefined;

    const { blockId, blockPath } = item;
    const picked =
      (blockId
        ? candidates.find((entry) => entry.ancestorIds.has(blockId))
        : undefined) ??
      (blockPath
        ? candidates.find((entry) => entry.blockPath === blockPath)
        : undefined) ??
      (item.blockIndex === undefined
        ? undefined
        : candidates.find(
            (entry) => entry.topBlockIndex === item.blockIndex
          )) ??
      (blockId === undefined &&
      blockPath === undefined &&
      item.blockIndex === undefined
        ? candidates[0]
        : undefined);

    if (!picked) return undefined;
    usedLintIds.add(picked.finding.id);
    return picked.finding;
  });
}

const DETECTOR_TITLE: Record<GuardrailDlpDetector, string> = {
  'api-token': 'API secret',
  'aws-key': 'AWS access key',
  'credit-card': 'Card number',
  email: 'Personal email',
  iban: 'Bank account number',
  'private-key': 'Private key',
  ssn: 'Social Security number',
};

const ruleTitle = (rule: CompiledGuardrailRule | undefined) => {
  if (!rule) return 'Custom rule';
  if (rule.kind === 'dlp') return DETECTOR_TITLE[rule.detector];
  if (rule.kind === 'banned-claim') return 'Risky claim';
  return 'Word choice';
};

/**
 * Live compliance panel reading `evaluateEditorGuardrails` (raw + accepted +
 * proposed views), with one human title, one status pill and one fix button
 * per finding.
 */
export function GuardrailsPanel({
  className,
  pack,
}: Readonly<{
  className?: string;
  pack: CompiledGuardrailRulepack | GuardrailRulepack;
}>) {
  const editor = useEditor();
  const lint = editor.plugin(BaseLintPlugin);
  const lintFindings = useLintFindings();
  const compiled = React.useMemo(() => ensureCompiled(pack), [pack]);
  const rulesById = React.useMemo(
    () => new Map(compiled.rules.map((rule) => [rule.id, rule])),
    [compiled]
  );

  const docValue = useEditorIndex(guardrailsDocValueIndex);

  const report = React.useMemo(
    () => evaluateDocumentValueGuardrails(docValue, compiled, editor),
    [compiled, docValue, editor]
  );

  const isBlocked =
    report.blockingExportViolations.length > 0 || report.projectionRefused;
  const issueCount = report.violations.length;
  const visibleViolations = React.useMemo(
    () => report.violations.slice(0, 25),
    [report.violations]
  );
  const matchedLintByRow = useEditorSelector(
    (current) =>
      resolveGuardrailLintMatches(current, visibleViolations, lintFindings),
    {
      equalityFn: (a, b) =>
        a.length === b.length && a.every((item, idx) => item === b[idx]),
    }
  );

  const fixableMatchedFindings = React.useMemo(
    () =>
      matchedLintByRow.filter(
        (finding): finding is ReturnType<typeof useLintFindings>[number] =>
          finding !== undefined && finding.fixes.length > 0
      ),
    [matchedLintByRow]
  );

  return (
    <aside
      aria-label="Compliance guardrails"
      className={cn('flex flex-col gap-3 rounded-md border p-3', className)}
      data-slot="guardrails-panel"
      data-state={isBlocked ? 'blocked' : 'clear'}
    >
      <div className="flex items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <span
            aria-hidden="true"
            className={cn(
              'size-2 rounded-full',
              isBlocked
                ? 'bg-destructive'
                : issueCount > 0
                  ? 'bg-amber-500'
                  : 'bg-emerald-600'
            )}
          />
          <h3 className="text-sm font-semibold">
            {issueCount === 0
              ? 'Ready to send'
              : `${issueCount} ${issueCount === 1 ? 'issue' : 'issues'} to review`}
          </h3>
        </div>
        {fixableMatchedFindings.length > 1 && (
          <Button
            className="h-6 px-2 text-xs text-muted-foreground"
            onClick={() => {
              fixAllLintFindings(editor, fixableMatchedFindings);
              editor.api.dom.focus();
            }}
            onMouseDown={(event) => event.preventDefault()}
            size="sm"
            variant="ghost"
          >
            Fix all
          </Button>
        )}
      </div>

      {report.projectionRefused && (
        <p className="text-xs text-destructive">
          Tracked changes could not be checked, so sending stays blocked.
        </p>
      )}

      {issueCount === 0 ? (
        <p className="text-xs text-muted-foreground">
          No compliance issues in this document.
        </p>
      ) : (
        <ul className="flex max-h-[340px] flex-col gap-2 overflow-y-auto">
          {visibleViolations.map((item, idx) => {
            const matchingLint = matchedLintByRow[idx];
            const blocking = item.enforcement !== 'advisory';
            const fix = matchingLint?.fixes[0];

            return (
              <li
                className="flex flex-col gap-1.5 rounded-md border p-2.5"
                data-guardrail-rule={item.ruleId}
                key={`${item.ruleId}:${item.root}:${item.location}:${item.blockId ?? item.blockPath ?? item.blockIndex ?? ''}:${item.start}:${item.end}:${item.propName ?? ''}:${item.normalizedText}`}
              >
                <div className="flex items-center justify-between gap-2">
                  <span className="truncate text-sm font-medium">
                    {ruleTitle(rulesById.get(item.ruleId))}
                  </span>
                  <span
                    className={cn(
                      'shrink-0 rounded-full px-2 py-0.5 text-xs font-medium',
                      blocking
                        ? 'bg-destructive/10 text-destructive'
                        : 'bg-amber-500/15 text-amber-700 dark:text-amber-400'
                    )}
                  >
                    {blocking ? 'Blocks sending' : 'Suggestion'}
                  </span>
                </div>
                {matchingLint ? (
                  <button
                    className="truncate text-left text-xs text-muted-foreground underline-offset-2 hover:text-foreground hover:underline"
                    onClick={() => {
                      const range = lint.api.range(matchingLint.id);

                      lint.update.select(matchingLint.id);
                      if (range) {
                        editor.api.dom.scrollIntoView(range, {
                          scrollMode: 'if-needed',
                        });
                      }
                      editor.api.dom.focus();
                    }}
                    onMouseDown={(event) => event.preventDefault()}
                    type="button"
                  >
                    “{item.matchedText}”
                  </button>
                ) : (
                  <p className="truncate text-xs text-muted-foreground">
                    “{item.matchedText}”
                  </p>
                )}
                {matchingLint && (
                  <Button
                    className="h-7 self-start text-xs"
                    onClick={() =>
                      fix
                        ? lint.update.fix(matchingLint.id, 0)
                        : lint.update.select(matchingLint.id)
                    }
                    onMouseDown={(event) => event.preventDefault()}
                    size="sm"
                    variant={fix ? 'default' : 'outline'}
                  >
                    {fix ? (fix.label ?? 'Fix') : 'Show'}
                  </Button>
                )}
              </li>
            );
          })}
        </ul>
      )}
      {report.violations.length > visibleViolations.length && (
        <p className="text-xs text-muted-foreground">
          +{report.violations.length - visibleViolations.length} more
        </p>
      )}
    </aside>
  );
}
