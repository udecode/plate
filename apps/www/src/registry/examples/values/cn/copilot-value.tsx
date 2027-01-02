import type { NodeJSON } from 'platejs';

export const copilotValue: readonly NodeJSON[] = [
  {
    children: [{ text: 'Sync v2.4 简报' }],
    level: 1,
    type: 'heading',
  },
  {
    children: [
      { text: '将于 ' },
      { bold: true, text: '1 月 14 日' },
      {
        text: '面向所有工作区发布。文档提前一周冻结。',
      },
    ],
    type: 'paragraph',
  },
  {
    children: [{ text: '发布前' }],
    level: 2,
    type: 'heading',
  },
  {
    children: [{ text: '发布迁移指南' }],
    indent: 1,
    listType: 'numbered',
    type: 'paragraph',
  },
  {
    children: [{ text: '对 10,000 次重连做压力测试' }],
    indent: 1,
    listType: 'numbered',
    type: 'paragraph',
  },
  {
    children: [{ text: '向支持团队讲解上线流程' }],
    indent: 1,
    listType: 'numbered',
    type: 'paragraph',
  },
  {
    children: [{ text: '客户将获得什么' }],
    level: 2,
    type: 'heading',
  },
  {
    children: [
      {
        text: '升级到 Sync v2.4 的团队将获得离线草稿、更快的重连，以及 ',
      },
    ],
    type: 'paragraph',
  },
];
