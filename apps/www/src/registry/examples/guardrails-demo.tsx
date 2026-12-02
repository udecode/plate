'use client';

import type { Value } from 'platejs';
import { BaseLintPlugin } from 'platejs/lint';
import { EditorRoot, useCreateEditor } from 'platejs/react';
import * as React from 'react';

import { Button } from '@/components/ui/button';
import {
  Editor,
  EditorContainer,
  EditorFrame,
} from '@/registry/components/editor/editor';
import {
  createGuardrailLintRules,
  createGuardrailsKit,
  type EditorGuardrailReport,
  FINTECH_GUARDRAIL_PACK,
  GUARDRAIL_PRESETS,
  GuardrailsDraftBanner,
  GuardrailsPanel,
} from '@/registry/components/editor/guardrails';
import {
  compileGuardrailRulepack,
  type GuardrailRulepack,
} from '@/registry/components/editor/guardrails-engine';
import { EditorKit } from '@/registry/components/editor/plugins';

const INITIAL_VALUE: Value = [
  {
    children: [{ text: 'Q4 Client Portfolio Memo' }],
    level: 2,
    type: 'heading',
  },
  {
    children: [
      {
        text: 'Our new treasury strategy delivers guaranteed returns with zero friction. Contact us by e-mail or check the web site for details.',
      },
    ],
    type: 'paragraph',
  },
  {
    children: [
      {
        text: 'Evasion test (zero-width + Cyrillic lookalike): Our strategy is ',
      },
      { bold: true, text: 'ri\u200Bsk-fr\u0435e' },
      { text: ' for qualified accounts.' },
    ],
    type: 'paragraph',
  },
  {
    children: [
      {
        text: 'Settlement note: test card 4111-1111-1111-1111 should be redacted before export.',
      },
    ],
    type: 'paragraph',
  },
];

const AI_DRAFT_WITH_VIOLATIONS: Value = [
  {
    children: [
      {
        text: 'AI Draft: Enroll today for guaranteed profit and send account verification for 123-45-6789 via e-mail.',
      },
    ],
    type: 'paragraph',
  },
];

const FINRA_DISCLOSURE_PARAGRAPH = {
  children: [
    {
      text: 'Disclosure: Past performance is not indicative of future results.',
    },
  ],
  type: 'paragraph',
} as const;

export default function GuardrailsDemo() {
  const [presetIndex, setPresetIndex] = React.useState(0);
  const [customBanned, setCustomBanned] = React.useState('');
  const [extraTerms, setExtraTerms] = React.useState<readonly string[]>([]);
  const [gateNotice, setGateNotice] = React.useState<string | null>(null);
  const [showAiDraft, setShowAiDraft] = React.useState(true);

  const activePack: GuardrailRulepack = React.useMemo(() => {
    const base = GUARDRAIL_PRESETS[presetIndex] ?? FINTECH_GUARDRAIL_PACK;
    if (extraTerms.length === 0) return base;
    return {
      ...base,
      rules: [
        ...base.rules,
        {
          category: 'claim',
          dismissable: false,
          enforcement: 'block-commit',
          id: 'custom/banned-terms',
          kind: 'banned-claim',
          message: 'Custom workspace banned phrase.',
          phrases: extraTerms,
          replacement: '',
          scope: 'prose',
          severity: 'error',
        },
      ],
    };
  }, [extraTerms, presetIndex]);

  const compiledPack = React.useMemo(
    () => compileGuardrailRulepack(activePack),
    [activePack]
  );

  const initialKit = React.useMemo(
    () => createGuardrailsKit(FINTECH_GUARDRAIL_PACK),
    []
  );

  const editor = useCreateEditor({
    initialValue: INITIAL_VALUE,
    plugins: [...EditorKit, ...initialKit],
  });

  React.useEffect(() => {
    const syncPlugin = editor.plugin(initialKit[1]);
    if (syncPlugin.installed) {
      syncPlugin.api.setRulepack(compiledPack);
    } else {
      editor
        .plugin(BaseLintPlugin)
        .api.run(createGuardrailLintRules(compiledPack));
    }
  }, [compiledPack, editor, initialKit]);

  const handleSimulateGate = React.useCallback(
    (report: EditorGuardrailReport) => {
      if (report.projectionRefused) {
        setGateNotice(
          'Blocked: authored document projection refused; compliance gate failed closed.'
        );
      } else if (report.blockingExportViolations.length > 0) {
        const ruleIds = [
          ...new Set(report.blockingExportViolations.map((v) => v.ruleId)),
        ].join(', ');
        setGateNotice(
          `Blocked (${report.blockingExportViolations.length} violations): ${ruleIds}`
        );
      } else {
        setGateNotice(
          `Allowed: 0 blocking violations (${compiledPack.id}@${compiledPack.version}).`
        );
      }
    },
    [compiledPack]
  );

  const handleInsertDisclosure = React.useCallback(() => {
    editor.update((tx) => {
      tx.nodes.insert(FINRA_DISCLOSURE_PARAGRAPH, {
        at: [tx.children().length],
      });
    });
  }, [editor]);

  const handleInsertAiDraft = React.useCallback(() => {
    editor.update((tx) => {
      for (const node of AI_DRAFT_WITH_VIOLATIONS) {
        tx.nodes.insert(node, { at: [tx.children().length] });
      }
    });
    setShowAiDraft(false);
  }, [editor]);

  const handleAddCustomTerm = React.useCallback(
    (event: React.FormEvent) => {
      event.preventDefault();
      const trimmed = customBanned.trim();
      if (!trimmed) return;
      setExtraTerms((prev) =>
        prev.includes(trimmed) ? prev : [...prev, trimmed]
      );
      setCustomBanned('');
    },
    [customBanned]
  );

  return (
    <EditorRoot editor={editor}>
      <div className="flex flex-col gap-4 p-4" data-slot="guardrails-demo">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex flex-wrap gap-1.5">
            {GUARDRAIL_PRESETS.map((preset, index) => (
              <Button
                key={preset.id}
                onClick={() => {
                  setPresetIndex(index);
                  setGateNotice(null);
                }}
                size="sm"
                variant={presetIndex === index ? 'default' : 'outline'}
              >
                {preset.name ?? preset.id}
              </Button>
            ))}
            <Button
              onClick={handleInsertDisclosure}
              size="sm"
              variant="secondary"
            >
              Add FINRA disclosure
            </Button>
          </div>
          <form
            className="flex items-center gap-1.5"
            onSubmit={handleAddCustomTerm}
          >
            <input
              aria-label="Add custom banned phrase"
              className="h-8 rounded-md border bg-background px-2.5 text-xs"
              onChange={(event) => setCustomBanned(event.target.value)}
              placeholder="Add banned phrase..."
              value={customBanned}
            />
            <Button size="sm" type="submit" variant="outline">
              Add rule
            </Button>
          </form>
        </div>

        {showAiDraft && (
          <GuardrailsDraftBanner
            draftNodes={AI_DRAFT_WITH_VIOLATIONS}
            onApply={handleInsertAiDraft}
            onInsertUnchecked={handleInsertAiDraft}
            pack={compiledPack}
          />
        )}

        {gateNotice && (
          <div
            className="rounded-md border bg-muted/40 px-3 py-2 font-mono text-xs"
            data-slot="guardrails-gate-notice"
          >
            {gateNotice}
          </div>
        )}

        <div className="grid gap-4 lg:grid-cols-[minmax(0,1fr)_340px]">
          <EditorFrame className="min-h-[380px] rounded-md border">
            <EditorContainer>
              <Editor
                placeholder="Type prose, claims, or test secrets..."
                variant="demo"
              />
            </EditorContainer>
          </EditorFrame>
          <GuardrailsPanel
            onSimulateExport={handleSimulateGate}
            pack={compiledPack}
          />
        </div>
      </div>
    </EditorRoot>
  );
}
