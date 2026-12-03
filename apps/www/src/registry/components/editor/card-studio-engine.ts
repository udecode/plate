/**
 * Pure zero-import engine for Physical Card Studio (`/blocks/card-studio-demo`).
 *
 * Owns print geometry (`A6`, `5x7`, `Bifold 10x7`), 250-recipient CSV mail-merge,
 * word-level AI tone/language/voice diff computation, group-signing ink strokes,
 * and a zero-dependency binary PDF 1.4 print-ready generator with `/MediaBox`,
 * `/BleedBox`, `/TrimBox`, registration crop marks, and vector ink paths.
 */

export type CardView = 'back' | 'cover' | 'inside';

export type CardFormatId = '5x7' | 'a6' | 'bifold';

export type FulfillmentRailId = 'gelato' | 'iridesse' | 'lob' | 'postgrid';

export type SpotInkId = 'clear' | 'gold' | 'none' | 'pink' | 'silver' | 'white';

export type SpotInkSpec = Readonly<{
  accentColor: string;
  cmykFallback: readonly [number, number, number, number];
  fieryName: string;
  id: SpotInkId;
  isClearGloss: boolean;
  isMetallic: boolean;
  label: string;
  pdfName: string;
  shimmerColor: string;
  shortLabel: string;
  swatchBackground: string;
}>;

export type CoverThemeId = 'botanical' | 'linen' | 'midnight' | 'terracotta';

export type CoverStickerId = 'airmail' | 'postmark' | 'star' | 'wax';

export type LetterFontId = 'editorial' | 'handwriting' | 'sans' | 'typewriter';

export type LetterToneId =
  | 'executive'
  | 'french'
  | 'japanese'
  | 'original'
  | 'playful'
  | 'spanish'
  | 'warm';

export type CardFormatSpec = Readonly<{
  bleedIn: number;
  bleedMm: number;
  bleedPt: number;
  dpi: 300;
  id: CardFormatId;
  label: string;
  pxHeightWithBleed: number;
  pxWidthWithBleed: number;
  safeIn: number;
  shortLabel: string;
  trimHeightIn: number;
  trimHeightMm: number;
  trimHeightPt: number;
  trimWidthIn: number;
  trimWidthMm: number;
  trimWidthPt: number;
}>;

export type FulfillmentRailSpec = Readonly<{
  bleedNote: string;
  endpoint: string;
  id: FulfillmentRailId;
  label: string;
  postalClearZone: string;
}>;

export type CoverThemeSpec = Readonly<{
  accent: string;
  accentHex: readonly [number, number, number];
  bgHex: readonly [number, number, number];
  id: CoverThemeId;
  inkHex: readonly [number, number, number];
  label: string;
  mutedHex: readonly [number, number, number];
  swatchClass: string;
}>;

export type CoverStickerSpec = Readonly<{
  id: CoverStickerId;
  label: string;
}>;

export type InkPoint = Readonly<{
  x: number;
  y: number;
}>;

export type InkStroke = Readonly<{
  color: string;
  id: string;
  points: readonly InkPoint[];
  width: number;
}>;

export type GroupSigner = Readonly<{
  color: string;
  id: string;
  initials: string;
  name: string;
  note: string;
  role: string;
  signed: boolean;
  strokes: readonly InkStroke[];
}>;

export type RecipientRecord = Readonly<{
  addressLine: string;
  city: string;
  company: string;
  country: string;
  firstName: string;
  index: number;
  lastName: string;
  milestone: string;
  postalCode: string;
  psNote: string;
  role: string;
}>;

export type WordDiffSegment = Readonly<{
  kind: 'delete' | 'equal' | 'insert';
  text: string;
}>;

export type VoiceTakeSpec = Readonly<{
  id: string;
  label: string;
  spokenTranscript: string;
  targetBody: string;
}>;

export type PrintPdfInput = Readonly<{
  coverSubtitle: string;
  coverTheme: CoverThemeId;
  coverTitle: string;
  format: CardFormatId;
  includeBleedAndMarks: boolean;
  letterBody: string;
  letterClosing: string;
  letterSalutation: string;
  rail: FulfillmentRailId;
  recipient: RecipientRecord;
  signers: readonly GroupSigner[];
  spotInk?: SpotInkId;
  stickers: readonly CoverStickerId[];
  totalRecipients: number;
  userStrokes: readonly InkStroke[];
}>;

export type PrintPreflightSummary = Readonly<{
  bleedLabel: string;
  byteLength: number;
  dpi: 300;
  filename: string;
  formatLabel: string;
  pageCount: number;
  pixelDimensions: string;
  railLabel: string;
  recipientLabel: string;
  spotInkLabel: string;
  trimDimensions: string;
}>;

const PT_PER_INCH = 72;
const MM_PER_INCH = 25.4;

function makeFormatSpec(input: {
  bleedIn: number;
  id: CardFormatId;
  label: string;
  safeIn: number;
  shortLabel: string;
  trimHeightIn: number;
  trimWidthIn: number;
}): CardFormatSpec {
  const { bleedIn, id, label, safeIn, shortLabel, trimHeightIn, trimWidthIn } =
    input;
  const dpi = 300 as const;

  return {
    bleedIn,
    bleedMm: Number((bleedIn * MM_PER_INCH).toFixed(1)),
    bleedPt: Number((bleedIn * PT_PER_INCH).toFixed(2)),
    dpi,
    id,
    label,
    pxHeightWithBleed: Math.round((trimHeightIn + bleedIn * 2) * dpi),
    pxWidthWithBleed: Math.round((trimWidthIn + bleedIn * 2) * dpi),
    safeIn,
    shortLabel,
    trimHeightIn,
    trimHeightMm: Number((trimHeightIn * MM_PER_INCH).toFixed(1)),
    trimHeightPt: Number((trimHeightIn * PT_PER_INCH).toFixed(2)),
    trimWidthIn,
    trimWidthMm: Number((trimWidthIn * MM_PER_INCH).toFixed(1)),
    trimWidthPt: Number((trimWidthIn * PT_PER_INCH).toFixed(2)),
  };
}

export const CARD_FORMATS: Record<CardFormatId, CardFormatSpec> = {
  '5x7': makeFormatSpec({
    bleedIn: 0.125,
    id: '5x7',
    label: '5 × 7 in Greeting Card',
    safeIn: 0.1875,
    shortLabel: '5×7 in',
    trimHeightIn: 7,
    trimWidthIn: 5,
  }),
  a6: makeFormatSpec({
    bleedIn: 0.1181,
    id: 'a6',
    label: 'A6 (105 × 148 mm)',
    safeIn: 0.1969,
    shortLabel: 'A6',
    trimHeightIn: 148 / MM_PER_INCH,
    trimWidthIn: 105 / MM_PER_INCH,
  }),
  bifold: makeFormatSpec({
    bleedIn: 0.125,
    id: 'bifold',
    label: 'Bifold Spread (10 × 7 in)',
    safeIn: 0.25,
    shortLabel: 'Bifold 10×7',
    trimHeightIn: 7,
    trimWidthIn: 10,
  }),
};

export const FULFILLMENT_RAILS: Record<FulfillmentRailId, FulfillmentRailSpec> =
  {
    gelato: {
      bleedNote: '3 mm bleed · 4 mm safe margin',
      endpoint: 'POST /v4/orders · Gelato Print API',
      id: 'gelato',
      label: 'Gelato',
      postalClearZone: 'Envelope window · 90 × 45 mm',
    },
    iridesse: {
      bleedNote: '3 mm bleed · CMYK + 2 Specialty Dry Inks',
      endpoint: 'Fiery EX-P 6 RIP · Xerox Iridesse 6-Color Press',
      id: 'iridesse',
      label: 'Xerox Iridesse',
      postalClearZone: '6-station inline · 52–400 gsm · Spot overprint',
    },
    lob: {
      bleedNote: '0.125 in bleed · 0.125 in safe zone',
      endpoint: 'POST /v1/postcards · Lob Print & Mail',
      id: 'lob',
      label: 'Lob',
      postalClearZone: 'USPS ink-free block · 3.28 × 2.38 in',
    },
    postgrid: {
      bleedNote: '0.125 in bleed · 0.1875 in safe zone',
      endpoint: 'POST /print-mail/v1/letters · PostGrid',
      id: 'postgrid',
      label: 'PostGrid',
      postalClearZone: 'Address + IMb barcode · 3.5 × 2.0 in',
    },
  };

/** Standard Xerox Iridesse / Fiery EX-P 6 specialty dry ink spot channels. */
export const SPOT_INKS: Record<SpotInkId, SpotInkSpec> = {
  clear: {
    accentColor: '#e7e2d8',
    cmykFallback: [0.12, 0, 0.02, 0],
    fieryName: 'Clear',
    id: 'clear',
    isClearGloss: true,
    isMetallic: false,
    label: 'Clear Gloss',
    pdfName: 'Clear',
    shimmerColor: 'rgba(255, 255, 255, 0.65)',
    shortLabel: 'Clear',
    swatchBackground:
      'linear-gradient(135deg, #f8fafc 0%, #cbd5e1 46%, #ffffff 55%, #e2e8f0 100%)',
  },
  gold: {
    accentColor: '#d7b262',
    cmykFallback: [0.08, 0.24, 0.72, 0.14],
    fieryName: 'Gold',
    id: 'gold',
    isClearGloss: false,
    isMetallic: true,
    label: 'Metallic Gold',
    pdfName: 'Gold',
    shimmerColor: 'rgba(255, 236, 179, 0.85)',
    shortLabel: 'Gold',
    swatchBackground:
      'linear-gradient(135deg, #9a6e24 0%, #f5dc8b 45%, #c89a3d 72%, #fff1bf 100%)',
  },
  none: {
    accentColor: '',
    cmykFallback: [0, 0, 0, 0],
    fieryName: '',
    id: 'none',
    isClearGloss: false,
    isMetallic: false,
    label: 'CMYK Only',
    pdfName: '',
    shimmerColor: 'transparent',
    shortLabel: 'CMYK',
    swatchBackground:
      'conic-gradient(from 45deg, #06b6d4 0deg 90deg, #ec4899 90deg 180deg, #facc15 180deg 270deg, #18181b 270deg 360deg)',
  },
  pink: {
    accentColor: '#ff4fa3',
    cmykFallback: [0, 0.88, 0.12, 0],
    fieryName: 'Fluorescent Pink',
    id: 'pink',
    isClearGloss: false,
    isMetallic: false,
    label: 'Fluorescent Pink',
    pdfName: 'Fluorescent#20Pink',
    shimmerColor: 'rgba(255, 130, 198, 0.8)',
    shortLabel: 'Pink',
    swatchBackground:
      'linear-gradient(135deg, #ff2a8a 0%, #ff7ec0 52%, #e11d74 100%)',
  },
  silver: {
    accentColor: '#d6dbe3',
    cmykFallback: [0.24, 0.18, 0.16, 0.18],
    fieryName: 'Silver',
    id: 'silver',
    isClearGloss: false,
    isMetallic: true,
    label: 'Metallic Silver',
    pdfName: 'Silver',
    shimmerColor: 'rgba(241, 245, 249, 0.9)',
    shortLabel: 'Silver',
    swatchBackground:
      'linear-gradient(135deg, #64748b 0%, #f1f5f9 45%, #94a3b8 72%, #ffffff 100%)',
  },
  white: {
    accentColor: '#f8f7f3',
    cmykFallback: [0, 0, 0, 0],
    fieryName: 'White',
    id: 'white',
    isClearGloss: false,
    isMetallic: false,
    label: 'Opaque White',
    pdfName: 'White',
    shimmerColor: 'rgba(255, 255, 255, 0.55)',
    shortLabel: 'White',
    swatchBackground: 'linear-gradient(135deg, #ffffff 0%, #f1f0ec 100%)',
  },
};

export const SPOT_INK_OPTIONS: readonly SpotInkSpec[] = [
  SPOT_INKS.gold,
  SPOT_INKS.silver,
  SPOT_INKS.white,
  SPOT_INKS.clear,
  SPOT_INKS.pink,
  SPOT_INKS.none,
];

export const COVER_THEMES: Record<CoverThemeId, CoverThemeSpec> = {
  botanical: {
    accent: '#c29b59',
    accentHex: [0.76, 0.61, 0.35],
    bgHex: [0.11, 0.2, 0.16],
    id: 'botanical',
    inkHex: [0.96, 0.94, 0.89],
    label: 'Botanical',
    mutedHex: [0.74, 0.8, 0.75],
    swatchClass: 'bg-[#1c3329]',
  },
  linen: {
    accent: '#9a4f36',
    accentHex: [0.6, 0.31, 0.21],
    bgHex: [0.97, 0.95, 0.91],
    id: 'linen',
    inkHex: [0.14, 0.13, 0.12],
    label: 'Warm Linen',
    mutedHex: [0.46, 0.43, 0.39],
    swatchClass: 'bg-[#f7f2e8]',
  },
  midnight: {
    accent: '#d6b475',
    accentHex: [0.84, 0.71, 0.46],
    bgHex: [0.1, 0.11, 0.15],
    id: 'midnight',
    inkHex: [0.96, 0.95, 0.92],
    label: 'Midnight Foil',
    mutedHex: [0.68, 0.7, 0.76],
    swatchClass: 'bg-[#191c26]',
  },
  terracotta: {
    accent: '#f2e4cf',
    accentHex: [0.95, 0.89, 0.81],
    bgHex: [0.64, 0.29, 0.2],
    id: 'terracotta',
    inkHex: [0.98, 0.96, 0.92],
    label: 'Terracotta',
    mutedHex: [0.93, 0.81, 0.75],
    swatchClass: 'bg-[#a34a33]',
  },
};

export const COVER_STICKERS: readonly CoverStickerSpec[] = [
  { id: 'wax', label: 'Wax seal' },
  { id: 'airmail', label: 'Par avion' },
  { id: 'postmark', label: 'Postmark' },
  { id: 'star', label: 'Gold star' },
];

export const LETTER_TONES: ReadonlyArray<{
  id: LetterToneId;
  label: string;
  shortLabel: string;
}> = [
  { id: 'original', label: 'Original', shortLabel: 'Original' },
  { id: 'warm', label: 'Warm & personal', shortLabel: 'Warm' },
  { id: 'executive', label: 'Crisp executive', shortLabel: 'Executive' },
  { id: 'playful', label: 'Playful studio', shortLabel: 'Playful' },
  { id: 'french', label: 'Français', shortLabel: 'FR' },
  { id: 'spanish', label: 'Español', shortLabel: 'ES' },
  { id: 'japanese', label: '日本語', shortLabel: 'JA' },
];

export const DEFAULT_COVER_TITLE = 'Thank you for building with us';
export const DEFAULT_COVER_SUBTITLE = 'SPRING 2026 · FOUNDING EDITION';

export const DEFAULT_LETTER_SALUTATION = 'Dear {{first_name}},';
export const DEFAULT_LETTER_CLOSING = 'Warmly, The Studio Team';

export const DEFAULT_LETTER_BODY =
  'Thank you and the entire {{company}} team for shipping {{milestone}} with us this spring. Putting a real note in your hands felt better than another inbox update.\n\nP.S. {{ps_note}}';

const TONE_REWRITES: Record<Exclude<LetterToneId, 'original'>, string> = {
  executive:
    'Thank you and the {{company}} leadership team for delivering {{milestone}} on schedule this quarter. We value the partnership and wanted to send a physical note of appreciation.\n\nP.S. {{ps_note}}',
  french:
    'Merci infiniment à vous et à toute l’équipe {{company}} pour le lancement de {{milestone}} ce printemps. Un vrai mot sur papier valait bien mieux qu’un simple e-mail.\n\nP.S. {{ps_note}}',
  japanese:
    '{{company}}の皆さま、この春の{{milestone}}の公開、本当にありがとうございました。メールではなく、手触りのある一通でお礼をお伝えしたくお送りします。\n\n追伸: {{ps_note}}',
  playful:
    'Huge cheers to you and the {{company}} crew for knocking {{milestone}} out of the park! You earned way more than a Slack emoji, so we sent actual heavy cotton stationery.\n\nP.S. {{ps_note}}',
  spanish:
    'Muchas gracias a ti y a todo el equipo de {{company}} por lanzar {{milestone}} esta primavera. Preferimos enviarte una carta real en papel antes que otro correo más.\n\nP.D. {{ps_note}}',
  warm: 'We are genuinely grateful to you and everyone at {{company}} for bringing {{milestone}} to life with us this spring. Some milestones deserve real ink on thick cotton paper instead of another email.\n\nP.S. {{ps_note}}',
};

export const VOICE_TAKES: readonly VoiceTakeSpec[] = [
  {
    id: 'coffee-invite',
    label: 'Dictate warm coffee invite',
    spokenTranscript:
      'Make it warmer and add that next time we are in town coffee is on us.',
    targetBody:
      'We are genuinely grateful to you and everyone at {{company}} for shipping {{milestone}} with us this spring. Next time our team is in town, espresso and pastries are on us.\n\nP.S. {{ps_note}}',
  },
  {
    id: 'tighten-note',
    label: 'Trim for crisp 2-line print',
    spokenTranscript:
      'Keep it super tight for thick postcard stock, two clean sentences.',
    targetBody:
      'Huge thanks to you and {{company}} for shipping {{milestone}} with us. Real ink on paper beats another inbox ping.\n\nP.S. {{ps_note}}',
  },
];

export const TOTAL_BATCH_RECIPIENTS = 250;

const SEEDED_RECIPIENTS: ReadonlyArray<Omit<RecipientRecord, 'index'>> = [
  {
    addressLine: '548 Market St, Suite 412',
    city: 'San Francisco, CA',
    company: 'Linear',
    country: 'USA',
    firstName: 'Maya',
    lastName: 'Lin',
    milestone: 'the Q2 workspace launch',
    postalCode: '94104',
    psNote: 'Loved the keyboard command bar polish on Friday.',
    role: 'Head of Design',
  },
  {
    addressLine: '14 Rue de Turenne',
    city: 'Paris',
    country: 'France',
    company: 'Atelier Nord',
    firstName: 'Camille',
    lastName: 'Laurent',
    milestone: 'the Paris flagship rollout',
    postalCode: '75004',
    psNote: 'Save us a seat near Canal Saint-Martin next month.',
    role: 'Creative Director',
  },
  {
    addressLine: '440 N Barranca Ave',
    city: 'Los Angeles, CA',
    company: 'Raycast',
    country: 'USA',
    firstName: 'Lucas',
    lastName: 'Weber',
    milestone: 'the extension store milestone',
    postalCode: '91723',
    psNote: 'Still using your quick-capture workflow every morning.',
    role: 'Staff Engineer',
  },
  {
    addressLine: '2-24-12 Shibuya',
    city: 'Tokyo',
    company: 'Koto Studio',
    country: 'Japan',
    firstName: 'Hana',
    lastName: 'Sato',
    milestone: 'the Tokyo press edition',
    postalCode: '150-6139',
    psNote: 'Thank you for sending the cotton paper samples!',
    role: 'Founder',
  },
  {
    addressLine: '28 Redchurch St',
    city: 'London',
    company: 'Fieldwork',
    country: 'UK',
    firstName: 'Oliver',
    lastName: 'Grant',
    milestone: 'the multi-region cutover',
    postalCode: 'E2 7DP',
    psNote: 'See you at the Shoreditch coffee meetup.',
    role: 'VP Engineering',
  },
  {
    addressLine: '101 Mercer St, Fl 4',
    city: 'New York, NY',
    company: 'Verge Press',
    country: 'USA',
    firstName: 'Elena',
    lastName: 'Rostova',
    milestone: 'the editorial studio migration',
    postalCode: '10012',
    psNote: 'Your print typography notes made this card possible.',
    role: 'Managing Editor',
  },
  {
    addressLine: 'Torstrasse 112',
    city: 'Berlin',
    company: 'Klangwerk',
    country: 'Germany',
    firstName: 'Jonas',
    lastName: 'Keller',
    milestone: 'the Berlin partner summit',
    postalCode: '10119',
    psNote: 'Cannot wait to hear the new audio synth hardware.',
    role: 'Co-founder',
  },
  {
    addressLine: '301 Congress Ave',
    city: 'Austin, TX',
    company: 'Sunbelt Labs',
    country: 'USA',
    firstName: 'Priya',
    lastName: 'Nair',
    milestone: 'the 10k-customer milestone',
    postalCode: '78701',
    psNote: 'Hope the brisket spot on East 11th is still open.',
    role: 'Head of Growth',
  },
];

const FIRST_NAMES = [
  'Nora',
  'Theo',
  'Amara',
  'Mateo',
  'Clara',
  'Soren',
  'Mei',
  'Liam',
  'Zara',
  'Hugo',
  'Aisha',
  'Felix',
];

const LAST_NAMES = [
  'Park',
  'Moreau',
  'Patel',
  'Silva',
  'Lindqvist',
  'Tanaka',
  'Brooks',
  'Alvarez',
  'Okafor',
  'Chen',
  'Dubois',
  'Vogel',
];

const COMPANIES = [
  'Northstar',
  'Paperclip',
  'Loomworks',
  'Vespera',
  'Kindred',
  'Copperleaf',
  'Monolith',
  'Solstice',
  'Harborline',
  'Cinder',
];

const CITIES: ReadonlyArray<{ city: string; country: string; zip: string }> = [
  { city: 'Seattle, WA', country: 'USA', zip: '98101' },
  { city: 'Brooklyn, NY', country: 'USA', zip: '11201' },
  { city: 'Amsterdam', country: 'Netherlands', zip: '1016 GV' },
  { city: 'Toronto, ON', country: 'Canada', zip: 'M5V 2T6' },
  { city: 'Chicago, IL', country: 'USA', zip: '60607' },
  { city: 'Zurich', country: 'Switzerland', zip: '8001' },
];

const MILESTONES = [
  'the spring customer launch',
  'the enterprise rollout',
  'the design system refresh',
  'the annual partner drop',
];

const PS_NOTES = [
  'Reach out anytime if your team wants extra print proofs.',
  'We reserved early studio access for your next campaign.',
  'Thanks again for the thoughtful feedback last Tuesday.',
  'Hope this brightens your desk this week.',
];

/** Deterministically resolves any recipient from `1..total` (or custom CSV rows). */
export function getBatchRecipient(
  indexZeroBased: number,
  customRows?: readonly RecipientRecord[]
): RecipientRecord {
  if (customRows && customRows.length > 0) {
    const safe =
      ((indexZeroBased % customRows.length) + customRows.length) %
      customRows.length;

    return customRows[safe];
  }

  const bounded =
    ((indexZeroBased % TOTAL_BATCH_RECIPIENTS) + TOTAL_BATCH_RECIPIENTS) %
    TOTAL_BATCH_RECIPIENTS;

  if (bounded < SEEDED_RECIPIENTS.length) {
    return { ...SEEDED_RECIPIENTS[bounded], index: bounded };
  }

  const offset = bounded - SEEDED_RECIPIENTS.length;
  const firstName = FIRST_NAMES[offset % FIRST_NAMES.length];
  const lastName = LAST_NAMES[(offset * 5 + 3) % LAST_NAMES.length];
  const company = COMPANIES[(offset * 3 + 1) % COMPANIES.length];
  const loc = CITIES[offset % CITIES.length];

  return {
    addressLine: `${120 + ((offset * 17) % 780)} Studio Way, Unit ${(offset % 14) + 1}`,
    city: loc.city,
    company,
    country: loc.country,
    firstName,
    index: bounded,
    lastName,
    milestone: MILESTONES[offset % MILESTONES.length],
    postalCode: loc.zip,
    psNote: PS_NOTES[offset % PS_NOTES.length],
    role: 'Team Lead',
  };
}

/** Resolves `{{first_name}}`, `{{company}}`, `{{milestone}}`, `{{ps_note}}` tokens. */
export function resolveMergeTemplate(
  template: string,
  recipient: RecipientRecord
): string {
  return template
    .replaceAll('{{first_name}}', recipient.firstName)
    .replaceAll('{{last_name}}', recipient.lastName)
    .replaceAll('{{company}}', recipient.company)
    .replaceAll('{{milestone}}', recipient.milestone)
    .replaceAll('{{ps_note}}', recipient.psNote)
    .replaceAll('{{city}}', recipient.city);
}

/** Parses pasted/uploaded CSV rows (`first_name,last_name,company,city,milestone,ps_note`). */
export function parseRecipientCsv(csv: string): RecipientRecord[] {
  const lines = csv
    .split(/\r?\n/u)
    .map((line) => line.trim())
    .filter(Boolean);

  if (lines.length < 2) return [];

  const splitRow = (row: string): string[] => {
    const cells: string[] = [];
    let current = '';
    let inQuotes = false;

    for (let i = 0; i < row.length; i += 1) {
      const ch = row[i];
      if (ch === '"') {
        if (inQuotes && row[i + 1] === '"') {
          current += '"';
          i += 1;
        } else {
          inQuotes = !inQuotes;
        }
      } else if (ch === ',' && !inQuotes) {
        cells.push(current.trim());
        current = '';
      } else {
        current += ch;
      }
    }
    cells.push(current.trim());

    return cells;
  };

  const headers = splitRow(lines[0]).map((h) => h.toLowerCase());
  const col = (names: readonly string[]) =>
    headers.findIndex((h) => names.includes(h));

  const firstIdx = col(['first_name', 'firstname', 'first']);
  const lastIdx = col(['last_name', 'lastname', 'last']);
  const companyIdx = col(['company', 'org', 'organization']);
  const cityIdx = col(['city', 'location']);
  const addressIdx = col(['address', 'address_line', 'street']);
  const zipIdx = col(['postal_code', 'zip', 'postcode']);
  const milestoneIdx = col(['milestone', 'project', 'event']);
  const psIdx = col(['ps_note', 'ps', 'note']);

  const parsed: RecipientRecord[] = [];

  for (let rowIndex = 1; rowIndex < lines.length; rowIndex += 1) {
    const cells = splitRow(lines[rowIndex]);
    const firstName = cells[Math.max(firstIdx, 0)] || `Guest ${rowIndex}`;
    const company = cells[companyIdx >= 0 ? companyIdx : 2] || 'Partner Studio';

    parsed.push({
      addressLine:
        (addressIdx >= 0 ? cells[addressIdx] : '') ||
        `${200 + rowIndex} Market St`,
      city: (cityIdx >= 0 ? cells[cityIdx] : '') || 'San Francisco, CA',
      company,
      country: 'USA',
      firstName,
      index: rowIndex - 1,
      lastName: (lastIdx >= 0 ? cells[lastIdx] : '') || '',
      milestone:
        (milestoneIdx >= 0 ? cells[milestoneIdx] : '') || 'the spring launch',
      postalCode: (zipIdx >= 0 ? cells[zipIdx] : '') || '94104',
      psNote:
        (psIdx >= 0 ? cells[psIdx] : '') ||
        'Thanks for building with us this year.',
      role: 'Partner',
    });
  }

  return parsed;
}

/** OWASP formula-injection safe CSV serializer for sample batch export. */
export function serializeRecipientsCsv(
  recipients: readonly RecipientRecord[]
): string {
  const neutralize = (raw: string): string => {
    const safe = /^[=+\-@\t\r]/u.test(raw) ? `'${raw}` : raw;

    return /[",\n\r]/u.test(safe) ? `"${safe.replaceAll('"', '""')}"` : safe;
  };

  const header =
    'first_name,last_name,company,address_line,city,postal_code,milestone,ps_note';
  const rows = recipients.map((r) =>
    [
      r.firstName,
      r.lastName,
      r.company,
      r.addressLine,
      r.city,
      r.postalCode,
      r.milestone,
      r.psNote,
    ]
      .map(neutralize)
      .join(',')
  );

  return [header, ...rows].join('\n');
}

export function getToneTargetBody(
  tone: LetterToneId,
  baselineBody: string
): string {
  if (tone === 'original') return baselineBody;

  return TONE_REWRITES[tone];
}

/** LCS word-level diff preserving whitespace for crisp inline tracked suggestions. */
export function computeWordDiffOps(
  before: string,
  after: string
): WordDiffSegment[] {
  if (before === after) {
    return before ? [{ kind: 'equal', text: before }] : [];
  }

  const tokenize = (input: string) => input.match(/\S+|\s+/gu) ?? [];
  const a = tokenize(before);
  const b = tokenize(after);

  const m = a.length;
  const n = b.length;
  const dp: number[][] = Array.from({ length: m + 1 }, () =>
    Array.from({ length: n + 1 }, () => 0)
  );

  for (let i = m - 1; i >= 0; i -= 1) {
    for (let j = n - 1; j >= 0; j -= 1) {
      if (a[i] === b[j]) {
        dp[i][j] = dp[i + 1][j + 1] + 1;
      } else {
        dp[i][j] = Math.max(dp[i + 1][j], dp[i][j + 1]);
      }
    }
  }

  const raw: WordDiffSegment[] = [];
  let i = 0;
  let j = 0;

  while (i < m && j < n) {
    if (a[i] === b[j]) {
      raw.push({ kind: 'equal', text: a[i] });
      i += 1;
      j += 1;
    } else if (dp[i + 1][j] >= dp[i][j + 1]) {
      raw.push({ kind: 'delete', text: a[i] });
      i += 1;
    } else {
      raw.push({ kind: 'insert', text: b[j] });
      j += 1;
    }
  }

  while (i < m) {
    raw.push({ kind: 'delete', text: a[i] });
    i += 1;
  }
  while (j < n) {
    raw.push({ kind: 'insert', text: b[j] });
    j += 1;
  }

  const merged: WordDiffSegment[] = [];
  for (const seg of raw) {
    const prev = merged.at(-1);
    if (prev && prev.kind === seg.kind) {
      merged[merged.length - 1] = {
        kind: prev.kind,
        text: prev.text + seg.text,
      };
    } else {
      merged.push(seg);
    }
  }

  return merged;
}

/** Seeded team signers with crisp vector calligraphy strokes (normalized 0..220 × 0..56). */
export const SEEDED_GROUP_SIGNERS: readonly GroupSigner[] = [
  {
    color: '#1e3a5f',
    id: 'signer-nina',
    initials: 'NK',
    name: 'Nina K.',
    note: 'So proud of what we shipped together!',
    role: 'Design',
    signed: true,
    strokes: [
      {
        color: '#1e3a5f',
        id: 'nina-1',
        points: [
          { x: 14, y: 42 },
          { x: 22, y: 14 },
          { x: 34, y: 38 },
          { x: 46, y: 12 },
          { x: 52, y: 36 },
          { x: 64, y: 28 },
          { x: 74, y: 35 },
          { x: 88, y: 22 },
          { x: 102, y: 34 },
          { x: 118, y: 26 },
          { x: 138, y: 31 },
        ],
        width: 2.1,
      },
      {
        color: '#1e3a5f',
        id: 'nina-2',
        points: [
          { x: 20, y: 46 },
          { x: 76, y: 42 },
          { x: 142, y: 39 },
        ],
        width: 1.5,
      },
    ],
  },
  {
    color: '#9a3412',
    id: 'signer-devon',
    initials: 'DR',
    name: 'Devon R.',
    note: 'Zero downtime, 100% craft. Cheers!',
    role: 'Engineering',
    signed: true,
    strokes: [
      {
        color: '#9a3412',
        id: 'devon-1',
        points: [
          { x: 18, y: 14 },
          { x: 16, y: 42 },
          { x: 36, y: 38 },
          { x: 44, y: 24 },
          { x: 32, y: 16 },
          { x: 18, y: 18 },
        ],
        width: 2.1,
      },
      {
        color: '#9a3412',
        id: 'devon-2',
        points: [
          { x: 48, y: 32 },
          { x: 62, y: 24 },
          { x: 72, y: 34 },
          { x: 86, y: 22 },
          { x: 96, y: 33 },
          { x: 112, y: 26 },
          { x: 128, y: 32 },
        ],
        width: 1.9,
      },
    ],
  },
  {
    color: '#0f766e',
    id: 'signer-sora',
    initials: 'ST',
    name: 'Sora T.',
    note: 'Coffee is on us next time you visit!',
    role: 'Product',
    signed: false,
    strokes: [
      {
        color: '#0f766e',
        id: 'sora-1',
        points: [
          { x: 36, y: 16 },
          { x: 20, y: 20 },
          { x: 34, y: 32 },
          { x: 18, y: 40 },
          { x: 48, y: 32 },
          { x: 62, y: 26 },
          { x: 74, y: 34 },
          { x: 92, y: 24 },
          { x: 108, y: 32 },
          { x: 126, y: 22 },
          { x: 146, y: 29 },
        ],
        width: 2,
      },
    ],
  },
];

/** Converts ink polyline points to a smooth SVG path `d` attribute. */
export function strokesToSvgPath(points: readonly InkPoint[]): string {
  if (points.length === 0) return '';
  if (points.length === 1) {
    const p = points[0];

    return `M ${p.x.toFixed(1)} ${p.y.toFixed(1)} L ${(p.x + 0.5).toFixed(1)} ${p.y.toFixed(1)}`;
  }

  let d = `M ${points[0].x.toFixed(1)} ${points[0].y.toFixed(1)}`;
  for (let i = 1; i < points.length - 1; i += 1) {
    const curr = points[i];
    const next = points[i + 1];
    const midX = (curr.x + next.x) / 2;
    const midY = (curr.y + next.y) / 2;
    d += ` Q ${curr.x.toFixed(1)} ${curr.y.toFixed(1)} ${midX.toFixed(1)} ${midY.toFixed(1)}`;
  }
  const last = points.at(-1);
  if (last) {
    d += ` L ${last.x.toFixed(1)} ${last.y.toFixed(1)}`;
  }

  return d;
}

function escapePdfText(input: string): string {
  // Strip non-WinAnsi glyphs to ASCII fallback so PDF standard Type1 fonts render cleanly everywhere.
  const normalized = input
    .replaceAll('\u2019', "'")
    .replaceAll('\u2018', "'")
    .replaceAll('\u201C', '"')
    .replaceAll('\u201D', '"')
    .replaceAll('\u2014', '--')
    .replaceAll('\u2013', '-')
    .replaceAll('\u00B7', ' - ')
    .replaceAll('\u00D7', 'x')
    .replaceAll(/[^\u0020-\u007E]/gu, '?');

  return normalized
    .replaceAll('\\', '\\\\')
    .replaceAll('(', '\\(')
    .replaceAll(')', '\\)');
}

function wrapLines(text: string, maxChars: number): string[] {
  const result: string[] = [];
  for (const para of text.split(/\r?\n/u)) {
    const trimmed = para.trim();
    if (!trimmed) {
      result.push('');
      continue;
    }
    const words = trimmed.split(/\s+/u);
    let line = '';
    for (const word of words) {
      if (!line) {
        line = word;
      } else if (line.length + 1 + word.length <= maxChars) {
        line += ` ${word}`;
      } else {
        result.push(line);
        line = word;
      }
    }
    if (line) result.push(line);
  }

  return result;
}

function parseHexRgb(hex: string): readonly [number, number, number] {
  const clean = hex.replace('#', '');
  if (clean.length !== 6) return [0.12, 0.14, 0.18];
  const r = Number.parseInt(clean.slice(0, 2), 16) / 255;
  const g = Number.parseInt(clean.slice(2, 4), 16) / 255;
  const b = Number.parseInt(clean.slice(4, 6), 16) / 255;

  return [
    Number.isFinite(r) ? r : 0.12,
    Number.isFinite(g) ? g : 0.14,
    Number.isFinite(b) ? b : 0.18,
  ];
}

function fmtNum(n: number): string {
  return n.toFixed(2);
}

function buildCropMarksStream(
  mediaW: number,
  mediaH: number,
  bleedPt: number
): string {
  const markLen = 10;
  const gap = 3;
  const x0 = bleedPt;
  const x1 = mediaW - bleedPt;
  const y0 = bleedPt;
  const y1 = mediaH - bleedPt;

  const lines = [
    'q',
    '0.15 0.15 0.15 RG 0.45 w',
    // Bottom-left
    `${fmtNum(x0)} ${fmtNum(Math.max(1, y0 - gap - markLen))} m ${fmtNum(x0)} ${fmtNum(y0 - gap)} l S`,
    `${fmtNum(Math.max(1, x0 - gap - markLen))} ${fmtNum(y0)} m ${fmtNum(x0 - gap)} ${fmtNum(y0)} l S`,
    // Bottom-right
    `${fmtNum(x1)} ${fmtNum(Math.max(1, y0 - gap - markLen))} m ${fmtNum(x1)} ${fmtNum(y0 - gap)} l S`,
    `${fmtNum(x1 + gap)} ${fmtNum(y0)} m ${fmtNum(Math.min(mediaW - 1, x1 + gap + markLen))} ${fmtNum(y0)} l S`,
    // Top-left
    `${fmtNum(x0)} ${fmtNum(y1 + gap)} m ${fmtNum(x0)} ${fmtNum(Math.min(mediaH - 1, y1 + gap + markLen))} l S`,
    `${fmtNum(Math.max(1, x0 - gap - markLen))} ${fmtNum(y1)} m ${fmtNum(x0 - gap)} ${fmtNum(y1)} l S`,
    // Top-right
    `${fmtNum(x1)} ${fmtNum(y1 + gap)} m ${fmtNum(x1)} ${fmtNum(Math.min(mediaH - 1, y1 + gap + markLen))} l S`,
    `${fmtNum(x1 + gap)} ${fmtNum(y1)} m ${fmtNum(Math.min(mediaW - 1, x1 + gap + markLen))} ${fmtNum(y1)} l S`,
    'Q',
  ];

  return lines.join('\n');
}

function buildInkStrokesPdf(
  strokes: readonly InkStroke[],
  boxX: number,
  boxY: number,
  scaleX: number,
  scaleY: number,
  srcHeight: number
): string {
  const cmds: string[] = [];
  for (const stroke of strokes) {
    if (stroke.points.length < 2) continue;
    const [r, g, b] = parseHexRgb(stroke.color);
    cmds.push(
      `q ${fmtNum(r)} ${fmtNum(g)} ${fmtNum(b)} RG ${fmtNum(Math.max(0.75, stroke.width * 0.65))} w 1 J 1 j`
    );
    const first = stroke.points[0];
    cmds.push(
      `${fmtNum(boxX + first.x * scaleX)} ${fmtNum(boxY + (srcHeight - first.y) * scaleY)} m`
    );
    for (let i = 1; i < stroke.points.length; i += 1) {
      const p = stroke.points[i];
      cmds.push(
        `${fmtNum(boxX + p.x * scaleX)} ${fmtNum(boxY + (srcHeight - p.y) * scaleY)} l`
      );
    }
    cmds.push('S Q');
  }

  return cmds.join('\n');
}

/**
 * Compiles a real 4-page print-ready PDF 1.4 document (`Front Cover`, `Inside Left Signers`,
 * `Inside Right Letter`, `Back & Postal Clear Zone`) with exact `/MediaBox`, `/BleedBox`,
 * `/TrimBox`, optional registration crop marks, merged recipient fields, and vector ink strokes.
 */
export function buildPrintReadyPdf(input: PrintPdfInput): {
  bytes: Uint8Array;
  summary: PrintPreflightSummary;
} {
  const spec = CARD_FORMATS[input.format];
  const rail = FULFILLMENT_RAILS[input.rail];
  const theme = COVER_THEMES[input.coverTheme];
  const spot = SPOT_INKS[input.spotInk ?? 'gold'];
  const hasSpotChannel = spot.id !== 'none';

  const pageTrimW =
    input.format === 'bifold' ? spec.trimWidthPt / 2 : spec.trimWidthPt;
  const pageTrimH = spec.trimHeightPt;
  const marginBleed = input.includeBleedAndMarks ? spec.bleedPt + 14 : 0;
  const mediaW = Number((pageTrimW + marginBleed * 2).toFixed(2));
  const mediaH = Number((pageTrimH + marginBleed * 2).toFixed(2));
  const trimX0 = marginBleed;
  const trimY0 = marginBleed;
  const trimX1 = Number((mediaW - marginBleed).toFixed(2));
  const trimY1 = Number((mediaH - marginBleed).toFixed(2));
  const bleedX0 = Math.max(0, Number((trimX0 - spec.bleedPt).toFixed(2)));
  const bleedY0 = Math.max(0, Number((trimY0 - spec.bleedPt).toFixed(2)));
  const bleedX1 = Math.min(mediaW, Number((trimX1 + spec.bleedPt).toFixed(2)));
  const bleedY1 = Math.min(mediaH, Number((trimY1 + spec.bleedPt).toFixed(2)));

  const cropMarks = input.includeBleedAndMarks
    ? buildCropMarksStream(mediaW, mediaH, marginBleed)
    : '';

  const mergedSalutation = resolveMergeTemplate(
    input.letterSalutation,
    input.recipient
  );
  const mergedBody = resolveMergeTemplate(input.letterBody, input.recipient);

  // Page 1: Front Cover
  const [bgR, bgG, bgB] = theme.bgHex;
  const [inkR, inkG, inkB] = theme.inkHex;
  const [accR, accG, accB] = theme.accentHex;
  const [mutR, mutG, mutB] = theme.mutedHex;

  const titleLines = wrapLines(input.coverTitle, 22).slice(0, 3);
  const spotBorderCmds = hasSpotChannel
    ? [
        'q /GS_OP gs /CS_SPOT CS 1 SCN 0.9 w',
        `${fmtNum(trimX0 + 22)} ${fmtNum(trimY0 + 22)} ${fmtNum(pageTrimW - 44)} ${fmtNum(pageTrimH - 44)} re S`,
        `${fmtNum(trimX0 + 28)} ${fmtNum(trimY0 + 28)} ${fmtNum(pageTrimW - 56)} ${fmtNum(pageTrimH - 56)} re S`,
        'Q',
      ]
    : [
        `${fmtNum(accR)} ${fmtNum(accG)} ${fmtNum(accB)} RG 0.75 w`,
        `${fmtNum(trimX0 + 22)} ${fmtNum(trimY0 + 22)} ${fmtNum(pageTrimW - 44)} ${fmtNum(pageTrimH - 44)} re S`,
      ];

  const spotRecipientStamp = hasSpotChannel
    ? `q /GS_OP gs BT /F1 9 Tf /CS_SPOT cs 1 scn ${fmtNum(trimX0 + 36)} ${fmtNum(trimY0 + 46)} Td (${escapePdfText(`Prepared for ${input.recipient.firstName} ${input.recipient.lastName} - ${input.recipient.company}`)}) Tj ET Q`
    : `BT /F1 9 Tf ${fmtNum(accR)} ${fmtNum(accG)} ${fmtNum(accB)} rg ${fmtNum(trimX0 + 36)} ${fmtNum(trimY0 + 46)} Td (${escapePdfText(`Prepared for ${input.recipient.firstName} ${input.recipient.lastName} - ${input.recipient.company}`)}) Tj ET`;

  const coverStream = [
    // Fill full bleed box
    `${fmtNum(bgR)} ${fmtNum(bgG)} ${fmtNum(bgB)} rg`,
    `${fmtNum(bleedX0)} ${fmtNum(bleedY0)} ${fmtNum(bleedX1 - bleedX0)} ${fmtNum(bleedY1 - bleedY0)} re f`,
    // Editorial hairline border inside trim (uses Fiery /Separation spot ink + overprint when enabled)
    ...spotBorderCmds,
    // Subtitle
    `BT /F1 8 Tf ${fmtNum(mutR)} ${fmtNum(mutG)} ${fmtNum(mutB)} rg ${fmtNum(trimX0 + 36)} ${fmtNum(trimY1 - 62)} Td (${escapePdfText(input.coverSubtitle)}) Tj ET`,
    // Title
    ...titleLines.map(
      (line, idx) =>
        `BT /F2 22 Tf ${fmtNum(inkR)} ${fmtNum(inkG)} ${fmtNum(inkB)} rg ${fmtNum(trimX0 + 36)} ${fmtNum(trimY1 - 128 - idx * 28)} Td (${escapePdfText(line)}) Tj ET`
    ),
    // Variable-data recipient personalization foil stamp on cover bottom
    spotRecipientStamp,
    // Active stickers and spot-channel press callout
    input.stickers.length > 0 || hasSpotChannel
      ? `BT /F1 7.5 Tf ${fmtNum(mutR)} ${fmtNum(mutG)} ${fmtNum(mutB)} rg ${fmtNum(trimX0 + 36)} ${fmtNum(trimY0 + 32)} Td (${escapePdfText(
          [
            hasSpotChannel ? `Spot Ink: ${spot.fieryName} (Overprint ON)` : '',
            input.stickers.length > 0
              ? `Embellishments: ${input.stickers.join(', ')}`
              : '',
          ]
            .filter(Boolean)
            .join(' | ')
        )}) Tj ET`
      : '',
    cropMarks,
  ]
    .filter(Boolean)
    .join('\n');

  // Page 2: Inside Left — Multiplayer Group Signing + Vector Ink Signatures
  const activeSigners = input.signers.filter((s) => s.signed);
  const signerCmds: string[] = [
    '0.99 0.98 0.96 rg',
    `${fmtNum(bleedX0)} ${fmtNum(bleedY0)} ${fmtNum(bleedX1 - bleedX0)} ${fmtNum(bleedY1 - bleedY0)} re f`,
    `BT /F1 8 Tf 0.45 0.43 0.40 rg ${fmtNum(trimX0 + 30)} ${fmtNum(trimY1 - 44)} Td (INSIDE LEFT - TEAM SIGNATURES) Tj ET`,
  ];

  activeSigners.forEach((signer, idx) => {
    const topY = trimY1 - 78 - idx * 96;
    signerCmds.push(
      `BT /F2 10.5 Tf 0.14 0.14 0.15 rg ${fmtNum(trimX0 + 30)} ${fmtNum(topY)} Td (${escapePdfText(signer.note)}) Tj ET`
    );
    signerCmds.push(
      `BT /F1 8 Tf 0.45 0.43 0.40 rg ${fmtNum(trimX0 + 30)} ${fmtNum(topY - 14)} Td (${escapePdfText(`-- ${signer.name} (${signer.role})`)}) Tj ET`
    );
    signerCmds.push(
      buildInkStrokesPdf(signer.strokes, trimX0 + 30, topY - 56, 0.78, 0.65, 56)
    );
  });

  if (input.userStrokes.length > 0) {
    signerCmds.push(
      `BT /F1 8 Tf 0.45 0.43 0.40 rg ${fmtNum(trimX0 + 30)} ${fmtNum(trimY0 + 84)} Td (HAND-SIGNED INK) Tj ET`
    );
    signerCmds.push(
      buildInkStrokesPdf(
        input.userStrokes,
        trimX0 + 30,
        trimY0 + 26,
        0.55,
        0.48,
        120
      )
    );
  }
  if (cropMarks) signerCmds.push(cropMarks);
  const insideLeftStream = signerCmds.join('\n');

  // Page 3: Inside Right — Personalized Plate Letter
  const bodyLines = wrapLines(mergedBody, 44).slice(0, 16);
  const insideRightStream = [
    '0.99 0.98 0.96 rg',
    `${fmtNum(bleedX0)} ${fmtNum(bleedY0)} ${fmtNum(bleedX1 - bleedX0)} ${fmtNum(bleedY1 - bleedY0)} re f`,
    `BT /F2 13 Tf 0.12 0.12 0.13 rg ${fmtNum(trimX0 + 32)} ${fmtNum(trimY1 - 62)} Td (${escapePdfText(mergedSalutation)}) Tj ET`,
    ...bodyLines.map(
      (line, idx) =>
        `BT /F2 10.5 Tf 0.18 0.17 0.16 rg ${fmtNum(trimX0 + 32)} ${fmtNum(trimY1 - 92 - idx * 16)} Td (${escapePdfText(line)}) Tj ET`
    ),
    `BT /F2 11 Tf 0.12 0.12 0.13 rg ${fmtNum(trimX0 + 32)} ${fmtNum(trimY0 + 62)} Td (${escapePdfText(input.letterClosing)}) Tj ET`,
    `BT /F1 7.5 Tf 0.48 0.46 0.44 rg ${fmtNum(trimX0 + 32)} ${fmtNum(trimY0 + 30)} Td (${escapePdfText(`Recipient ${input.recipient.index + 1} of ${input.totalRecipients} - ${spec.label} - ${rail.label} 300 DPI`)}) Tj ET`,
    cropMarks,
  ]
    .filter(Boolean)
    .join('\n');

  // Page 4: Back Cover + Postal Clear Zone
  const postalX = trimX0 + 28;
  const postalY = trimY0 + 34;
  const postalW = Math.min(pageTrimW - 56, 224);
  const postalH = 128;

  const backStream = [
    '0.98 0.97 0.95 rg',
    `${fmtNum(bleedX0)} ${fmtNum(bleedY0)} ${fmtNum(bleedX1 - bleedX0)} ${fmtNum(bleedY1 - bleedY0)} re f`,
    `BT /F1 8 Tf 0.45 0.43 0.40 rg ${fmtNum(trimX0 + 32)} ${fmtNum(trimY1 - 48)} Td (CARD STUDIO - ARCHIVAL 350 GSM COTTON) Tj ET`,
    `BT /F1 7.5 Tf 0.55 0.53 0.50 rg ${fmtNum(trimX0 + 32)} ${fmtNum(trimY1 - 64)} Td (${escapePdfText(`${rail.endpoint} | ${rail.bleedNote}`)}) Tj ET`,
    // Postal Clear Zone box
    '0.82 0.80 0.77 RG 0.6 w [3 3] 0 d',
    `${fmtNum(postalX)} ${fmtNum(postalY)} ${fmtNum(postalW)} ${fmtNum(postalH)} re S`,
    '[] 0 d',
    `BT /F1 7 Tf 0.50 0.48 0.46 rg ${fmtNum(postalX + 8)} ${fmtNum(postalY + postalH - 14)} Td (${escapePdfText(`POSTAL CLEAR ZONE (${rail.label.toUpperCase()})`)}) Tj ET`,
    `BT /F2 10.5 Tf 0.14 0.14 0.15 rg ${fmtNum(postalX + 12)} ${fmtNum(postalY + postalH - 42)} Td (${escapePdfText(`${input.recipient.firstName} ${input.recipient.lastName}`)}) Tj ET`,
    `BT /F1 9 Tf 0.25 0.25 0.27 rg ${fmtNum(postalX + 12)} ${fmtNum(postalY + postalH - 58)} Td (${escapePdfText(input.recipient.company)}) Tj ET`,
    `BT /F1 9 Tf 0.25 0.25 0.27 rg ${fmtNum(postalX + 12)} ${fmtNum(postalY + postalH - 72)} Td (${escapePdfText(input.recipient.addressLine)}) Tj ET`,
    `BT /F1 9 Tf 0.25 0.25 0.27 rg ${fmtNum(postalX + 12)} ${fmtNum(postalY + postalH - 86)} Td (${escapePdfText(`${input.recipient.city} ${input.recipient.postalCode} ${input.recipient.country}`)}) Tj ET`,
    cropMarks,
  ]
    .filter(Boolean)
    .join('\n');

  const pageStreams = [
    coverStream,
    insideLeftStream,
    insideRightStream,
    backStream,
  ];

  // Assemble valid PDF 1.4 objects
  const objects: string[] = [];
  const addObj = (body: string) => {
    objects.push(body);

    return objects.length;
  };

  const catalogId = addObj('');
  const pagesId = addObj('');
  const fontSansId = addObj(
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>'
  );
  const fontSerifId = addObj(
    '<< /Type /Font /Subtype /Type1 /BaseFont /Times-Roman >>'
  );
  const spotColorSpaceId = hasSpotChannel
    ? addObj(
        `[ /Separation /${spot.pdfName} /DeviceCMYK << /FunctionType 2 /Domain [0 1] /C0 [0 0 0 0] /C1 [${spot.cmykFallback.map(fmtNum).join(' ')}] /N 1 >> ]`
      )
    : null;
  const overprintGsId = hasSpotChannel
    ? addObj('<< /Type /ExtGState /OP true /op true /OPM 1 >>')
    : null;

  const pageIds: number[] = [];
  for (let pageIndex = 0; pageIndex < pageStreams.length; pageIndex += 1) {
    const stream = pageStreams[pageIndex];
    const contentId = addObj(
      `<< /Length ${stream.length} >>\nstream\n${stream}\nendstream`
    );
    const spotResources =
      pageIndex === 0 && spotColorSpaceId && overprintGsId
        ? ` /ColorSpace << /CS_SPOT ${spotColorSpaceId} 0 R >> /ExtGState << /GS_OP ${overprintGsId} 0 R >>`
        : '';
    const pageId = addObj(
      [
        '<< /Type /Page',
        `/Parent ${pagesId} 0 R`,
        `/MediaBox [0 0 ${fmtNum(mediaW)} ${fmtNum(mediaH)}]`,
        `/BleedBox [${fmtNum(bleedX0)} ${fmtNum(bleedY0)} ${fmtNum(bleedX1)} ${fmtNum(bleedY1)}]`,
        `/TrimBox [${fmtNum(trimX0)} ${fmtNum(trimY0)} ${fmtNum(trimX1)} ${fmtNum(trimY1)}]`,
        `/Resources << /Font << /F1 ${fontSansId} 0 R /F2 ${fontSerifId} 0 R >>${spotResources} >>`,
        `/Contents ${contentId} 0 R >>`,
      ].join(' ')
    );
    pageIds.push(pageId);
  }

  objects[catalogId - 1] = `<< /Type /Catalog /Pages ${pagesId} 0 R >>`;
  objects[pagesId - 1] =
    `<< /Type /Pages /Kids [${pageIds.map((id) => `${id} 0 R`).join(' ')}] /Count ${pageIds.length} >>`;

  const header = `%PDF-1.4\n% Card Studio - 300 DPI Print-Ready (${spec.id}, ${rail.label}${hasSpotChannel ? `, Spot: ${spot.fieryName}` : ''})\n`;
  let body = header;
  const offsets: number[] = [0];

  for (let i = 0; i < objects.length; i += 1) {
    offsets.push(body.length);
    body += `${i + 1} 0 obj\n${objects[i]}\nendobj\n`;
  }

  const xrefOffset = body.length;
  body += `xref\n0 ${objects.length + 1}\n`;
  body += '0000000000 65535 f \n';
  for (let i = 1; i <= objects.length; i += 1) {
    body += `${String(offsets[i]).padStart(10, '0')} 00000 n \n`;
  }
  body += `trailer\n<< /Size ${objects.length + 1} /Root ${catalogId} 0 R >>\nstartxref\n${xrefOffset}\n%%EOF\n`;

  const bytes = new TextEncoder().encode(body);
  const slugName = `${input.recipient.firstName}-${input.recipient.company}`
    .toLowerCase()
    .replaceAll(/[^a-z0-9]+/gu, '-')
    .replaceAll(/^-|-$/gu, '');

  return {
    bytes,
    summary: {
      bleedLabel: input.includeBleedAndMarks
        ? `${spec.bleedIn}" (${spec.bleedMm} mm) + crop marks`
        : 'Trimmed proof (no marks)',
      byteLength: bytes.byteLength,
      dpi: 300,
      filename: `card-studio-${input.format}-${slugName || 'card'}-300dpi.pdf`,
      formatLabel: spec.label,
      pageCount: pageIds.length,
      pixelDimensions: `${spec.pxWidthWithBleed} × ${spec.pxHeightWithBleed} px`,
      railLabel: rail.label,
      recipientLabel: `${input.recipient.firstName} ${input.recipient.lastName} · ${input.recipient.company}`,
      spotInkLabel: hasSpotChannel
        ? `${spot.fieryName} (/Separation /${spot.pdfName})`
        : 'CMYK process only',
      trimDimensions: `${spec.trimWidthMm} × ${spec.trimHeightMm} mm`,
    },
  };
}
