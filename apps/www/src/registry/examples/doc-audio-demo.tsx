'use client';

import { ShieldCheckIcon } from 'lucide-react';
import type { Descendant, Value } from 'platejs';
import { EditorRoot, useCreateEditor } from 'platejs/react';
import * as React from 'react';

import { Button } from '@/components/ui/button';
import { BasicBlocksKit } from '@/registry/components/editor/basic-blocks';
import { BasicMarksKit } from '@/registry/components/editor/basic-marks';
import {
  DocAudioKit,
  DocAudioPlayer,
  VoiceTypingBar,
} from '@/registry/components/editor/doc-audio';
import { Editor, EditorContainer } from '@/registry/components/editor/editor';
import { ListKit } from '@/registry/components/editor/list';
import { createAudioButtonNode } from '@/registry/lib/doc-audio-engine';

const text = (value: string, marks: Record<string, boolean> = {}) => ({
  ...marks,
  text: value,
});
const p = (id: string, ...children: Descendant[]) => ({
  children,
  id,
  type: 'paragraph',
});
const h = (id: string, value: string, level = 2) => ({
  children: [text(value)],
  id,
  level,
  type: 'heading',
});

type TabKey = 'exec' | 'overview' | 'restricted';

const TAB_OPTIONS: ReadonlyArray<{
  readonly id: TabKey;
  readonly label: string;
}> = [
  { id: 'overview', label: 'Launch Overview' },
  { id: 'exec', label: 'Executive Summary' },
  { id: 'restricted', label: 'Board Pricing (Restricted)' },
];

const TAB_CONTENT: Record<TabKey, Value> = {
  exec: [
    h('exec-h1', 'Executive Summary', 1),
    p(
      'exec-btn',
      text('Listen now: '),
      createAudioButtonNode({
        label: 'Play 2-Speaker Brief',
        mode: 'overview',
        targetTabId: 'exec',
        voiceStyle: 'explainer',
      }) as unknown as Descendant,
      text(' — generated from the accepted document projection.')
    ),
    p(
      'exec-p1',
      text(
        'Self-hosted TTS synthesis caches audio and WebVTT block cues in customer R2 buckets keyed by viewer audience and redacted script digest.'
      )
    ),
    p(
      'exec-p2',
      text(
        'When a viewer loses access to a confidential tab, cache reads fail closed immediately instead of replaying an executive recording.'
      )
    ),
  ],
  overview: [
    h('ov-h1', 'Q4 Product Launch Brief', 1),
    p(
      'ov-btn',
      text('Quick audio: '),
      createAudioButtonNode({
        label: 'Play Audio Summary',
        mode: 'summary',
        targetTabId: 'overview',
        voiceStyle: 'narrator',
      }) as unknown as Descendant,
      text(' or '),
      createAudioButtonNode({
        label: '2-Speaker Overview',
        mode: 'overview',
        targetTabId: 'overview',
        voiceStyle: 'explainer',
      }) as unknown as Descendant
    ),
    h('ov-h2', '1. Customer rollout'),
    p(
      'ov-p1',
      text(
        'Every workspace tab can be read aloud with paragraph-synced highlighting, inline audio buttons, and continuous voice dictation.'
      )
    ),
    p(
      'ov-p2',
      text(
        'Voice typing renders live interim speech in a speculative lane with zero undo or sync churn, then commits formatted prose once finalized.'
      )
    ),
    h('ov-h3', '2. Confidential board note'),
    p(
      'ov-secret',
      text(
        '[CONFIDENTIAL] Unannounced Series B valuation target is $420M with ACME Corp acquisition term sheet under NDA.'
      )
    ),
  ],
  restricted: [
    h('res-h1', 'Board Pricing & M&A Notes', 1),
    p(
      'res-p1',
      text(
        'Restricted internal pricing floor: enterprise seat floor is $38/user with 22% partner rebate reserved for Q1 renewal cohorts.'
      )
    ),
  ],
};

export default function DocAudioDemo() {
  const [activeTab, setActiveTab] = React.useState<TabKey>('overview');
  const [externalAudience, setExternalAudience] = React.useState(false);
  const [cloudSafeLocalOnly, setCloudSafeLocalOnly] = React.useState(false);

  const editor = useCreateEditor({
    initialValue: [...TAB_CONTENT.overview],
    plugins: [...BasicBlocksKit, ...BasicMarksKit, ...ListKit, ...DocAudioKit],
  });

  const visibleTabs = React.useMemo(
    () =>
      externalAudience
        ? TAB_OPTIONS.filter((tab) => tab.id !== 'restricted')
        : TAB_OPTIONS,
    [externalAudience]
  );

  const switchTab = React.useCallback(
    (nextTab: TabKey) => {
      if (externalAudience && nextTab === 'restricted') return;
      setActiveTab(nextTab);
      const nextNodes =
        nextTab === 'overview' && externalAudience
          ? TAB_CONTENT.overview.filter((n) => {
              const { id } = n as { id?: string };
              return id !== 'ov-secret' && id !== 'ov-h3';
            })
          : TAB_CONTENT[nextTab];
      editor.update.value.replace({ children: [...nextNodes] as Descendant[] });
    },
    [editor, externalAudience]
  );

  const toggleAudience = React.useCallback(() => {
    const nextExternal = !externalAudience;
    const targetTab: TabKey =
      nextExternal && activeTab === 'restricted' ? 'overview' : activeTab;
    setExternalAudience(nextExternal);
    setActiveTab(targetTab);
    const base = TAB_CONTENT[targetTab];
    const nextNodes =
      nextExternal && targetTab === 'overview'
        ? base.filter((n) => {
            const { id } = n as { id?: string };
            return id !== 'ov-secret' && id !== 'ov-h3';
          })
        : base;
    editor.update.value.replace({ children: [...nextNodes] as Descendant[] });
  }, [activeTab, editor, externalAudience]);

  return (
    <EditorRoot editor={editor}>
      <div
        className="flex h-full min-h-[540px] flex-col bg-background"
        data-audience={externalAudience ? 'external' : 'internal'}
        data-slot="doc-audio-demo"
      >
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border bg-muted/30 px-3 py-2">
          <div className="flex flex-wrap items-center gap-1.5">
            {visibleTabs.map((tab) => (
              <Button
                key={tab.id}
                className="h-7 px-2.5 text-xs"
                data-slot={`doc-audio-tab-${tab.id}`}
                size="sm"
                variant={activeTab === tab.id ? 'secondary' : 'ghost'}
                onClick={() => switchTab(tab.id)}
              >
                {tab.label}
              </Button>
            ))}
          </div>

          <div className="flex flex-wrap items-center gap-1.5">
            <DocAudioPlayer
              cloudSafePrivate={cloudSafeLocalOnly}
              tabs={visibleTabs}
              targetTabId={activeTab}
              onSelectTab={(tabId) => {
                if (
                  tabId === 'overview' ||
                  tabId === 'exec' ||
                  tabId === 'restricted'
                ) {
                  switchTab(tabId);
                }
              }}
            />
            <VoiceTypingBar />
            <Button
              className="h-7 gap-1 px-2 text-xs"
              data-slot="doc-audio-audience-toggle"
              size="sm"
              variant={externalAudience ? 'default' : 'outline'}
              onClick={toggleAudience}
            >
              <ShieldCheckIcon className="size-3.5" />
              <span>
                {externalAudience ? 'External (Redacted)' : 'Internal View'}
              </span>
            </Button>
            <Button
              className="h-7 px-2 text-xs"
              data-slot="doc-audio-cloudsafe-toggle"
              size="sm"
              variant={cloudSafeLocalOnly ? 'secondary' : 'outline'}
              onClick={() => setCloudSafeLocalOnly((v) => !v)}
            >
              {cloudSafeLocalOnly ? 'CloudSafe: Local' : 'CloudSafe: Off'}
            </Button>
          </div>
        </div>

        <EditorContainer className="flex-1 overflow-y-auto">
          <Editor
            className="mx-auto min-h-[420px] max-w-3xl px-6 pt-6 pb-16 sm:px-10"
            placeholder="Dictate with Voice Typing or click Listen to hear this tab..."
            variant="fullWidth"
          />
        </EditorContainer>
      </div>
    </EditorRoot>
  );
}
