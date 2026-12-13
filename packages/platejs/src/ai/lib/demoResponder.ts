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

function readFollowUpInstruction(prompt: string): string | null {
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

/** Keeps the case of the first letter of `match` on `to`. */
const keepCase = (match: string, to: string) =>
  /^[A-Z]/.test(match) && to ? to[0].toUpperCase() + to.slice(1) : to;

const applyWords = (
  text: string,
  pairs: ReadonlyArray<readonly [string, string]>
) =>
  pairs.reduce(
    (out, [from, to]) =>
      out.replace(new RegExp(`\\b${from}\\b`, 'gi'), (match) =>
        keepCase(match, to)
      ),
    text
  );

const tidy = (text: string) =>
  text
    .replace(/[ \t]{2,}/g, ' ')
    .replace(/\s+([,.;:!?])/g, '$1')
    .replace(/,\s*,/g, ',')
    .replace(/\(\s*\)/g, '')
    .replace(/^\s*,\s*/, '');

// Rewrites

const MISSPELLINGS: ReadonlyArray<readonly [string, string]> = [
  ['teh', 'the'],
  ['recieve', 'receive'],
  ['recieved', 'received'],
  ['seperate', 'separate'],
  ['definately', 'definitely'],
  ['occured', 'occurred'],
  ['untill', 'until'],
  ['wich', 'which'],
  ['alot', 'a lot'],
  ['becuase', 'because'],
  ['beleive', 'believe'],
  ['accomodate', 'accommodate'],
  ['adress', 'address'],
  ['begining', 'beginning'],
  ['calender', 'calendar'],
  ['commited', 'committed'],
  ['enviroment', 'environment'],
  ['goverment', 'government'],
  ['occassion', 'occasion'],
  ['publically', 'publicly'],
  ['recomend', 'recommend'],
  ['succesful', 'successful'],
  ['tommorow', 'tomorrow'],
  ['truely', 'truly'],
  ['wierd', 'weird'],
  ['thier', 'their'],
  ['arguement', 'argument'],
  ['existance', 'existence'],
  ['neccessary', 'necessary'],
  ['dont', "don't"],
  ['doesnt', "doesn't"],
  ['didnt', "didn't"],
  ['cant', "can't"],
  ['wont', "won't"],
  ['isnt', "isn't"],
  ['im', "I'm"],
  ['ive', "I've"],
  ['i', 'I'],
];

const fixBody = (body: string) =>
  splitSentences(
    tidy(applyWords(body, MISSPELLINGS).replace(/\b(\w+)\s+\1\b/gi, '$1'))
  )
    .map((sentence) => capitalize(sentence))
    .join(' ');

const WORDY: ReadonlyArray<readonly [string, string]> = [
  ['in order to', 'to'],
  ['due to the fact that', 'because'],
  ['at this point in time', 'now'],
  ['is able to', 'can'],
  ['are able to', 'can'],
  ['make a decision', 'decide'],
  ['a lot of', 'many'],
  ['lots of', 'many'],
  ['very important', 'essential'],
  ['very good', 'excellent'],
  ['very bad', 'poor'],
  ['very big', 'large'],
  ['very small', 'tiny'],
  ['utilize', 'use'],
  ['utilizes', 'uses'],
  ['in the near future', 'soon'],
  ['for the purpose of', 'for'],
  ['with regard to', 'about'],
  ['in spite of the fact that', 'although'],
  ['it is important to note that', ''],
];

const FILLERS = [
  'really',
  'basically',
  'actually',
  'just',
  'quite',
  'simply',
  'literally',
  'kind of',
  'sort of',
  'totally',
];

const dropFillers = (body: string) =>
  replaceAll(
    body,
    FILLERS.map((filler) => [new RegExp(`\\b${filler}\\s+`, 'gi'), ''] as const)
  );

const INFORMAL: ReadonlyArray<readonly [string, string]> = [
  ['gonna', 'going to'],
  ['wanna', 'want to'],
  ['gotta', 'have to'],
  ['kinda', 'somewhat'],
  ['sorta', 'somewhat'],
];

const improveBody = (body: string) =>
  splitSentences(
    fixBody(
      dropFillers(applyWords(applyWords(body, WORDY), INFORMAL)).replace(
        /\b(might|may|could) (maybe|perhaps|possibly) /gi,
        '$1 '
      )
    )
  )
    .map((sentence) => capitalize(endSentence(tidy(sentence))))
    .join(' ');

const SIMPLER: ReadonlyArray<readonly [string, string]> = [
  ['utilize', 'use'],
  ['utilization', 'use'],
  ['facilitate', 'help'],
  ['approximately', 'about'],
  ['commence', 'start'],
  ['terminate', 'end'],
  ['endeavor', 'try'],
  ['demonstrate', 'show'],
  ['demonstrates', 'shows'],
  ['sufficient', 'enough'],
  ['additional', 'more'],
  ['numerous', 'many'],
  ['subsequently', 'later'],
  ['prior to', 'before'],
  ['in the event that', 'if'],
  ['consequently', 'so'],
  ['nevertheless', 'still'],
  ['therefore', 'so'],
  ['purchase', 'buy'],
  ['assistance', 'help'],
  ['obtain', 'get'],
  ['require', 'need'],
  ['requires', 'needs'],
  ['leverage', 'use'],
  ['optimal', 'best'],
  ['methodology', 'method'],
  ['functionality', 'features'],
  ['initiate', 'start'],
  ['implement', 'build'],
  ['regarding', 'about'],
  ['comprehensive', 'full'],
  ['objective', 'goal'],
  ['ascertain', 'find out'],
  ['anticipate', 'expect'],
];

const simplifyBody = (body: string) =>
  splitSentences(applyWords(improveBody(body), SIMPLER))
    .flatMap((sentence) => {
      const parts = sentence.split(/;\s+|,\s+(?:and|but|which)\s+/);

      return parts.length > 1 && sentence.split(/\s+/).length > 16
        ? parts.map((part) => endSentence(capitalize(part.trim())))
        : [sentence];
    })
    .map((sentence) => capitalize(tidy(sentence)))
    .join(' ');

const shortenSentence = (sentence: string) => {
  const trimmed = dropFillers(applyWords(sentence, WORDY))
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

const STOPWORDS = new Set(
  'a an and are as at be been going gonna think week next but by can could did do does for from had has have he her his how i if in into is it its just me more most my no not of on or our out over she so some than that the their them then there these they this those through to too under up us very was we were what when where which while who why will with would you your about after again all also any because before being both each few further here him itself let make many much must now only other own same should such them then there these until upon well'.split(
    ' '
  )
);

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

const ELABORATIONS = [
  'In practice, this gives {topic} a clear owner and fewer surprises.',
  'That context helps readers see why {topic} matters right now.',
  'It also sets a concrete expectation for what happens next with {topic}.',
  'Spelling this out keeps everyone aligned on {topic} before decisions are made.',
];

const longerBody = (body: string, line: Line) => {
  const improved = improveBody(body);
  const topic = extractKeywords(improved, 1)[0]?.toLowerCase() ?? 'this';

  if (isHeading(line.prefix)) return body;
  if (line.prefix.trim()) {
    return `${improved.replace(/[.!?]$/, '')}, so ${topic} stays on track.`;
  }

  return `${improved} ${pick(ELABORATIONS, body).replace('{topic}', topic)}`;
};

const EXPAND_CONTRACTIONS: ReadonlyArray<readonly [string, string]> = [
  ["don't", 'do not'],
  ["doesn't", 'does not'],
  ["didn't", 'did not'],
  ["can't", 'cannot'],
  ["won't", 'will not'],
  ["isn't", 'is not'],
  ["aren't", 'are not'],
  ["it's", 'it is'],
  ["we're", 'we are'],
  ["they're", 'they are'],
  ["you're", 'you are'],
  ["I'm", 'I am'],
  ["we'll", 'we will'],
  ["let's", 'let us'],
  ["that's", 'that is'],
];

const CONTRACT: ReadonlyArray<readonly [string, string]> =
  EXPAND_CONTRACTIONS.filter(([, long]) => long !== 'let us').map(
    ([short, long]) => [long, short] as const
  );

const HEDGES: ReadonlyArray<readonly [RegExp, string]> = [
  [/\bI think (that )?/gi, ''],
  [/\bwe think (that )?/gi, ''],
  [/\bI believe (that )?/gi, ''],
  [/\bit seems (like|that) /gi, ''],
  [/\bperhaps /gi, ''],
  [/\bmaybe /gi, ''],
  [/\bprobably /gi, ''],
  [/\bpossibly /gi, ''],
  [/\bsomewhat /gi, ''],
  [/\bin my opinion,? /gi, ''],
  [/\bcould potentially\b/gi, 'can'],
  [/\bshould be able to\b/gi, 'will'],
  [/\bwe hope to\b/gi, 'we will'],
  [/\bwe'?ll try to\b/gi, 'we will'],
  [/\btry to\b/gi, ''],
];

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
        applyWords(applyWords(base, EXPAND_CONTRACTIONS), [
          ['guys', 'everyone'],
          ['gonna', 'going to'],
          ['wanna', 'want to'],
          ['stuff', 'materials'],
          ['awesome', 'excellent'],
          ['kinda', 'somewhat'],
          ['super', 'highly'],
          ['okay', 'acceptable'],
          ['get', 'obtain'],
          ['fix', 'resolve'],
          ['big', 'significant'],
        ]).replace(/!+/g, '.')
      );
    }
    case 'casual': {
      const casual = applyWords(applyWords(base, CONTRACT), [
        ['therefore', 'so'],
        ['however', 'but'],
        ['additionally', 'plus'],
        ['utilize', 'use'],
        ['assist', 'help'],
        ['regarding', 'about'],
        ['obtain', 'get'],
        ['significant', 'big'],
      ]);

      return index === 0 ? `So, ${lowerFirst(casual)}` : casual;
    }
    case 'straightforward': {
      return sentences(
        dropFillers(replaceAll(applyWords(base, WORDY), HEDGES))
      );
    }
    case 'confident': {
      return sentences(
        replaceAll(base, HEDGES)
          .replace(/\bmight\b/gi, (m) => keepCase(m, 'will'))
          .replace(/\bcould\b/gi, (m) => keepCase(m, 'can'))
      );
    }
    default: {
      const friendly = applyWords(base, CONTRACT);

      return index === lastIndex
        ? `${friendly.replace(/[.!]$/, '')}! Let us know if you have any questions.`
        : friendly;
    }
  }
};

const EMOJIS: ReadonlyArray<readonly [RegExp, string]> = [
  [/\b(launch|ship|release|rollout)\w*/i, '🚀'],
  [/\b(goal|target|objective|okr)s?\b/i, '🎯'],
  [/\b(risk|warning|blocker|issue)s?\b/i, '⚠️'],
  [/\b(idea|brainstorm|insight)s?\b/i, '💡'],
  [/\b(team|people|members?|hiring)\b/i, '👥'],
  [/\b(price|pricing|billing|revenue|cost|budget|money)\b/i, '💰'],
  [
    /\b(date|deadline|week|month|quarter|schedule|november|december|monday|friday)\b/i,
    '📅',
  ],
  [/\b(grow|growth|increase|up)\w*/i, '📈'],
  [/\b(done|complete|completed|finished|shipped)\b/i, '✅'],
  [/\b(bug|fix|error|crash)\w*/i, '🐛'],
  [/\b(security|sso|secure|privacy|password)\b/i, '🔒'],
  [/\b(support|help|customer|users?)\b/i, '🤝'],
  [/\b(data|metric|analytics|report|numbers?)s?\b/i, '📊'],
  [/\b(write|writing|doc|docs|page|notes?)\b/i, '📝'],
  [/\b(fast|speed|quick|performance)\w*/i, '⚡'],
  [/\b(email|inbox|message)s?\b/i, '📧'],
  [/\b(meeting|sync|standup|call)s?\b/i, '🗓️'],
  [/\b(win|celebrate|congrats|party)\w*/i, '🎉'],
  [/\b(design|ui|ux|color)s?\b/i, '🎨'],
  [/\b(code|api|engineering|developer)s?\b/i, '💻'],
  [/\b(search|find|discover)\w*/i, '🔍'],
  [/\b(love|favorite|happy)\b/i, '❤️'],
  [/\b(ai|automation|magic)\b/i, '✨'],
];

const emojifyBody = (body: string, line: Line) => {
  const hit = EMOJIS.find(([re]) => re.test(body));

  if (isHeading(line.prefix)) return hit ? `${hit[1]} ${body}` : body;
  if (!hit) return `${body.trimEnd()} ✨`;

  return body.replace(hit[0], (match) => `${match} ${hit[1]}`);
};

// Small phrase-first dictionaries; unknown words pass through unchanged.
const DICTIONARIES: Readonly<
  Record<
    Exclude<DemoLanguage, 'english'>,
    ReadonlyArray<readonly [string, string]>
  >
> = {
  chinese: [
    ['we are going to', '我们将'],
    ['we are', '我们'],
    ['going to', '将要'],
    ['pricing page', '定价页面'],
    ['help', '帮助'],
    ['understand', '理解'],
    ['plans', '方案'],
    ['I think', '我认为'],
    ['it might', '它可能'],
    ['might', '可能'],
    ['will', '将'],
    ['ships', '上线'],
    ['teams', '团队'],
    ['needs', '需要'],
    ['before', '之前'],
    ['owner', '负责人'],
    ['thank you', '谢谢'],
    ['next steps', '下一步'],
    ['next week', '下周'],
    ['this week', '本周'],
    ['the team', '团队'],
    ['team', '团队'],
    ['launch', '发布'],
    ['product', '产品'],
    ['customers', '客户'],
    ['customer', '客户'],
    ['goals', '目标'],
    ['goal', '目标'],
    ['risks', '风险'],
    ['risk', '风险'],
    ['support', '支持'],
    ['pricing', '定价'],
    ['plan', '计划'],
    ['meeting', '会议'],
    ['document', '文档'],
    ['page', '页面'],
    ['update', '更新'],
    ['users', '用户'],
    ['data', '数据'],
    ['new', '新的'],
    ['important', '重要的'],
    ['and', '和'],
    ['with', '与'],
    ['for', '为'],
    ['is', '是'],
    ['are', '是'],
    ['we', '我们'],
    ['you', '你'],
    ['our', '我们的'],
    ['will', '将'],
    ['the', ''],
    ['a', ''],
    ['an', ''],
  ],
  french: [
    ['we are going to', 'nous allons'],
    ['we are', 'nous sommes'],
    ['going to', 'en train de'],
    ['pricing page', 'page de tarification'],
    ['help', 'aider'],
    ['understand', 'comprendre'],
    ['plans', 'forfaits'],
    ['I think', 'je pense que'],
    ['it might', 'cela pourrait'],
    ['might', 'pourrait'],
    ['ships', 'sort'],
    ['teams', 'équipes'],
    ['needs', 'a besoin de'],
    ['before', 'avant'],
    ['owner', 'responsable'],
    ['thank you', 'merci'],
    ['next steps', 'prochaines étapes'],
    ['next week', 'la semaine prochaine'],
    ['this week', 'cette semaine'],
    ['the team', "l'équipe"],
    ['team', 'équipe'],
    ['launch', 'lancement'],
    ['product', 'produit'],
    ['customers', 'clients'],
    ['customer', 'client'],
    ['goals', 'objectifs'],
    ['goal', 'objectif'],
    ['risks', 'risques'],
    ['risk', 'risque'],
    ['support', 'support'],
    ['pricing', 'tarification'],
    ['plan', 'plan'],
    ['meeting', 'réunion'],
    ['document', 'document'],
    ['page', 'page'],
    ['update', 'mise à jour'],
    ['users', 'utilisateurs'],
    ['data', 'données'],
    ['new', 'nouveau'],
    ['important', 'important'],
    ['and', 'et'],
    ['with', 'avec'],
    ['for', 'pour'],
    ['is', 'est'],
    ['are', 'sont'],
    ['we', 'nous'],
    ['you', 'vous'],
    ['our', 'notre'],
    ['will', 'va'],
    ['this', 'ce'],
    ['the', 'le'],
    ['a', 'un'],
    ['of', 'de'],
    ['to', 'à'],
    ['in', 'dans'],
    ['on', 'sur'],
  ],
  german: [
    ['we are going to', 'wir werden'],
    ['we are', 'wir sind'],
    ['going to', 'dabei,'],
    ['pricing page', 'Preisseite'],
    ['help', 'helfen'],
    ['understand', 'verstehen'],
    ['plans', 'Tarife'],
    ['I think', 'ich denke'],
    ['it might', 'es könnte'],
    ['might', 'könnte'],
    ['ships', 'erscheint'],
    ['teams', 'Teams'],
    ['needs', 'braucht'],
    ['before', 'vor'],
    ['owner', 'Verantwortliche'],
    ['thank you', 'danke'],
    ['next steps', 'nächste Schritte'],
    ['next week', 'nächste Woche'],
    ['this week', 'diese Woche'],
    ['the team', 'das Team'],
    ['team', 'Team'],
    ['launch', 'Markteinführung'],
    ['product', 'Produkt'],
    ['customers', 'Kunden'],
    ['customer', 'Kunde'],
    ['goals', 'Ziele'],
    ['goal', 'Ziel'],
    ['risks', 'Risiken'],
    ['risk', 'Risiko'],
    ['support', 'Support'],
    ['pricing', 'Preisgestaltung'],
    ['plan', 'Plan'],
    ['meeting', 'Besprechung'],
    ['document', 'Dokument'],
    ['page', 'Seite'],
    ['update', 'Aktualisierung'],
    ['users', 'Nutzer'],
    ['data', 'Daten'],
    ['new', 'neu'],
    ['important', 'wichtig'],
    ['and', 'und'],
    ['with', 'mit'],
    ['for', 'für'],
    ['is', 'ist'],
    ['are', 'sind'],
    ['we', 'wir'],
    ['you', 'Sie'],
    ['our', 'unser'],
    ['will', 'wird'],
    ['this', 'dies'],
    ['the', 'die'],
    ['a', 'ein'],
    ['of', 'von'],
    ['to', 'zu'],
    ['in', 'in'],
    ['on', 'auf'],
  ],
  japanese: [
    ['we are going to', '私たちは'],
    ['we are', '私たちは'],
    ['going to', '予定です'],
    ['pricing page', '価格ページ'],
    ['help', '役立つ'],
    ['understand', '理解する'],
    ['plans', 'プラン'],
    ['I think', '思うに'],
    ['it might', 'かもしれない'],
    ['might', 'かもしれない'],
    ['will', '予定'],
    ['ships', 'リリース'],
    ['teams', 'チーム'],
    ['needs', '必要'],
    ['before', '前に'],
    ['owner', '担当者'],
    ['thank you', 'ありがとうございます'],
    ['next steps', '次のステップ'],
    ['next week', '来週'],
    ['this week', '今週'],
    ['the team', 'チーム'],
    ['team', 'チーム'],
    ['launch', 'ローンチ'],
    ['product', '製品'],
    ['customers', '顧客'],
    ['customer', '顧客'],
    ['goals', '目標'],
    ['goal', '目標'],
    ['risks', 'リスク'],
    ['risk', 'リスク'],
    ['support', 'サポート'],
    ['pricing', '価格'],
    ['plan', '計画'],
    ['meeting', '会議'],
    ['document', 'ドキュメント'],
    ['page', 'ページ'],
    ['update', '更新'],
    ['users', 'ユーザー'],
    ['data', 'データ'],
    ['new', '新しい'],
    ['important', '重要な'],
    ['and', 'と'],
    ['with', 'と'],
    ['for', 'のための'],
    ['we', '私たち'],
    ['you', 'あなた'],
    ['our', '私たちの'],
    ['the', ''],
    ['a', ''],
    ['an', ''],
  ],
  spanish: [
    ['we are going to', 'vamos a'],
    ['we are', 'estamos'],
    ['going to', 'por'],
    ['pricing page', 'página de precios'],
    ['help', 'ayudar'],
    ['understand', 'entender'],
    ['plans', 'planes'],
    ['I think', 'creo que'],
    ['it might', 'podría'],
    ['might', 'podría'],
    ['ships', 'se lanza'],
    ['teams', 'equipos'],
    ['needs', 'necesita'],
    ['before', 'antes de'],
    ['owner', 'responsable'],
    ['thank you', 'gracias'],
    ['next steps', 'próximos pasos'],
    ['next week', 'la próxima semana'],
    ['this week', 'esta semana'],
    ['the team', 'el equipo'],
    ['team', 'equipo'],
    ['launch', 'lanzamiento'],
    ['product', 'producto'],
    ['customers', 'clientes'],
    ['customer', 'cliente'],
    ['goals', 'objetivos'],
    ['goal', 'objetivo'],
    ['risks', 'riesgos'],
    ['risk', 'riesgo'],
    ['support', 'soporte'],
    ['pricing', 'precios'],
    ['plan', 'plan'],
    ['meeting', 'reunión'],
    ['document', 'documento'],
    ['page', 'página'],
    ['update', 'actualización'],
    ['users', 'usuarios'],
    ['data', 'datos'],
    ['new', 'nuevo'],
    ['important', 'importante'],
    ['and', 'y'],
    ['with', 'con'],
    ['for', 'para'],
    ['is', 'es'],
    ['are', 'son'],
    ['we', 'nosotros'],
    ['you', 'usted'],
    ['our', 'nuestro'],
    ['will', 'va a'],
    ['this', 'este'],
    ['the', 'el'],
    ['a', 'un'],
    ['of', 'de'],
    ['to', 'a'],
    ['in', 'en'],
    ['on', 'en'],
  ],
};

/** Common page vocabulary: English, then Spanish, French, German, Japanese, Chinese. */
const VOCABULARY: ReadonlyArray<
  readonly [string, string, string, string, string, string]
> = [
  ['editing', 'edición', 'édition', 'Bearbeitung', '編集', '编辑'],
  [
    'collaborative',
    'colaborativa',
    'collaborative',
    'kollaborative',
    '共同',
    '协作',
  ],
  ['content', 'contenido', 'contenu', 'Inhalt', 'コンテンツ', '内容'],
  ['review', 'revisar', 'relire', 'prüfen', 'レビュー', '审阅'],
  ['refine', 'pulir', 'affiner', 'verfeinern', '磨く', '完善'],
  [
    'seamlessly',
    'sin fricción',
    'sans effort',
    'nahtlos',
    'スムーズに',
    '无缝地',
  ],
  ['text', 'texto', 'texte', 'Text', 'テキスト', '文本'],
  ['writing', 'escritura', 'écriture', 'Schreiben', '執筆', '写作'],
  ['rich', 'enriquecido', 'riche', 'Rich', 'リッチ', '富'],
  ['comments', 'comentarios', 'commentaires', 'Kommentare', 'コメント', '评论'],
  ['suggestions', 'sugerencias', 'suggestions', 'Vorschläge', '提案', '建议'],
  ['changes', 'cambios', 'modifications', 'Änderungen', '変更', '更改'],
  ['documents', 'documentos', 'documents', 'Dokumente', 'ドキュメント', '文档'],
  ['pages', 'páginas', 'pages', 'Seiten', 'ページ', '页面'],
  ['features', 'funciones', 'fonctionnalités', 'Funktionen', '機能', '功能'],
  ['editor', 'editor', 'éditeur', 'Editor', 'エディター', '编辑器'],
  ['experience', 'experiencia', 'expérience', 'Erfahrung', '体験', '体验'],
  ['modern', 'moderno', 'moderne', 'modern', 'モダンな', '现代'],
  ['explore', 'explora', 'explorez', 'entdecken', '探索する', '探索'],
  [
    'documentation',
    'documentación',
    'documentation',
    'Dokumentation',
    'ドキュメント',
    '文档',
  ],
  ['discover', 'descubrir', 'découvrir', 'entdecken', '発見する', '发现'],
  [
    'playground',
    'zona de pruebas',
    'bac à sable',
    'Spielwiese',
    'プレイグラウンド',
    '演练场',
  ],
  ['welcome', 'bienvenido', 'bienvenue', 'willkommen', 'ようこそ', '欢迎'],
  ['share', 'compartir', 'partager', 'teilen', '共有', '分享'],
  ['work', 'trabajo', 'travail', 'Arbeit', '仕事', '工作'],
  ['project', 'proyecto', 'projet', 'Projekt', 'プロジェクト', '项目'],
  ['status', 'estado', 'statut', 'Status', 'ステータス', '状态'],
  [
    'owner',
    'responsable',
    'responsable',
    'Verantwortliche',
    '担当者',
    '负责人',
  ],
  ['tasks', 'tareas', 'tâches', 'Aufgaben', 'タスク', '任务'],
  ['today', 'hoy', "aujourd'hui", 'heute', '今日', '今天'],
  ['summary', 'resumen', 'résumé', 'Zusammenfassung', '要約', '摘要'],
  ['notes', 'notas', 'notes', 'Notizen', 'メモ', '笔记'],
  ['ideas', 'ideas', 'idées', 'Ideen', 'アイデア', '想法'],
  ['questions', 'preguntas', 'questions', 'Fragen', '質問', '问题'],
  ['example', 'ejemplo', 'exemple', 'Beispiel', '例', '示例'],
  ['table', 'tabla', 'tableau', 'Tabelle', '表', '表格'],
  ['image', 'imagen', 'image', 'Bild', '画像', '图片'],
  ['ready', 'listo', 'prêt', 'bereit', '準備完了', '就绪'],
  ['many', 'muchos', 'beaucoup de', 'viele', '多くの', '许多'],
  ['everyone', 'todos', 'tout le monde', 'alle', '全員', '所有人'],
  ['together', 'juntos', 'ensemble', 'zusammen', '一緒に', '一起'],
  ['release', 'lanzamiento', 'version', 'Release', 'リリース', '发布'],
  ['feature', 'función', 'fonctionnalité', 'Funktion', '機能', '功能'],
  ['design', 'diseño', 'conception', 'Design', 'デザイン', '设计'],
  ['report', 'informe', 'rapport', 'Bericht', 'レポート', '报告'],
  [
    'timeline',
    'cronograma',
    'calendrier',
    'Zeitplan',
    'スケジュール',
    '时间表',
  ],
  [
    'roadmap',
    'hoja de ruta',
    'feuille de route',
    'Roadmap',
    'ロードマップ',
    '路线图',
  ],
  ['growth', 'crecimiento', 'croissance', 'Wachstum', '成長', '增长'],
  ['sales', 'ventas', 'ventes', 'Vertrieb', '営業', '销售'],
  ['budget', 'presupuesto', 'budget', 'Budget', '予算', '预算'],
  ['annotations', 'anotaciones', 'annotations', 'Anmerkungen', '注釈', '注释'],
  ['segments', 'segmentos', 'segments', 'Abschnitte', 'セグメント', '片段'],
  [
    'productivity',
    'productividad',
    'productivité',
    'Produktivität',
    '生産性',
    '生产力',
  ],
  ['generate', 'generar', 'générer', 'erzeugen', '生成する', '生成'],
  ['existing', 'existente', 'existant', 'bestehend', '既存の', '现有'],
  ['marks', 'marcas', 'marques', 'Markierungen', 'マーク', '标记'],
  ['headings', 'encabezados', 'titres', 'Überschriften', '見出し', '标题'],
  ['lists', 'listas', 'listes', 'Listen', 'リスト', '列表'],
  ['quotes', 'citas', 'citations', 'Zitate', '引用', '引用'],
  ['structure', 'estructura', 'structure', 'Struktur', '構造', '结构'],
];

const VOCABULARY_COLUMN: Readonly<
  Record<Exclude<DemoLanguage, 'english'>, number>
> = { chinese: 5, french: 2, german: 3, japanese: 4, spanish: 1 };

const dictionaryFor = (language: Exclude<DemoLanguage, 'english'>) => [
  ...DICTIONARIES[language],
  ...VOCABULARY.map(
    (row) => [row[0], row[VOCABULARY_COLUMN[language]] ?? row[0]] as const
  ),
];

const escapeRe = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** Replaces dictionary phrases in one pass, longest first, so output is never retranslated. */
const translateWith = (
  text: string,
  pairs: ReadonlyArray<readonly [string, string]>,
  wrap: (to: string, match: string) => string
) => {
  const lookup = new Map(pairs.map(([from, to]) => [from.toLowerCase(), to]));
  const pattern = [...lookup.keys()]
    .sort((a, b) => b.length - a.length)
    .map(escapeRe)
    .join('|');

  return text.replace(
    new RegExp(`(?<![\\p{L}])(?:${pattern})(?![\\p{L}])`, 'giu'),
    (match) => wrap(lookup.get(match.toLowerCase()) ?? match, match)
  );
};

const translateBody = (body: string, language: DemoLanguage) => {
  if (language === 'english') {
    // Reverse the Latin-script dictionaries so Spanish, French or German reads back.
    const reverse = (['spanish', 'french', 'german'] as const)
      .flatMap((source) => dictionaryFor(source))
      .filter(([, to]) => to && /^[\p{Script=Latin}\s'-]+$/u.test(to))
      .map(([from, to]) => [to, from] as const);

    return capitalize(
      translateWith(body, reverse, (to, match) => keepCase(match, to))
    );
  }

  const cjk = language === 'chinese' || language === 'japanese';
  const translated = translateWith(
    improveBody(body),
    dictionaryFor(language),
    (to, match) => (cjk ? `\uE000${to}\uE000` : keepCase(match, to))
  );

  if (!cjk) return capitalize(translated.replace(/\s{2,}/g, ' '));

  return (
    translated
      // CJK joins translated words without spaces; U+E000 marks their edges.
      .replace(/\s*\uE000\s*/g, '\uE000')
      .replace(/\uE000+/g, '')
      .replace(/\.\s*/g, '。')
      .replace(/,\s*/g, '、')
      .replace(/\s{2,}/g, ' ')
      .trim()
  );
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
  const sentences = text
    .split('\n')
    .flatMap((line) => splitSentences(extractDemoPlainText(line)))
    .filter((sentence) => sentence.split(/\s+/).length >= 4);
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

const titleOf = (markdown: string) =>
  /^#{1,3}\s+(.+)$/m.exec(markdown)?.[1]?.trim() ?? null;

const listPhrase = (items: readonly string[]) =>
  items.length <= 1
    ? (items[0] ?? 'the plan')
    : `${items.slice(0, -1).join(', ')} and ${items.at(-1)}`;

type DemoGenerateInput = Readonly<{
  command: DemoCommand;
  document: string;
  selection: string;
}>;

function generateMarkdown({
  command,
  document,
  selection,
}: DemoGenerateInput): string {
  const source = selection.trim() || document;
  const keywords = extractKeywords(document || selection, 5).map((word) =>
    word.toLowerCase()
  );
  const [k1 = 'the plan', k2 = 'the timeline', k3 = 'the next review'] =
    keywords;
  const title = titleOf(document) ?? 'This page';

  switch (command.kind) {
    case 'continue': {
      const last = splitSentences(
        extractDemoPlainText(selection || document)
      ).at(-1);
      const topic =
        extractKeywords(last ?? document, 1)[0]?.toLowerCase() ?? k1;

      return pick(
        [
          `Next, we will turn ${topic} into a short checklist with one owner per item.`,
          `From there, the focus shifts to how ${topic} affects ${k2} over the coming weeks.`,
          `To keep momentum, we will share a brief update on ${topic} at the end of each week.`,
        ],
        source
      );
    }
    case 'draft': {
      return [
        '## Next steps',
        '',
        `Building on ${title}, here is what moves ${k1} forward:`,
        '',
        `- Confirm an owner for ${k1} and agree on a date.`,
        `- Review how ${k2} affects the plan, and flag blockers early.`,
        `- Share a short written update on ${k3} before the next sync.`,
      ].join('\n');
    }
    case 'summarize': {
      const summary = summarizeDemoText(source, 3);

      return summary.length > 0
        ? `**Summary:** ${summary.join(' ')}`
        : `**Summary:** ${title} covers ${listPhrase(keywords.slice(0, 3))}.`;
    }
    case 'explain': {
      const [first, second] = summarizeDemoText(source, 2);
      const term = extractKeywords(source, 1)[0] ?? k1;

      return [
        `**In plain words:** ${first ? simplifyBody(first) : `this is about ${term}.`}`,
        second
          ? `It also means that ${lowerFirst(simplifyBody(second))}`
          : `The key idea is **${term}**: what it is, and why it matters for ${k2}.`,
      ].join(' ');
    }
    case 'markdownSample': {
      return [
        `## ${title} at a glance`,
        '',
        `A quick **overview** of ${k1}, with _the details that matter most_.`,
        '',
        `- **Focus:** ${k1}`,
        `- **Watch:** ${k2}`,
        `- **Next:** ${k3}`,
        '',
        '| Area | Owner | Status |',
        '| --- | --- | --- |',
        `| ${capitalize(k1)} | You | In progress |`,
        `| ${capitalize(k2)} | Team | Planned |`,
      ].join('\n');
    }
    case 'title': {
      return `# ${capitalize(listPhrase(keywords.slice(0, 2)))}: what to know`;
    }
    case 'bullets': {
      return toBullets(source);
    }
    case 'comment': {
      return '';
    }
    case 'custom': {
      return customMarkdown(command.prompt, {
        document,
        k1,
        k2,
        k3,
        source,
        title,
      });
    }
    default: {
      // Edit-style commands at the cursor rewrite the nearby text.
      return rewriteMarkdown(
        selection.trim() || summarizeDemoText(document, 1).join(' '),
        command
      );
    }
  }
}

const customMarkdown = (
  prompt: string,
  ctx: Readonly<{
    document: string;
    k1: string;
    k2: string;
    k3: string;
    source: string;
    title: string;
  }>
) => {
  const text = prompt.toLowerCase();
  const subject =
    /(?:about|on|for)\s+(.+?)[.?!]*$/i.exec(prompt)?.[1]?.trim() || ctx.k1;

  if (/\bemail\b/.test(text)) {
    return [
      `**Subject:** Update on ${subject}`,
      '',
      'Hi team,',
      '',
      `Quick update on ${subject}: we are on track, and the next milestone is ${ctx.k2}. I will follow up with details on ${ctx.k3} by Friday.`,
      '',
      'Thanks,',
    ].join('\n');
  }
  if (text.includes('outline')) {
    return [
      `## Outline: ${capitalize(subject)}`,
      '',
      `1. Context: why ${subject} matters`,
      `2. Current state of ${ctx.k2}`,
      '3. Options and trade-offs',
      `4. Recommendation and next steps for ${ctx.k3}`,
    ].join('\n');
  }
  if (/idea|brainstorm/.test(text)) {
    return [
      `- Run a one-week pilot of ${subject} with a small group.`,
      `- Pair ${ctx.k1} with ${ctx.k2} so the two efforts share learnings.`,
      `- Write a one-page FAQ about ${subject} for new readers.`,
      `- Add a simple metric to track ${ctx.k3} each week.`,
    ].join('\n');
  }
  if (/faq|question/.test(text)) {
    return [
      `**What is ${subject}?** It is the focus of ${ctx.title}, covering ${ctx.k1} and ${ctx.k2}.`,
      '',
      `**Who owns it?** The team named in this page; add an owner if it is missing.`,
      '',
      `**What happens next?** The next checkpoint is ${ctx.k3}.`,
    ].join('\n');
  }
  if (text.includes('table')) {
    return [
      '| Item | Detail |',
      '| --- | --- |',
      ...summarizeDemoText(ctx.source, 3).map(
        (sentence, index) =>
          `| ${index + 1} | ${sentence.replace(/\|/g, '/')} |`
      ),
    ].join('\n');
  }
  if (/poem|haiku/.test(text)) {
    return [
      `${capitalize(ctx.k1)} takes shape,`,
      `${ctx.k2} close behind it,`,
      `${ctx.k3} comes next.`,
    ].join('\n');
  }

  return `${capitalize(subject)} ties directly to ${ctx.k1}. The clearest next move is to agree on ${ctx.k2}, then check progress on ${ctx.k3} so the plan stays grounded in what this page already says.`;
};

/** Anchored review comment produced by the deterministic AI demo responder. */
export type DemoComment = Readonly<{
  blockRef: string;
  comment: string;
  content: string;
}>;

function reviewBlocks(
  blocks: ReadonlyArray<Readonly<{ markdown: string; ref: string }>>,
  limit = 3
): DemoComment[] {
  return blocks
    .map((block) => {
      const quote = splitSentences(splitLine(block.markdown).body)
        .map((sentence) => sentence.replace(/[*_`~]/g, ''))
        .find((sentence) => block.markdown.includes(sentence));

      return { block, quote };
    })
    .filter(
      (entry): entry is { block: (typeof blocks)[number]; quote: string } =>
        Boolean(entry.quote && entry.quote.split(/\s+/).length >= 4)
    )
    .sort((a, b) => b.block.markdown.length - a.block.markdown.length)
    .slice(0, limit)
    .map(({ block, quote }) => ({
      blockRef: block.ref,
      comment: commentFor(quote),
      content: quote,
    }));
}

const commentFor = (quote: string) => {
  if (/\b(maybe|might|perhaps|probably|could)\b/i.test(quote)) {
    return 'This hedges. Commit to a clearer position, or name what would decide it.';
  }
  if (/\b(will be|was|were|is being|been)\s+\w+ed\b/i.test(quote)) {
    return 'Passive voice hides who owns this. Name the person or team.';
  }
  if (/\d/.test(quote)) {
    return 'Add a source or date for this number so readers can trust it.';
  }
  if (quote.split(/\s+/).length > 24) {
    return 'This sentence runs long. Split it so the main point lands first.';
  }

  return `Say what outcome this delivers for readers, and who acts on it.`;
};

/** Referenced Markdown block or table cell passed into inline AI demo planning. */
export type DemoBlockRef = Readonly<{ markdown: string; ref: string }>;

/** Inline Ask AI interaction mode planned by `planDemoInlineResponse`. */
export type DemoInlineIntent =
  | 'ask'
  | 'comment'
  | 'edit'
  | 'generate'
  | 'table';

/** Editor context passed to `planDemoInlineResponse` for offline inline AI demos. */
export type DemoInlineContext = Readonly<{
  blocks?: readonly DemoBlockRef[];
  intent?: DemoInlineIntent;
  markdown?: string;
  previousDraft?: string;
  prompt?: string;
  selectionMarkdown?: string;
  tableCells?: readonly DemoBlockRef[];
}>;

/** Deterministic inline AI response payload (Markdown text, review comments, or table cell rewrites). */
export type DemoInlinePlan = Readonly<{
  comments: DemoComment[];
  intent: DemoInlineIntent;
  tableCells: readonly DemoBlockRef[];
  text: string;
}>;

const GENERATE_KINDS = new Set<DemoCommand['kind']>([
  'continue',
  'draft',
  'explain',
  'markdownSample',
  'summarize',
  'title',
]);

const rewriteEdit = (source: string, command: DemoCommand) => {
  if (!source) return '';
  if (command.kind === 'custom') {
    const rewritten = rewriteMarkdown(source, { kind: 'improve' });

    return rewritten === source
      ? rewriteMarkdown(source, { kind: 'longer' })
      : rewritten;
  }
  if (GENERATE_KINDS.has(command.kind)) {
    return generateMarkdown({ command, document: source, selection: source });
  }

  return rewriteMarkdown(source, command);
};

/** Plans the deterministic response for one inline Ask AI demo request. */
export function planDemoInlineResponse(
  ctx: DemoInlineContext,
  instruction = ''
): DemoInlinePlan {
  const intent: DemoInlineIntent = ctx.intent ?? 'generate';
  const followUp = ctx.prompt ? readFollowUpInstruction(ctx.prompt) : null;
  const command = detectDemoCommand(
    followUp ?? (instruction || ctx.prompt || '')
  );
  const empty = { comments: [], tableCells: [], text: '' };

  if (intent === 'comment') {
    const blocks = ctx.blocks?.length
      ? ctx.blocks
      : [{ markdown: ctx.selectionMarkdown ?? '', ref: '0' }];

    return { ...empty, comments: reviewBlocks(blocks), intent };
  }
  if (intent === 'table') {
    const edit =
      command.kind === 'custom' ? { kind: 'improve' as const } : command;

    return {
      ...empty,
      intent,
      tableCells: (ctx.tableCells ?? []).map((cell) => ({
        markdown: rewriteMarkdown(cell.markdown, edit),
        ref: cell.ref,
      })),
    };
  }
  if (intent === 'edit') {
    const target =
      ctx.previousDraft?.trim() || ctx.selectionMarkdown?.trim() || '';

    return { ...empty, intent, text: rewriteEdit(target, command) };
  }
  if (ctx.previousDraft?.trim()) {
    return { ...empty, intent, text: rewriteEdit(ctx.previousDraft, command) };
  }

  return {
    ...empty,
    intent,
    text: generateMarkdown({
      command,
      document: ctx.markdown ?? '',
      selection: ctx.selectionMarkdown ?? '',
    }),
  };
}

/** Minimal block snapshot passed to `planDemoWorkspaceEdits`. */
export type DemoWorkspaceBlock = Readonly<{
  id: string;
  locked: boolean;
  markdown: string;
  revision: string;
}>;

/** Block-addressed replacement or insertion patch proposed by `planDemoWorkspaceEdits`. */
export type DemoWorkspaceEdit =
  | Readonly<{
      blockId: string;
      expectedRevision: string;
      markdown: string;
      mode: 'insert_after';
    }>
  | Readonly<{
      blockId: string;
      expectedRevision: string;
      mode: 'replace';
      newText: string;
      oldText: string;
    }>;

const WORKSPACE_INSERT_RE =
  /\b(add|append|insert|draft|write|expand|next steps|mitigat)/i;

/** Picks the sentence in `text` whose words overlap most with `query`. */
export const findDemoSnippet = (text: string, query: string): string => {
  const terms = new Set(
    (query.toLowerCase().match(/[a-z][a-z'-]{2,}/g) ?? []).filter(
      (term) => term.length > 3
    )
  );
  const sentences = splitSentences(text);
  const scored = sentences
    .map((sentence, index) => ({
      index,
      score: (sentence.toLowerCase().match(/[a-z'-]+/g) ?? []).filter((word) =>
        terms.has(word)
      ).length,
      sentence,
    }))
    .sort((a, b) => b.score - a.score || a.index - b.index);

  return scored[0]?.score ? scored[0].sentence : (sentences[0] ?? '');
};

const rewriteLeaf = (leaf: string, command: DemoCommand, first: boolean) => {
  const lead = /^[^\p{L}\p{N}]*/u.exec(leaf)?.[0] ?? '';
  const trail = /\s*$/.exec(leaf)?.[0] ?? '';
  const core = leaf.slice(lead.length, leaf.length - trail.length);

  if (!core) return leaf;

  let next = rewriteMarkdown(core, command).trim();

  if (!(first || /[.!?]\s*$/.test(lead)) && /^\p{Ll}/u.test(core)) {
    next = next.charAt(0).toLowerCase() + next.slice(1);
  }
  if (!/[.!?。！？]$/.test(core)) next = next.replace(/[.。]$/, '');

  return `${lead}${next}${trail}`;
};

const editLabelFor = (command: DemoCommand) => {
  switch (command.kind) {
    case 'fix': {
      return 'Fix spelling and grammar in';
    }
    case 'shorter': {
      return 'Tighten';
    }
    case 'longer': {
      return 'Expand';
    }
    case 'simplify': {
      return 'Simplify';
    }
    case 'translate': {
      return `Translate to ${command.language} in`;
    }
    case 'tone': {
      return `Make ${command.tone}:`;
    }
    case 'emojify': {
      return 'Add emoji to';
    }
    default: {
      return 'Polish';
    }
  }
};

/** Planned block edits and human-readable summary returned by `planDemoWorkspaceEdits`. */
export type DemoWorkspaceEditsPlan = Readonly<{
  edits: DemoWorkspaceEdit[];
  reason?: string;
}>;

/** Plans structured block edits for a Workspace AI demo edit request. */
export const planDemoWorkspaceEdits = (
  query: string,
  blocks: readonly DemoWorkspaceBlock[],
  forceEdit = false
): DemoWorkspaceEditsPlan => {
  const prose = blocks.filter(
    (block) =>
      !block.locked &&
      extractDemoPlainText(block.markdown).trim().split(/\s+/).length >= 3
  );
  const command = detectDemoCommand(query);

  if (
    WORKSPACE_INSERT_RE.test(query) ||
    (forceEdit && command.kind === 'custom')
  ) {
    const anchor = prose.at(-1) ?? blocks.at(-1);

    if (!anchor) return { edits: [] };

    const all = blocks
      .map((block) => extractDemoPlainText(block.markdown))
      .join('\n');
    const [k1 = 'this plan', k2 = 'the timeline'] = extractKeywords(all, 2).map(
      (word) => word.toLowerCase()
    );
    const markdown = /mitigat|risk/i.test(query)
      ? `Mitigation: give ${k1} a named owner this week and review ${k2} daily until launch.`
      : /next steps/i.test(query)
        ? `Next steps: confirm an owner for ${k1}, agree on a date for ${k2}, and share a short update by Friday.`
        : `Building on this page: the next move for ${k1} is to agree on ${k2}, then share a short written update with everyone involved.`;

    return {
      edits: [
        {
          blockId: anchor.id,
          expectedRevision: anchor.revision,
          markdown,
          mode: 'insert_after',
        },
      ],
      reason: 'Add a paragraph from page context',
    };
  }

  const rewrite: DemoCommand =
    command.kind === 'custom' || command.kind === 'comment'
      ? { kind: 'improve' }
      : command;
  const reasons: string[] = [];
  const edits = prose
    .flatMap((block): DemoWorkspaceEdit[] => {
      const oldText = extractDemoPlainText(block.markdown).trim();
      const newText = rewriteLeaf(oldText, rewrite, true);

      if (!oldText || !newText.trim() || newText === oldText) return [];

      reasons.push(
        `${editLabelFor(rewrite)} "${oldText.slice(0, 32)}${oldText.length > 32 ? '...' : ''}"`
      );

      return [
        {
          blockId: block.id,
          expectedRevision: block.revision,
          mode: 'replace',
          newText,
          oldText,
        },
      ];
    })
    .slice(0, 3);

  return {
    edits,
    ...(reasons.length > 0 ? { reason: reasons.slice(0, 3).join('; ') } : {}),
  };
};

/** Page context and cited snippets passed to `planDemoWorkspaceAnswer`. */
export type DemoWorkspaceAnswerInput = Readonly<{
  activeText: string;
  allText: string;
  attachedTitles: readonly string[];
  citations: ReadonlyArray<Readonly<{ snippet?: string; title: string }>>;
  pageTitle?: string;
  query: string;
}>;

/** Deterministic Q&A reply and matched keywords returned by `planDemoWorkspaceAnswer`. */
export type DemoWorkspaceAnswerPlan = Readonly<{
  keywords: string[];
  text: string;
}>;

/** Plans a deterministic Q&A reply from page content and cited snippets. */
export const planDemoWorkspaceAnswer = ({
  activeText,
  attachedTitles,
  citations,
  pageTitle,
  query,
  allText,
}: DemoWorkspaceAnswerInput): DemoWorkspaceAnswerPlan => {
  const command = detectDemoCommand(query);
  const keywords = extractKeywords(allText, 4);

  if (
    command.kind === 'summarize' ||
    /\bwhat('?s| is) (this|the) page\b/i.test(query)
  ) {
    const points = summarizeDemoText(allText, 4);

    return {
      keywords,
      text: [
        `${pageTitle ?? attachedTitles[0]} in short:`,
        '',
        ...(points.length > 0
          ? points.map((point) => `- ${point}`)
          : [`- It covers ${keywords.join(', ') || 'a short note'}.`]),
        ...(attachedTitles.length > 0
          ? ['', `I also read ${attachedTitles.join(', ')}.`]
          : []),
      ].join('\n'),
    };
  }
  if (command.kind === 'translate') {
    return {
      keywords,
      text: rewriteMarkdown(
        summarizeDemoText(activeText, 3).join(' '),
        command
      ),
    };
  }
  if (command.kind === 'explain' || command.kind === 'simplify') {
    return {
      keywords,
      text: generateMarkdown({
        command: { kind: 'explain' },
        document: allText,
        selection: '',
      }),
    };
  }

  const answer = citations
    .map((citation) => citation.snippet)
    .filter(Boolean)
    .slice(0, 2);

  return {
    keywords,
    text:
      answer.length > 0
        ? `${answer.join(' ')}\n\nThat comes from ${citations
            .slice(0, 2)
            .map((citation) => citation.title)
            .join(
              ' and '
            )}. Ask me to edit the page and I'll propose tracked changes.`
        : `${pageTitle ?? 'This page'} doesn't mention that yet. It mostly covers ${keywords.join(', ') || 'a short note'}.`,
  };
};

/** Page text and user request passed to `planDemoWorkspaceSlides`. */
export type DemoWorkspaceSlidesInput = Readonly<{
  allText: string;
  pageTitle?: string;
  query: string;
}>;

/** Plans a deterministic three-slide Markdown outline for Workspace AI demo slides mode. */
export const planDemoWorkspaceSlides = ({
  allText,
  pageTitle,
  query,
}: DemoWorkspaceSlidesInput): string => {
  const deckTitle = pageTitle?.trim() || 'Slide Deck';
  const sourceLines = allText
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => line.length > 0)
    .slice(0, 6);
  const summaryBullets =
    sourceLines.length > 0
      ? sourceLines.slice(0, 3).map((line) => `- ${line.slice(0, 110)}`)
      : [
          `- Goal: ${query.trim().slice(0, 100) || 'Turn notes into a crisp presentation.'}`,
          '- Structure: 3 focused slides ready to present or insert.',
          '- Next step: refine copy directly inside the slide stage.',
        ];
  const detailBullets =
    sourceLines.length > 3
      ? sourceLines.slice(3, 6).map((line) => `- ${line.slice(0, 110)}`)
      : [
          '- Keep each slide under 5 short points for 16:9 readability.',
          '- Use Present for fullscreen playback or Insert slides to add blocks to the page.',
        ];

  return [
    `# ${deckTitle}`,
    query.trim() ? `> ${query.trim().slice(0, 120)}` : '',
    '',
    '---',
    '',
    '## Key Points',
    ...summaryBullets,
    '',
    '---',
    '',
    '## Next Steps',
    ...detailBullets,
  ]
    .filter((line, index, list) => line !== '' || list[index - 1] !== '')
    .join('\n');
};
