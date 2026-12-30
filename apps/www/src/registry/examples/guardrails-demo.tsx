'use client';

import { PlusIcon } from 'lucide-react';
import type { NodeJSON } from 'platejs';
import { rootsReplace } from 'platejs';
import {
  compileGuardrailRulepack,
  type GuardrailRulepack,
} from 'platejs/labs/guardrails';
import { EditorRoot, useCreateEditor } from 'platejs/react';
import * as React from 'react';

import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from '@/components/ui/popover';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import {
  Editor,
  EditorContainer,
  EditorFrame,
} from '@/registry/components/editor/editor';
import {
  BRAND_DLP_GUARDRAIL_PACK,
  createGuardrailsKit,
  FINTECH_GUARDRAIL_PACK,
  GUARDRAIL_PRESETS,
  GuardrailsPanel,
  GuardrailsStatusBar,
  guardrailsSetRulepack,
  HEALTHCARE_GUARDRAIL_PACK,
  UNSLOP_GUARDRAIL_PACK,
} from '@/registry/components/editor/guardrails';
import {
  SentenceLensAssist,
  SentenceLensPlugin,
} from '@/registry/components/editor/lint';
import { EditorKit } from '@/registry/components/editor/plugins';

const GUARDRAILS_INITIAL_VALUE: readonly NodeJSON[] = [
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
  {
    children: [
      {
        text: 'Next year, the income sleeve offers guaranteed returns with low fees. Reply by e-mail to opt in.',
      },
    ],
    type: 'paragraph',
  },
];

const UNSLOP_INITIAL_VALUE: readonly NodeJSON[] = [
  {
    children: [{ text: 'Release Notes Draft' }],
    level: 2,
    type: 'heading',
  },
  {
    children: [
      {
        text: 'Excited to announce a groundbreaking cache rewrite. We leverage synergy in order to build a robust pipeline.',
      },
    ],
    type: 'paragraph',
  },
  {
    children: [
      {
        text: 'Keep real domain terms: cap the leverage ratio before deploy.',
      },
    ],
    type: 'paragraph',
  },
];

const HEALTHCARE_INITIAL_VALUE: readonly NodeJSON[] = [
  {
    children: [{ text: 'Patient Education Summary' }],
    level: 2,
    type: 'heading',
  },
  {
    children: [
      {
        text: 'Daily low-dose therapy helps manage recurring migraine episodes when paired with regular sleep and hydration. Clinical notes claim zero side effects for most participants.',
      },
    ],
    type: 'paragraph',
  },
  {
    children: [
      {
        text: 'For patient chart follow-up, send lab updates to maria.chen@northstar-health.org before Thursday.',
      },
    ],
    type: 'paragraph',
  },
];

const BRAND_DLP_INITIAL_VALUE: readonly NodeJSON[] = [
  {
    children: [{ text: 'Workspace Webhook Setup' }],
    level: 2,
    type: 'heading',
  },
  {
    children: [
      {
        text: 'Connect AcmeDocs to your billing webhook so invoice approvals post directly into the workspace.',
      },
    ],
    type: 'paragraph',
  },
  {
    children: [
      {
        text: 'Rotate the staging token sk_test_98a7f6d5c4b3a210 before sharing this runbook externally.',
      },
    ],
    type: 'paragraph',
  },
];

const INITIAL_VALUE_BY_PRESET: Record<string, readonly NodeJSON[]> = {
  [BRAND_DLP_GUARDRAIL_PACK.id]: BRAND_DLP_INITIAL_VALUE,
  [FINTECH_GUARDRAIL_PACK.id]: GUARDRAILS_INITIAL_VALUE,
  [HEALTHCARE_GUARDRAIL_PACK.id]: HEALTHCARE_INITIAL_VALUE,
  [UNSLOP_GUARDRAIL_PACK.id]: UNSLOP_INITIAL_VALUE,
};

function resolveInitialPresetIndex(defaultPresetId?: string): number {
  if (!defaultPresetId) return 0;
  const normalized = defaultPresetId.trim().toLowerCase();
  if (normalized === 'unslop') {
    const idx = GUARDRAIL_PRESETS.findIndex(
      (preset) => preset.id === UNSLOP_GUARDRAIL_PACK.id
    );
    return Math.max(idx, 0);
  }
  const idx = GUARDRAIL_PRESETS.findIndex(
    (preset) => preset.id.toLowerCase() === normalized
  );
  return Math.max(idx, 0);
}

function compileDemoRulepack(
  base: GuardrailRulepack,
  extraTerms: readonly string[]
) {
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
}

export function ComplianceGuardrailsPanel({
  defaultPresetId,
  switcher,
}: {
  defaultPresetId?: string;
  switcher?: React.ReactNode;
}) {
  const initialPresetIndex = resolveInitialPresetIndex(defaultPresetId);
  const [presetIndex, setPresetIndex] = React.useState(initialPresetIndex);
  const [customTerm, setCustomTerm] = React.useState('');
  const [extraTerms, setExtraTerms] = React.useState<readonly string[]>([]);
  const [ruleOpen, setRuleOpen] = React.useState(false);
  const panelRef = React.useRef<HTMLElement>(null);
  const presetPointerPickRef = React.useRef(false);
  const suppressCloseFocusRef = React.useRef(false);
  const clearSuppressCleanupRef = React.useRef<(() => void) | null>(null);

  const disarmSuppressCloseFocus = React.useCallback(() => {
    suppressCloseFocusRef.current = false;
    clearSuppressCleanupRef.current?.();
    clearSuppressCleanupRef.current = null;
  }, []);

  React.useEffect(() => disarmSuppressCloseFocus, [disarmSuppressCloseFocus]);

  const activePreset = GUARDRAIL_PRESETS[presetIndex] ?? FINTECH_GUARDRAIL_PACK;

  const compiledPack = React.useMemo(
    () => compileDemoRulepack(activePreset, extraTerms),
    [activePreset, extraTerms]
  );

  const guardrailsKit = React.useMemo(
    () =>
      createGuardrailsKit(
        GUARDRAIL_PRESETS[initialPresetIndex] ?? FINTECH_GUARDRAIL_PACK
      ),
    [initialPresetIndex]
  );

  const sentenceLensPlugin = React.useMemo(
    () => [
      SentenceLensPlugin[0].configure({
        initialState: { rolePreset: 'enterprise' },
      }),
      SentenceLensPlugin[1],
    ],
    []
  );

  const editor = useCreateEditor({
    initialValue:
      INITIAL_VALUE_BY_PRESET[
        GUARDRAIL_PRESETS[initialPresetIndex]?.id ?? ''
      ] ?? GUARDRAILS_INITIAL_VALUE,
    plugins: [...EditorKit, ...guardrailsKit, sentenceLensPlugin],
  });

  React.useEffect(() => {
    guardrailsSetRulepack(editor, compiledPack);
  }, [compiledPack, editor]);

  const handlePresetChange = (value: string) => {
    const nextIndex = Number(value);
    const nextPreset = GUARDRAIL_PRESETS[nextIndex] ?? FINTECH_GUARDRAIL_PACK;
    const nextValue =
      INITIAL_VALUE_BY_PRESET[nextPreset.id] ?? GUARDRAILS_INITIAL_VALUE;
    const nextCompiled = compileDemoRulepack(nextPreset, extraTerms);
    editor.update(
      (tx) => {
        rootsReplace(tx, undefined, nextValue);
      },
      { save: false }
    );
    guardrailsSetRulepack(editor, nextCompiled);
    setPresetIndex(nextIndex);
  };

  const addRule = (event: React.SyntheticEvent<HTMLFormElement>) => {
    event.preventDefault();
    const term = customTerm.trim();
    if (!term) return;
    const nextExtraTerms = extraTerms.includes(term)
      ? extraTerms
      : [...extraTerms, term];
    guardrailsSetRulepack(
      editor,
      compileDemoRulepack(activePreset, nextExtraTerms)
    );
    setExtraTerms(nextExtraTerms);
    setCustomTerm('');
    setRuleOpen(false);
  };

  return (
    <EditorRoot editor={editor}>
      <div className="flex flex-col gap-3 p-4">
        <div className="flex flex-wrap items-center gap-2">
          {switcher}
          <div className="flex w-full min-w-0 items-center gap-1.5 lg:w-auto lg:flex-1">
            <Select
              value={String(presetIndex)}
              onOpenChange={(open) => {
                if (open) {
                  disarmSuppressCloseFocus();
                } else if (presetPointerPickRef.current) {
                  presetPointerPickRef.current = false;
                  disarmSuppressCloseFocus();
                  suppressCloseFocusRef.current = true;
                  const onKeyDown = () => disarmSuppressCloseFocus();
                  document.addEventListener('keydown', onKeyDown, true);
                  clearSuppressCleanupRef.current = () => {
                    document.removeEventListener('keydown', onKeyDown, true);
                  };
                }
              }}
              onValueChange={handlePresetChange}
            >
              <SelectTrigger
                aria-label="Guardrail preset"
                className="h-8 min-w-0 text-xs"
                size="sm"
                onFocus={(event) => {
                  if (!suppressCloseFocusRef.current) return;
                  disarmSuppressCloseFocus();
                  event.currentTarget.blur();
                }}
                onKeyDown={() => {
                  presetPointerPickRef.current = false;
                  disarmSuppressCloseFocus();
                }}
                onPointerDown={() => {
                  presetPointerPickRef.current = true;
                  disarmSuppressCloseFocus();
                }}
              >
                <SelectValue>
                  {activePreset.name ?? activePreset.id}
                </SelectValue>
              </SelectTrigger>
              <SelectContent
                onKeyDownCapture={() => {
                  presetPointerPickRef.current = false;
                }}
                onPointerDownCapture={() => {
                  presetPointerPickRef.current = true;
                }}
              >
                {GUARDRAIL_PRESETS.map((preset, index) => (
                  <SelectItem
                    key={preset.id}
                    className="text-xs"
                    value={String(index)}
                  >
                    {preset.name ?? preset.id}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
            <div className="ms-auto flex shrink-0 items-center gap-1.5">
              <SentenceLensAssist className="h-8 px-2.5 text-xs font-medium" />
              <Popover open={ruleOpen} onOpenChange={setRuleOpen}>
                <PopoverTrigger asChild>
                  <Button
                    className="h-8 px-2.5 text-xs"
                    size="sm"
                    variant="ghost"
                  >
                    <PlusIcon className="size-3.5" />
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
            </div>
          </div>
        </div>

        <GuardrailsStatusBar
          className="lg:hidden"
          pack={compiledPack}
          onReview={() => panelRef.current?.scrollIntoView({ block: 'center' })}
        />

        <div className="grid gap-3 lg:h-[560px] lg:grid-cols-[minmax(0,1fr)_280px] lg:grid-rows-[minmax(0,1fr)]">
          <EditorFrame className="min-h-[360px] overflow-hidden rounded-md border lg:h-full lg:min-h-0">
            <EditorContainer>
              <Editor placeholder="Write your memo..." variant="demo" />
            </EditorContainer>
          </EditorFrame>
          <GuardrailsPanel
            className="max-h-[372px] lg:h-full lg:max-h-none"
            ref={panelRef}
            pack={compiledPack}
          />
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
