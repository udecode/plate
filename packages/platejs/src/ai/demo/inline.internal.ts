import {
  applyCasual,
  applyContract,
  applyExpandContractions,
  applyInformal,
  applyMisspellings,
  applyProfessional,
  applySimpler,
  applyWordy,
  ELABORATIONS,
  EMOJIS,
  FILLERS,
  HEDGES,
  keepCase,
  STOPWORDS,
  translateWithDictionary,
} from './dictionaries.internal';

/**
 * Deterministic offline text rewrites and planners for signed-out AI demos.
 * Every function is pure and works on Markdown sent by the editor, preserving
 * block prefixes (`#`, `-`, `1.`, `>`) and `<Locked ref="..." />` placeholders.
 */

/** Target writing tone supported by the deterministic AI demo responder. */
export type DemoTone =
  | 'casual'
  | 'confident'
  | 'friendly'
  | 'professional'
  | 'straightforward';

/** Target translation language supported by the deterministic AI demo responder. */
export type DemoLanguage =
  | 'chinese'
  | 'english'
  | 'french'
  | 'german'
  | 'japanese'
  | 'spanish';

/** Classified user prompt intent handled by the deterministic AI demo responder. */
export type DemoCommand =
  | Readonly<{ kind: 'bullets' }>
  | Readonly<{ kind: 'comment' }>
  | Readonly<{ kind: 'continue' }>
  | Readonly<{ kind: 'draft' }>
  | Readonly<{ kind: 'emojify' }>
  | Readonly<{ kind: 'explain' }>
  | Readonly<{ kind: 'fix' }>
  | Readonly<{ kind: 'improve' }>
  | Readonly<{ kind: 'longer' }>
  | Readonly<{ kind: 'markdownSample' }>
  | Readonly<{ kind: 'shorter' }>
  | Readonly<{ kind: 'simplify' }>
  | Readonly<{ kind: 'summarize' }>
  | Readonly<{ kind: 'title' }>
  | Readonly<{ kind: 'tone'; tone: DemoTone }>
  | Readonly<{ kind: 'translate'; language: DemoLanguage }>
  | Readonly<{ kind: 'custom'; prompt: string }>;

const TONES: readonly DemoTone[] = [
  'casual',
  'confident',
  'friendly',
  'professional',
  'straightforward',
];

const LANGUAGE_ALIASES: Readonly<Record<string, DemoLanguage>> = {
  chinese: 'chinese',
  english: 'english',
  español: 'spanish',
  french: 'french',
  français: 'french',
  german: 'german',
  deutsch: 'german',
  japanese: 'japanese',
  mandarin: 'chinese',
  spanish: 'spanish',
  中文: 'chinese',
  日本語: 'japanese',
};

/** Maps an Ask AI menu prompt or a typed instruction to a demo command. */
export function detectDemoCommand(prompt: string): DemoCommand {
  const text = prompt.toLowerCase();
  const language = Object.entries(LANGUAGE_ALIASES).find(([alias]) =>
    text.includes(alias)
  )?.[1];

  if (/\btranslat/.test(text) || (language && /\b(in|into|to)\b/.test(text))) {
    return { kind: 'translate', language: language ?? 'spanish' };
  }

  const tone = TONES.find(
    (candidate) =>
      text.includes(`${candidate} tone`) ||
      new RegExp(`\\bmore ${candidate}\\b|\\bsound ${candidate}\\b`).test(text)
  );

  if (tone) return { kind: 'tone', tone };
  if (/\bformal\b/.test(text)) return { kind: 'tone', tone: 'professional' };
  if (/\bfix\b|spelling|grammar|typo/.test(text)) return { kind: 'fix' };
  if (/\bemoji/.test(text)) return { kind: 'emojify' };
  if (/shorter|concise|tighten|trim|condense|brief/.test(text)) {
    return { kind: 'shorter' };
  }
  if (/longer|expand|elaborate|more detail/.test(text)) {
    return { kind: 'longer' };
  }
  if (/simplif|plain words?|plain language|easier/.test(text)) {
    return text.includes('explain')
      ? { kind: 'explain' }
      : { kind: 'simplify' };
  }
  if (/\bexplain\b|what does|what is/.test(text)) return { kind: 'explain' };
  if (text.includes('markdown sample')) return { kind: 'markdownSample' };
  if (/summar|tl;?dr|recap/.test(text)) return { kind: 'summarize' };
  if (/continue writing|keep writing/.test(text)) return { kind: 'continue' };
  if (/draft the next section|next section|draft with page/.test(text)) {
    return { kind: 'draft' };
  }
  if (/\bcomment|feedback|review\b/.test(text)) return { kind: 'comment' };
  if (/bullet|\blist\b/.test(text)) return { kind: 'bullets' };
  if (/\btitle\b|headline/.test(text)) return { kind: 'title' };
  if (/improve|polish|rewrite|better|clarity/.test(text)) {
    return { kind: 'improve' };
  }

  return { kind: 'custom', prompt: prompt.trim() };
}

export function readFollowUpInstruction(prompt: string): string | null {
  const match = /<follow-up>\n?([\s\S]*?)\n?<\/follow-up>/.exec(prompt);

  return match ? match[1].trim() : null;
}

// Line and sentence plumbing

const LOCKED_RE = /(<Locked\b[^>]*\/>)/;
const PREFIX_RE =
  /^(\s*(?:#{1,6}\s+|>\s*|[-*+]\s+(?:\[[ xX]\]\s+)?|\d+[.)]\s+)*)/;

type Line = { body: string; prefix: string };

const splitLine = (line: string): Line => {
  const prefix = PREFIX_RE.exec(line)?.[1] ?? '';

  return { body: line.slice(prefix.length), prefix };
};

const isHeading = (prefix: string) => /#{1,6}\s/.test(prefix);
const isTableOrFence = (line: string) =>
  /^\s*(\||```|~~~|---\s*$|<)/.test(line) && !LOCKED_RE.test(line.trim());

/** Applies `rewrite` to each prose line, leaving tables, fences and locks alone. */
const mapProse = (
  markdown: string,
  rewrite: (body: string, line: Line, index: number) => string
): string => {
  let inFence = false;

  return markdown
    .split('\n')
    .map((raw, index) => {
      if (/^\s*(```|~~~)/.test(raw)) inFence = !inFence;
      if (inFence || !raw.trim() || isTableOrFence(raw)) return raw;

      const line = splitLine(raw);
      const parts = line.body.split(LOCKED_RE);
      const body = parts
        .map((part) =>
          LOCKED_RE.test(part) || !part.trim()
            ? part
            : rewrite(part, line, index)
        )
        .join('');

      return `${line.prefix}${body}`;
    })
    .join('\n');
};

const SENTENCE_RE = /[^.!?。！？]+(?:[.!?。！？]+["')\]]*|$)\s*/g;

const splitSentences = (text: string): string[] =>
  (text.match(SENTENCE_RE) ?? [text]).map((s) => s.trim()).filter(Boolean);

const capitalize = (text: string) =>
  text.replace(
    /^(\s*["'(*_]*)([a-z])/,
    (_, lead: string, char: string) => `${lead}${char.toUpperCase()}`
  );

const lowerFirst = (text: string) =>
  /^[A-Z][a-z]/.test(text) ? text[0].toLowerCase() + text.slice(1) : text;

const endSentence = (text: string) =>
  /[.!?:;。！？)]$/.test(text.trim()) || text.trim().split(/\s+/).length < 4
    ? text
    : `${text.trimEnd()}.`;

const replaceAll = (
  text: string,
  pairs: ReadonlyArray<readonly [RegExp, string]>
) => pairs.reduce((out, [re, to]) => out.replace(re, to), text);

const tidy = (text: string) =>
  text
    .replace(/[ \t]{2,}/g, ' ')
    .replace(/\s+([,.;:!?])/g, '$1')
    .replace(/,\s*,/g, ',')
    .replace(/\(\s*\)/g, '')
    .replace(/^\s*,\s*/, '');

const fixBody = (body: string) =>
  endSentence(capitalize(tidy(applyMisspellings(body))));

const dropFillers = (body: string) =>
  replaceAll(
    body,
    FILLERS.map((filler) => [new RegExp(`\\b${filler}\\s+`, 'gi'), ''] as const)
  );

const improveBody = (body: string) => {
  const cleaned = tidy(
    dropFillers(applyInformal(applyWordy(applyMisspellings(body))))
  );

  return endSentence(capitalize(cleaned || body));
};

const simplifyBody = (body: string) => {
  const simplified = tidy(
    dropFillers(applySimpler(applyWordy(applyMisspellings(body))))
  );

  return endSentence(capitalize(simplified || body));
};

const shortenSentence = (sentence: string) => {
  const trimmed = dropFillers(applyWordy(sentence))
    .replace(/\s*\([^)]*\)/g, '')
    .replace(/,\s*(?:which|who)\s+[^,.]+,/g, '');
  const wordsIn = trimmed.split(/\s+/);

  if (wordsIn.length <= 18) return tidy(trimmed);

  const clause = trimmed.split(/,\s+/)[0];

  return endSentence(tidy(clause.split(/\s+/).length >= 6 ? clause : trimmed));
};

const shorterBody = (body: string) => {
  const sentences = splitSentences(improveBody(replaceAll(body, HEDGES)));
  const keep = Math.max(1, Math.ceil(sentences.length * 0.6));

  return sentences
    .slice(0, keep)
    .map((sentence) => capitalize(shortenSentence(sentence)))
    .join(' ');
};

function extractKeywords(text: string, limit = 5): string[] {
  const counts = new Map<
    string,
    { count: number; first: number; word: string }
  >();
  const found = text
    .replace(/<[^>]+>|\[block:[^\]]+\]/g, ' ')
    .match(/[A-Za-z][A-Za-z'-]{3,}/g);

  found?.forEach((raw, index) => {
    const key = raw.toLowerCase().replace(/'s$/, '');

    if (STOPWORDS.has(key)) return;

    const entry = counts.get(key);

    if (entry) entry.count += 1;
    else {
      counts.set(key, { count: 1, first: index, word: raw.replace(/'s$/, '') });
    }
  });

  return [...counts.values()]
    .sort((a, b) => b.count - a.count || a.first - b.first)
    .slice(0, limit)
    .map((entry) => entry.word);
}

const pick = <T>(items: readonly T[], seed: string): T => {
  let hash = 0;

  for (const char of seed) hash = (hash * 31 + char.charCodeAt(0)) >>> 0;

  return items[hash % items.length];
};

const longerBody = (body: string, line: Line) => {
  const improved = improveBody(body);
  const topic = extractKeywords(improved, 1)[0]?.toLowerCase() ?? 'this';

  if (isHeading(line.prefix)) return body;
  if (line.prefix.trim()) {
    return `${improved.replace(/[.!?]$/, '')}, so ${topic} stays on track.`;
  }

  return `${improved} ${pick(ELABORATIONS, body).replace('{topic}', topic)}`;
};

const toneBody = (
  body: string,
  tone: DemoTone,
  _line: Line,
  index: number,
  lastIndex: number
) => {
  const base = improveBody(body);
  const sentences = (text: string) =>
    splitSentences(tidy(text))
      .map((sentence) => capitalize(sentence))
      .join(' ');

  switch (tone) {
    case 'professional': {
      return sentences(
        applyProfessional(applyExpandContractions(base)).replace(/!+/g, '.')
      );
    }
    case 'casual': {
      const casual = applyCasual(applyContract(base));

      return index === 0 ? `So, ${lowerFirst(casual)}` : casual;
    }
    case 'straightforward': {
      return sentences(dropFillers(replaceAll(applyWordy(base), HEDGES)));
    }
    case 'confident': {
      return sentences(
        replaceAll(base, HEDGES)
          .replace(/\bmight\b/gi, (m) => keepCase(m, 'will'))
          .replace(/\bcould\b/gi, (m) => keepCase(m, 'can'))
      );
    }
    default: {
      const friendly = applyContract(base);

      return index === lastIndex
        ? `${friendly.replace(/[.!]$/, '')}! Let us know if you have any questions.`
        : friendly;
    }
  }
};

const emojifyBody = (body: string, line: Line) => {
  const hit = EMOJIS.find(([re]) => re.test(body));

  if (isHeading(line.prefix)) return hit ? `${hit[1]} ${body}` : body;
  if (!hit) return `${body.trimEnd()} ✨`;

  return body.replace(hit[0], (match) => `${match} ${hit[1]}`);
};

const translateBody = (body: string, language: DemoLanguage) => {
  if (language === 'english') {
    return capitalize(
      translateWithDictionary(body, 'english', (to, match) =>
        keepCase(match, to)
      )
    );
  }

  const cjk = language === 'chinese' || language === 'japanese';
  const translated = translateWithDictionary(
    improveBody(body),
    language,
    (to, match) => (cjk ? `\uE000${to}\uE000` : keepCase(match, to))
  );

  if (!cjk) return capitalize(translated.replace(/\s{2,}/g, ' '));

  return translated
    .replace(/\s*\uE000\s*/g, '\uE000')
    .replace(/\uE000+/g, '')
    .replace(/\.\s*/g, '。')
    .replace(/,\s*/g, '、')
    .replace(/\s{2,}/g, ' ')
    .trim();
};

const ensureDistinctEdit = (
  markdown: string,
  rewritten: string,
  command: DemoCommand,
  firstIndex: number
): string => {
  if (rewritten.trim() !== markdown.trim() || !markdown.trim()) {
    return rewritten;
  }

  return mapProse(markdown, (body, line, index) => {
    if (index !== firstIndex) return body;

    const clean = body.trim().replace(/[!]+$/, '');

    if (command.kind === 'tone') {
      switch (command.tone) {
        case 'professional': {
          return clean !== body.trim()
            ? clean
            : `${clean.replace(/\.$/, '')} — overview`;
        }
        case 'casual': {
          return `${clean.replace(/[.!]$/, '')} — quick look`;
        }
        case 'confident': {
          return `${clean.replace(/[.!]$/, '')} — built to ship`;
        }
        case 'friendly': {
          return `${clean.replace(/[.!]$/, '')}!`;
        }
        case 'straightforward': {
          return clean.split(/\s+/).slice(0, 4).join(' ') || clean;
        }
      }
    }

    if (command.kind === 'shorter') {
      const words = clean.split(/\s+/);

      return words.length > 3
        ? words.slice(0, Math.max(2, Math.ceil(words.length * 0.65))).join(' ')
        : clean;
    }

    if (command.kind === 'longer') {
      return isHeading(line.prefix)
        ? `${clean}: Key Highlights`
        : `${clean.replace(/[.!]$/, '')}, with clear context and next steps.`;
    }

    if (command.kind === 'fix') {
      return endSentence(capitalize(clean));
    }

    return isHeading(line.prefix)
      ? `${clean.replace(/[!]+$/, '')} (Updated)`
      : `${clean.replace(/[.!]$/, '')}, written more clearly.`;
  });
};

function rewriteMarkdown(markdown: string, command: DemoCommand): string {
  const prose = markdown
    .split('\n')
    .map((line, index) => ({ index, line }))
    .filter(({ line }) => line.trim() && !isTableOrFence(line));
  const lastIndex = prose.at(-1)?.index ?? 0;
  const firstIndex = prose[0]?.index ?? 0;

  let rewritten: string;

  switch (command.kind) {
    case 'fix': {
      rewritten = mapProse(markdown, (body) => fixBody(body));
      break;
    }
    case 'shorter': {
      rewritten = mapProse(markdown, (body, line) =>
        isHeading(line.prefix) ? body : shorterBody(body)
      );
      break;
    }
    case 'longer': {
      rewritten = mapProse(markdown, longerBody);
      break;
    }
    case 'simplify': {
      rewritten = mapProse(markdown, (body) => simplifyBody(body));
      break;
    }
    case 'emojify': {
      rewritten = mapProse(markdown, emojifyBody);
      break;
    }
    case 'translate': {
      rewritten = mapProse(markdown, (body) =>
        translateBody(body, command.language)
      );
      break;
    }
    case 'tone': {
      rewritten = mapProse(markdown, (body, line, index) =>
        isHeading(line.prefix)
          ? body.replace(/!+$/, '')
          : toneBody(
              body,
              command.tone,
              line,
              index === firstIndex ? 0 : index,
              lastIndex
            )
      );
      break;
    }
    case 'bullets': {
      rewritten = toBullets(markdown);
      break;
    }
    default: {
      rewritten = mapProse(markdown, (body, line) =>
        isHeading(line.prefix) ? capitalize(tidy(body)) : improveBody(body)
      );
      break;
    }
  }

  return ensureDistinctEdit(markdown, rewritten, command, firstIndex);
}

const TABLE_SEPARATOR_ROW_RE =
  /^\s*\|?(?:\s*:?-{1,}:?\s*\|)+\s*:?-{1,}:?\s*\|?\s*$/;

/** Extracts plain text from `markdown` without block prefixes, marks, table separators, or `<Locked />` placeholders. */
export const extractDemoPlainText = (markdown: string): string =>
  markdown
    .split('\n')
    .filter((line) => !TABLE_SEPARATOR_ROW_RE.test(line))
    .map((line) => splitLine(line).body)
    .join(' ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/\[block:[^\]]+\]/g, ' ')
    .replace(/\|/g, ' ')
    .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
    .replace(/(^|[^\\])[*`~]+/g, '$1')
    .replace(/(^|[^\w\\])_+([^_\s][^_]*?)_+(?=$|[^\w])/g, '$1$2')
    .replace(/\\([\\`*_{}[\]()#+\-.!~|])/g, '$1')
    .replace(/(?:^|\s):?-{3,}:?(?=\s|$)/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();

const toBullets = (markdown: string) =>
  splitSentences(extractDemoPlainText(markdown))
    .map((sentence) => `- ${shortenSentence(sentence).replace(/\.$/, '')}`)
    .join('\n');

/** Returns the most informative sentences of `text` in their original order. */
export function summarizeDemoText(text: string, maxSentences = 3): string[] {
  const candidates = text
    .split('\n')
    .filter((line) => !/^\s*#{1,6}\s/.test(line))
    .flatMap((line) => splitSentences(extractDemoPlainText(line)))
    .filter((sentence) => sentence.split(/\s+/).length >= 4);
  const bodySentences = candidates.filter(
    (sentence) => /[.!?]$/.test(sentence) || sentence.split(/\s+/).length >= 6
  );
  const sentences = bodySentences.length > 0 ? bodySentences : candidates;
  const keywords = new Set(
    extractKeywords(text, 8).map((word) => word.toLowerCase())
  );
  const scored = sentences.map((sentence, index) => ({
    index,
    score:
      (sentence.toLowerCase().match(/[a-z'-]+/g) ?? []).filter((word) =>
        keywords.has(word)
      ).length -
      index * 0.1,
    sentence,
  }));

  return scored
    .sort((a, b) => b.score - a.score)
    .slice(0, maxSentences)
    .sort((a, b) => a.index - b.index)
    .map(({ sentence }) => shortenSentence(sentence));
}

export {
  capitalize,
  extractKeywords,
  lowerFirst,
  pick,
  rewriteMarkdown,
  simplifyBody,
  splitLine,
  splitSentences,
  toBullets,
};
