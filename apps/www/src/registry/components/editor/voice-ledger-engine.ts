import { ElementApi, NodeApi, type Path } from 'platejs';
import { AuthoredPlugin } from 'platejs/authored';
import type { Editor } from 'platejs/react';

/** One ledger edit lowered from a spoken clause. */
export type VoiceLedgerOp =
  | Readonly<{
      category: string;
      item: string;
      kind: 'add';
      qty: number;
      unitPrice: number;
    }>
  | Readonly<{
      field: 'qty' | 'unitPrice';
      kind: 'update';
      targetQuery: string;
      value: number;
    }>
  | Readonly<{ kind: 'remove'; targetQuery: string }>;

/** A parsed op and the transcript offset where its clause ends. */
export type VoiceLedgerClause = Readonly<{ end: number; op: VoiceLedgerOp }>;

/** A pre-recorded spoken take for playback without a microphone. */
export type VoiceLedgerTake = Readonly<{
  id: string;
  label: string;
  transcript: string;
}>;

/** The ledger cell a streaming step is filling. */
export type VoiceLedgerCell = Readonly<{ col: number; rowId: string }>;

/** How a row's pending voice changes read on its review badge. */
export type VoiceRowStatus = 'added' | 'edited' | 'removed';

export const VOICE_LEDGER_TABLE_ID = 'voice-ledger';

export const VOICE_LEDGER_TAKES: readonly VoiceLedgerTake[] = [
  {
    id: 'dinner-taxis',
    label: 'Team dinner & taxis',
    transcript:
      'Uh, add three ramen bowls at eighteen fifty for meals, two airport taxis at sixty-four dollars for travel, and four matcha lattes at six twenty-five.',
  },
  {
    id: 'restock',
    label: 'Inventory restock',
    transcript:
      'Restock twelve USB-C hubs at thirty-nine ninety under gear, plus five mechanical keyboards at one twenty-nine each.',
  },
  {
    id: 'fix-qty',
    label: 'Fix qty & cut adapter',
    transcript:
      'Actually bump the Shinkansen tickets to six, and remove the studio projector adapter.',
  },
];

const UNITS: Readonly<Record<string, number>> = {
  eight: 8,
  eighteen: 18,
  eleven: 11,
  fifteen: 15,
  five: 5,
  four: 4,
  fourteen: 14,
  nine: 9,
  nineteen: 19,
  one: 1,
  seven: 7,
  seventeen: 17,
  six: 6,
  sixteen: 16,
  ten: 10,
  thirteen: 13,
  three: 3,
  twelve: 12,
  two: 2,
  zero: 0,
};

const TENS: Readonly<Record<string, number>> = {
  eighty: 80,
  fifty: 50,
  forty: 40,
  ninety: 90,
  seventy: 70,
  sixty: 60,
  thirty: 30,
  twenty: 20,
};

const CATEGORY_ALIASES: Readonly<Record<string, string>> = {
  dining: 'Meals',
  equipment: 'Gear',
  food: 'Meals',
  gear: 'Gear',
  hardware: 'Gear',
  meal: 'Meals',
  meals: 'Meals',
  misc: 'Misc',
  miscellaneous: 'Misc',
  other: 'Misc',
  software: 'Software',
  subscription: 'Software',
  subscriptions: 'Software',
  supplies: 'Supplies',
  transport: 'Travel',
  travel: 'Travel',
};

const CATEGORY_KEYWORDS: ReadonlyArray<readonly [string, RegExp]> = [
  [
    'Travel',
    /\b(?:taxi|cab|uber|lyft|train|shinkansen|flight|airfare|hotel|ticket|metro|subway|bus|fare|parking|rail|toll)/iu,
  ],
  [
    'Meals',
    /\b(?:ramen|dinner|lunch|breakfast|coffee|latte|matcha|tea|sushi|meal|snack|beer|drink|croissant|bento|pizza|udon|soba|donut|water)/iu,
  ],
  [
    'Software',
    /\b(?:license|subscription|saas|software|seat|plan|domain|hosting)/iu,
  ],
  [
    'Gear',
    /\b(?:hub|keyboard|adapter|cable|monitor|mouse|projector|charger|laptop|headphone|camera|mic|microphone|dongle|ssd|drive|tripod|speaker|stand)/iu,
  ],
  [
    'Supplies',
    /\b(?:notebook|pen|marker|sticker|paper|tape|badge|post-it|sticky|folder|lanyard|battery|batteries|envelope|printer)/iu,
  ],
];

const OP_START =
  /^(?:\$?\d|a\b|an\b|remove|delete|drop|cut|scratch|take out|get rid|bump|change|set|make|update|raise|lower|increase|decrease|add|log|put down|restock)/iu;

const FILLER =
  /^(?:uh+m?|um+|erm?|so|okay|ok|oh|actually|also|and|plus|then|please|let'?s|go ahead and|can you|could you|i need to|we need to|i want to|add|log|restock|put down|record|i bought|we bought|we got|i got)\b[\s,]*/iu;

const REMOVE =
  /^(?:remove|delete|drop|cut|scratch|take out|get rid of|nix)\s+(?:the\s+|that\s+|those\s+|our\s+)?(.+)$/iu;

const UPDATE =
  /^(?:bump|change|set|make|update|raise|lower|increase|decrease|fix)\s+(?:the\s+)?(.+?)\s+(?:to|=)\s+(.+)$/iu;

const CATEGORY_TAIL =
  /\s+(?:for|under|in|as|on)\s+(?:the\s+)?([a-z]+)\s*(?:each|apiece)?$/iu;

const words = (text: string) =>
  text
    .toLowerCase()
    .replaceAll(/[$,]/gu, (match) => (match === '$' ? '$ ' : ' '))
    .split(/\s+/u)
    .flatMap((token) => {
      const parts = token.split('-');

      return parts.length === 2 && parts[0] in TENS && (parts[1] ?? '') in UNITS
        ? parts
        : [token];
    })
    .filter(Boolean);

/** Reads a spoken 0–99 number at `index`, such as `sixty four` or `18`. */
const readSmall = (tokens: readonly string[], index: number) => {
  const token = tokens[index];

  if (token === undefined) return null;
  if (/^\d+(?:\.\d+)?x?$/u.test(token)) {
    return { next: index + 1, value: Number.parseFloat(token) };
  }
  if (token in TENS) {
    const unit = UNITS[tokens[index + 1] ?? ''];

    return unit !== undefined && unit < 10
      ? { next: index + 2, value: (TENS[token] ?? 0) + unit }
      : { next: index + 1, value: TENS[token] ?? 0 };
  }
  if (token in UNITS) return { next: index + 1, value: UNITS[token] ?? 0 };

  return null;
};

const readQuantity = (tokens: readonly string[]) => {
  let index = 0;
  let value: number | null = null;

  if (tokens[0] === 'a' || tokens[0] === 'an') {
    value = 1;
    index = 1;
  } else {
    const small = readSmall(tokens, 0);

    if (small) {
      ({ next: index, value } = small);
      if (tokens[index] === 'hundred') {
        const rest = readSmall(tokens, index + 1);

        value = value * 100 + (rest?.value ?? 0);
        index = rest?.next ?? index + 1;
      }
    }
  }
  if (tokens[index] === 'dozen') {
    value = (value ?? 1) * 12;
    index += 1;
  }
  if (tokens[index] === 'x' || tokens[index] === 'of') index += 1;

  return value === null ? null : { next: index, value };
};

/**
 * Reads a spoken price: `$18.50`, `64 dollars`, `eighteen fifty` (18.50),
 * `six twenty-five` (6.25), `one twenty-nine` (129) or `eighteen point five`.
 */
export const parseSpokenPrice = (text: string): number | null => {
  const tokens = words(text).filter(
    (token) =>
      !['$', 'dollars', 'dollar', 'bucks', 'each', 'apiece', 'usd'].includes(
        token
      )
  );
  const first = readSmall(tokens, 0);

  if (!first) return null;

  let { value } = first;
  let index = first.next;

  if (tokens[index] === 'hundred') {
    const rest = readSmall(tokens, index + 1);

    return value * 100 + (rest?.value ?? 0);
  }
  if (tokens[index] === 'point') {
    const decimals = tokens
      .slice(index + 1)
      .map((token) => UNITS[token] ?? (/^\d$/u.test(token) ? token : null))
      .filter((digit) => digit !== null)
      .join('');

    return decimals ? Number.parseFloat(`${value}.${decimals}`) : value;
  }
  if (tokens[index] === 'and') index += 1;
  if (tokens[index] === 'oh') {
    const cents = readSmall(tokens, index + 1);

    return cents ? value + cents.value / 100 : value;
  }

  const second = readSmall(tokens, index);

  if (!second || /\d/u.test(tokens[0] ?? '')) return value;
  if (tokens[second.next] === 'cents') return value + second.value / 100;
  // "one twenty-nine" is how people say $129; "six twenty-five" is $6.25.
  if (value === 1 && second.value >= 10) return 100 + second.value;

  value += second.value / 100;

  return Math.round(value * 100) / 100;
};

const capitalize = (text: string) =>
  text.charAt(0).toUpperCase() + text.slice(1);

const inferCategory = (item: string) =>
  CATEGORY_KEYWORDS.find(([, pattern]) => pattern.test(item))?.[0] ?? 'Misc';

const stripFiller = (clause: string) => {
  let rest = clause.trim();
  let previous = '';

  while (rest !== previous) {
    previous = rest;
    rest = rest.replace(FILLER, '').trim();
  }

  return rest.replace(/[.!?\s]+$/u, '');
};

const parseAdd = (clause: string): VoiceLedgerOp | null => {
  let body = clause;
  let category: string | null = null;
  const tail = CATEGORY_TAIL.exec(body);
  const alias = tail ? CATEGORY_ALIASES[tail[1]?.toLowerCase() ?? ''] : null;

  if (tail && alias) {
    category = alias;
    body = body.slice(0, tail.index);
  }
  body = body.replace(/\s+(?:each|apiece|a piece|per unit)$/iu, '');

  const at = /\s(?:at|@|for)\s+(?=\$|\d|[a-z]+(?:-[a-z]+)?\b)/giu;
  let split = -1;
  let splitEnd = -1;

  for (const match of body.matchAll(at)) {
    if (parseSpokenPrice(body.slice(match.index + match[0].length)) !== null) {
      split = match.index;
      splitEnd = match.index + match[0].length;
    }
  }

  const head = split === -1 ? body : body.slice(0, split);
  const unitPrice =
    split === -1
      ? parseSpokenPrice(
          /\$\S+|\d+(?:\.\d+)?\s+dollars?/u.exec(body)?.[0] ?? ''
        )
      : parseSpokenPrice(body.slice(splitEnd));
  const headWords = head.trim().split(/\s+/u);
  const quantity = readQuantity(words(head));
  const itemWords = headWords.slice(
    quantity ? countSourceWords(headWords, quantity.next) : 0
  );
  const item = itemWords
    .join(' ')
    .replace(/\$\S+|\d+(?:\.\d+)?\s+dollars?/u, '')
    .trim();

  if (!item || unitPrice === null) return null;

  return {
    category: category ?? inferCategory(item),
    item: capitalize(item),
    kind: 'add',
    qty: quantity?.value ?? 1,
    unitPrice,
  };
};

/** Maps a count of normalized number tokens back to source words. */
const countSourceWords = (source: readonly string[], tokenCount: number) => {
  let consumed = 0;
  let index = 0;

  while (consumed < tokenCount && index < source.length) {
    consumed += words(source[index] ?? '').length;
    index += 1;
  }

  return index;
};

const parseClause = (raw: string): VoiceLedgerOp | null => {
  const clause = stripFiller(raw);

  if (!clause) return null;

  const remove = REMOVE.exec(clause);

  if (remove?.[1]) return { kind: 'remove', targetQuery: remove[1] };

  const update = UPDATE.exec(clause);

  if (update?.[1] && update[2]) {
    const field = /\b(?:price|cost|rate)\b|\$|dollars?|\./iu.test(
      `${update[1]} ${update[2]}`
    )
      ? 'unitPrice'
      : 'qty';
    const value =
      field === 'qty'
        ? readQuantity(words(update[2]))?.value
        : parseSpokenPrice(update[2]);
    const targetQuery = update[1]
      .replaceAll(
        /\b(?:qty|quantity|count|unit price|price|cost|rate)\b/giu,
        ''
      )
      .replaceAll(/'s\b/gu, '')
      .trim();

    if (value !== undefined && value !== null && targetQuery) {
      return { field, kind: 'update', targetQuery, value };
    }
  }

  return parseAdd(clause);
};

/**
 * Splits messy spoken English into ledger ops: adds, quantity or price
 * updates, and row removals. Clauses split on punctuation and on
 * `and`/`plus`/`also`/`then` when a new op follows.
 */
export const parseVoiceLedger = (
  transcript: string
): readonly VoiceLedgerClause[] => {
  const clauses: VoiceLedgerClause[] = [];
  const boundary = /[,;!?]|\.(?!\d)|\s(?:and|plus|also|then)\s(?=\S)/giu;
  let start = 0;

  const flush = (end: number) => {
    const op = parseClause(transcript.slice(start, end));

    if (op) clauses.push({ end, op });
  };

  for (const match of transcript.matchAll(boundary)) {
    const after = transcript.slice(match.index + match[0].length).trimStart();
    const isConnector = match[0].trim().length > 1;

    if (isConnector && !OP_START.test(stripFiller(after))) continue;
    flush(match.index);
    start = match.index + match[0].length;
  }
  flush(transcript.length);

  return clauses;
};

export const formatUsd = (value: number) =>
  `$${value.toLocaleString('en-US', { maximumFractionDigits: 2, minimumFractionDigits: 2 })}`;

const formatQty = (value: number) =>
  Number.isInteger(value)
    ? String(value)
    : String(Math.round(value * 100) / 100);

/** The short chip label for a parsed op, such as `+3 Ramen bowls`. */
export const describeVoiceLedgerOp = (op: VoiceLedgerOp) => {
  if (op.kind === 'add') return `+${formatQty(op.qty)} ${op.item}`;
  if (op.kind === 'remove') return `− ${capitalize(op.targetQuery)}`;

  return `${capitalize(op.targetQuery)} → ${
    op.field === 'qty' ? formatQty(op.value) : formatUsd(op.value)
  }`;
};

const LEDGER_HEADERS = ['Item', 'Category', 'Qty', 'Unit Price', 'Total'];
const TOTAL_FORMULA = '=qty * unit_price';

const createRow = (
  rowId: string,
  cells: readonly string[],
  header = false
) => ({
  children: cells.map((text, col) => ({
    children: [{ children: [{ text }], type: 'paragraph' }],
    ...(header ? { header: true } : {}),
    id: `${rowId}-c${col}`,
    type: 'tableCell',
  })),
  id: rowId,
  type: 'tableRow',
});

/** Tokyo offsite ledger with two accepted rows and a trailing paragraph. */
export const createVoiceLedgerInitialValue = () => [
  {
    children: [{ text: 'Tokyo Offsite · Expense Ledger' }],
    id: 'voice-ledger-title',
    level: 2,
    type: 'heading',
  },
  {
    children: [
      {
        text: 'Hold Space to speak expenses or inventory items, or tap a spoken take below to fill the ledger cell by cell.',
      },
    ],
    id: 'voice-ledger-intro',
    type: 'paragraph',
  },
  {
    children: [
      createRow('voice-ledger-head', LEDGER_HEADERS, true),
      createRow('voice-row-shinkansen', [
        'Shinkansen tickets (Tokyo–Kyoto)',
        'Travel',
        '4',
        '$94.50',
        TOTAL_FORMULA,
      ]),
      createRow('voice-row-adapter', [
        'Studio projector adapter',
        'Gear',
        '2',
        '$48.00',
        TOTAL_FORMULA,
      ]),
    ],
    columnWidths: [244, 92, 66, 98, 156],
    id: VOICE_LEDGER_TABLE_ID,
    type: 'table',
  },
  { children: [{ text: '' }], id: 'voice-ledger-tail', type: 'paragraph' },
];

const normalizeWords = (text: string) =>
  text
    .toLowerCase()
    .replaceAll(/[^a-z0-9\s]/gu, ' ')
    .split(/\s+/u)
    .filter((word) => word.length > 1 && word !== 'the')
    .map((word) => (word.length > 3 ? word.replace(/s$/u, '') : word));

const readTable = (editor: Editor) => {
  const entry = editor.read.nodes.byId(VOICE_LEDGER_TABLE_ID);

  return entry && ElementApi.isElement(entry.node) ? entry : null;
};

/** Finds the body row whose Item cell best matches a spoken phrase. */
const findRow = (editor: Editor, query: string) => {
  const table = readTable(editor);

  if (!table) return null;

  const wanted = normalizeWords(query);
  let best: Readonly<{
    path: Path;
    row: (typeof table.node.children)[number];
    rowId: string;
    score: number;
  }> | null = null;

  for (const [index, row] of table.node.children.entries()) {
    if (index === 0 || !ElementApi.isElement(row) || !row.id) continue;

    const item = row.children[0];
    const have = new Set(normalizeWords(item ? NodeApi.string(item) : ''));
    const hits = wanted.filter((word) => have.has(word)).length;
    const score = wanted.length > 0 ? hits / wanted.length : 0;

    if (score > 0.34 && (!best || score > best.score)) {
      best = {
        path: [...table.path, index],
        row,
        rowId: String(row.id),
        score,
      };
    }
  }

  return best;
};

/** One timed edit of a streamed take; returns the cell it touched. */
export type VoiceLedgerStep = (
  editor: Editor,
  first: boolean
) => VoiceLedgerCell | null;

let stepNonce = 0;

/**
 * Lowers one op into timed proposal steps. An add inserts an empty row, then
 * fills its five cells one by one under a single change id, so the row reads
 * and decides as one suggestion.
 */
export const planVoiceLedgerSteps = (
  op: VoiceLedgerOp
): readonly VoiceLedgerStep[] => {
  stepNonce += 1;

  const nonce = `${Date.now().toString(36)}-${stepNonce}`;

  if (op.kind === 'add') {
    const rowId = `voice-row-${nonce}`;
    const changeId = `voice:${rowId}`;
    const reason = `Voice: ${formatQty(op.qty)}× ${op.item} (${formatUsd(op.unitPrice)})`;
    const values = [
      op.item,
      op.category,
      formatQty(op.qty),
      formatUsd(op.unitPrice),
      TOTAL_FORMULA,
    ];
    const data = { reason, voice: 'added' as const };

    return [
      (editor, first) => {
        const table = readTable(editor);

        if (!table) return null;
        editor.update((tx) => {
          if (first) tx.history.newBatch();
          else tx.history.merge();
          tx.plugin(AuthoredPlugin).propose({ changeId, data });
          tx.nodes.insert(
            createRow(
              rowId,
              values.map(() => '')
            ),
            { at: [...table.path, table.node.children.length] }
          );
        });

        return { col: 0, rowId };
      },
      ...values.map((value, col): VoiceLedgerStep => (editor) => {
        const cell = editor.read.nodes.byId(`${rowId}-c${col}`);

        if (!cell) return null;
        editor.update((tx) => {
          tx.history.merge();
          tx.plugin(AuthoredPlugin).propose({ changeId, data });
          tx.text.insert(value, {
            at: { offset: 0, path: [...cell.path, 0, 0] },
          });
        });

        return { col, rowId };
      }),
    ];
  }

  if (op.kind === 'remove') {
    return [
      (editor, first) => {
        const row = findRow(editor, op.targetQuery);

        if (!row) return null;
        editor.update((tx) => {
          if (first) tx.history.newBatch();
          else tx.history.merge();
          tx.plugin(AuthoredPlugin).propose({
            changeId: `voice:remove-${nonce}`,
            data: {
              reason: `Voice: remove ${capitalize(op.targetQuery)}`,
              voice: 'removed',
            },
          });
          tx.nodes.remove({ at: row.path });
        });

        return { col: 0, rowId: row.rowId };
      },
    ];
  }

  return [
    (editor, first) => {
      const row = findRow(editor, op.targetQuery);
      const col = op.field === 'qty' ? 2 : 3;
      const text =
        op.field === 'qty' ? formatQty(op.value) : formatUsd(op.value);

      const cell =
        row && ElementApi.isElement(row.row) ? row.row.children[col] : null;
      const paragraph =
        cell && ElementApi.isElement(cell) ? cell.children[0] : null;

      if (!row || !paragraph || !ElementApi.isElement(paragraph)) return null;

      const lastIndex = paragraph.children.length - 1;
      const last = paragraph.children[lastIndex];
      const textPath = [...row.path, col, 0];
      const end = {
        offset: last ? NodeApi.string(last).length : 0,
        path: [...textPath, lastIndex],
      };

      // Insert before deleting: the delete splits the old text, which would
      // move an insert point computed afterward.
      editor.update((tx) => {
        if (first) tx.history.newBatch();
        else tx.history.merge();
        tx.plugin(AuthoredPlugin).propose({
          changeId: `voice:edit-${nonce}`,
          data: {
            reason: `Voice: ${capitalize(op.targetQuery)} ${op.field === 'qty' ? 'qty' : 'price'} → ${text}`,
            voice: 'edited',
          },
        });
        tx.text.insert(text, { at: end });
        tx.text.delete({
          at: { anchor: { offset: 0, path: [...textPath, 0] }, focus: end },
        });
      });

      return { col, rowId: row.rowId };
    },
  ];
};

/** Reads how a row's pending changes should label its review badge. */
export const readVoiceRowStatus = (
  editor: Editor,
  rowId: string
): VoiceRowStatus | null => {
  const authored = editor.plugin(AuthoredPlugin);
  const entry = editor.read.nodes.byId(rowId);

  if (!authored.installed || !entry) return null;

  const changes = authored.read.changes({ at: entry.path, limit: 50 }).items;

  if (changes.length === 0) return null;
  if (changes.some((change) => change.data?.voice === 'removed')) {
    return 'removed';
  }
  if (changes.some((change) => change.data?.voice === 'added')) return 'added';

  return 'edited';
};

/** Accepts or rejects every pending change inside one ledger row. */
export const decideVoiceRow = (
  editor: Editor,
  rowId: string,
  action: 'accept' | 'reject'
) => {
  const authored = editor.plugin(AuthoredPlugin);
  const entry = editor.read.nodes.byId(rowId);

  if (!authored.installed || !entry) return false;

  const changes = authored.read.changes({ at: entry.path, limit: 50 }).items;

  if (changes.length === 0) return false;

  const outcome = editor.update.result((tx) =>
    tx.plugin(AuthoredPlugin).decide([{ action, changes }])
  );

  return outcome.status !== 'refused' && outcome.value?.status === 'applied';
};
