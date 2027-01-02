'use client';

import { cn } from 'cn';
import {
  decoration,
  definePlugin,
  type DOMPart,
  domLeafSpecFacet,
  draw,
  getPluginStore,
  type NodeJSON,
  pluginStoreFacet,
  provide,
  type ViewId,
} from 'platejs';
import { InkContent, InkPlugin } from 'platejs/ink/react';
import { type SlotProps, slotView, useViewStore } from 'platejs/react';
import {
  EditorLeaf as EditorStaticLeaf,
  type EditorLeafProps as EditorStaticLeafProps,
} from 'platejs/static';
import * as React from 'react';

import { BasicBlocksKit } from '@/registry/components/editor/basic-blocks';
import { BaseBasicBlocksKit } from '@/registry/components/editor/basic-blocks-spec';
import { BasicMarksKit } from '@/registry/components/editor/basic-marks';
import { BaseBasicMarksKit } from '@/registry/components/editor/basic-marks-spec';

import { RedactionPlugin } from './blackout-redaction-model';
import type { SensitiveSpan } from './blackout-redaction-scan';

const MARKER_CURSOR = `url("data:image/svg+xml,${encodeURIComponent(
  '<svg xmlns="http://www.w3.org/2000/svg" width="28" height="28" viewBox="0 0 28 28"><g transform="rotate(-35 14 14)"><rect x="10" y="3" width="8" height="17" rx="2" fill="#27272a" stroke="#fafafa" stroke-width="1.2"/><path d="M10.5 20h7l-1.5 5h-4z" fill="#111" stroke="#fafafa" stroke-width="1"/></g></svg>'
)}") 7 25, crosshair`;

const paragraph = (id: string, text: string, redacted?: true) => ({
  children: [redacted ? { redacted, text } : { text }],
  id,
  type: 'paragraph',
});

export const createOfferLetter = (): readonly NodeJSON[] => [
  {
    children: [{ text: 'Offer of Employment — Maya Chen' }],
    id: 'offer-title',
    level: 2,
    type: 'heading',
  },
  paragraph(
    'offer-meta',
    'Meridian\u00A0Labs · San\u00A0Francisco,\u00A0CA · Dec\u00A03,\u00A02026'
  ),
  paragraph(
    'offer-role',
    'We are pleased to offer you the position of Staff Product Engineer on the Core Editor team, reporting to Elena Park (VP of Engineering), with an anticipated start date of January 12, 2027.'
  ),
  paragraph(
    'offer-comp',
    'Your annual base salary will be $285,000, paid semi-monthly, alongside a one-time signing bonus of $45,000 payable on your first payroll cycle. Subject to Board approval, you will receive 140,000 stock options (0.35% fully diluted) vesting over four years.'
  ),
  paragraph(
    'offer-internal',
    'Internal Comp Note: Board approved up to $315,000 base ceiling and accelerated 6-month cliff if candidate pushes back on Series B dilution.',
    true
  ),
  paragraph(
    'offer-onboarding',
    'To complete onboarding verification, please confirm your personal email maya.chen@proton.me, direct line +1 (415) 555-0192, and tax identifier 194-82-4821 through our encrypted HR portal. Your first payroll wire goes to IBAN DE89 3704 0044 0532 0130 00 once verified.'
  ),
  paragraph(
    'offer-counsel',
    'Attorney-Client Privileged: Outside counsel flagged non-compete carve-outs for California hires; remove this note before sending externally.'
  ),
  paragraph(
    'offer-closing',
    'This offer remains open through December 18, 2026. Please sign below to accept and join the team.'
  ),
];

const REDACTION_LEAF_SPEC = {
  attrs: { 'data-redacted': 'true' },
  className:
    'rounded-[3px] bg-zinc-950 [box-decoration-break:clone] px-1 py-px text-transparent transition-colors selection:bg-zinc-700 selection:text-zinc-100 hover:bg-zinc-900 hover:text-zinc-200 dark:bg-zinc-100 dark:text-transparent dark:hover:bg-zinc-200 dark:hover:text-zinc-900',
} as const;

function RedactionStaticLeaf(
  props: EditorStaticLeafProps<typeof RedactionPlugin>
) {
  return (
    <EditorStaticLeaf
      {...props}
      attributes={{ ...props.attributes, 'data-redacted': 'true' }}
      className="mx-0.5 inline-flex items-center rounded-[3px] bg-zinc-950 px-1.5 py-0.5 align-baseline font-mono text-[10px] font-semibold tracking-[0.12em] text-zinc-400 select-none dark:bg-zinc-100 dark:text-zinc-900"
    />
  );
}

function BlackoutInkLayer(props: SlotProps) {
  const drawing = useViewStore(InkPlugin, (state) => state.tool !== null);

  return (
    <InkContent
      {...props}
      className="[--ink-highlight-blend:normal] dark:[&_svg]:drop-shadow-[0_0_1px_rgba(255,255,255,0.45)]"
      style={
        {
          '--ink-cursor': drawing ? MARKER_CURSOR : undefined,
        } as React.CSSProperties
      }
    />
  );
}

type ScanHighlightState = {
  activeId: string | null;
  spans: readonly SensitiveSpan[];
};

const HIGHLIGHT_CLASSES = {
  high: [
    'bg-rose-500/12 decoration-rose-500/75 dark:bg-rose-500/20',
    'bg-rose-500/24 ring-1 ring-rose-500/60 dark:bg-rose-500/32',
  ],
  standard: [
    'bg-amber-500/14 decoration-amber-500/75 dark:bg-amber-500/22',
    'bg-amber-500/28 ring-1 ring-amber-500/65 dark:bg-amber-500/36',
  ],
} as const;

const scanHighlightByView = new WeakMap<ViewId, ScanHighlightState>();

/** Paints pending scan findings over the draft without changing it. */
const BaseScanHighlightPlugin = definePlugin({
  key: 'blackoutScanHighlight',
  build: () => [
    provide(pluginStoreFacet, {
      key: 'blackoutScanHighlight',
      initialState: (): ScanHighlightState => ({ activeId: null, spans: [] }),
    }),
    decoration({
      pluginKey: 'blackoutScanHighlight',
      observe: ({ editor, id, refresh }) => {
        const store = getPluginStore(editor, ScanHighlightPlugin);
        scanHighlightByView.set(id, store.get());
        const stop = store.subscribe((next) => {
          scanHighlightByView.set(id, next);
          refresh(null);
        });
        return () => {
          stop();
          scanHighlightByView.delete(id);
        };
      },
      block: (node, { id }) => {
        const state = scanHighlightByView.get(id);
        const blockId = node.id;
        if (!state || !blockId || state.spans.length === 0) return [];
        const out: DOMPart[] = [];
        for (const target of state.spans) {
          if (target.blockId !== blockId || target.end <= target.start) {
            continue;
          }
          const risk = target.highRisk ? 'high' : 'standard';
          const active = state.activeId === target.id;
          const [baseClass, activeClass] = HIGHLIGHT_CLASSES[risk];
          out.push({
            kind: 'mark',
            from: target.start,
            to: target.end,
            spec: draw({
              tag: 'span',
              className: cn(
                'rounded-[3px] underline decoration-dashed underline-offset-4 transition-colors',
                baseClass,
                active && activeClass
              ),
              attrs: {
                ...(active ? { 'data-blackout-active': '' } : {}),
                'data-blackout-risk': risk,
              },
            }),
          });
        }
        return out;
      },
    }),
  ],
});

export const ScanHighlightPlugin =
  BaseScanHighlightPlugin as typeof BaseScanHighlightPlugin & {
    readonly __store?: ScanHighlightState;
  };

export const BlackoutKit = [
  ...BasicBlocksKit,
  ...BasicMarksKit,
  RedactionPlugin,
  provide(domLeafSpecFacet, {
    type: RedactionPlugin.key,
    renderer: (value) =>
      value
        ? draw({
            tag: 'span',
            attrs: REDACTION_LEAF_SPEC.attrs,
            className: REDACTION_LEAF_SPEC.className,
          })
        : null,
  }),
  ScanHighlightPlugin,
  InkPlugin,
  slotView('wrapRoot', BlackoutInkLayer),
];

export const ClientCopyKit = [
  ...BaseBasicBlocksKit,
  ...BaseBasicMarksKit,
  RedactionPlugin.configure({ component: RedactionStaticLeaf }),
];
