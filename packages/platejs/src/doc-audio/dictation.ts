import { type VoiceDictationAction, normalizeDocAudioText } from './speech';

const VOICE_COMMAND_RULES: ReadonlyArray<{
  readonly action: VoiceDictationAction;
  readonly phrase: string;
}> = [
  { action: { blockType: 'h1', kind: 'set-block' }, phrase: 'apply heading 1' },
  {
    action: { blockType: 'h1', kind: 'set-block' },
    phrase: 'apply heading one',
  },
  { action: { blockType: 'h2', kind: 'set-block' }, phrase: 'apply heading 2' },
  {
    action: { blockType: 'h2', kind: 'set-block' },
    phrase: 'apply heading two',
  },
  { action: { blockType: 'h3', kind: 'set-block' }, phrase: 'apply heading 3' },
  {
    action: { blockType: 'h3', kind: 'set-block' },
    phrase: 'apply heading three',
  },
  {
    action: { blockType: 'p', kind: 'set-block' },
    phrase: 'apply normal text',
  },
  {
    action: { blockType: 'ul', kind: 'set-block' },
    phrase: 'create bulleted list',
  },
  { action: { blockType: 'ul', kind: 'set-block' }, phrase: 'bulleted list' },
  {
    action: { blockType: 'ol', kind: 'set-block' },
    phrase: 'create numbered list',
  },
  { action: { blockType: 'ol', kind: 'set-block' }, phrase: 'numbered list' },
  { action: { kind: 'new-paragraph' }, phrase: 'new paragraph' },
  { action: { kind: 'new-line' }, phrase: 'new line' },
  { action: { kind: 'punctuation', text: '!' }, phrase: 'exclamation point' },
  { action: { kind: 'punctuation', text: '!' }, phrase: 'exclamation mark' },
  { action: { kind: 'punctuation', text: '?' }, phrase: 'question mark' },
  { action: { kind: 'punctuation', text: ';' }, phrase: 'semicolon' },
  { action: { kind: 'punctuation', text: ':' }, phrase: 'colon' },
  { action: { kind: 'punctuation', text: ',' }, phrase: 'comma' },
  { action: { kind: 'punctuation', text: '.' }, phrase: 'period' },
  { action: { kind: 'delete-last-word' }, phrase: 'delete last word' },
  { action: { kind: 'toggle-mark', mark: 'bold' }, phrase: 'toggle bold' },
  { action: { kind: 'toggle-mark', mark: 'italic' }, phrase: 'toggle italic' },
  {
    action: { kind: 'toggle-mark', mark: 'underline' },
    phrase: 'toggle underline',
  },
  {
    action: { kind: 'toggle-mark', mark: 'strikethrough' },
    phrase: 'toggle strikethrough',
  },
  { action: { command: 'stop', kind: 'control' }, phrase: 'stop listening' },
  { action: { command: 'pause', kind: 'control' }, phrase: 'pause dictation' },
  { action: { kind: 'undo' }, phrase: 'undo that' },
];

const STANDALONE_VOICE_COMMANDS: Readonly<
  Record<string, VoiceDictationAction>
> = {
  bold: { kind: 'toggle-mark', mark: 'bold' },
  'heading 1': { blockType: 'h1', kind: 'set-block' },
  'heading 2': { blockType: 'h2', kind: 'set-block' },
  'heading 3': { blockType: 'h3', kind: 'set-block' },
  italic: { kind: 'toggle-mark', mark: 'italic' },
  italics: { kind: 'toggle-mark', mark: 'italic' },
  strikethrough: { kind: 'toggle-mark', mark: 'strikethrough' },
  underline: { kind: 'toggle-mark', mark: 'underline' },
  undo: { kind: 'undo' },
};

const isWordBoundaryChar = (ch: string | undefined): boolean =>
  !ch || /[\s.,!?;:()[\]"'/-]/.test(ch);

/**
 * Parses continuous spoken dictation into ordered literal text insertions,
 * punctuation, block/mark formatting actions, and dictation controls.
 */
export const parseVoiceDictationInput = (
  transcript: string
): readonly VoiceDictationAction[] => {
  const clean = normalizeDocAudioText(transcript);
  if (!clean) return [];

  const lowerFull = clean.toLowerCase();
  const standalone = STANDALONE_VOICE_COMMANDS[lowerFull];
  if (standalone) return [standalone];

  const actions: VoiceDictationAction[] = [];
  let cursor = 0;
  let buffer = '';

  const flushBuffer = (): void => {
    const trimmed = buffer.trim();
    if (trimmed) {
      actions.push({ kind: 'insert-text', text: trimmed });
    }
    buffer = '';
  };

  while (cursor < clean.length) {
    let matched: {
      readonly action: VoiceDictationAction;
      readonly len: number;
    } | null = null;

    if (isWordBoundaryChar(clean[cursor - 1])) {
      for (const rule of VOICE_COMMAND_RULES) {
        const end = cursor + rule.phrase.length;
        if (
          end <= clean.length &&
          lowerFull.slice(cursor, end) === rule.phrase &&
          isWordBoundaryChar(clean[end])
        ) {
          matched = { action: rule.action, len: rule.phrase.length };
          break;
        }
      }
    }

    if (matched) {
      flushBuffer();
      actions.push(matched.action);
      cursor += matched.len;
      while (cursor < clean.length && clean[cursor] === ' ') cursor += 1;
    } else {
      buffer += clean[cursor];
      cursor += 1;
    }
  }

  flushBuffer();
  return actions;
};
