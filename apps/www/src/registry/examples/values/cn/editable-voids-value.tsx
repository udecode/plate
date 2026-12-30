import type { NodeJSON } from 'platejs';

export const editableVoidsValue: readonly NodeJSON[] = [
  {
    children: [{ text: '结账改版：上线评审' }],
    level: 1,
    type: 'heading',
  },
  {
    children: [
      {
        text: '在 25% 的灰度流量中，单页结账将完成时间的中位数缩短了 18%，支付环节没有出现任何回归问题。',
      },
    ],
    type: 'paragraph',
  },
  {
    approved: false,
    children: [{ text: '' }],
    owner: '林美雅',
    question: '周二全量上线？',
    rationale: [
      {
        children: [
          { text: '灰度数据已超出目标，而且' },
          { bold: true, text: '关闭一个开关即可回滚' },
          { text: '。' },
        ],
        type: 'paragraph',
      },
      {
        checked: true,
        children: [{ text: '完成两倍峰值流量的压测' }],
        indent: 1,
        listType: 'task',
        type: 'paragraph',
      },
      {
        checked: false,
        children: [{ text: '向客服团队说明已保存银行卡的变化' }],
        indent: 1,
        listType: 'task',
        type: 'paragraph',
      },
    ],
    risk: 'medium',
    type: 'editableVoid',
  },
  {
    children: [{ text: '上线计划' }],
    level: 2,
    type: 'heading',
  },
  {
    children: [
      {
        text: '太平洋时间 09:00 为美国全部流量开启开关，观察结账转化率 2 小时，然后推广到欧洲和亚太地区。',
      },
    ],
    type: 'paragraph',
  },
];
