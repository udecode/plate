/**
 * Static lexicons and precompiled word/phrase replacers for `platejs/ai/demo`.
 */

export type DemoLexiconLanguage =
  | 'chinese'
  | 'english'
  | 'french'
  | 'german'
  | 'japanese'
  | 'spanish';

const escapeRe = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

export const keepCase = (match: string, to: string): string =>
  /^[A-Z]/.test(match) && to ? to[0].toUpperCase() + to.slice(1) : to;

const compileWordReplacer = (
  pairs: ReadonlyArray<readonly [string, string]>
): ((text: string) => string) => {
  const lookup = new Map<string, string>();
  for (const [from, to] of pairs) {
    const key = from.toLowerCase();
    if (!lookup.has(key)) lookup.set(key, to);
  }
  const pattern = [...lookup.keys()]
    .sort((a, b) => b.length - a.length)
    .map(escapeRe)
    .join('|');
  const re = new RegExp(`\\b(?:${pattern})\\b`, 'gi');

  return (text: string) =>
    text.replace(re, (match) => {
      const replacement = lookup.get(match.toLowerCase());
      return replacement === undefined ? match : keepCase(match, replacement);
    });
};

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

const INFORMAL: ReadonlyArray<readonly [string, string]> = [
  ['gonna', 'going to'],
  ['wanna', 'want to'],
  ['gotta', 'have to'],
  ['kinda', 'somewhat'],
  ['sorta', 'somewhat'],
];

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

const STOPWORDS = new Set(
  'a an and are as at be been going gonna think week next but by can could did do does for from had has have he her his how i if in into is it its just me more most my no not of on or our out over she so some than that the their them then there these they this those through to too under up us very was we were what when where which while who why will with would you your about after again all also any because before being both each few further here him itself let make many much must now only other own same should such them then there these until upon well'.split(
    ' '
  )
);

const ELABORATIONS = [
  'In practice, this gives {topic} a clear owner and fewer surprises.',
  'That context helps readers see why {topic} matters right now.',
  'It also sets a concrete expectation for what happens next with {topic}.',
  'Spelling this out keeps everyone aligned on {topic} before decisions are made.',
];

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

// Small phrase-first dictionaries; unknown words pass through unchanged.
const DICTIONARIES: Readonly<
  Record<
    Exclude<DemoLexiconLanguage, 'english'>,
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
  Record<Exclude<DemoLexiconLanguage, 'english'>, number>
> = { chinese: 5, french: 2, german: 3, japanese: 4, spanish: 1 };

const dictionaryFor = (language: Exclude<DemoLexiconLanguage, 'english'>) => [
  ...DICTIONARIES[language],
  ...VOCABULARY.map(
    (row) => [row[0], row[VOCABULARY_COLUMN[language]] ?? row[0]] as const
  ),
];

const PROFESSIONAL_WORDS: ReadonlyArray<readonly [string, string]> = [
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
];

const CASUAL_WORDS: ReadonlyArray<readonly [string, string]> = [
  ['therefore', 'so'],
  ['however', 'but'],
  ['additionally', 'plus'],
  ['utilize', 'use'],
  ['assist', 'help'],
  ['regarding', 'about'],
  ['obtain', 'get'],
  ['significant', 'big'],
];

export const applyMisspellings = compileWordReplacer(MISSPELLINGS);
export const applyWordy = compileWordReplacer(WORDY);
export const applyInformal = compileWordReplacer(INFORMAL);
export const applySimpler = compileWordReplacer(SIMPLER);
export const applyExpandContractions = compileWordReplacer(EXPAND_CONTRACTIONS);
export const applyContract = compileWordReplacer(CONTRACT);
export const applyProfessional = compileWordReplacer(PROFESSIONAL_WORDS);
export const applyCasual = compileWordReplacer(CASUAL_WORDS);

export { ELABORATIONS, EMOJIS, FILLERS, HEDGES, STOPWORDS };

type CompiledTranslator = Readonly<{
  lookup: ReadonlyMap<string, string>;
  re: RegExp;
}>;

const compileDictionary = (
  pairs: ReadonlyArray<readonly [string, string]>
): CompiledTranslator => {
  const lookup = new Map<string, string>();
  for (const [from, to] of pairs) {
    const key = from.toLowerCase();
    if (!lookup.has(key)) lookup.set(key, to);
  }
  const pattern = [...lookup.keys()]
    .sort((a, b) => b.length - a.length)
    .map(escapeRe)
    .join('|');
  return {
    lookup,
    re: new RegExp(`(?<![\\p{L}])(?:${pattern})(?![\\p{L}])`, 'giu'),
  };
};

const translatorCache = new Map<DemoLexiconLanguage, CompiledTranslator>();

const getTranslator = (language: DemoLexiconLanguage): CompiledTranslator => {
  const cached = translatorCache.get(language);
  if (cached) return cached;

  const compiled =
    language === 'english'
      ? compileDictionary(
          (['spanish', 'french', 'german'] as const)
            .flatMap((source) => dictionaryFor(source))
            .filter(([, to]) => to && /^[\p{Script=Latin}\s'-]+$/u.test(to))
            .map(([from, to]) => [to, from] as const)
        )
      : compileDictionary(dictionaryFor(language));
  translatorCache.set(language, compiled);
  return compiled;
};

/** Replaces dictionary phrases in one pass using a cached compiled regex per language. */
export const translateWithDictionary = (
  text: string,
  language: DemoLexiconLanguage,
  wrap: (to: string, match: string) => string
): string => {
  const { lookup, re } = getTranslator(language);
  return text.replace(re, (match) =>
    wrap(lookup.get(match.toLowerCase()) ?? match, match)
  );
};
