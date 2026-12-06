'use client';

import { PlusIcon } from 'lucide-react';
import type { Value } from 'platejs';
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
} from '@/registry/components/editor/guardrails';
import {
  compileGuardrailRulepack,
  type GuardrailRulepack,
} from '@/registry/components/editor/guardrails-engine';
import { PlateAiIcon } from '@/registry/components/editor/plate-ai-icon';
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

export default function GuardrailsDemo() {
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

  const editor = useCreateEditor({
    initialValue: INITIAL_VALUE,
    plugins: [...EditorKit, ...guardrailsKit],
  });

  React.useEffect(() => {
    editor.plugin(guardrailsKit[1]).api.setRulepack(compiledPack);
  }, [compiledPack, editor, guardrailsKit]);

  const insertAiDraft = () => {
    editor.update((tx) => {
      for (const node of AI_DRAFT) {
        tx.nodes.insert(node, { at: [tx.children().length] });
      }
    });
  };

  const addRule = (event: React.FormEvent) => {
    event.preventDefault();
    const term = customTerm.trim();
    if (!term) return;
    setExtraTerms((prev) => (prev.includes(term) ? prev : [...prev, term]));
    setCustomTerm('');
    setRuleOpen(false);
  };

  return (
    <EditorRoot editor={editor}>
      <div className="flex flex-col gap-3 p-4" data-slot="guardrails-demo">
        <div className="flex flex-wrap items-center gap-2">
          <NativeSelect
            aria-label="Guardrail preset"
            onChange={(event) => setPresetIndex(Number(event.target.value))}
            size="sm"
            value={presetIndex}
          >
            {GUARDRAIL_PRESETS.map((preset, index) => (
              <NativeSelectOption key={preset.id} value={index}>
                {preset.name ?? preset.id}
              </NativeSelectOption>
            ))}
          </NativeSelect>
          <div className="ms-auto flex items-center gap-1.5">
            <Popover onOpenChange={setRuleOpen} open={ruleOpen}>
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
                    onChange={(event) => setCustomTerm(event.target.value)}
                    placeholder="Phrase to block"
                    value={customTerm}
                  />
                  <Button size="sm" type="submit">
                    Add
                  </Button>
                </form>
              </PopoverContent>
            </Popover>
            <Button onClick={insertAiDraft} size="sm" variant="outline">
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
