'use client';

import { cn } from 'cn';
import { ChevronDownIcon, ChevronUpIcon } from 'lucide-react';
import {
  type Block,
  byId,
  CodeBlockPlugin,
  decorationFacet,
  definePlugin,
  type DocumentJSON,
  type Editor,
  elementOf,
  ends,
  getPluginStore,
  hasEdits,
  hasPlugin,
  insertBlocks,
  isCollapsed,
  isElementNode,
  keymap,
  lifecycleFacet,
  type NodeJSON,
  nodeOf,
  ParagraphPlugin,
  pluginElementType,
  pluginStoreFacet,
  point,
  type Point,
  provide,
  rangeOf,
  type Receipt,
  replace,
  select,
  selectionOf,
  span,
  type Span,
  type Transaction,
  valueOf,
} from 'platejs';
import { AuthoredPlugin, projectAuthoredDocument } from 'platejs/authored';
import {
  focusEditor,
  getEditableElement,
  isEditorFocused,
  mountedOf,
  scrollEditorIntoView,
} from 'platejs/dom';
import {
  type ApplyDiagnosticActionOptions,
  applyDiagnosticAction,
  applyDiagnosticActions,
  type BlockDiagnosticInput,
  createDiagnosticDecorationSource,
  createDiagnosticsController,
  createDiagnosticStore,
  type Diagnostic,
  type DiagnosticAction,
  type DiagnosticActionOutcome,
  type DiagnosticActionRequest,
  type DiagnosticActionWriteGuard,
  type DiagnosticAnalyzer,
  type DiagnosticBatchActionOutcome,
  type DiagnosticStore,
} from 'platejs/labs/diagnostics';
import {
  type CompiledGuardrailRule,
  type CompiledGuardrailRulepack,
  compileGuardrailRulepack,
  evaluateGuardrailDocument,
  evaluateGuardrailNodes,
  evaluateGuardrailText,
  type GuardrailDlpDetector,
  type GuardrailDocumentReport,
  type GuardrailDocumentViolation,
  type GuardrailFix,
  type GuardrailRulepack,
} from 'platejs/labs/guardrails';
import { LockPlugin, isLocked } from 'platejs/lock';
import {
  type SlotProps,
  slotView,
  useEditor,
  useEditorFocused,
  useEditorReadOnly,
  useEditorSelector,
  usePluginStore,
} from 'platejs/react';
import * as React from 'react';

import { Button } from '@/components/ui/button';
import {
  FloatingPopover,
  FloatingPopoverAnchor,
  FloatingPopoverContent,
} from '@/registry/components/editor/floating-popover';
import { useYieldFloatingToolbar } from '@/registry/components/editor/toolbar-overlay';
import { useVisibleAnchor } from '@/registry/hooks/use-visible-anchor';
import { observeResize } from '@/registry/lib/resize-observer';

const nodeText = (node: NodeJSON): string =>
  isElementNode(node) ? node.children.map(nodeText).join('') : node.text;

const blocksOf = (reader: Editor | Transaction, root?: string): Block[] => {
  const { doc } = reader.state;
  const size = doc.size(root);
  if (size <= 0) return [];
  const out: Block[] = [];
  for (const [key, at] of doc.nodes(span(0, size, root))) {
    if (doc.resolve(at).length === 0) {
      const blk = elementOf(reader, key);
      if (blk) out.push(blk);
    }
  }
  return out;
};

const sameSpan = (a: Span, b: Span): boolean =>
  a.anchor.root === b.anchor.root &&
  a.anchor.pos === b.anchor.pos &&
  a.focus.pos === b.focus.pos;

export const GUARDRAILS_DIAGNOSTIC_OWNER = 'guardrails';

export const FINTECH_GUARDRAIL_PACK: GuardrailRulepack = {
  id: 'fintech-finra-2210',
  name: 'Fintech · FINRA',
  rules: [
    {
      category: 'claim',
      disclosureScope: 'document',
      dismissable: false,
      enforcement: 'block-commit',
      fixes: [{ label: 'Soften claim', text: 'competitive returns' }],
      id: 'finra/promissory-claim',
      kind: 'banned-claim',
      message:
        'Promising returns needs a risk disclosure or softer wording (FINRA Rule 2210).',
      phrases: [
        'guaranteed returns',
        'risk-free',
        'risk free',
        'never lose money',
        'guaranteed profit',
      ],
      requireDisclosure: [
        'past performance is not indicative of future results',
        'investing involves risk of loss',
      ],
      scope: 'prose',
      severity: 'error',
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
      fixes: [
        {
          label: 'Soften claim',
          text: 'designed to support symptom management',
        },
      ],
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
      severity: 'error',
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

export const UNSLOP_GUARDRAIL_PACK: GuardrailRulepack = {
  id: 'writing-unslop',
  name: 'Anti-Slop · Unslop',
  rules: [
    {
      category: 'style',
      enforcement: 'advisory',
      fixes: [{ label: 'Cut hype', text: 'We shipped' }],
      id: 'unslop/hype-openers',
      kind: 'term',
      message: 'State what shipped directly instead of a press-release opener.',
      scope: 'prose',
      severity: 'error',
      terms: [
        "we're thrilled to announce",
        'excited to announce',
        'delighted to announce',
        'thrilled to share',
      ],
    },
    {
      category: 'style',
      enforcement: 'advisory',
      fixes: [{ label: 'Be specific', text: 'faster' }],
      id: 'unslop/hype-adjectives',
      kind: 'term',
      message: 'Replace vague hype with a concrete fact or measurement.',
      scope: 'prose',
      severity: 'error',
      terms: [
        'game-changing',
        'game changing',
        'groundbreaking',
        'paradigm shift',
        'revolutionary',
        'cutting-edge',
      ],
    },
    {
      category: 'style',
      enforcement: 'advisory',
      exceptions: ['let that sink into'],
      fixes: [{ label: 'Remove cliché', text: '' }],
      id: 'unslop/linkedin-cliches',
      kind: 'term',
      message: 'Cut social-post filler phrases.',
      scope: 'prose',
      severity: 'error',
      terms: [
        'let that sink in.',
        'let that sink in',
        'read that again.',
        'read that again',
        'full stop.',
        'full stop',
      ],
    },
    {
      category: 'style',
      enforcement: 'advisory',
      fixes: [{ label: 'Plain verb', text: 'inspect' }],
      id: 'unslop/delve',
      kind: 'term',
      message: 'Use a plain verb like "inspect" or "check" instead of "delve".',
      scope: 'prose',
      severity: 'warning',
      terms: ['delve into', 'delve'],
    },
    {
      category: 'style',
      enforcement: 'advisory',
      exceptions: ['leverage ratio'],
      fixes: [{ label: 'Plain verb', text: 'use' }],
      id: 'unslop/utilize',
      kind: 'term',
      message: 'Use "use" instead of "leverage" or "utilize".',
      scope: 'prose',
      severity: 'warning',
      terms: ['leverage', 'utilize'],
    },
    {
      category: 'style',
      enforcement: 'advisory',
      fixes: [{ label: 'Tighten', text: 'to' }],
      id: 'unslop/in-order-to',
      kind: 'term',
      message: 'Use "to" instead of "in order to".',
      scope: 'prose',
      severity: 'warning',
      terms: ['in order to'],
    },
    {
      category: 'style',
      enforcement: 'advisory',
      fixes: [{ label: 'Plain phrase', text: 'shared tooling' }],
      id: 'unslop/synergy',
      kind: 'term',
      message: 'Name the actual shared mechanism instead of "synergy".',
      scope: 'prose',
      severity: 'warning',
      terms: ['synergy'],
    },
    {
      category: 'style',
      enforcement: 'advisory',
      fixes: [{ label: 'Plain word', text: 'direct' }],
      id: 'unslop/buzzwords',
      kind: 'term',
      message: 'Replace AI buzzwords with plain language.',
      scope: 'prose',
      severity: 'warning',
      terms: ['tapestry', 'seamless', 'holistic', 'robust'],
    },
    {
      category: 'dlp',
      detector: 'api-token',
      dismissable: false,
      enforcement: 'block-commit',
      id: 'unslop/api-token',
      kind: 'dlp',
      message: 'Remove secret API tokens before publishing.',
      redactionText: '[REDACTED TOKEN]',
      scope: 'all',
      severity: 'error',
    },
  ],
  version: '1.0.0',
};

export const GUARDRAIL_PRESETS: readonly GuardrailRulepack[] = [
  FINTECH_GUARDRAIL_PACK,
  HEALTHCARE_GUARDRAIL_PACK,
  BRAND_DLP_GUARDRAIL_PACK,
  UNSLOP_GUARDRAIL_PACK,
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
  rawDoc: DocumentJSON,
  compiled: CompiledGuardrailRulepack,
  editor: Editor
): EditorGuardrailReport {
  const baseReport = evaluateGuardrailDocument(compiled, rawDoc);

  let projectionRefused = false;
  const views: GuardrailDocumentReport[] = [baseReport];
  if (hasPlugin(editor, AuthoredPlugin)) {
    for (const projection of ['accepted', 'original'] as const) {
      try {
        const projected = projectAuthoredDocument(editor, projection);
        views.push(evaluateGuardrailDocument(compiled, projected));
      } catch {
        projectionRefused = true;
      }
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
      if (!deduped.has(key)) deduped.set(key, violation);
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
  const countsByCategory = { claim: 0, dlp: 0, style: 0, terminology: 0 };
  for (const item of violations) countsByCategory[item.category] += 1;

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
 * stays authoritative even if a user calls `dismiss()` or places violations in
 * metadata or pending proposals.
 */
export function evaluateEditorGuardrails(
  editor: Editor,
  pack: CompiledGuardrailRulepack | GuardrailRulepack
): EditorGuardrailReport {
  return evaluateDocumentValueGuardrails(
    valueOf(editor),
    ensureCompiled(pack),
    editor
  );
}

const toQuickFixAction = (
  fix: GuardrailFix,
  index: number
): DiagnosticAction => ({
  edit: { kind: 'replace-text', text: fix.text },
  id: `guardrails-fix:${index}`,
  isPreferred: index === 0,
  kind: 'quickfix',
  title: fix.label ?? (fix.text.trim() === '' ? 'Remove' : fix.text),
});

const formatDisclosureSentence = (phrase: string): string => {
  const trimmed = phrase.trim();
  const capitalized =
    trimmed.length > 0 ? trimmed[0].toUpperCase() + trimmed.slice(1) : trimmed;

  return capitalized.endsWith('.') ? capitalized : `${capitalized}.`;
};

const CODE_BLOCK_TYPES = new Set([
  'codeBlock',
  'codeLine',
  'code_block',
  'code_line',
]);

/**
 * Adapt any `GuardrailRulepack` into a `platejs/diagnostics` block analyzer
 * with eager text-replacement quick-fixes and lazy disclosure-insertion actions.
 */
export function createGuardrailAnalyzers(
  pack: CompiledGuardrailRulepack | GuardrailRulepack,
  options?: Readonly<{
    editor?: Editor;
    getSatisfiedDocumentDisclosures?: () => ReadonlySet<string>;
    owner?: string;
  }>
): readonly DiagnosticAnalyzer[] {
  const compiled = ensureCompiled(pack);
  const owner = options?.owner ?? GUARDRAILS_DIAGNOSTIC_OWNER;
  const rulesById = new Map(compiled.rules.map((rule) => [rule.id, rule]));
  const plateEditor = options?.editor;

  return [
    {
      check: ({ block, text }): BlockDiagnosticInput[] => {
        const isCodeBlock = plateEditor
          ? hasPlugin(plateEditor, CodeBlockPlugin) &&
            block.type === pluginElementType(plateEditor, CodeBlockPlugin)
          : CODE_BLOCK_TYPES.has(block.type);

        return evaluateGuardrailText(compiled, text, {
          isCodeBlock,
          satisfiedDocumentDisclosures:
            options?.getSatisfiedDocumentDisclosures?.(),
        }).map((match) => {
          const rule = rulesById.get(match.ruleId);

          return {
            actions: match.fixes.map(toQuickFixAction),
            code: match.ruleId,
            data: {
              category: match.category,
              dismissable: match.dismissable,
              enforcement: match.enforcement,
              fixSafe: match.fixSafe,
            },
            end: match.end,
            hasLazyActions:
              rule?.kind === 'banned-claim' && rule.disclosures.length > 0,
            message: match.message,
            severity: match.severity,
            source: compiled.id,
            start: match.start,
          };
        });
      },
      id: compiled.id,
      owner,
      resolveActions: (diagnostic) => {
        const rule = diagnostic.code
          ? rulesById.get(diagnostic.code)
          : undefined;

        if (rule?.kind !== 'banned-claim' || rule.disclosures.length === 0) {
          return [];
        }

        const disclosureText = formatDisclosureSentence(rule.disclosures[0]);

        return [
          {
            edit: {
              apply: ({ tx }) => {
                const paragraphType =
                  plateEditor && hasPlugin(plateEditor, ParagraphPlugin)
                    ? pluginElementType(plateEditor, ParagraphPlugin)
                    : 'paragraph';

                const disclosureNode = {
                  children: [{ text: disclosureText }],
                  type: paragraphType,
                };
                const topBlocks = blocksOf(tx);
                const lastBlock = topBlocks.at(-1);
                if (lastBlock) {
                  insertBlocks(tx, [disclosureNode], lastBlock.key, 'after');
                } else {
                  replace(tx, 0, 0, 'main', [disclosureNode]);
                }
              },
              kind: 'custom',
            },
            id: `guardrails-disclosure:${rule.id}`,
            kind: 'quickfix',
            title: 'Add disclosure',
          },
        ];
      },
      scope: 'block',
    },
  ];
}

const EMPTY_DISCLOSURES: ReadonlySet<string> = new Set();
const NO_DIAGNOSTICS: readonly Diagnostic[] = Object.freeze([]);

const sameStringSet = (
  previous: ReadonlySet<string>,
  next: ReadonlySet<string>
): boolean =>
  previous === next ||
  (previous.size === next.size &&
    [...previous].every((item) => next.has(item)));

const GUARDRAIL_UNDERLINE_CLASS =
  'underline decoration-wavy decoration-from-font underline-offset-4 data-[diagnostic-severity=error]:decoration-destructive data-[diagnostic-severity=info]:decoration-sky-600 dark:data-[diagnostic-severity=info]:decoration-sky-400 data-[diagnostic-severity=warning]:decoration-amber-600 dark:data-[diagnostic-severity=warning]:decoration-amber-400';

const guardrailDecorationAttributes = (
  diagnostic: Diagnostic
): Readonly<Record<string, string>> => ({
  className: GUARDRAIL_UNDERLINE_CLASS,
  'data-diagnostic-owner': diagnostic.owner,
  'data-diagnostic-severity': diagnostic.severity,
  ...(diagnostic.code !== undefined
    ? { 'data-diagnostic-code': diagnostic.code }
    : {}),
});

const resolveSpanDOMRange = (
  editor: Editor,
  target: Span
): globalThis.Range | null => {
  const mounted = mountedOf(editor);
  if (!mounted) return null;
  try {
    const start = mounted.view.toDOM(target.anchor);
    const end = mounted.view.toDOM(target.focus);
    if (!start || !end) return null;
    const domRange = document.createRange();
    domRange.setStart(start[0], start[1]);
    domRange.setEnd(end[0], end[1]);
    return domRange;
  } catch {
    return null;
  }
};

const defaultCompiledPack = compileGuardrailRulepack(FINTECH_GUARDRAIL_PACK);

const initialGuardrailsState: {
  active: boolean;
  getStore: (() => DiagnosticStore) | null;
  rulepack: CompiledGuardrailRulepack;
  store: DiagnosticStore | null;
  version: number;
} = {
  active: true,
  getStore: null,
  rulepack: defaultCompiledPack,
  store: null,
  version: 0,
};

interface GuardrailsRuntime {
  readonly applyAction: (
    diagnosticOrId: Diagnostic | string,
    actionOrIndex?: DiagnosticAction | number | string,
    options?: ApplyDiagnosticActionOptions
  ) => DiagnosticActionOutcome;
  readonly applyActions: (
    requests: readonly DiagnosticActionRequest[],
    options?: ApplyDiagnosticActionOptions
  ) => DiagnosticBatchActionOutcome;
  readonly at: () => readonly Diagnostic[];
  readonly clear: () => void;
  readonly clearDismissals: () => void;
  readonly diagnostics: () => readonly Diagnostic[];
  readonly dismiss: (id: string) => boolean;
  readonly docId: () => string;
  readonly move: (delta: -1 | 1) => boolean;
  readonly range: (id: string) => Span | null;
  readonly rulepack: () => CompiledGuardrailRulepack;
  readonly run: () => void;
  readonly select: (id: string) => boolean;
  readonly setRulepack: (
    nextPack: CompiledGuardrailRulepack | GuardrailRulepack
  ) => void;
  readonly store: () => DiagnosticStore;
}

interface GuardrailsInstance {
  readonly acquire: () => () => void;
  readonly beforePublish: () => void;
  readonly decorate: (
    view: Editor
  ) => ReturnType<
    ReturnType<typeof createDiagnosticDecorationSource>['decorate']
  >;
  readonly dispose: () => void;
  readonly observe: (refresh: () => void) => () => void;
  readonly onCommit: (commit: Receipt) => void;
  readonly runtime: GuardrailsRuntime;
}

const isHorizontalSpace = (ch: string | undefined): boolean =>
  ch === ' ' || ch === '\u00A0';

const isClosingPunctuation = (ch: string | undefined): boolean =>
  ch !== undefined && /[.,!?;:)\]}]/.test(ch);

const isOpeningPunctuation = (ch: string | undefined): boolean =>
  ch !== undefined && /[([{]/.test(ch);

const resolveGuardrailAction = (
  diagnostic: Diagnostic,
  actionOrIndex?: DiagnosticAction | number | string
): DiagnosticAction | undefined => {
  if (typeof actionOrIndex === 'number') {
    return diagnostic.actions[actionOrIndex];
  }
  if (typeof actionOrIndex === 'string') {
    return diagnostic.actions.find((action) => action.id === actionOrIndex);
  }
  if (actionOrIndex) return actionOrIndex;
  return (
    diagnostic.actions.find((action) => action.isPreferred) ??
    diagnostic.actions[0]
  );
};

const isEmptyTextRemoval = (action: DiagnosticAction | undefined): boolean =>
  action?.edit.kind === 'replace-text' && action.edit.text === '';

/**
 * Expand empty-text guardrail deletions by one adjacent space so removing a
 * cliché or banned phrase leaves neither trailing nor double spaces, while
 * keeping batch edits on the same block non-overlapping.
 */
function buildTrimmedEmptyRemovalOverrides(
  editor: Editor,
  entries: ReadonlyArray<
    Readonly<{
      actionOrIndex?: DiagnosticAction | number | string;
      diagnostic: Diagnostic;
    }>
  >
): ReadonlyMap<string, Diagnostic> {
  type BlockEntry = Readonly<{
    blockText: string;
    diagnostic: Diagnostic;
    end: number;
    isRemoval: boolean;
    start: number;
  }>;

  const byBlock = new Map<string, BlockEntry[]>();

  for (const { actionOrIndex, diagnostic } of entries) {
    if (diagnostic.target.kind !== 'block-text') continue;
    const { blockId, blockKey, end, quote, root, start } = diagnostic.target;
    const blockNode =
      nodeOf(editor, blockKey) ??
      (blockId !== undefined
        ? (() => {
            const key = byId(editor, blockId, root);
            return key ? nodeOf(editor, key) : null;
          })()
        : null);
    if (!blockNode || !isElementNode(blockNode)) continue;

    const blockText = nodeText(blockNode);
    let startOff = Math.max(0, Math.min(blockText.length, start));
    let endOff = Math.max(startOff, Math.min(blockText.length, end));
    if (quote?.exact && blockText.slice(startOff, endOff) !== quote.exact) {
      const idx = blockText.indexOf(quote.exact);
      if (idx !== -1) {
        startOff = idx;
        endOff = idx + quote.exact.length;
      }
    }
    if (endOff <= startOff) continue;

    const groupKey = `${root ?? ''}:${blockKey}`;
    const list = byBlock.get(groupKey) ?? [];
    list.push({
      blockText,
      diagnostic,
      end: endOff,
      isRemoval: isEmptyTextRemoval(
        resolveGuardrailAction(diagnostic, actionOrIndex)
      ),
      start: startOff,
    });
    byBlock.set(groupKey, list);
  }

  const overrides = new Map<string, Diagnostic>();

  for (const list of byBlock.values()) {
    if (!list.some((item) => item.isRemoval)) continue;
    list.sort((a, b) => a.start - b.start || a.end - b.end);

    let prevEnd = 0;
    let prevLogicalBefore: string | undefined;

    for (const item of list) {
      const { blockText, diagnostic, end, isRemoval, start } = item;
      const contiguousWithPrev = start === prevEnd;
      const effectiveBefore = contiguousWithPrev
        ? prevLogicalBefore
        : start > 0
          ? blockText[start - 1]
          : undefined;
      const canConsumeBefore = !contiguousWithPrev && start > prevEnd;

      if (!isRemoval) {
        prevEnd = end;
        prevLogicalBefore = end > 0 ? blockText[end - 1] : undefined;
        continue;
      }

      const after = end < blockText.length ? blockText[end] : undefined;
      let nextStart = start;
      let nextEnd = end;

      if (
        canConsumeBefore &&
        isHorizontalSpace(effectiveBefore) &&
        (after === undefined ||
          after === '\n' ||
          isHorizontalSpace(after) ||
          isClosingPunctuation(after))
      ) {
        nextStart = start - 1;
      } else if (
        isHorizontalSpace(after) &&
        (effectiveBefore === undefined ||
          effectiveBefore === '\n' ||
          isOpeningPunctuation(effectiveBefore))
      ) {
        nextEnd = end + 1;
      }

      const nextLogicalBefore =
        nextStart > prevEnd
          ? nextStart > 0
            ? blockText[nextStart - 1]
            : undefined
          : prevLogicalBefore;

      prevEnd = nextEnd;
      prevLogicalBefore = nextLogicalBefore;

      if (
        (nextStart !== start || nextEnd !== end) &&
        diagnostic.target.kind === 'block-text'
      ) {
        const nextQuoteText = blockText.slice(nextStart, nextEnd);
        overrides.set(
          diagnostic.id,
          Object.freeze({
            ...diagnostic,
            target: Object.freeze({
              ...diagnostic.target,
              end: nextEnd,
              quote: Object.freeze({ exact: nextQuoteText }),
              start: nextStart,
            }),
          })
        );
      }
    }
  }

  return overrides;
}

const withDiagnosticOverrides = (
  store: DiagnosticStore,
  overrides: ReadonlyMap<string, Diagnostic>
): DiagnosticStore =>
  overrides.size === 0
    ? store
    : {
        ...store,
        get: (id: string) => overrides.get(id) ?? store.get(id),
      };

const GUARDRAILS_RUNTIMES = new WeakMap<object, GuardrailsRuntime>();
const GUARDRAILS_INSTANCES = new WeakMap<object, GuardrailsInstance>();

// Commits arrive on the base editor and React reads through a view handle. The
// plugin store is the one object both share, so it keys the runtime.
const guardrailsKey = (editor: Editor): object =>
  hasPlugin(editor, BaseGuardrailsPlugin)
    ? getPluginStore(editor, BaseGuardrailsPlugin)
    : editor;

function ensureGuardrailsInstance(editor: Editor): GuardrailsInstance {
  const instanceKey = guardrailsKey(editor);
  const existing = GUARDRAILS_INSTANCES.get(instanceKey);
  if (existing) return existing;

  const pluginStore = getPluginStore(editor, BaseGuardrailsPlugin);
  const diagnosticStore =
    pluginStore.get('getStore')?.() ??
    pluginStore.get('store') ??
    createDiagnosticStore();
  let currentRulepack = pluginStore.get('rulepack');
  let lastDisclosures: ReadonlySet<string> | null = null;
  let cachedDocValue: DocumentJSON | null = null;
  let cachedDisclosurePack: CompiledGuardrailRulepack | null = null;

  const canWrite: DiagnosticActionWriteGuard = (_currentEditor, target) => {
    if (target.kind !== 'range') return true;
    return !hasPlugin(editor, LockPlugin) || !isLocked(editor, target.range);
  };

  const readSatisfiedDisclosures = (
    pack: CompiledGuardrailRulepack
  ): ReadonlySet<string> => {
    if (pack.documentDisclosureRuleIds.length === 0) return EMPTY_DISCLOSURES;

    const docValue = valueOf(editor);
    if (
      lastDisclosures !== null &&
      cachedDocValue === docValue &&
      cachedDisclosurePack === pack
    ) {
      return lastDisclosures;
    }

    const report = evaluateGuardrailDocument(pack, docValue, {
      scanRecords: false,
    });
    cachedDocValue = docValue;
    cachedDisclosurePack = pack;
    lastDisclosures = new Set(report.satisfiedDocumentDisclosures);

    return lastDisclosures;
  };

  const buildAnalyzers = (pack: CompiledGuardrailRulepack) =>
    createGuardrailAnalyzers(pack, {
      editor,
      getSatisfiedDocumentDisclosures: () => readSatisfiedDisclosures(pack),
      owner: GUARDRAILS_DIAGNOSTIC_OWNER,
    });

  const controller = createDiagnosticsController(editor, {
    analyzers: buildAnalyzers(currentRulepack),
    attributes: guardrailDecorationAttributes,
    canWrite,
    captureQuotes: true,
    store: diagnosticStore,
  });

  const decorationSource = createDiagnosticDecorationSource(diagnosticStore, {
    attributes: guardrailDecorationAttributes,
    docId: editor.id,
    id: 'guardrails',
    owner: GUARDRAILS_DIAGNOSTIC_OWNER,
  });

  const syncFromController = () => {
    const { active, version } = controller.state();
    if (
      pluginStore.get('active') !== active ||
      pluginStore.get('version') !== version
    ) {
      pluginStore.set({ active, version });
    }
  };

  const stopStateSync = controller.subscribeState(syncFromController);

  const runtime: GuardrailsRuntime = {
    applyAction: (
      diagnosticOrId: Diagnostic | string,
      actionOrIndex?: DiagnosticAction | number | string,
      options?: ApplyDiagnosticActionOptions
    ): DiagnosticActionOutcome => {
      if (!pluginStore.get('active')) {
        return Object.freeze({
          diagnosticId:
            typeof diagnosticOrId === 'string'
              ? diagnosticOrId
              : diagnosticOrId.id,
          reason: 'declined',
          status: 'refused',
        });
      }
      const targetStore = options?.store ?? diagnosticStore;
      const resolvedDiagnostic =
        typeof diagnosticOrId === 'string'
          ? targetStore.get(diagnosticOrId)
          : diagnosticOrId;
      const overrides = resolvedDiagnostic
        ? buildTrimmedEmptyRemovalOverrides(editor, [
            { actionOrIndex, diagnostic: resolvedDiagnostic },
          ])
        : new Map<string, Diagnostic>();
      const adjustedDiagnostic =
        resolvedDiagnostic && overrides.get(resolvedDiagnostic.id);

      return applyDiagnosticAction(
        editor,
        adjustedDiagnostic ?? diagnosticOrId,
        actionOrIndex,
        {
          canWrite,
          ...options,
          store: withDiagnosticOverrides(targetStore, overrides),
        }
      );
    },
    applyActions: (
      requests: readonly DiagnosticActionRequest[],
      options?: ApplyDiagnosticActionOptions
    ): DiagnosticBatchActionOutcome => {
      if (!pluginStore.get('active')) {
        return Object.freeze({
          appliedCount: 0,
          outcomes: Object.freeze([]),
          skippedCount: requests.length,
        });
      }
      const targetStore = options?.store ?? diagnosticStore;
      const entries = requests.flatMap((req) => {
        const diagnostic = targetStore.get(req.diagnosticId);
        return diagnostic ? [{ actionOrIndex: req.action, diagnostic }] : [];
      });
      const overrides = buildTrimmedEmptyRemovalOverrides(editor, entries);

      return applyDiagnosticActions(editor, requests, {
        canWrite,
        ...options,
        store: withDiagnosticOverrides(targetStore, overrides),
      });
    },
    at: () => (pluginStore.get('active') ? controller.at() : NO_DIAGNOSTICS),
    clear: () => {
      controller.clear();
      syncFromController();
    },
    clearDismissals: () => controller.clearDismissals(),
    diagnostics: () =>
      pluginStore.get('active') ? controller.diagnostics() : NO_DIAGNOSTICS,
    dismiss: (id: string) =>
      pluginStore.get('active') ? controller.dismiss(id) : false,
    docId: () => controller.docId(),
    move: (delta: -1 | 1): boolean => {
      if (!pluginStore.get('active')) return false;
      let moved = false;
      editor.update((tx) => {
        moved = controller.moveInTx(editor, tx, delta);
      });
      return moved;
    },
    range: (id: string) =>
      pluginStore.get('active') ? controller.range(id) : null,
    rulepack: () => currentRulepack,
    run: () => {
      lastDisclosures = null;
      cachedDocValue = null;
      diagnosticStore.batch(() => controller.run());
      syncFromController();
    },
    select: (id: string): boolean => {
      if (!pluginStore.get('active')) return false;
      let selected = false;
      editor.update((tx) => {
        selected = controller.selectInTx(editor, tx, id);
      });
      return selected;
    },
    setRulepack: (nextPack: CompiledGuardrailRulepack | GuardrailRulepack) => {
      const nextCompiled = ensureCompiled(nextPack);
      if (
        nextCompiled.canonicalRulepackJson ===
        currentRulepack.canonicalRulepackJson
      ) {
        return;
      }
      currentRulepack = nextCompiled;
      lastDisclosures = null;
      cachedDocValue = null;
      cachedDisclosurePack = null;
      pluginStore.set({ rulepack: nextCompiled });
      diagnosticStore.batch(() => {
        controller.run(buildAnalyzers(nextCompiled));
      });
      syncFromController();
    },
    store: () => diagnosticStore,
  };

  GUARDRAILS_RUNTIMES.set(instanceKey, runtime);

  const instance: GuardrailsInstance = {
    acquire: () => {
      const release = controller.acquire();
      diagnosticStore.batch(() => {
        controller.diagnostics();
      });
      syncFromController();
      return release;
    },
    beforePublish: () => {
      controller.beforePublish();
    },
    decorate: (view) =>
      pluginStore.get('active') ? decorationSource.decorate(view) : [],
    dispose: () => {
      GUARDRAILS_RUNTIMES.delete(instanceKey);
      GUARDRAILS_INSTANCES.delete(instanceKey);
      stopStateSync();
      controller.dispose();
    },
    observe: (refresh) =>
      decorationSource.observe?.({ editor, refresh }) ?? (() => undefined),
    onCommit: (commit) => {
      if (!pluginStore.get('active')) return;
      if (
        hasEdits(commit) &&
        currentRulepack.documentDisclosureRuleIds.length > 0
      ) {
        const previousDisclosures = lastDisclosures;
        const nextDisclosures = readSatisfiedDisclosures(currentRulepack);
        if (
          previousDisclosures !== null &&
          !sameStringSet(previousDisclosures, nextDisclosures)
        ) {
          diagnosticStore.batch(() => controller.run());
          syncFromController();
          return;
        }
      }
      controller.handleCommit(commit);
    },
    runtime,
  };

  GUARDRAILS_INSTANCES.set(instanceKey, instance);
  return instance;
}

const BaseGuardrailsPlugin = definePlugin({
  key: 'guardrails',
  options: initialGuardrailsState,
  build({ options }) {
    return [
      provide(pluginStoreFacet, {
        initialState: {
          active: options.active,
          getStore: options.getStore,
          rulepack: options.rulepack,
          store: options.store,
          version: options.version,
        },
        key: 'guardrails',
      }),
      provide(lifecycleFacet, {
        beforePublish: ({ editor }: { editor: Editor }) => {
          ensureGuardrailsInstance(editor).beforePublish();
        },
        key: 'guardrails',
        mount: ({ editor }: { editor: Editor }) => {
          const instance = ensureGuardrailsInstance(editor);
          const release = instance.acquire();
          return () => {
            release();
            instance.dispose();
          };
        },
        onCommit: ({
          editor,
          receipt,
        }: {
          editor: Editor;
          receipt: Receipt;
        }) => {
          ensureGuardrailsInstance(editor).onCommit(receipt);
        },
      }),
      provide(decorationFacet, {
        decorate: ({ editor }) =>
          ensureGuardrailsInstance(editor).decorate(editor),
        observe: ({ editor, refresh }) =>
          ensureGuardrailsInstance(editor).observe(refresh),
        pluginKey: 'guardrails',
      }),
      keymap('guardrails', {
        fix: {
          handler: ({ editor }) => {
            if (!hasPlugin(editor, BaseGuardrailsPlugin)) return false;

            const candidates = guardrailsAt(editor).filter(
              (diag) => diag.actions.length > 0 || diag.hasLazyActions
            );

            if (candidates.length === 0) return false;

            const seq = nextPrimaryFixSeq(editor);
            const first = candidates[0];

            if (first.actions.length > 0) {
              return (
                guardrailsApplyAction(editor, first.id, first.actions[0])
                  .status === 'applied'
              );
            }

            void applyLazyPrimaryGuardrailFix(editor, candidates, seq).catch(
              () => undefined
            );

            return true;
          },
          keys: 'alt+enter',
        },
        next: {
          handler: ({ editor }) => {
            guardrailsMove(editor, 1);
          },
          keys: 'f8',
        },
        previous: {
          handler: ({ editor }) => {
            guardrailsMove(editor, -1);
          },
          keys: 'shift+f8',
        },
      }),
      slotView('afterEditable', GuardrailsPopover),
    ];
  },
});

export function guardrailsApplyAction(
  editor: Editor,
  diagnosticOrId: Diagnostic | string,
  actionOrIndex?: DiagnosticAction | number | string,
  options?: ApplyDiagnosticActionOptions
): DiagnosticActionOutcome {
  const runtime = GUARDRAILS_RUNTIMES.get(guardrailsKey(editor));
  if (!runtime) {
    return Object.freeze({
      diagnosticId:
        typeof diagnosticOrId === 'string' ? diagnosticOrId : diagnosticOrId.id,
      reason: 'declined',
      status: 'refused',
    });
  }
  return runtime.applyAction(diagnosticOrId, actionOrIndex, options);
}

export function guardrailsApplyActions(
  editor: Editor,
  requests: readonly DiagnosticActionRequest[],
  options?: ApplyDiagnosticActionOptions
): DiagnosticBatchActionOutcome {
  const runtime = GUARDRAILS_RUNTIMES.get(guardrailsKey(editor));
  if (!runtime) {
    return Object.freeze({
      appliedCount: 0,
      outcomes: Object.freeze([]),
      skippedCount: requests.length,
    });
  }
  return runtime.applyActions(requests, options);
}

export function guardrailsAt(editor: Editor): readonly Diagnostic[] {
  return GUARDRAILS_RUNTIMES.get(guardrailsKey(editor))?.at() ?? NO_DIAGNOSTICS;
}

export function guardrailsClear(editor: Editor): void {
  GUARDRAILS_RUNTIMES.get(guardrailsKey(editor))?.clear();
}

export function guardrailsClearDismissals(editor: Editor): void {
  GUARDRAILS_RUNTIMES.get(guardrailsKey(editor))?.clearDismissals();
}

export function guardrailsDiagnostics(editor: Editor): readonly Diagnostic[] {
  return (
    GUARDRAILS_RUNTIMES.get(guardrailsKey(editor))?.diagnostics() ??
    NO_DIAGNOSTICS
  );
}

export function guardrailsDismiss(editor: Editor, id: string): boolean {
  return GUARDRAILS_RUNTIMES.get(guardrailsKey(editor))?.dismiss(id) ?? false;
}

export function guardrailsDocId(editor: Editor): string {
  return GUARDRAILS_RUNTIMES.get(guardrailsKey(editor))?.docId() ?? editor.id;
}

export function guardrailsMove(editor: Editor, delta: -1 | 1): boolean {
  return GUARDRAILS_RUNTIMES.get(guardrailsKey(editor))?.move(delta) ?? false;
}

export function guardrailsRange(editor: Editor, id: string): Span | null {
  return GUARDRAILS_RUNTIMES.get(guardrailsKey(editor))?.range(id) ?? null;
}

export function guardrailsRulepack(editor: Editor): CompiledGuardrailRulepack {
  return (
    GUARDRAILS_RUNTIMES.get(guardrailsKey(editor))?.rulepack() ??
    defaultCompiledPack
  );
}

export function guardrailsRun(editor: Editor): void {
  GUARDRAILS_RUNTIMES.get(guardrailsKey(editor))?.run();
}

export function guardrailsSelect(editor: Editor, id: string): boolean {
  return GUARDRAILS_RUNTIMES.get(guardrailsKey(editor))?.select(id) ?? false;
}

export function guardrailsSetRulepack(
  editor: Editor,
  nextPack: CompiledGuardrailRulepack | GuardrailRulepack
): void {
  GUARDRAILS_RUNTIMES.get(guardrailsKey(editor))?.setRulepack(nextPack);
}

export function guardrailsStore(editor: Editor): DiagnosticStore | undefined {
  return GUARDRAILS_RUNTIMES.get(guardrailsKey(editor))?.store();
}

const SEVERITY_DOT: Record<'error' | 'hint' | 'info' | 'warning', string> = {
  error: 'bg-destructive',
  hint: 'bg-muted-foreground',
  info: 'bg-sky-600 dark:bg-sky-400',
  warning: 'bg-amber-600 dark:bg-amber-400',
};

const SEVERITY_ORDER: Record<Diagnostic['severity'], number> = {
  error: 4,
  hint: 1,
  info: 2,
  warning: 3,
};

const HOVER_OPEN_DELAY_MS = 140;
const HOVER_CLOSE_DELAY_MS = 180;

const clearHoverTimer = (
  ref: React.RefObject<number | null>,
  kindRef: React.RefObject<'close' | 'open' | null>
) => {
  if (ref.current !== null) {
    window.clearTimeout(ref.current);
    ref.current = null;
  }
  kindRef.current = null;
};

const restartHoverTimer = (
  ref: React.RefObject<number | null>,
  kindRef: React.RefObject<'close' | 'open' | null>,
  kind: 'close' | 'open',
  delayMs: number,
  callback: () => void
) => {
  clearHoverTimer(ref, kindRef);
  kindRef.current = kind;
  ref.current = window.setTimeout(() => {
    ref.current = null;
    kindRef.current = null;
    callback();
  }, delayMs);
};

const getEmptyDiagnosticsSnapshot = () => NO_DIAGNOSTICS;

function areDiagnosticListsEqual(
  prev: readonly Diagnostic[],
  next: readonly Diagnostic[]
): boolean {
  if (prev === next) return true;
  if (prev.length !== next.length) return false;

  for (let i = 0; i < prev.length; i += 1) {
    const a = prev[i];
    const b = next[i];

    if (
      a !== b &&
      (a.id !== b.id ||
        a.message !== b.message ||
        a.severity !== b.severity ||
        a.code !== b.code ||
        a.matchedText !== b.matchedText)
    ) {
      return false;
    }
  }

  return true;
}

/** Live guardrail diagnostics subscribed directly to the `DiagnosticStore`. */
export function useGuardrailDiagnostics(): readonly Diagnostic[] {
  const editor = useEditor();
  const snapshotRef = React.useRef<readonly Diagnostic[]>(NO_DIAGNOSTICS);

  const subscribe = React.useCallback(
    (onChange: () => void) =>
      hasPlugin(editor, BaseGuardrailsPlugin)
        ? (guardrailsStore(editor)?.subscribe(onChange) ?? (() => undefined))
        : () => undefined,
    [editor]
  );
  const getSnapshot = React.useCallback(() => {
    const store = hasPlugin(editor, BaseGuardrailsPlugin)
      ? guardrailsStore(editor)
      : undefined;
    const next = store
      ? store.snapshot({
          docId: guardrailsDocId(editor),
          owner: GUARDRAILS_DIAGNOSTIC_OWNER,
        }).diagnostics
      : NO_DIAGNOSTICS;

    if (areDiagnosticListsEqual(snapshotRef.current, next)) {
      return snapshotRef.current;
    }

    snapshotRef.current = next;

    return next;
  }, [editor]);

  return React.useSyncExternalStore(
    subscribe,
    getSnapshot,
    getEmptyDiagnosticsSnapshot
  );
}

/** Guardrail diagnostics under the selection focus, ordered by severity descending. */
export function useGuardrailDiagnosticsAt(): readonly Diagnostic[] {
  const editor = useEditor();
  const snapshotRef = React.useRef<readonly Diagnostic[]>(NO_DIAGNOSTICS);
  const subscribe = React.useCallback(
    (onChange: () => void) => {
      if (!hasPlugin(editor, BaseGuardrailsPlugin)) return () => undefined;
      const offStore = getPluginStore(editor, BaseGuardrailsPlugin).subscribe(
        onChange
      );
      const offCommit = editor.subscribe(onChange);

      return () => {
        offStore();
        offCommit();
      };
    },
    [editor]
  );
  const getSnapshot = React.useCallback(() => {
    const next = hasPlugin(editor, BaseGuardrailsPlugin)
      ? guardrailsAt(editor)
      : NO_DIAGNOSTICS;

    if (areDiagnosticListsEqual(snapshotRef.current, next)) {
      return snapshotRef.current;
    }

    snapshotRef.current = next;

    return next;
  }, [editor]);

  return React.useSyncExternalStore(
    subscribe,
    getSnapshot,
    getEmptyDiagnosticsSnapshot
  );
}

export function GuardrailsPopover({ mounted }: SlotProps) {
  const editableRef = React.useMemo(
    () => ({
      current:
        typeof HTMLDivElement !== 'undefined' &&
        mounted?.host instanceof HTMLDivElement
          ? mounted.host
          : null,
    }),
    [mounted]
  );
  const editor = useEditor();
  const caretDiagnostics = useGuardrailDiagnosticsAt();
  const allDiagnostics = useGuardrailDiagnostics();
  const version = usePluginStore(BaseGuardrailsPlugin, 'version');
  const activeRulepack = usePluginStore(BaseGuardrailsPlugin, 'rulepack');
  const focused = useEditorFocused();
  const readOnly = useEditorReadOnly();
  const editableElement = getEditableElement(editor);

  const [closed, setClosed] = React.useState<Readonly<{
    code: string | undefined;
    id: string;
  }> | null>(null);
  const [hoveredIds, setHoveredIds] = React.useState<readonly string[] | null>(
    null
  );
  const [layoutTick, setLayoutTick] = React.useState(0);
  const [resolvedActionsById, setResolvedActionsById] = React.useState<
    Readonly<Record<string, readonly DiagnosticAction[]>>
  >({});
  const hoverTimerRef = React.useRef<number | null>(null);
  const hoverTimerKindRef = React.useRef<'close' | 'open' | null>(null);
  const hoveredSpanRef = React.useRef<HTMLElement | null>(null);

  const closeHover = React.useCallback(() => {
    clearHoverTimer(hoverTimerRef, hoverTimerKindRef);
    hoveredSpanRef.current = null;
    setHoveredIds(null);
  }, []);

  const dismissHover = React.useCallback(() => {
    clearHoverTimer(hoverTimerRef, hoverTimerKindRef);
    setHoveredIds(null);
  }, []);

  const scheduleHoverClose = React.useCallback(() => {
    restartHoverTimer(
      hoverTimerRef,
      hoverTimerKindRef,
      'close',
      HOVER_CLOSE_DELAY_MS,
      () => {
        hoveredSpanRef.current = null;
        setHoveredIds(null);
      }
    );
  }, []);

  const cancelHoverClose = React.useCallback(() => {
    if (hoverTimerKindRef.current === 'close') {
      clearHoverTimer(hoverTimerRef, hoverTimerKindRef);
    }
  }, []);

  const { manualRange, matchesDiagnostic } = useEditorSelector(
    (current) => {
      const range = rangeOf(selectionOf(current));
      const expanded = range !== null && !isCollapsed(range);
      const matched =
        expanded &&
        guardrailsAt(current).some((item) => {
          const itemRange = guardrailsRange(current, item.id);

          return itemRange !== null && sameSpan(range, itemRange);
        });

      return {
        manualRange: expanded && !matched,
        matchesDiagnostic: matched,
      };
    },
    {
      equalityFn: (a, b) =>
        a.manualRange === b.manualRange &&
        a.matchesDiagnostic === b.matchesDiagnostic,
    }
  );

  const caretPrimary = caretDiagnostics[0];
  const caretOpen =
    caretPrimary !== undefined &&
    focused &&
    !readOnly &&
    !manualRange &&
    closed === null;

  const hoveredDiagnostics = React.useMemo(() => {
    if (caretOpen || readOnly || manualRange || !hoveredIds?.length) {
      return [];
    }

    const closedIds =
      closed !== null ? new Set(caretDiagnostics.map((diag) => diag.id)) : null;
    const diagnosticById = new Map(
      allDiagnostics.map((diag) => [diag.id, diag])
    );

    return hoveredIds
      .filter((id) => !closedIds?.has(id))
      .map((id) => diagnosticById.get(id))
      .filter((diag): diag is Diagnostic => diag !== undefined);
  }, [
    allDiagnostics,
    caretDiagnostics,
    caretOpen,
    closed,
    hoveredIds,
    manualRange,
    readOnly,
  ]);

  const isHoverMode = !caretOpen && hoveredDiagnostics.length > 0;
  const diagnostics = caretOpen ? caretDiagnostics : hoveredDiagnostics;
  const primary = diagnostics[0];
  const primaryId = primary?.id;
  const liveHoverStateRef = React.useRef({
    hoveredIds,
    isHoverMode,
  });

  React.useLayoutEffect(() => {
    liveHoverStateRef.current = { hoveredIds, isHoverMode };
  }, [hoveredIds, isHoverMode]);
  const firstFixableIndex = diagnostics.findIndex((diagnostic) => {
    const diagnosticActions =
      resolvedActionsById[diagnostic.id] ?? diagnostic.actions;

    return diagnosticActions.length > 0;
  });

  const locked = useEditorSelector(
    (current) => {
      if (primaryId === undefined) return false;
      const range = guardrailsRange(current, primaryId);
      return Boolean(
        hasPlugin(current, LockPlugin) && range && isLocked(current, range)
      );
    },
    { equalityFn: Object.is }
  );

  React.useEffect(() => {
    const editable = editableElement ?? editableRef.current;

    if (!editable || readOnly) return undefined;

    const resolveSpanDiagnostics = (spanEl: HTMLElement): readonly string[] => {
      const spanRange = document.createRange();

      if (spanEl.firstChild?.nodeType === Node.TEXT_NODE) {
        spanRange.setStart(spanEl.firstChild, 0);
        spanRange.setEnd(
          spanEl.firstChild,
          spanEl.firstChild.textContent?.length ?? 0
        );
      } else {
        spanRange.selectNodeContents(spanEl);
      }

      const matched: Diagnostic[] = [];

      for (const diagnostic of guardrailsDiagnostics(editor)) {
        const range = guardrailsRange(editor, diagnostic.id);
        const diagnosticDom = range && resolveSpanDOMRange(editor, range);

        if (!diagnosticDom) continue;
        if (
          diagnosticDom.compareBoundaryPoints(
            globalThis.Range.START_TO_END,
            spanRange
          ) > 0 &&
          diagnosticDom.compareBoundaryPoints(
            globalThis.Range.END_TO_START,
            spanRange
          ) < 0
        ) {
          matched.push(diagnostic);
        }
      }

      matched.sort(
        (a, b) => SEVERITY_ORDER[b.severity] - SEVERITY_ORDER[a.severity]
      );

      return matched.map((diagnostic) => diagnostic.id);
    };

    const view = editable.ownerDocument.defaultView ?? window;
    let holdingHoverClick = false;
    let handoffFrame = 0;

    const cancelHandoff = () => {
      holdingHoverClick = false;
      if (handoffFrame !== 0) {
        view.cancelAnimationFrame(handoffFrame);
        handoffFrame = 0;
      }
    };

    const resetHover = () => {
      cancelHandoff();
      clearHoverTimer(hoverTimerRef, hoverTimerKindRef);
      hoveredSpanRef.current = null;
      setHoveredIds(null);
    };

    const queueClose = () => {
      restartHoverTimer(
        hoverTimerRef,
        hoverTimerKindRef,
        'close',
        HOVER_CLOSE_DELAY_MS,
        () => {
          hoveredSpanRef.current = null;
          setHoveredIds(null);
        }
      );
    };

    const onPointerDown = (event: PointerEvent) => {
      cancelHandoff();
      clearHoverTimer(hoverTimerRef, hoverTimerKindRef);

      const target = event.target instanceof HTMLElement ? event.target : null;
      const spanEl =
        target?.closest<HTMLElement>(
          `[data-diagnostic-owner="${GUARDRAILS_DIAGNOSTIC_OWNER}"][data-diagnostic-severity]`
        ) ?? null;
      const activeHoveredIds = liveHoverStateRef.current.hoveredIds;

      if (
        event.pointerType === 'touch' ||
        event.button !== 0 ||
        !spanEl ||
        !editable.contains(spanEl) ||
        activeHoveredIds === null
      ) {
        resetHover();
        return;
      }

      const matchesHovered = resolveSpanDiagnostics(spanEl).some((id) =>
        activeHoveredIds.includes(id)
      );

      if (!matchesHovered) {
        resetHover();
        return;
      }

      // Hold hover state through pointerdown -> focus -> selectionchange so
      // clicking a hovered diagnostic hands off to caret mode without unmounting.
      holdingHoverClick = true;
    };

    const onPointerEnd = () => {
      if (!holdingHoverClick) return;
      holdingHoverClick = false;
      handoffFrame = view.requestAnimationFrame(() => {
        handoffFrame = 0;
        resetHover();
      });
    };

    const onPointerMove = (event: PointerEvent) => {
      if (event.pointerType === 'touch') return;
      const target = event.target instanceof HTMLElement ? event.target : null;
      const spanEl =
        target?.closest<HTMLElement>(
          `[data-diagnostic-owner="${GUARDRAILS_DIAGNOSTIC_OWNER}"][data-diagnostic-severity]`
        ) ?? null;

      if (!spanEl || !editable.contains(spanEl)) {
        if (hoveredSpanRef.current !== null) {
          hoveredSpanRef.current = null;
          queueClose();
        }
        return;
      }

      if (spanEl === hoveredSpanRef.current) {
        if (hoverTimerKindRef.current === 'close') {
          clearHoverTimer(hoverTimerRef, hoverTimerKindRef);
        }
        return;
      }

      hoveredSpanRef.current = spanEl;
      restartHoverTimer(
        hoverTimerRef,
        hoverTimerKindRef,
        'open',
        HOVER_OPEN_DELAY_MS,
        () => {
          if (!spanEl.isConnected) return;
          const ids = resolveSpanDiagnostics(spanEl);

          setHoveredIds(ids.length > 0 ? ids : null);
        }
      );
    };

    const onPointerLeave = () => {
      hoveredSpanRef.current = null;
      queueClose();
    };

    const offCommit = editor.subscribe((commit) => {
      if (
        hasEdits(commit) ||
        (!holdingHoverClick && guardrailsAt(editor).length > 0)
      ) {
        resetHover();
        return;
      }
      const range = rangeOf(selectionOf(editor));
      if (range !== null && !isCollapsed(range)) {
        resetHover();
      }
    });

    editable.addEventListener('pointerdown', onPointerDown);
    editable.addEventListener('pointermove', onPointerMove);
    editable.addEventListener('pointerleave', onPointerLeave);
    view.addEventListener('pointerup', onPointerEnd, true);
    view.addEventListener('pointercancel', onPointerEnd, true);

    return () => {
      offCommit();
      editable.removeEventListener('pointerdown', onPointerDown);
      editable.removeEventListener('pointermove', onPointerMove);
      editable.removeEventListener('pointerleave', onPointerLeave);
      view.removeEventListener('pointerup', onPointerEnd, true);
      view.removeEventListener('pointercancel', onPointerEnd, true);
      resetHover();
    };
  }, [editableElement, editableRef, editor, readOnly]);

  React.useEffect(() => {
    if (!isHoverMode) return undefined;

    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return;
      dismissHover();
    };

    document.addEventListener('keydown', onKeyDown);

    return () => document.removeEventListener('keydown', onKeyDown);
  }, [dismissHover, isHoverMode]);

  React.useEffect(() => {
    if (!closed) return undefined;

    const reconcileEdited = (current: readonly Diagnostic[]) => {
      if (current.length === 0) {
        setClosed(null);
        return;
      }
      if (current.some((diag) => diag.id === closed.id)) return;
      if (guardrailsRange(editor, closed.id) === null) {
        const sameCode = current.find((diag) => diag.code === closed.code);

        setClosed(sameCode ? { code: sameCode.code, id: sameCode.id } : null);
        return;
      }
      setClosed(null);
    };
    const onStore = () => reconcileEdited(guardrailsAt(editor));
    const onCommit = (commit: Receipt) => {
      const current = guardrailsAt(editor);

      if (current.length === 0) {
        setClosed(null);
        return;
      }
      if (hasEdits(commit)) {
        reconcileEdited(current);
        return;
      }
      if (current[0].id !== closed.id) {
        setClosed(null);
      }
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'F8') setClosed(null);
    };
    const onFocusOut = () => {
      dismissHover();
      setClosed(null);
    };
    const editable = editableElement ?? editableRef.current;
    const offStore = getPluginStore(editor, BaseGuardrailsPlugin).subscribe(
      onStore
    );
    const offCommit = editor.subscribe(onCommit);

    editable?.addEventListener('keydown', onKeyDown);
    editable?.addEventListener('focusout', onFocusOut);

    return () => {
      offStore();
      offCommit();
      editable?.removeEventListener('keydown', onKeyDown);
      editable?.removeEventListener('focusout', onFocusOut);
    };
  }, [closed, dismissHover, editableElement, editableRef, editor]);

  const isOpen = primary !== undefined && (caretOpen || isHoverMode);

  useYieldFloatingToolbar(caretOpen, {
    dismissOnClose: matchesDiagnostic,
    mode: 'desktop',
  });

  React.useEffect(() => {
    if (!isOpen || !hasPlugin(editor, BaseGuardrailsPlugin)) return undefined;

    const lazy = diagnostics.filter((diag) => diag.hasLazyActions);
    if (lazy.length === 0) return undefined;

    const ac = new AbortController();
    const store = guardrailsStore(editor);
    if (!store) return undefined;

    void Promise.all(
      lazy.map(
        async (diag) =>
          [
            diag.id,
            await store
              .resolveActions(diag, { editor, signal: ac.signal })
              .catch(() => diag.actions),
          ] as const
      )
    ).then((entries) => {
      if (!ac.signal.aborted) {
        setResolvedActionsById(Object.fromEntries(entries));
      }
    });

    return () => ac.abort();
  }, [diagnostics, editor, isOpen]);

  React.useEffect(() => {
    if (!isOpen) return undefined;

    return editor.subscribe((commit) => {
      if (hasEdits(commit)) setLayoutTick((tick) => tick + 1);
    });
  }, [editor, isOpen]);

  const measure = React.useMemo(
    () =>
      !isOpen || primaryId === undefined
        ? null
        : () => {
            void layoutTick;
            void version;
            const range = guardrailsRange(editor, primaryId);
            const domRange = range && resolveSpanDOMRange(editor, range);

            if (domRange) {
              const rects = Array.from(domRange.getClientRects()).filter(
                (rect) => rect.width > 0 && rect.height > 0
              );
              if (rects.length > 0) return rects;

              const bounding = domRange.getBoundingClientRect();
              if (bounding.width > 0 && bounding.height > 0) return [bounding];
            }

            if (liveHoverStateRef.current.isHoverMode) return [];

            const selRange = rangeOf(selectionOf(editor));
            const caretRange =
              selRange && resolveSpanDOMRange(editor, selRange);

            return caretRange ? [caretRange.getBoundingClientRect()] : [];
          },
    [editor, isOpen, layoutTick, primaryId, version]
  );
  const { anchor, hidden } = useVisibleAnchor({ editableRef, measure });

  if (!isOpen || !primary) return null;

  return (
    <FloatingPopover
      isInside={(target) => Boolean(editableRef.current?.contains(target))}
      onOpenChange={() => undefined}
      open
    >
      <FloatingPopoverAnchor element={anchor} />
      <FloatingPopoverContent
        align="start"
        anchorHidden={hidden}
        boundary={editableElement}
        className="flex w-auto max-w-80 flex-col gap-2 divide-y p-3"
        data-mode={isHoverMode ? 'hover' : 'caret'}
        data-severity={primary.severity}
        data-slot="guardrails-popover"
        onEscapeKeyDown={() => {
          dismissHover();
          if (!isHoverMode) {
            setClosed({ code: primary.code, id: primary.id });
          }
        }}
        onFinalFocus={(event) => event.preventDefault()}
        onInitialFocus={(event) => event.preventDefault()}
        onMouseDown={(event) => event.preventDefault()}
        onPointerEnter={isHoverMode ? cancelHoverClose : undefined}
        onPointerLeave={isHoverMode ? scheduleHoverClose : undefined}
        side="bottom"
      >
        {diagnostics.map((diagnostic, index) => {
          const actions =
            resolvedActionsById[diagnostic.id] ?? diagnostic.actions;
          const primaryAction = actions[0];
          const beforeText = (diagnostic.matchedText ?? '').trim();
          const afterText =
            primaryAction?.edit.kind === 'replace-text'
              ? primaryAction.edit.text.trim()
              : null;
          const showDiff =
            afterText !== null &&
            beforeText.length > 0 &&
            beforeText !== afterText;
          const nonDismissable =
            (diagnostic.code !== undefined &&
              activeRulepack.nonDismissableRuleIds.has(diagnostic.code)) ||
            diagnostic.data?.dismissable === false;

          return (
            <div
              className={
                index > 0 ? 'flex flex-col gap-2 pt-2' : 'flex flex-col gap-2'
              }
              data-diagnostic-severity={diagnostic.severity}
              key={diagnostic.id}
            >
              <div className="flex items-start gap-2">
                <span
                  aria-hidden="true"
                  className={`mt-1.5 size-2 shrink-0 rounded-full ${SEVERITY_DOT[diagnostic.severity]}`}
                />
                <p className="text-sm">{diagnostic.message}</p>
              </div>
              {showDiff && (
                <div
                  className="flex flex-wrap items-center gap-1.5 rounded bg-muted/60 px-2 py-1 text-xs"
                  data-slot="guardrails-diff-preview"
                >
                  <span className="text-muted-foreground line-through">
                    {beforeText}
                  </span>
                  {afterText.length > 0 && (
                    <>
                      <span
                        aria-hidden="true"
                        className="text-muted-foreground"
                      >
                        →
                      </span>
                      <span className="font-medium text-foreground">
                        {afterText}
                      </span>
                    </>
                  )}
                </div>
              )}
              <div className="flex flex-wrap gap-1">
                {!locked &&
                  actions.map((action, actionIndex) => (
                    <Button
                      key={action.id}
                      onClick={() => {
                        guardrailsApplyAction(editor, diagnostic.id, action);
                        if (isHoverMode) closeHover();
                      }}
                      size="sm"
                      title={
                        !isHoverMode &&
                        index === firstFixableIndex &&
                        actionIndex === 0
                          ? 'Apply fix (Alt+Enter)'
                          : undefined
                      }
                      variant={actionIndex === 0 ? 'default' : 'secondary'}
                    >
                      {action.title}
                    </Button>
                  ))}
                {!locked && actions.length > 0 && (
                  <Button
                    onClick={() => {
                      if (
                        guardrailsApplyAction(editor, diagnostic.id, actions[0])
                          .status === 'applied'
                      ) {
                        if (isHoverMode) closeHover();
                        guardrailsMove(editor, 1);
                        focusEditor(editor);
                      }
                    }}
                    size="sm"
                    variant="ghost"
                  >
                    Fix and next
                  </Button>
                )}
                {nonDismissable ? (
                  <span
                    className="inline-flex items-center rounded bg-destructive/10 px-2 py-1 text-xs font-medium text-destructive"
                    data-slot="guardrails-required-badge"
                  >
                    Required
                  </span>
                ) : (
                  <Button
                    onClick={() => {
                      guardrailsDismiss(editor, diagnostic.id);
                      if (isHoverMode) closeHover();
                    }}
                    size="sm"
                    variant="ghost"
                  >
                    Dismiss
                  </Button>
                )}
              </div>
            </div>
          );
        })}
      </FloatingPopoverContent>
    </FloatingPopover>
  );
}

const pendingPrimaryFixSeq = new WeakMap<object, number>();

const nextPrimaryFixSeq = (editor: Editor): number => {
  const key = guardrailsKey(editor);
  const next = (pendingPrimaryFixSeq.get(key) ?? 0) + 1;
  pendingPrimaryFixSeq.set(key, next);

  return next;
};

const applyLazyPrimaryGuardrailFix = async (
  editor: Editor,
  candidates: readonly Diagnostic[],
  seq: number
): Promise<boolean> => {
  const key = guardrailsKey(editor);
  const store = guardrailsStore(editor);
  if (!store) return false;

  for (const candidate of candidates) {
    if (pendingPrimaryFixSeq.get(key) !== seq) return false;
    if (!guardrailsAt(editor).some((diag) => diag.id === candidate.id)) {
      continue;
    }

    if (candidate.actions.length > 0) {
      return (
        guardrailsApplyAction(editor, candidate.id, candidate.actions[0])
          .status === 'applied'
      );
    }

    if (!candidate.hasLazyActions) continue;

    let resolved: readonly DiagnosticAction[];
    try {
      resolved = await store.resolveActions(candidate, { editor });
    } catch {
      continue;
    }

    if (pendingPrimaryFixSeq.get(key) !== seq) return false;
    if (!guardrailsAt(editor).some((diag) => diag.id === candidate.id)) {
      return false;
    }

    if (resolved[0]) {
      return (
        guardrailsApplyAction(editor, candidate.id, resolved[0]).status ===
        'applied'
      );
    }
  }

  return false;
};

/** Apply the primary eager or lazy guardrail action at the caret. */
export async function applyPrimaryGuardrailFix(
  editor: Editor
): Promise<boolean> {
  if (!hasPlugin(editor, BaseGuardrailsPlugin)) return false;

  const candidates = guardrailsAt(editor).filter(
    (diag) => diag.actions.length > 0 || diag.hasLazyActions
  );

  if (candidates.length === 0) return false;

  const seq = nextPrimaryFixSeq(editor);
  const first = candidates[0];

  if (first.actions.length > 0) {
    return (
      guardrailsApplyAction(editor, first.id, first.actions[0]).status ===
      'applied'
    );
  }

  return applyLazyPrimaryGuardrailFix(editor, candidates, seq);
}

/**
 * React plugin wiring `platejs/diagnostics` (`DiagnosticStore`, dirty-block
 * incremental analysis, `#22` resilient quote anchors, lazy quick-fixes, and
 * `#5` decoration bridging) with `GuardrailsPopover`, `Alt+Enter`, and F8
 * navigation.
 */
export const GuardrailsPlugin = BaseGuardrailsPlugin;

/**
 * Create a copied Plate plugin kit configured with a guardrail rulepack and an
 * optional shared `DiagnosticStore`.
 */
export function createGuardrailsKit(
  pack: CompiledGuardrailRulepack | GuardrailRulepack,
  options?: Readonly<{ store?: DiagnosticStore }>
) {
  const sharedStore = options?.store;
  return [
    GuardrailsPlugin.configure({
      rulepack: ensureCompiled(pack),
      ...(sharedStore
        ? { getStore: () => sharedStore, store: sharedStore }
        : {}),
    }),
  ] as const;
}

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
  draftNodes: readonly NodeJSON[];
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

/**
 * Match panel rows to exact live `DiagnosticStore` block-text diagnostics in
 * main-root blocks by block identity and UTF-16 span so repeated or dismissed
 * violations never target the wrong occurrence and metadata rows never attach
 * body fixes.
 */
export function resolveGuardrailDiagnosticMatches(
  editor: Editor,
  violations: readonly GuardrailDocumentViolation[],
  diagnostics: readonly Diagnostic[]
): ReadonlyArray<Diagnostic | undefined> {
  const topBlocks = blocksOf(editor);
  const topIndexByKey = new Map(topBlocks.map((blk, idx) => [blk.key, idx]));
  const entries = diagnostics.flatMap((diagnostic) => {
    if (diagnostic.target.kind !== 'block-text') return [];
    const topIdx = topIndexByKey.get(diagnostic.target.blockKey);

    return [
      {
        blockId: diagnostic.target.blockId,
        blockIndex: topIdx,
        blockPath: topIdx !== undefined ? String(topIdx) : undefined,
        diagnostic,
        end: diagnostic.target.end,
        start: diagnostic.target.start,
      },
    ];
  });

  const usedIds = new Set<string>();

  return violations.map((item) => {
    if (item.location !== 'block' || item.root !== 'main') return undefined;

    const candidates = entries.filter(
      (entry) =>
        !usedIds.has(entry.diagnostic.id) &&
        entry.diagnostic.code === item.ruleId &&
        entry.start === item.start &&
        entry.end === item.end &&
        (entry.diagnostic.matchedText === undefined ||
          entry.diagnostic.matchedText === item.matchedText)
    );

    if (candidates.length === 0) return undefined;

    const { blockId, blockIndex, blockPath } = item;
    const picked =
      (blockId
        ? candidates.find((entry) => entry.blockId === blockId)
        : undefined) ??
      (blockPath
        ? candidates.find((entry) => entry.blockPath === blockPath)
        : undefined) ??
      (blockIndex !== undefined
        ? candidates.find((entry) => entry.blockIndex === blockIndex)
        : undefined) ??
      (blockId === undefined &&
      blockPath === undefined &&
      blockIndex === undefined
        ? candidates[0]
        : undefined);

    if (!picked) return undefined;
    usedIds.add(picked.diagnostic.id);

    return picked.diagnostic;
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
  if (rule.category === 'style') return 'Writing style';
  return 'Word choice';
};

const latestReportByEditor = new WeakMap<
  object,
  Readonly<{
    compiled: CompiledGuardrailRulepack;
    docValue: DocumentJSON;
    report: EditorGuardrailReport;
  }>
>();

/** Evaluates each document revision once when the panel and status bar both mount. */
const readSharedReport = (
  editor: Editor,
  compiled: CompiledGuardrailRulepack,
  docValue: DocumentJSON
): EditorGuardrailReport => {
  const key = guardrailsKey(editor);
  const latest = latestReportByEditor.get(key);
  if (latest?.compiled === compiled && latest.docValue === docValue) {
    return latest.report;
  }

  const report = evaluateDocumentValueGuardrails(docValue, compiled, editor);
  latestReportByEditor.set(key, { compiled, docValue, report });

  return report;
};

function resolveGuardrailsFocusPoint(
  editor: Editor,
  preferredRange?: Span | null
): Point | null {
  if (preferredRange) {
    const { from, root } = ends(preferredRange);
    const size = editor.doc.size(root);
    if (size > 0) {
      const clamped = Math.max(0, Math.min(from, size));
      return point(clamped, root);
    }
  }
  return editor.doc.size() > 0
    ? (editor.doc.point([0, 0], 0) ?? point(1))
    : null;
}

const isCoarsePointer = () =>
  typeof window !== 'undefined' &&
  typeof window.matchMedia === 'function' &&
  window.matchMedia('(pointer: coarse)').matches;

function focusGuardrailsEditor(editor: Editor, preferredRange?: Span | null) {
  if (!selectionOf(editor)) {
    const focusPoint = resolveGuardrailsFocusPoint(editor, preferredRange);

    if (focusPoint) {
      editor.update(
        (tx) => {
          select(tx, focusPoint);
        },
        { save: false }
      );
    }
  }
  if (!isCoarsePointer() || isEditorFocused(editor)) {
    focusEditor(editor);
  }
}

function useGuardrailsReview(
  pack: CompiledGuardrailRulepack | GuardrailRulepack
) {
  const editor = useEditor();
  const diagnostics = useGuardrailDiagnostics();
  const compiled = React.useMemo(() => ensureCompiled(pack), [pack]);
  const docValue = useEditorSelector((current) => valueOf(current));

  const report = React.useMemo(
    () => readSharedReport(editor, compiled, docValue),
    [compiled, docValue, editor]
  );

  const isBlocked =
    report.blockingExportViolations.length > 0 || report.projectionRefused;
  const issueCount = report.violations.length;
  const visibleViolations = React.useMemo(
    () => report.violations.slice(0, 25),
    [report.violations]
  );
  const matchedDiagnosticByRow = useEditorSelector(
    (current) =>
      resolveGuardrailDiagnosticMatches(
        current,
        visibleViolations,
        diagnostics
      ),
    {
      equalityFn: (a, b) =>
        a.length === b.length && a.every((item, idx) => item === b[idx]),
    }
  );
  const fixableMatchedDiagnostics = React.useMemo(
    () =>
      matchedDiagnosticByRow.filter(
        (diag): diag is Diagnostic =>
          diag !== undefined && diag.actions.length > 0
      ),
    [matchedDiagnosticByRow]
  );

  return {
    canFixAll: fixableMatchedDiagnostics.length > 1,
    compiled,
    fixAll: () => {
      const firstRange = fixableMatchedDiagnostics[0]
        ? guardrailsRange(editor, fixableMatchedDiagnostics[0].id)
        : null;

      guardrailsApplyActions(
        editor,
        fixableMatchedDiagnostics.map((diag) => ({
          action: 0,
          diagnosticId: diag.id,
        }))
      );
      focusGuardrailsEditor(editor, firstRange);
    },
    isBlocked,
    issueCount,
    matchedDiagnosticByRow,
    report,
    statusLabel:
      issueCount > 0
        ? `${issueCount} ${issueCount === 1 ? 'issue' : 'issues'} to review`
        : report.projectionRefused
          ? 'Not fully checked'
          : 'No issues',
    visibleViolations,
  };
}

function GuardrailsStatusDot({
  isBlocked,
  issueCount,
}: Readonly<{ isBlocked: boolean; issueCount: number }>) {
  return (
    <span
      aria-hidden="true"
      className={cn(
        'size-2 shrink-0 rounded-full',
        isBlocked
          ? 'bg-destructive'
          : issueCount > 0
            ? 'bg-amber-500'
            : 'bg-emerald-600'
      )}
    />
  );
}

/**
 * One-line compliance status for narrow layouts where `GuardrailsPanel` sits
 * below the editor.
 */
export function GuardrailsStatusBar({
  className,
  onReview,
  pack,
}: Readonly<{
  className?: string;
  /** Reveals the full panel when the remaining issues need a closer look. */
  onReview: () => void;
  pack: CompiledGuardrailRulepack | GuardrailRulepack;
}>) {
  const { canFixAll, fixAll, isBlocked, issueCount, statusLabel } =
    useGuardrailsReview(pack);

  return (
    <div
      className={cn(
        'flex h-10 items-center justify-between gap-2 rounded-md border pr-1.5 pl-3',
        className
      )}
      data-slot="guardrails-status-bar"
      data-state={isBlocked ? 'blocked' : 'clear'}
    >
      <div className="flex min-w-0 items-center gap-2">
        <GuardrailsStatusDot isBlocked={isBlocked} issueCount={issueCount} />
        <span className="truncate text-sm font-medium" role="status">
          {statusLabel}
        </span>
      </div>
      {canFixAll ? (
        <Button
          className="h-7 px-2.5 text-xs transition-none"
          key="fix-all"
          onClick={fixAll}
          onMouseDown={(event) => event.preventDefault()}
          size="sm"
        >
          Fix all
        </Button>
      ) : isBlocked || issueCount > 0 ? (
        <Button
          className="h-7 px-2.5 text-xs transition-none"
          key="review"
          onClick={onReview}
          size="sm"
          variant="outline"
        >
          Review
        </Button>
      ) : null}
    </div>
  );
}

/**
 * Live compliance panel reading `evaluateEditorGuardrails` (raw + accepted +
 * proposed views) alongside live `DiagnosticStore` quick-fix actions.
 */
export function GuardrailsPanel({
  className,
  pack,
  ref,
}: Readonly<{
  className?: string;
  pack: CompiledGuardrailRulepack | GuardrailRulepack;
  ref?: React.Ref<HTMLElement>;
}>) {
  const editor = useEditor();
  const {
    canFixAll,
    compiled,
    fixAll,
    isBlocked,
    issueCount,
    matchedDiagnosticByRow,
    report,
    statusLabel,
    visibleViolations,
  } = useGuardrailsReview(pack);
  const rulesById = React.useMemo(
    () => new Map(compiled.rules.map((rule) => [rule.id, rule])),
    [compiled]
  );
  const listRef = React.useRef<HTMLUListElement>(null);
  const [scrollCue, setScrollCue] = React.useState<{
    canScrollDown: boolean;
    hasOverflow: boolean;
    hiddenBelowCount: number;
  }>({ canScrollDown: false, hasOverflow: false, hiddenBelowCount: 0 });

  React.useEffect(() => {
    const list = listRef.current;
    if (!list) return undefined;

    const measure = () => {
      const hasOverflow = list.scrollHeight > list.clientHeight + 2;
      const canScrollDown =
        hasOverflow &&
        list.scrollTop + list.clientHeight < list.scrollHeight - 2;
      let hiddenBelowCount = 0;

      if (canScrollDown) {
        const listBottom = list.getBoundingClientRect().bottom;
        for (const child of list.children) {
          if (child.getBoundingClientRect().bottom > listBottom + 2) {
            hiddenBelowCount += 1;
          }
        }
      }

      setScrollCue((prev) =>
        prev.hasOverflow === hasOverflow &&
        prev.canScrollDown === canScrollDown &&
        prev.hiddenBelowCount === hiddenBelowCount
          ? prev
          : { canScrollDown, hasOverflow, hiddenBelowCount }
      );
    };

    const raf = window.requestAnimationFrame(measure);
    const stopResize = observeResize(list, measure);
    list.addEventListener('scroll', measure, { passive: true });

    return () => {
      window.cancelAnimationFrame(raf);
      stopResize();
      list.removeEventListener('scroll', measure);
    };
  }, [visibleViolations]);

  const showScrollCue = issueCount > 0 && scrollCue.hasOverflow;

  return (
    <aside
      aria-label="Compliance guardrails"
      className={cn(
        'flex min-h-0 flex-col gap-2.5 overflow-hidden rounded-md border p-3',
        className
      )}
      data-slot="guardrails-panel"
      data-state={isBlocked ? 'blocked' : 'clear'}
      ref={ref}
    >
      <div className="flex min-h-7 shrink-0 items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <GuardrailsStatusDot isBlocked={isBlocked} issueCount={issueCount} />
          <h3 className="text-sm font-semibold">{statusLabel}</h3>
        </div>
        {canFixAll && (
          <Button
            className="h-7 px-2.5 text-xs transition-none"
            onClick={fixAll}
            onMouseDown={(event) => event.preventDefault()}
            size="sm"
          >
            Fix all
          </Button>
        )}
      </div>

      {report.projectionRefused && (
        <p className="text-xs text-destructive">
          Tracked changes could not be checked; review before publishing.
        </p>
      )}

      {issueCount === 0 ? (
        !report.projectionRefused && (
          <p className="text-xs text-muted-foreground">
            No compliance issues in this document.
          </p>
        )
      ) : (
        <ul
          className="flex min-h-0 flex-1 flex-col gap-2 overflow-y-auto"
          ref={listRef}
        >
          {visibleViolations.map((item, idx) => {
            const matchingDiag = matchedDiagnosticByRow[idx];
            const blocking = item.enforcement !== 'advisory';
            const primaryAction = matchingDiag?.actions[0];

            return (
              <li
                className="flex flex-col gap-1 rounded-md border p-2"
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
                    {blocking ? 'Blocker' : 'Suggestion'}
                  </span>
                </div>
                {matchingDiag ? (
                  <button
                    className="truncate text-left text-xs text-muted-foreground underline-offset-2 hover:text-foreground hover:underline"
                    onClick={() => {
                      const range = guardrailsRange(editor, matchingDiag.id);

                      guardrailsSelect(editor, matchingDiag.id);
                      if (range) {
                        void scrollEditorIntoView(editor, range.anchor);
                      }
                      focusEditor(editor);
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
                {matchingDiag && (
                  <Button
                    className="max-w-full self-start text-xs"
                    onClick={() => {
                      const range = guardrailsRange(editor, matchingDiag.id);

                      if (primaryAction) {
                        const outcome = guardrailsApplyAction(
                          editor,
                          matchingDiag.id,
                          primaryAction
                        );
                        if (outcome.status === 'applied') {
                          focusGuardrailsEditor(editor, range);
                        }
                        return;
                      }

                      guardrailsSelect(editor, matchingDiag.id);
                      if (range) {
                        void scrollEditorIntoView(editor, range.anchor);
                      }
                      focusEditor(editor);
                    }}
                    onMouseDown={(event) => event.preventDefault()}
                    size="xs"
                    variant="outline"
                  >
                    <span className="truncate">
                      {primaryAction ? primaryAction.title : 'Show'}
                    </span>
                  </Button>
                )}
              </li>
            );
          })}
        </ul>
      )}
      {showScrollCue && (
        <button
          className="flex h-6 shrink-0 cursor-pointer items-center justify-center gap-1 border-t pt-1 text-xs font-medium text-muted-foreground hover:text-foreground"
          data-slot="guardrails-scroll-cue"
          onClick={() => {
            const list = listRef.current;
            if (!list) return;
            if (scrollCue.canScrollDown) {
              list.scrollBy({
                behavior: 'smooth',
                top: Math.max(list.clientHeight - 16, 86),
              });
            } else {
              list.scrollTo({ behavior: 'smooth', top: 0 });
            }
          }}
          onMouseDown={(event) => event.preventDefault()}
          type="button"
        >
          {scrollCue.canScrollDown ? (
            <>
              <ChevronDownIcon className="size-3.5" />
              <span>
                {scrollCue.hiddenBelowCount > 0
                  ? `${scrollCue.hiddenBelowCount} more ${scrollCue.hiddenBelowCount === 1 ? 'issue' : 'issues'}`
                  : 'Scroll for more'}
              </span>
            </>
          ) : (
            <>
              <ChevronUpIcon className="size-3.5" />
              <span>Back to top</span>
            </>
          )}
        </button>
      )}
      {report.violations.length > visibleViolations.length && (
        <p className="text-xs text-muted-foreground">
          +{report.violations.length - visibleViolations.length} more
        </p>
      )}
    </aside>
  );
}
