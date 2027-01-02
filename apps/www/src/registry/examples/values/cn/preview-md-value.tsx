import type { NodeJSON } from 'platejs';

export const previewMdValue: readonly NodeJSON[] = [
  { type: 'paragraph', children: [{ text: '# 4.2 版本发布' }] },
  {
    type: 'paragraph',
    children: [
      {
        text: '**周四**上线，由 `sync-v2` 开关控制。下周一之前，回滚仍需 _手动_ 执行。',
      },
    ],
  },
  { type: 'paragraph', children: [{ text: '## 上线前' }] },
  {
    type: 'paragraph',
    children: [{ text: '- 在预发环境运行 `orders` 迁移' }],
  },
  {
    type: 'paragraph',
    children: [{ text: '- 与客服确认导出问题已修复' }],
  },
  {
    type: 'paragraph',
    children: [{ text: '> 离线编辑现在会合并，不再互相覆盖。' }],
  },
  {
    type: 'paragraph',
    children: [{ text: '> > 已用两台设备在断网环境下测试。' }],
  },
  {
    type: 'paragraph',
    children: [{ text: '> - 降级提示横幅保留到周五。' }],
  },
  { type: 'paragraph', children: [{ text: '---' }] },
  { type: 'paragraph', children: [{ text: '## 已知问题' }] },
  {
    type: 'paragraph',
    children: [
      {
        text: '停用 ~~旧版同步~~ 之前，请先阅读[迁移指南](https://platejs.org/cn/docs/markdown)。',
      },
    ],
  },
  { type: 'paragraph', children: [{ text: '' }] },
];
