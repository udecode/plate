'use client';

import { PlusIcon } from 'lucide-react';
import type { Value } from 'platejs';
import {
  compileGuardrailRulepack,
  type GuardrailRulepack,
} from 'platejs/guardrails';
import { EditorRoot, useCreateEditor } from 'platejs/react';
import * as React from 'react';

import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import {
  NativeSelect,
  NativeSelectOption,
} from '@/components/ui/native-select';
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from '@/components/ui/popover';
import {
  Editor,
  EditorContainer,
  EditorFrame,
} from '@/registry/components/editor/editor';
import {
  createGuardrailsKit,
  FINTECH_GUARDRAIL_PACK,
  GUARDRAIL_PRESETS,
  GuardrailsPanel,
  GuardrailsPlugin,
} from '@/registry/components/editor/guardrails';
import {
  SentenceLensAssist,
  SentenceLensPlugin,
} from '@/registry/components/editor/lint';
import { PlateAiIcon } from '@/registry/components/editor/plate-ai-icon';
import { EditorKit } from '@/registry/components/editor/plugins';

const GUARDRAILS_INITIAL_VALUE: Value = [
  {
    children: [{ text: 'Q4 Client Portfolio Memo' }],
    level: 2,
    type: 'heading',
  },
  {
    children: [
      {
        text: 'Equities rebounded in the fourth quarter, and the balanced portfolio closed the year up 7.8% after fees. We trimmed long-duration bonds in October and added short-term Treasuries as yields settled.',
      },
    ],
    type: 'paragraph',
  },
  {
    children: [{ text: 'Outlook' }],
    level: 3,
    type: 'heading',
  },
  {
    children: [
      {
        text: 'We expect volatility to stay elevated into the first quarter. The plan keeps a 60/40 allocation, rebalances quarterly, and holds six months of cash for scheduled distributions.',
      },
    ],
    type: 'paragraph',
  },
];

const AI_DRAFT: Value = [
  {
    children: [
      {
        text: 'Next year, the income sleeve offers guaranteed returns with low fees. Reply by e-mail to opt in.',
      },
    ],
    type: 'paragraph',
  },
];

export function ComplianceGuardrailsPanel({
  switcher,
}: {
  switcher?: React.ReactNode;
}) {
  const [presetIndex, setPresetIndex] = React.useState(0);
  const [customTerm, setCustomTerm] = React.useState('');
  const [extraTerms, setExtraTerms] = React.useState<readonly string[]>([]);
  const [ruleOpen, setRuleOpen] = React.useState(false);

  const compiledPack = React.useMemo(() => {
    const base: GuardrailRulepack =
      GUARDRAIL_PRESETS[presetIndex] ?? FINTECH_GUARDRAIL_PACK;

    return compileGuardrailRulepack(
      extraTerms.length === 0
        ? base
        : {
            ...base,
            rules: [
              ...base.rules,
              {
                category: 'claim',
                dismissable: false,
                enforcement: 'block-commit',
                id: 'custom/banned-terms',
                kind: 'banned-claim',
                message: 'Your team does not allow this phrase.',
                phrases: extraTerms,
                replacement: '',
                scope: 'prose',
                severity: 'error',
              },
            ],
          }
    );
  }, [extraTerms, presetIndex]);

  const guardrailsKit = React.useMemo(
    () => createGuardrailsKit(FINTECH_GUARDRAIL_PACK),
    []
  );

  const sentenceLensPlugin = React.useMemo(
    () =>
      SentenceLensPlugin.configure({
        initialState: { rolePreset: 'enterprise' },
      }),
    []
  );

  const editor = useCreateEditor({
    initialValue: GUARDRAILS_INITIAL_VALUE,
    plugins: [...EditorKit, ...guardrailsKit, sentenceLensPlugin],
  });

  React.useEffect(() => {
    editor.plugin(GuardrailsPlugin).api.setRulepack(compiledPack);
  }, [compiledPack, editor]);

  const insertAiDraft = () => {
    editor.update((tx) => {
      for (const node of AI_DRAFT) {
        tx.nodes.insert(node, { at: [tx.children().length] });
      }
    });
  };

  const addRule = (event: React.SyntheticEvent<HTMLFormElement>) => {
    event.preventDefault();
    const term = customTerm.trim();
    if (!term) return;
    setExtraTerms((prev) => (prev.includes(term) ? prev : [...prev, term]));
    setCustomTerm('');
    setRuleOpen(false);
  };

  return (
    <EditorRoot editor={editor}>
      <div className="flex flex-col gap-3 p-4">
        <div className="flex flex-wrap items-center gap-2">
          {switcher}
          <NativeSelect
            aria-label="Guardrail preset"
            size="sm"
            value={presetIndex}
            onChange={(event) => setPresetIndex(Number(event.target.value))}
          >
            {GUARDRAIL_PRESETS.map((preset, index) => (
              <NativeSelectOption key={preset.id} value={index}>
                {preset.name ?? preset.id}
              </NativeSelectOption>
            ))}
          </NativeSelect>
          <div className="ms-auto flex flex-wrap items-center gap-1.5">
            <SentenceLensAssist />
            <Popover open={ruleOpen} onOpenChange={setRuleOpen}>
              <PopoverTrigger asChild>
                <Button size="sm" variant="ghost">
                  <PlusIcon />
                  Add rule
                </Button>
              </PopoverTrigger>
              <PopoverContent align="end" className="w-72">
                <form className="flex gap-1.5" onSubmit={addRule}>
                  <Input
                    aria-label="Phrase to block"
                    className="h-8"
                    placeholder="Phrase to block"
                    value={customTerm}
                    onChange={(event) => setCustomTerm(event.target.value)}
                  />
                  <Button size="sm" type="submit">
                    Add
                  </Button>
                </form>
              </PopoverContent>
            </Popover>
            <Button size="sm" variant="outline" onClick={insertAiDraft}>
              <PlateAiIcon />
              Insert AI draft
            </Button>
          </div>
        </div>

        <div className="grid gap-3 lg:grid-cols-[minmax(0,1fr)_280px]">
          <EditorFrame className="min-h-[360px] rounded-md border">
            <EditorContainer>
              <Editor placeholder="Write your memo..." variant="demo" />
            </EditorContainer>
          </EditorFrame>
          <GuardrailsPanel pack={compiledPack} />
        </div>
      </div>
    </EditorRoot>
  );
}

export default function GuardrailsDemo() {
  return (
    <div className="w-full" data-slot="guardrails-demo">
      <ComplianceGuardrailsPanel />
    </div>
  );
}
