import { createEditor, type Json, ParagraphPlugin } from 'platejs';
import { renderStaticHtml } from 'platejs/static';

import {
  LIVE_BLOCK_TYPE,
  liveBlockDocStateSet,
} from '@/registry/components/editor/live-block-schema';
import { BaseLiveBlockKit } from '@/registry/components/editor/live-block-shell';
import { createPricingLiveBlockSpec } from '@/registry/examples/values/live-block-presets';

export async function GET() {
  const pricing = createPricingLiveBlockSpec({
    annualDiscountPct: 20,
    billing: 'monthly',
    seats: 5,
    selectedTier: 'pro',
  });
  const editor = createEditor({
    initialValue: {
      children: [
        {
          children: [{ text: 'Static Live Block HTML export' }],
          id: 'static-intro',
          type: 'paragraph',
        },
        {
          children: [{ text: '' }],
          id: 'static-pricing',
          spec: JSON.parse(JSON.stringify(pricing)) as Json,
          stateMode: 'document',
          stateVersion: 1,
          title: pricing.title ?? 'Pricing calculator',
          type: LIVE_BLOCK_TYPE,
        },
      ],
      records: {
        [liveBlockDocStateSet.name]: {
          'static-pricing': {
            $v: 1,
            '/billing': 'annual',
            '/seats': 10,
          },
        },
      },
    },
    plugins: [ParagraphPlugin, ...BaseLiveBlockKit],
  });

  const { data: html } = await renderStaticHtml(editor);

  return new Response(html, {
    headers: {
      'Cache-Control':
        'public, max-age=3600, s-maxage=86400, stale-while-revalidate=604800',
      'Content-Type': 'text/html; charset=utf-8',
    },
  });
}
