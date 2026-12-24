import {
  EDITOR_COMPARISON_GROUPS,
  EDITOR_COMPARISON_TONES,
  EDITOR_MYTHS,
  EDITOR_PRICING_COLUMNS,
  EDITOR_PRICING_ROWS,
  EDITOR_WORKSPACE_COMPARISON_GROUP,
  EDITORS,
  type EditorComparisonCell,
  type EditorComparisonGroup,
  type EditorComparisonLocale,
  type EditorComparisonTone,
  type EditorId,
} from './editor-comparison-data.ts';

export {
  EDITOR_COMPARISON_FILTERS,
  EDITOR_COMPARISON_GROUPS,
  EDITOR_COMPARISON_TONES,
  EDITOR_MYTHS,
  EDITOR_PRICING_COLUMNS,
  EDITOR_PRICING_ROWS,
  EDITOR_WORKSPACE_COMPARISON_GROUP,
  EDITORS,
  type EditorComparisonCell,
  type EditorComparisonFilterId,
  type EditorComparisonGroup,
  type EditorComparisonLocale,
  type EditorComparisonRow,
  type EditorComparisonTone,
  type EditorId,
  type EditorMyth,
  type EditorPricingRow,
} from './editor-comparison-data.ts';

export function getEditorName(id: EditorId) {
  return EDITORS.find((editor) => editor.id === id)?.name ?? id;
}

const CN_LABELS: Record<string, string> = {
  '$0 AGPL-3.0': '$0 AGPL-3.0',
  '$0 GPL-2.0+': '$0 GPL-2.0+',
  '$0 MIT core': '$0 MIT 核心',
  '$0 MPL-2.0': '$0 MPL-2.0',
  '$49/mo ann': '年付 $49/月',
  '1 app / license': '限 1 个应用',
  '3rd-party': '第三方',
  'Alpha board': 'Alpha 白板',
  Basic: '基础',
  'Break only': '仅分页符',
  'Built-in': '内置',
  'BYO UI': '自建 UI',
  'DOCX engine': 'DOCX 引擎',
  'Cloud caps': '云端限额',
  'Cloud or self-host': '云或自托管',
  'Cloud-first': '云优先',
  'Codec only': '仅编解码',
  'Core API': '核心 API',
  'Custom add-on': '单独议价',
  DIY: '自建',
  'DIY / Yjs': '自建 / Yjs',
  'Docs + dev seats': '文档 + 开发席位',
  'DOCX-first': 'DOCX 优先',
  'Editor loads': '按加载量',
  Flat: '固定价',
  'Flat per org': '按组织固定',
  Free: '免费',
  Hidden: '不开放',
  'HTML / Paid MD': 'HTML / 付费 MD',
  'HTML only': '仅 HTML',
  'In DOCX': '嵌入 DOCX',
  'In-place': '原地编辑',
  'Load caps': '加载计量',
  'Low-level': '底层',
  'MCP (AGPL)': 'MCP (AGPL)',
  'MIT / Paid': 'MIT / 付费',
  'MIT @lexical/yjs': 'MIT @lexical/yjs',
  'MIT blobs': 'MIT 对象库',
  'MIT bridge': 'MIT 桥接',
  'MIT E2EE': 'MIT 端到端',
  'MIT FTS5': 'MIT FTS5',
  'MIT graph': 'MIT 图谱',
  'MIT Hocuspocus': 'MIT Hocuspocus',
  'MIT oplog': 'MIT 日志',
  'MIT server': 'MIT 服务端',
  'MIT starter / Paid': 'MIT 模板 / 付费',
  'MPL-2.0 / Paid': 'MPL-2.0 / 付费',
  None: '无',
  Paid: '付费',
  'Paid add-on': '付费附加',
  'Paid kits': '付费套件',
  'PDF export': 'PDF 导出',
  Plugins: '插件',
  'React only': '仅 React',
  'React UI / JS': 'React UI / 原生 JS',
  'Self-host': '自托管',
  'Self-host / Cloud': '自托管 / 云',
  'Self-host, zero PII': '自托管，零 PII',
  Themed: '主题化',
  Themes: '主题',
  Unlimited: '不限量',
  'Upload hook': '上传回调',
  Widgets: '组件',
  'Word layout': 'Word 排版',
  'Word tables': 'Word 表格',
  'Word UI': 'Word 界面',
  Yes: '支持',
  'y-indexeddb': 'y-indexeddb',
  'Yjs / Cloud': 'Yjs / 云',
  'Yjs plugin': 'Yjs 插件',
};

export function localizeEditorComparisonLabel(
  label: string,
  locale: EditorComparisonLocale = 'en'
) {
  if (locale === 'en') return label;

  return (CN_LABELS[label] ?? label)
    .replaceAll('/mo', '/月')
    .replaceAll('/yr', '/年');
}

export function localizeDocsHref(
  href: string,
  locale: EditorComparisonLocale = 'en'
) {
  return locale === 'cn' && href.startsWith('/docs') ? `/cn${href}` : href;
}

const MARKDOWN_COPY = {
  cn: {
    capability: '能力',
    editor: '编辑器',
    fact: '当前事实',
    key: '图例',
    notes: '说明',
    outdated: '过时说法',
  },
  en: {
    capability: 'Capability',
    editor: 'Editor',
    fact: 'Current fact',
    key: 'Key',
    notes: 'Notes',
    outdated: 'Outdated claim',
  },
} as const;

function toneWord(tone: EditorComparisonTone, locale: EditorComparisonLocale) {
  const entry = EDITOR_COMPARISON_TONES.find((item) => item.tone === tone);

  return entry ? entry.markdown[locale] : tone;
}

function escapeCell(text: string) {
  return text.replaceAll('|', '\\|');
}

function renderCellMarkdown(
  value: EditorComparisonCell,
  locale: EditorComparisonLocale
) {
  const word = toneWord(value.tone, locale);
  const label = localizeEditorComparisonLabel(value.label, locale);
  if (value.subline) return escapeCell(`${label} · ${value.subline[locale]}`);

  return escapeCell(label ? `${label} (${word})` : word);
}

function renderToneKeyMarkdown(locale: EditorComparisonLocale) {
  const keys = EDITOR_COMPARISON_TONES.map(
    (item) => `\`${item.markdown[locale]}\` ${item.label[locale]}`
  );

  return `${MARKDOWN_COPY[locale].key}: ${keys.join(', ')}.`;
}

function tableRow(cells: readonly string[]) {
  return `| ${cells.join(' | ')} |`;
}

function renderComparisonGroupsMarkdown(
  groups: readonly EditorComparisonGroup[],
  locale: EditorComparisonLocale,
  includeGroupHeadings: boolean
) {
  const copy = MARKDOWN_COPY[locale];
  const lines = [renderToneKeyMarkdown(locale), ''];
  const notes: string[] = [];

  for (const group of groups) {
    if (includeGroupHeadings) {
      lines.push(`**${group.label[locale]}**`, '');
    }

    lines.push(
      tableRow([copy.capability, ...EDITORS.map((editor) => editor.name)]),
      tableRow(['---', ...EDITORS.map(() => '---')])
    );

    for (const item of group.rows) {
      const label = item.href
        ? `[${escapeCell(item.label[locale])}](${localizeDocsHref(item.href, locale)})`
        : escapeCell(item.label[locale]);

      lines.push(
        tableRow([
          label,
          ...EDITORS.map((editor) =>
            renderCellMarkdown(item.cells[editor.id], locale)
          ),
        ])
      );

      for (const editor of EDITORS) {
        const { note } = item.cells[editor.id];

        if (note) {
          notes.push(
            `- ${editor.name}, ${item.label[locale]}: ${note[locale]}`
          );
        }
      }
    }

    lines.push('');
  }

  if (notes.length > 0) {
    lines.push(`${copy.notes}:`, '', ...notes, '');
  }

  return lines.join('\n').trim();
}

export function renderEditorComparisonMatrixMarkdown(
  locale: EditorComparisonLocale = 'en'
) {
  return renderComparisonGroupsMarkdown(EDITOR_COMPARISON_GROUPS, locale, true);
}

export function renderEditorWorkspaceComparisonMarkdown(
  locale: EditorComparisonLocale = 'en'
) {
  return renderComparisonGroupsMarkdown(
    [EDITOR_WORKSPACE_COMPARISON_GROUP],
    locale,
    false
  );
}

export function renderEditorPricingComparisonMarkdown(
  locale: EditorComparisonLocale = 'en'
) {
  const copy = MARKDOWN_COPY[locale];
  const lines = [
    renderToneKeyMarkdown(locale),
    '',
    tableRow([
      copy.editor,
      ...EDITOR_PRICING_COLUMNS.map((column) => column.label[locale]),
    ]),
    tableRow(['---', ...EDITOR_PRICING_COLUMNS.map(() => '---')]),
  ];
  const notes: string[] = [];

  for (const item of EDITOR_PRICING_ROWS) {
    const name = getEditorName(item.editor);

    lines.push(
      tableRow([
        `**${name}**`,
        ...EDITOR_PRICING_COLUMNS.map((column) =>
          renderCellMarkdown(item[column.id], locale)
        ),
      ])
    );

    for (const column of EDITOR_PRICING_COLUMNS) {
      const { note } = item[column.id];

      if (note) {
        notes.push(`- ${name}, ${column.label[locale]}: ${note[locale]}`);
      }
    }
  }

  lines.push('', `${copy.notes}:`, '', ...notes);

  return lines.join('\n');
}

export function renderEditorMythsComparisonMarkdown(
  locale: EditorComparisonLocale = 'en'
) {
  const copy = MARKDOWN_COPY[locale];

  return EDITOR_MYTHS.map(
    (myth) =>
      `- ${copy.outdated}: "${myth.claim[locale]}". ${copy.fact}: ${myth.fact[locale]} See [${myth.linkLabel[locale]}](${localizeDocsHref(myth.href, locale)}).`
  ).join('\n');
}
