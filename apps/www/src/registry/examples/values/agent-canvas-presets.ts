import {
  type AgentCanvasThread,
  svgToDataUrl,
} from '@/registry/components/editor/agent-canvas-static';

const FONT = 'ui-sans-serif, system-ui, -apple-system, sans-serif';

const LAUNCH_PAGE_SVG = `<svg xmlns="http://www.w3.org/2000/svg" width="960" height="600" viewBox="0 0 960 600">
<rect width="960" height="600" fill="#fafaf9"/>
<rect width="960" height="56" fill="#ffffff"/>
<line x1="0" y1="56.5" x2="960" y2="56.5" stroke="#e7e5e4"/>
<circle cx="44" cy="28" r="10" fill="#4f46e5"/>
<text x="62" y="33" font-family="${FONT}" font-size="15" font-weight="600" fill="#1c1917">Lumen</text>
<g font-family="${FONT}" font-size="13" fill="#57534e">
<text x="604" y="33">Features</text><text x="684" y="33">Pricing</text><text x="756" y="33">Changelog</text>
</g>
<rect x="850" y="15" width="86" height="27" rx="13.5" fill="#1c1917"/>
<text x="870" y="33" font-family="${FONT}" font-size="12" font-weight="500" fill="#ffffff">Sign in</text>
<text x="80" y="146" font-family="${FONT}" font-size="12" font-weight="600" letter-spacing="1.6" fill="#4f46e5">LUMEN 4.0 · DECEMBER 9</text>
<g font-family="${FONT}" font-size="44" font-weight="700" fill="#1c1917" letter-spacing="-1">
<text x="78" y="202">Notes that keep up,</text><text x="78" y="254">even at 35,000 feet.</text>
</g>
<g font-family="${FONT}" font-size="16" fill="#57534e">
<text x="80" y="300">Offline sync, shared spaces, and simpler pricing.</text>
<text x="80" y="324">Everything you write is there when you land.</text>
</g>
<g font-family="${FONT}" font-size="13" fill="#78716c">
<text x="80" y="388">★★★★★  4.8 on the App Store</text>
<text x="80" y="412">Trusted by 40,000 teams</text>
</g>
<rect x="560" y="104" width="340" height="392" rx="22" fill="#eef2ff"/>
<rect x="592" y="138" width="276" height="324" rx="14" fill="#ffffff" stroke="#e0e7ff"/>
<rect x="612" y="160" width="120" height="10" rx="5" fill="#c7d2fe"/>
<rect x="612" y="186" width="236" height="8" rx="4" fill="#e7e5e4"/>
<rect x="612" y="204" width="210" height="8" rx="4" fill="#e7e5e4"/>
<rect x="612" y="222" width="224" height="8" rx="4" fill="#e7e5e4"/>
<rect x="612" y="252" width="236" height="96" rx="10" fill="#f5f5f4"/>
<rect x="612" y="364" width="180" height="8" rx="4" fill="#e7e5e4"/>
<rect x="612" y="382" width="200" height="8" rx="4" fill="#e7e5e4"/>
<rect x="760" y="420" width="88" height="24" rx="12" fill="#dcfce7"/>
<text x="774" y="436" font-family="${FONT}" font-size="11" font-weight="600" fill="#15803d">Synced offline</text>
<line x1="0" y1="482.5" x2="960" y2="482.5" stroke="#d6d3d1" stroke-dasharray="4 6"/>
<text x="860" y="476" font-family="${FONT}" font-size="10" fill="#a8a29e">laptop fold</text>
<rect x="80" y="514" width="164" height="46" rx="10" fill="#4f46e5"/>
<text x="106" y="542" font-family="${FONT}" font-size="15" font-weight="600" fill="#ffffff">Start free trial</text>
<text x="270" y="542" font-family="${FONT}" font-size="15" font-weight="500" fill="#44403c">Watch the film →</text>
</svg>`;

const PLAN_REPLY = [
  '### Launch plan: Lumen 4.0 on December 9',
  '',
  'Lead with **offline sync** as the headline, then shared spaces, then the new pricing. Every channel tells the same story in that order.',
  '',
  '- Blog post and in-app banner go live Dec 9 at 9:00 PT',
  '- Press embargo lifts the same morning; three briefings are booked',
  '- Paid social ramps for two weeks after launch day',
  '- Partner kits ship Dec 16 with templates and a logo pack',
  '',
  '> Open risk: the pricing page still says "Starter" in two places.',
].join('\n');

const BUDGET_REPLY = [
  '### Q4 launch budget by workstream',
  '',
  '| Workstream | Owner | Start | End | Budget | Reach (k) |',
  '| --- | --- | --- | --- | --- | --- |',
  '| Launch film | Brand | 2026-11-30 | 2026-12-09 | $18,400.50 | 120 |',
  '| Paid social | Growth | 2026-12-09 | 2026-12-23 | $24,000 | 410 |',
  '| Press tour | Comms | 2026-12-02 | 2026-12-11 | $9,750 | 85 |',
  '| Partner kits | Partnerships | 2026-12-04 | 2026-12-16 | $6,200 | 60 |',
  '| Launch event | Brand | 2026-12-08 | 2026-12-09 | $12,800 | 35 |',
  '| Lifecycle email | Growth | 2026-12-09 | 2026-12-19 | $3,150 | 240 |',
  '',
  'Paid social is the swing line. Trimming it to $20,000 keeps us under the $72,000 cap with room for a second film cut.',
].join('\n');

const NOTE = { height: 92, type: 'boardNote', width: 176 } as const;

export const AGENT_CANVAS_THREAD: AgentCanvasThread = {
  board: {
    boardId: 'launch-narrative',
    height: 540,
    selectedShapeIds: [
      'note-offline',
      'note-spaces',
      'note-pricing',
      'note-film',
      'note-press',
      'note-partners',
    ],
    shapes: [
      {
        ...NOTE,
        id: 'note-offline',
        text: 'Offline sync works on a plane, no setup',
        tone: 'amber',
        x: 56,
        y: 60,
      },
      {
        ...NOTE,
        id: 'note-spaces',
        text: 'Shared spaces: one link, whole team edits',
        tone: 'sky',
        x: 312,
        y: 36,
      },
      {
        ...NOTE,
        id: 'note-pricing',
        text: 'Pricing drops to Free, Plus and Team',
        tone: 'violet',
        x: 600,
        y: 92,
      },
      {
        ...NOTE,
        id: 'note-film',
        text: 'Hero film: 45 seconds, no voiceover, captions on',
        tone: 'rose',
        x: 120,
        y: 300,
      },
      {
        ...NOTE,
        id: 'note-press',
        text: 'Press briefings: three outlets under embargo',
        tone: 'emerald',
        x: 404,
        y: 268,
      },
      {
        ...NOTE,
        id: 'note-partners',
        text: 'Partner kit: 3 templates and a logo pack',
        tone: 'amber',
        x: 700,
        y: 332,
      },
    ],
    title: 'Launch narrative',
    width: 960,
  },
  messages: [
    {
      author: 'Maya Chen',
      id: 'm1',
      role: 'user',
      text: 'Pull the Q4 launch spec together: the story, the dates, and what ships first. We lock on Friday.',
      time: '9:12',
    },
    {
      author: 'Launch agent',
      id: 'm2',
      role: 'assistant',
      text: PLAN_REPLY,
      time: '9:12',
    },
    {
      author: 'Theo Park',
      id: 'm3',
      role: 'user',
      text: 'Current hero for the launch page is in the canvas. The trial button sits below the fold on a 13-inch laptop.',
      time: '9:20',
    },
    {
      author: 'Maya Chen',
      id: 'm4',
      role: 'user',
      text: 'Break the budget out by workstream with owners and dates.',
      time: '9:24',
    },
    {
      author: 'Launch agent',
      id: 'm5',
      role: 'assistant',
      text: BUDGET_REPLY,
      time: '9:24',
    },
  ],
  participants: ['Maya Chen', 'Theo Park', 'Priya Nair'],
  screenshot: {
    alt: 'Lumen 4.0 launch page hero with the trial button below the laptop fold',
    height: 600,
    hotspot: { height: 0.13, width: 0.42, x: 0.07, y: 0.84 },
    src: svgToDataUrl(LAUNCH_PAGE_SVG),
    title: 'Launch page hero',
    width: 960,
  },
  steerMessageId: 'm2',
  subtitle: 'Spec and budget for the December 9 launch',
  title: 'Q4 launch: Lumen 4.0',
};
