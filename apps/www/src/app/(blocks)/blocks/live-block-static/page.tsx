import { createEditor, type Json, ParagraphPlugin } from 'platejs';
import { EditorStatic } from 'platejs/static';

import {
  LIVE_BLOCK_TYPE,
  liveBlockDocStateSet,
} from '@/registry/components/editor/live-block-schema';
import { BaseLiveBlockKit } from '@/registry/components/editor/live-block-shell';
import {
  createPricingLiveBlockSpec,
  createTrackerLiveBlockSpec,
} from '@/registry/examples/values/live-block-presets';

export default function LiveBlockStaticProofPage() {
  const pricing = createPricingLiveBlockSpec({
    annualDiscountPct: 20,
    billing: 'monthly',
    seats: 5,
    selectedTier: 'pro',
  });
  const tracker = createTrackerLiveBlockSpec();

  const editor = createEditor({
    initialValue: {
      children: [
        {
          children: [{ text: 'Zero-JS RSC Live Blocks proof' }],
          id: 'rsc-intro',
          type: 'paragraph',
        },
        {
          children: [{ text: '' }],
          id: 'rsc-pricing',
          spec: JSON.parse(JSON.stringify(pricing)) as Json,
          stateMode: 'document',
          stateVersion: 1,
          title: pricing.title ?? 'Pricing calculator',
          type: LIVE_BLOCK_TYPE,
        },
        {
          children: [{ text: '' }],
          id: 'rsc-tracker',
          spec: JSON.parse(JSON.stringify(tracker)) as Json,
          stateMode: 'document',
          stateVersion: 1,
          title: tracker.title ?? 'Launch checklist',
          type: LIVE_BLOCK_TYPE,
        },
      ],
      records: {
        [liveBlockDocStateSet.name]: {
          'rsc-pricing': {
            $v: 1,
            '/billing': 'annual',
            '/seats': 10,
          },
        },
      },
    },
    plugins: [ParagraphPlugin, ...BaseLiveBlockKit],
  });

  return (
    <main
      className="mx-auto max-w-3xl space-y-4 p-6"
      data-slot="live-block-static-proof"
    >
      <EditorStatic
        className="break-words whitespace-break-spaces"
        editor={editor}
      />
    </main>
  );
}
