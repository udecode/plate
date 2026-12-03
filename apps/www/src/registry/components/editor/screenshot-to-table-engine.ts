import { ElementApi, NodeApi } from 'platejs';
import type { Editor } from 'platejs/react';

import {
  evaluateLedgerTable,
  exportLedgerCsv,
  sanitizeSpreadsheetCell,
} from '@/registry/components/editor/records-engine';

export type PhotoKind = 'invoice' | 'receipt' | 'whiteboard';

export type ExtractedTable = Readonly<{
  caption: string;
  headers: readonly string[];
  rows: ReadonlyArray<readonly string[]>;
  title: string;
}>;

export type SamplePhoto = Readonly<{
  alt: string;
  id: PhotoKind;
  label: string;
  place: string;
  table: ExtractedTable;
}>;

export const SAMPLE_PHOTO_ORDER: readonly PhotoKind[] = [
  'receipt',
  'whiteboard',
  'invoice',
];

export const SAMPLE_PHOTOS: Readonly<Record<PhotoKind, SamplePhoto>> = {
  invoice: {
    alt: 'Printed Kite Print Co. invoice #1048 for an offsite print run',
    id: 'invoice',
    label: 'Invoice',
    place: 'Kite Print Co.',
    table: {
      caption: 'Kite Print Co. · #1048',
      headers: ['Line Item', 'Qty', 'Unit Cost', 'Subtotal'],
      rows: [
        ['Event Badges', '40', '3.25', '=qty * unit_cost'],
        ['Field Notebooks', '25', '9.50', '=qty * unit_cost'],
        ['Die-Cut Stickers', '100', '0.85', '=qty * unit_cost'],
        ['-Volume Credit', '1', '-25.00', '=qty * unit_cost'],
      ],
      title: 'Print run · Kite Print Co.',
    },
  },
  receipt: {
    alt: 'Thermal paper receipt from Blue Bottle Coffee Shibuya',
    id: 'receipt',
    label: 'Receipt',
    place: 'Blue Bottle · Shibuya',
    table: {
      caption: 'Blue Bottle · Shibuya',
      headers: ['Item', 'Qty', 'Unit Price', 'Total'],
      rows: [
        ['Pour Over', '2', '6.50', '=qty * unit_price'],
        ['Matcha Latte', '3', '7.00', '=qty * unit_price'],
        ['Almond Croissant', '4', '5.25', '=qty * unit_price'],
        ['+Service Fee', '1', '4.50', '=qty * unit_price'],
      ],
      title: 'Team breakfast · Blue Bottle',
    },
  },
  whiteboard: {
    alt: 'Office whiteboard listing the Q3 launch workstreams in marker',
    id: 'whiteboard',
    label: 'Whiteboard',
    place: 'Q3 Launch Board',
    table: {
      caption: 'Q3 Launch Board',
      headers: ['Workstream', 'Owner', 'Days', 'Rate', 'Budget'],
      rows: [
        ['Core Engine', '@maya', '4', '950', '=days * rate'],
        ['Mobile Sync', '@kenji', '3', '900', '=days * rate'],
        ['Design Polish', '@sofia', '2', '850', '=days * rate'],
        ['Docs & CLI', '@liam', '2', '800', '=days * rate'],
      ],
      title: 'Q3 launch budget',
    },
  },
};

const RECEIPT_SVG = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 480 600" width="480" height="600">
<defs>
<radialGradient id="surface" cx="40%" cy="30%" r="90%"><stop offset="0" stop-color="#e9d6bb"/><stop offset="0.6" stop-color="#cfb08a"/><stop offset="1" stop-color="#a98660"/></radialGradient>
<linearGradient id="paper" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#fffdf7"/><stop offset="0.55" stop-color="#f8f3e8"/><stop offset="1" stop-color="#ece4d3"/></linearGradient>
<filter id="shadow" x="-20%" y="-20%" width="140%" height="140%"><feGaussianBlur stdDeviation="10"/></filter>
<pattern id="grain" width="6" height="6" patternUnits="userSpaceOnUse"><circle cx="1" cy="1" r="0.6" fill="#7a5a3a" opacity="0.12"/><circle cx="4" cy="4" r="0.5" fill="#fff" opacity="0.12"/></pattern>
</defs>
<rect width="480" height="600" fill="url(#surface)"/>
<rect width="480" height="600" fill="url(#grain)"/>
<g transform="rotate(-4 240 300)">
<path d="M112 64 L368 64 L368 548 L112 548 Z" fill="#3b2a18" opacity="0.35" filter="url(#shadow)" transform="translate(8 12)"/>
<path d="M112 60 l8 8 l8 -8 l8 8 l8 -8 l8 8 l8 -8 l8 8 l8 -8 l8 8 l8 -8 l8 8 l8 -8 l8 8 l8 -8 l8 8 l8 -8 l8 8 l8 -8 l8 8 l8 -8 l8 8 l8 -8 l8 8 l8 -8 l8 8 l8 -8 l8 8 l8 -8 l8 8 l8 -8 l8 8 L368 540 l-8 8 l-8 -8 l-8 8 l-8 -8 l-8 8 l-8 -8 l-8 8 l-8 -8 l-8 8 l-8 -8 l-8 8 l-8 -8 l-8 8 l-8 -8 l-8 8 l-8 -8 l-8 8 l-8 -8 l-8 8 l-8 -8 l-8 8 l-8 -8 l-8 8 l-8 -8 l-8 8 l-8 -8 l-8 8 l-8 -8 l-8 8 l-8 -8 l-8 8 Z" fill="url(#paper)"/>
<g font-family="'SF Mono', Menlo, 'Courier New', monospace" fill="#2b2620">
<text x="240" y="108" font-size="15" font-weight="700" text-anchor="middle" letter-spacing="1.5">BLUE BOTTLE COFFEE</text>
<text x="240" y="128" font-size="11" text-anchor="middle" letter-spacing="3" fill="#5c5348">SHIBUYA</text>
<text x="240" y="150" font-size="10" text-anchor="middle" fill="#6d6458">2026-12-03 09:42 · TBL 7</text>
<line x1="132" y1="168" x2="348" y2="168" stroke="#8a8174" stroke-dasharray="4 4"/>
<g font-size="12">
<text x="132" y="198">2 POUR OVER</text><text x="348" y="198" text-anchor="end">13.00</text>
<text x="146" y="214" font-size="10" fill="#7b7266">@ 6.50</text>
<text x="132" y="242">3 MATCHA LATTE</text><text x="348" y="242" text-anchor="end">21.00</text>
<text x="146" y="258" font-size="10" fill="#7b7266">@ 7.00</text>
<text x="132" y="286">4 ALMOND CROISSANT</text><text x="348" y="286" text-anchor="end">21.00</text>
<text x="146" y="302" font-size="10" fill="#7b7266">@ 5.25</text>
<text x="132" y="330">1 +SERVICE FEE</text><text x="348" y="330" text-anchor="end">4.50</text>
</g>
<line x1="132" y1="352" x2="348" y2="352" stroke="#8a8174" stroke-dasharray="4 4"/>
<g font-size="11" fill="#4a433a">
<text x="132" y="378">NET</text><text x="348" y="378" text-anchor="end">55.09</text>
<text x="132" y="396">INCL. TAX 8%</text><text x="348" y="396" text-anchor="end">4.41</text>
</g>
<text x="132" y="428" font-size="15" font-weight="700">TOTAL</text><text x="348" y="428" font-size="15" font-weight="700" text-anchor="end">59.50</text>
<line x1="132" y1="446" x2="348" y2="446" stroke="#8a8174" stroke-dasharray="4 4"/>
<text x="240" y="474" font-size="10" text-anchor="middle" fill="#6d6458">VISA ···· 4418  APPROVED</text>
<g transform="translate(150 492)" fill="#2b2620">
<rect x="0" width="2" height="26"/><rect x="4" width="1" height="26"/><rect x="7" width="3" height="26"/><rect x="12" width="1" height="26"/><rect x="15" width="2" height="26"/><rect x="20" width="1" height="26"/><rect x="23" width="3" height="26"/><rect x="28" width="2" height="26"/><rect x="32" width="1" height="26"/><rect x="35" width="2" height="26"/><rect x="40" width="3" height="26"/><rect x="45" width="1" height="26"/><rect x="48" width="2" height="26"/><rect x="53" width="1" height="26"/><rect x="56" width="3" height="26"/><rect x="61" width="2" height="26"/><rect x="66" width="1" height="26"/><rect x="69" width="3" height="26"/><rect x="74" width="1" height="26"/><rect x="77" width="2" height="26"/><rect x="82" width="3" height="26"/><rect x="87" width="1" height="26"/><rect x="90" width="2" height="26"/><rect x="95" width="1" height="26"/><rect x="98" width="3" height="26"/><rect x="103" width="2" height="26"/><rect x="108" width="1" height="26"/><rect x="111" width="3" height="26"/><rect x="116" width="2" height="26"/><rect x="121" width="1" height="26"/><rect x="124" width="2" height="26"/><rect x="129" width="3" height="26"/><rect x="134" width="1" height="26"/><rect x="137" width="2" height="26"/><rect x="142" width="1" height="26"/><rect x="145" width="3" height="26"/><rect x="150" width="2" height="26"/><rect x="155" width="1" height="26"/><rect x="158" width="3" height="26"/><rect x="163" width="1" height="26"/><rect x="166" width="2" height="26"/><rect x="171" width="3" height="26"/><rect x="176" width="1" height="26"/>
</g>
</g>
<ellipse cx="340" cy="428" rx="44" ry="20" fill="none" stroke="#1f4fbf" stroke-width="2.4" stroke-linecap="round" opacity="0.85" transform="rotate(-6 340 428)"/>
<path d="M300 452 q14 10 34 4" fill="none" stroke="#1f4fbf" stroke-width="2" stroke-linecap="round" opacity="0.8"/>
</g>
</svg>`;

const WHITEBOARD_SVG = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 640 440" width="640" height="440">
<defs>
<linearGradient id="wall" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#d9dde2"/><stop offset="1" stop-color="#b9bfc7"/></linearGradient>
<linearGradient id="bezel" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#f3f5f7"/><stop offset="0.5" stop-color="#a9b0b8"/><stop offset="1" stop-color="#e5e8eb"/></linearGradient>
<linearGradient id="board" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#ffffff"/><stop offset="0.45" stop-color="#f6f8fa"/><stop offset="1" stop-color="#e9edf1"/></linearGradient>
<linearGradient id="glare" x1="0" y1="0" x2="1" y2="0"><stop offset="0" stop-color="#fff" stop-opacity="0"/><stop offset="0.5" stop-color="#fff" stop-opacity="0.55"/><stop offset="1" stop-color="#fff" stop-opacity="0"/></linearGradient>
<filter id="soft" x="-10%" y="-10%" width="120%" height="130%"><feGaussianBlur stdDeviation="8"/></filter>
</defs>
<rect width="640" height="440" fill="url(#wall)"/>
<rect x="40" y="44" width="568" height="352" rx="8" fill="#4b5560" opacity="0.35" filter="url(#soft)"/>
<rect x="30" y="30" width="580" height="356" rx="8" fill="url(#bezel)"/>
<rect x="40" y="40" width="560" height="336" rx="3" fill="url(#board)"/>
<path d="M120 40 L260 40 L170 376 L30 376 Z" fill="url(#glare)" opacity="0.5"/>
<g fill="none" stroke-linecap="round" stroke-linejoin="round">
<path d="M64 112 C220 108 420 116 578 110" stroke="#2f3a48" stroke-width="2.6"/>
<path d="M236 78 C238 180 232 280 238 356" stroke="#2f3a48" stroke-width="2"/>
<path d="M340 78 C342 180 338 280 342 356" stroke="#2f3a48" stroke-width="2"/>
<path d="M412 78 C414 180 410 280 414 356" stroke="#2f3a48" stroke-width="2"/>
<path d="M484 78 C486 180 482 280 486 356" stroke="#2f3a48" stroke-width="2"/>
</g>
<g font-family="'Marker Felt', 'Chalkboard SE', 'Comic Sans MS', 'Segoe Print', cursive" fill="#2f3a48">
<text x="64" y="70" font-size="22" fill="#1d5fd1" font-weight="700">Q3 LAUNCH</text>
<text x="226" y="70" font-size="13" fill="#e0574a">budget = days × rate</text>
<g font-size="15" fill="#1d5fd1"><text x="66" y="102">Workstream</text><text x="250" y="102">Owner</text><text x="354" y="102">Days</text><text x="426" y="102">Rate</text><text x="500" y="102">Budget</text></g>
<g font-size="17">
<text x="66" y="150">Core Engine</text><text x="248" y="150">@maya</text><text x="366" y="150">4</text><text x="424" y="150">950</text>
<text x="66" y="206">Mobile Sync</text><text x="248" y="206">@kenji</text><text x="366" y="206">3</text><text x="424" y="206">900</text>
<text x="66" y="262">Design Polish</text><text x="248" y="262">@sofia</text><text x="366" y="262">2</text><text x="424" y="262">850</text>
<text x="66" y="318">Docs &amp; CLI</text><text x="248" y="318">@liam</text><text x="366" y="318">2</text><text x="424" y="318">800</text>
</g>
<g font-size="16" fill="#e0574a"><text x="500" y="150">3,800</text><text x="500" y="206">2,700</text><text x="500" y="262">1,700</text><text x="500" y="318">1,600</text></g>
<text x="498" y="356" font-size="18" fill="#e0574a" font-weight="700">9.8k</text>
</g>
<path d="M494 362 C520 372 560 366 584 356" fill="none" stroke="#e0574a" stroke-width="2.2" stroke-linecap="round"/>
<rect x="150" y="386" width="340" height="12" rx="3" fill="#9aa2ab"/>
<rect x="210" y="378" width="64" height="10" rx="5" fill="#1d5fd1"/>
<rect x="282" y="379" width="58" height="9" rx="4.5" fill="#2f3a48"/>
<rect x="348" y="379" width="58" height="9" rx="4.5" fill="#e0574a"/>
</svg>`;

const INVOICE_SVG = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 520 620" width="520" height="620">
<defs>
<linearGradient id="desk" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#3f4a43"/><stop offset="1" stop-color="#26302a"/></linearGradient>
<linearGradient id="card" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#ffffff"/><stop offset="1" stop-color="#f1efe9"/></linearGradient>
<filter id="drop" x="-20%" y="-20%" width="140%" height="140%"><feGaussianBlur stdDeviation="12"/></filter>
</defs>
<rect width="520" height="620" fill="url(#desk)"/>
<g transform="rotate(2.5 260 310)">
<rect x="78" y="62" width="364" height="500" rx="6" fill="#000" opacity="0.45" filter="url(#drop)" transform="translate(6 14)"/>
<rect x="78" y="56" width="364" height="500" rx="6" fill="url(#card)"/>
<rect x="78" y="56" width="364" height="10" rx="3" fill="#f2683c"/>
<g font-family="'Helvetica Neue', Helvetica, Arial, sans-serif" fill="#1f2328">
<path d="M110 104 l16 -16 l16 16 l-16 16 Z" fill="#f2683c"/><path d="M126 120 l-4 26" stroke="#1f2328" stroke-width="1.5"/>
<text x="152" y="102" font-size="16" font-weight="700">Kite Print Co.</text>
<text x="152" y="120" font-size="10" fill="#6b7078">Riso + offset studio · Portland</text>
<text x="410" y="102" font-size="18" font-weight="800" text-anchor="end" letter-spacing="2">INVOICE</text>
<text x="410" y="120" font-size="11" text-anchor="end" fill="#6b7078">#1048 · Dec 1, 2026</text>
<text x="110" y="168" font-size="9" fill="#8a8f96" letter-spacing="1.5">BILL TO</text>
<text x="110" y="184" font-size="12" font-weight="600">Offsite crew · Lisbon</text>
<line x1="110" y1="214" x2="410" y2="214" stroke="#1f2328" stroke-width="1.2"/>
<g font-size="9" fill="#8a8f96" letter-spacing="1"><text x="110" y="208">ITEM</text><text x="282" y="208" text-anchor="end">QTY</text><text x="346" y="208" text-anchor="end">UNIT</text><text x="410" y="208" text-anchor="end">AMOUNT</text></g>
<g font-size="12">
<text x="110" y="246">Event Badges</text><text x="282" y="246" text-anchor="end">40</text><text x="346" y="246" text-anchor="end">3.25</text><text x="410" y="246" text-anchor="end">130.00</text>
<line x1="110" y1="262" x2="410" y2="262" stroke="#e1e3e6"/>
<text x="110" y="290">Field Notebooks</text><text x="282" y="290" text-anchor="end">25</text><text x="346" y="290" text-anchor="end">9.50</text><text x="410" y="290" text-anchor="end">237.50</text>
<line x1="110" y1="306" x2="410" y2="306" stroke="#e1e3e6"/>
<text x="110" y="334">Die-Cut Stickers</text><text x="282" y="334" text-anchor="end">100</text><text x="346" y="334" text-anchor="end">0.85</text><text x="410" y="334" text-anchor="end">85.00</text>
<line x1="110" y1="350" x2="410" y2="350" stroke="#e1e3e6"/>
<text x="110" y="378" fill="#2b8a5a">Volume Credit</text><text x="282" y="378" text-anchor="end">1</text><text x="346" y="378" text-anchor="end">-25.00</text><text x="410" y="378" text-anchor="end" fill="#2b8a5a">-25.00</text>
</g>
<line x1="110" y1="402" x2="410" y2="402" stroke="#1f2328" stroke-width="1.2"/>
<text x="300" y="436" font-size="11" fill="#6b7078">Amount due</text>
<text x="410" y="438" font-size="20" font-weight="800" text-anchor="end">$427.50</text>
<rect x="110" y="470" width="120" height="26" rx="13" fill="none" stroke="#2b8a5a" stroke-width="1.6" transform="rotate(-6 170 483)"/>
<text x="170" y="488" font-size="11" font-weight="700" fill="#2b8a5a" text-anchor="middle" letter-spacing="2" transform="rotate(-6 170 483)">NET 15</text>
<text x="410" y="526" font-size="9" fill="#8a8f96" text-anchor="end">Thank you for printing with us.</text>
</g>
</g>
</svg>`;

const SAMPLE_SVGS: Readonly<Record<PhotoKind, string>> = {
  invoice: INVOICE_SVG,
  receipt: RECEIPT_SVG,
  whiteboard: WHITEBOARD_SVG,
};

/** Vector artwork for a sample photo. Plate stores it through a `blob:` URL. */
export const createSamplePhotoSvg = (id: PhotoKind) => SAMPLE_SVGS[id];

/**
 * Tracks the `blob:` URLs a page creates so it can revoke them together.
 * Plate's image schema rejects `data:image/svg+xml`, so sample art travels as
 * a blob too.
 */
export const createPhotoUrlStore = () => {
  const urls = new Set<string>();
  const samples = new Map<PhotoKind, string>();
  const create = (blob: Blob) => {
    const url = URL.createObjectURL(blob);
    urls.add(url);

    return url;
  };

  return {
    create,
    revokeAll: () => {
      for (const url of urls) URL.revokeObjectURL(url);
      urls.clear();
      samples.clear();
    },
    sample: (id: PhotoKind) => {
      const existing = samples.get(id);

      if (existing) return existing;

      const url = create(
        new Blob([createSamplePhotoSvg(id)], { type: 'image/svg+xml' })
      );
      samples.set(id, url);

      return url;
    },
  };
};

export const createScreenshotToTableInitialValue = () => [
  {
    children: [{ text: 'Offsite Expense Log' }],
    level: 2,
    type: 'heading',
  },
  {
    children: [
      {
        text: 'Drop a receipt or whiteboard photo to stream a calculated ledger table.',
      },
    ],
    type: 'paragraph',
  },
];

const createRowNode = (cells: readonly string[], header = false) => ({
  children: cells.map((text) => ({
    children: [{ children: [{ text }], type: 'paragraph' }],
    ...(header ? { header: true } : {}),
    type: 'tableCell',
  })),
  type: 'tableRow',
});

const createEmptyParagraph = () => ({
  children: [{ text: '' }],
  type: 'paragraph',
});

const isEmptyParagraph = (node: unknown) =>
  ElementApi.isElement(node) &&
  node.type === 'paragraph' &&
  NodeApi.string(node) === '';

export type PhotoExtraction = Readonly<{
  alt: string;
  imageId: string;
  table: ExtractedTable;
  tableId: string;
  url: string;
  width?: number;
}>;

/**
 * Inserts the heading, the photo and the table's header row as a new undo
 * batch. Each streamed row merges into it, so one undo removes the whole drop.
 */
export const beginPhotoTableExtraction = (
  editor: Editor,
  extraction: PhotoExtraction
) => {
  const children = editor.read.children();
  const endsWithEmptyParagraph = isEmptyParagraph(children.at(-1));
  const at = endsWithEmptyParagraph ? children.length - 1 : children.length;
  const { table } = extraction;

  editor.update((tx) => {
    tx.history.newBatch();
    tx.nodes.insert(
      [
        { children: [{ text: table.title }], level: 3, type: 'heading' },
        {
          alt: extraction.alt,
          children: [{ text: table.caption }],
          id: extraction.imageId,
          type: 'image',
          url: extraction.url,
          width: extraction.width ?? 132,
        },
        {
          children: [createRowNode(table.headers, true)],
          id: extraction.tableId,
          type: 'table',
        },
        ...(endsWithEmptyParagraph ? [] : [createEmptyParagraph()]),
      ],
      { at: [at] }
    );
  });
};

/** Appends one extracted row to the table, merged into the drop's undo batch. */
export const appendExtractedTableRow = (
  editor: Editor,
  tableId: string,
  cells: readonly string[]
) => {
  const entry = editor.read.nodes.byId(tableId);

  if (!entry || !ElementApi.isElement(entry.node)) return false;

  const at = [...entry.path, entry.node.children.length];

  editor.update((tx) => {
    tx.history.merge();
    tx.nodes.insert(createRowNode(cells), { at });
  });

  return true;
};

/** Keeps an empty paragraph after a table that ended up last, so the caret can leave it. */
export const ensureParagraphAfterTable = (editor: Editor, tableId: string) => {
  const entry = editor.read.nodes.byId(tableId);

  if (!entry || entry.path.length !== 1) return;
  if (entry.path[0] !== editor.read.children().length - 1) return;

  editor.update((tx) => {
    tx.history.merge();
    tx.nodes.insert(createEmptyParagraph(), { at: [entry.path[0] + 1] });
  });
};

export type ExtractionProgress = Readonly<{
  done: boolean;
  rowCount: number;
  total: number;
}>;

/**
 * Streams an extraction into the editor row by row and returns a cancel
 * function. The scan holds briefly before the first row so the sweep reads.
 */
export const streamPhotoTableExtraction = (
  editor: Editor,
  extraction: PhotoExtraction,
  {
    intervalMs = 260,
    leadMs = 340,
    onProgress,
  }: {
    intervalMs?: number;
    leadMs?: number;
    onProgress?: (progress: ExtractionProgress) => void;
  } = {}
) => {
  const { rows } = extraction.table;
  let timer: ReturnType<typeof setTimeout> | null = null;
  let rowCount = 0;

  beginPhotoTableExtraction(editor, extraction);
  onProgress?.({ done: rows.length === 0, rowCount, total: rows.length });

  const step = () => {
    timer = null;

    const row = rows[rowCount];

    if (!row || !appendExtractedTableRow(editor, extraction.tableId, row)) {
      onProgress?.({ done: true, rowCount, total: rows.length });

      return;
    }

    rowCount += 1;

    const done = rowCount >= rows.length;

    if (done) ensureParagraphAfterTable(editor, extraction.tableId);
    onProgress?.({ done, rowCount, total: rows.length });
    if (!done) timer = setTimeout(step, intervalMs);
  };

  if (rows.length > 0) timer = setTimeout(step, leadMs);

  return () => {
    if (timer !== null) clearTimeout(timer);
    timer = null;
  };
};

const KIND_KEYWORDS: ReadonlyArray<readonly [PhotoKind, RegExp]> = [
  ['whiteboard', /whiteboard|board|sprint|standup|retro|roadmap/iu],
  ['invoice', /invoice|quote|estimate|bill/iu],
  ['receipt', /receipt|caf[eé]|coffee|lunch|dinner|breakfast|restaurant/iu],
];

/** Picks the sample layout for a photo from its name, then its shape. */
export const classifyPhoto = ({
  aspectRatio,
  fileName,
}: {
  aspectRatio?: number | null;
  fileName: string;
}): PhotoKind => {
  const keyword = KIND_KEYWORDS.find(([, pattern]) => pattern.test(fileName));

  if (keyword) return keyword[0];
  if (!aspectRatio || !Number.isFinite(aspectRatio)) return 'receipt';
  if (aspectRatio >= 1.2) return 'whiteboard';
  if (aspectRatio <= 0.72) return 'receipt';

  return 'invoice';
};

/** `IMG_4821-team lunch.HEIC` -> `IMG 4821 Team Lunch`. */
export const titleFromFileName = (fileName: string) => {
  const words = fileName
    .replace(/\.[a-z0-9]{2,5}$/iu, '')
    .split(/[\s_.-]+/u)
    .filter(Boolean);

  if (words.length === 0) return 'Dropped photo';

  return words
    .map((word) => word[0].toUpperCase() + word.slice(1))
    .join(' ')
    .slice(0, 64);
};

/** Reads a loaded image's width / height, or `null` when the browser cannot. */
export const readImageAspectRatio = (url: string, timeoutMs = 1500) =>
  new Promise<number | null>((resolve) => {
    if (typeof Image === 'undefined') {
      resolve(null);

      return;
    }

    const image = new Image();
    const timer = setTimeout(() => resolve(null), timeoutMs);

    image.addEventListener('load', () => {
      clearTimeout(timer);
      resolve(
        image.naturalWidth > 0 && image.naturalHeight > 0
          ? image.naturalWidth / image.naturalHeight
          : null
      );
    });
    image.addEventListener('error', () => {
      clearTimeout(timer);
      resolve(null);
    });
    image.src = url;
  });

export type VisionConfig = Readonly<{
  apiKey: string;
  endpoint: string;
  model: string;
}>;

export const DEFAULT_VISION_ENDPOINT =
  'https://api.openai.com/v1/chat/completions';
export const DEFAULT_VISION_MODEL = 'gpt-4o-mini';

const VISION_PROMPT =
  'Read the table in this photo. Reply with JSON only: {"title": string, "headers": string[], "rows": string[][]}. Use 2-8 short headers. Every row has one string per header. Write plain numbers without currency symbols or thousands separators. When a column is the product of two others, write it as a formula such as "=qty * unit_price", naming columns by their lowercase header with spaces turned into underscores.';

const FORMULA_RE = /^=\s*[a-z][a-z0-9_]*(?:\s*[*+/-]\s*[a-z][a-z0-9_]*)+\s*$/u;

const readField = (value: unknown, key: string): unknown =>
  typeof value === 'object' && value !== null && key in value
    ? (value as Record<string, unknown>)[key]
    : undefined;

const readCellText = (value: unknown) => {
  if (typeof value === 'number' && Number.isFinite(value)) return String(value);
  if (typeof value !== 'string') return null;

  const text = value.trim();

  return text.length <= 80 ? text : null;
};

/**
 * Validates a vision model's JSON reply. Anything off-shape returns `null`,
 * including a formula richer than `=column op column`.
 */
export const parseVisionTable = (content: string): ExtractedTable | null => {
  let parsed: unknown;

  try {
    parsed = JSON.parse(content);
  } catch {
    return null;
  }

  const title = readCellText(readField(parsed, 'title'));
  const rawHeaders = readField(parsed, 'headers');
  const rawRows = readField(parsed, 'rows');

  if (!title || !Array.isArray(rawHeaders) || !Array.isArray(rawRows)) {
    return null;
  }
  if (rawHeaders.length < 2 || rawHeaders.length > 8) return null;
  if (rawRows.length === 0 || rawRows.length > 24) return null;

  const headers = rawHeaders.map(readCellText);

  if (headers.some((header) => !header || header.length > 40)) return null;

  const rows: string[][] = [];

  for (const rawRow of rawRows) {
    if (!Array.isArray(rawRow) || rawRow.length !== headers.length) {
      return null;
    }

    const cells = rawRow.map(readCellText);
    const row: string[] = [];

    for (const cell of cells) {
      if (cell === null) return null;
      if (cell.startsWith('=') && !FORMULA_RE.test(cell)) return null;
      row.push(cell);
    }

    rows.push(row);
  }

  return {
    caption: 'Read by vision model',
    headers: headers.map((header) => header ?? ''),
    rows,
    title,
  };
};

const isAllowedVisionEndpoint = (endpoint: string) => {
  try {
    const url = new URL(endpoint);

    return (
      url.protocol === 'https:' ||
      (url.protocol === 'http:' &&
        (url.hostname === 'localhost' || url.hostname === '127.0.0.1'))
    );
  } catch {
    return false;
  }
};

/** Encodes an image as a base64 `data:` URL for a vision request body. */
export const fileToDataUrl = async (file: Blob) => {
  const bytes = new Uint8Array(await file.arrayBuffer());
  let binary = '';

  for (let index = 0; index < bytes.length; index += 0x80_00) {
    binary += String.fromCharCode(...bytes.subarray(index, index + 0x80_00));
  }

  return `data:${file.type || 'image/png'};base64,${btoa(binary)}`;
};

/** Sends a photo to an OpenAI-compatible chat endpoint and validates the table it returns. */
export const requestVisionTable = async (
  config: VisionConfig,
  imageDataUrl: string,
  fetchImpl: typeof fetch = fetch
): Promise<ExtractedTable | null> => {
  if (!isAllowedVisionEndpoint(config.endpoint)) return null;

  const response = await fetchImpl(config.endpoint, {
    body: JSON.stringify({
      messages: [
        {
          content: [
            { text: VISION_PROMPT, type: 'text' },
            { image_url: { url: imageDataUrl }, type: 'image_url' },
          ],
          role: 'user',
        },
      ],
      model: config.model || DEFAULT_VISION_MODEL,
      response_format: { type: 'json_object' },
      temperature: 0,
    }),
    headers: {
      Authorization: `Bearer ${config.apiKey}`,
      'Content-Type': 'application/json',
    },
    method: 'POST',
  });

  if (!response.ok) return null;

  const payload: unknown = await response.json();
  const choices = readField(payload, 'choices');
  const content = Array.isArray(choices)
    ? readField(readField(choices[0], 'message'), 'content')
    : undefined;

  return typeof content === 'string' ? parseVisionTable(content) : null;
};

export type DroppedPhotoResult = Readonly<{
  kind: PhotoKind;
  notice: string | null;
  source: 'offline' | 'vision';
  table: ExtractedTable;
}>;

const MAX_VISION_BYTES = 8 * 1024 * 1024;

/**
 * Builds the table for a dropped, pasted or picked photo. Offline it picks a
 * layout from the file name and shape; with a vision key it asks the model and
 * falls back to the offline table when the request or its reply fails.
 */
export const extractFromDroppedFile = async (
  file: File,
  {
    aspectRatio,
    fetchImpl,
    vision,
  }: {
    aspectRatio?: number | null;
    fetchImpl?: typeof fetch;
    vision?: VisionConfig | null;
  } = {}
): Promise<DroppedPhotoResult> => {
  const kind = classifyPhoto({ aspectRatio, fileName: file.name });
  const offline = {
    ...SAMPLE_PHOTOS[kind].table,
    caption: file.name || 'Pasted photo',
    title: titleFromFileName(file.name),
  };

  if (!vision?.apiKey.trim()) {
    return { kind, notice: null, source: 'offline', table: offline };
  }
  if (file.size > MAX_VISION_BYTES) {
    return {
      kind,
      notice: 'Photo is over 8 MB, so it was read offline.',
      source: 'offline',
      table: offline,
    };
  }

  try {
    const table = await requestVisionTable(
      vision,
      await fileToDataUrl(file),
      fetchImpl
    );

    if (table) {
      return {
        kind,
        notice: null,
        source: 'vision',
        table: { ...table, caption: file.name || table.caption },
      };
    }
  } catch {
    // Network and CORS failures fall through to the offline table.
  }

  return {
    kind,
    notice: 'Vision request failed, so the photo was read offline.',
    source: 'offline',
    table: offline,
  };
};

export type NeutralizedCell = Readonly<{ original: string; safe: string }>;

export type SafeCsvReport = Readonly<{
  csv: string;
  fileName: string;
  neutralizedCells: readonly NeutralizedCell[];
  rowCount: number;
  title: string;
}>;

const unquoteCsv = (field: string) =>
  field.startsWith('"') && field.endsWith('"')
    ? field.slice(1, -1).replaceAll('""', '"')
    : field;

/**
 * Exports the chosen (or latest) table as OWASP CWE-1236 safe CSV and lists
 * each text cell whose formula-like lead was neutralized with `'`.
 */
export const buildDocumentSafeCsv = (
  editor: Editor,
  tableId?: string | null
): SafeCsvReport | null => {
  const children = editor.read.children();
  let index = -1;

  for (let at = children.length - 1; at >= 0; at -= 1) {
    const node = children[at];

    if (!ElementApi.isElement(node) || node.type !== 'table') continue;
    if (index === -1) index = at;
    if (!tableId || node.id === tableId) {
      index = at;
      break;
    }
  }

  const table = children[index];

  if (!ElementApi.isElement(table)) return null;

  const evaluation = evaluateLedgerTable(table);
  const neutralizedCells: NeutralizedCell[] = [];

  for (const row of evaluation.rows) {
    for (const cell of row) {
      const text = cell.isHeader ? cell.rawText : cell.value;

      if (typeof text !== 'string') continue;

      const safe = unquoteCsv(sanitizeSpreadsheetCell(text));

      if (safe !== text) neutralizedCells.push({ original: text, safe });
    }
  }

  let title = 'Extracted table';

  for (let at = index - 1; at >= 0; at -= 1) {
    const node = children[at];

    if (ElementApi.isElement(node) && node.type === 'heading') {
      title = NodeApi.string(node) || title;
      break;
    }
  }

  const slug =
    title
      .toLowerCase()
      .replace(/[^a-z0-9]+/gu, '-')
      .replace(/^-|-$/gu, '') || 'table';

  return {
    csv: exportLedgerCsv(evaluation, { includeSummaries: true }),
    fileName: `${slug}.csv`,
    neutralizedCells,
    rowCount: Math.max(0, evaluation.rowCount - 1),
    title,
  };
};
