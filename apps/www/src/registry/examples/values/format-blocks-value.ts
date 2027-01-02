import type { NodeJSON } from 'platejs';

import type { FormatExemplar } from '@/registry/components/editor/format-blocks';

export const FORMAT_SPEC_TITLE = 'Q4 Launch Readiness Spec';

const p = (text: string) => ({ children: [{ text }], type: 'paragraph' });

const chip = (presetId: string, selectedValue: string) => ({
  children: [{ text: '' }],
  presetId,
  selectedValue,
  type: 'dropdownChip',
});

const statusLine = (label: string, presetId: string, value: string) => ({
  children: [
    { bold: true, text: `${label} ` },
    chip(presetId, value),
    { text: '' },
  ],
  type: 'paragraph',
});

export const formatBlocksValue: readonly NodeJSON[] = [
  { children: [{ text: FORMAT_SPEC_TITLE }], level: 1, type: 'heading' },
  {
    children: [
      { text: 'Owner: Priya Raman · Launch: ' },
      chip('project-status', 'in-progress'),
      { text: ' · Review: ' },
      chip('review-status', 'in-review'),
      { text: '' },
    ],
    type: 'paragraph',
  },
  p(
    'We are going to move every workspace to usage-based billing in order to retire the legacy seat plans before the January renewal cycle.'
  ),
  { children: [{ text: 'Workstreams' }], level: 3, type: 'heading' },
  statusLine('Billing migration', 'project-status', 'in-progress'),
  p(
    'It is important to note that a number of enterprise contracts still reference seat counts, so finance needs a mapping table at this point in time.'
  ),
  statusLine('Tax exports', 'project-status', 'blocked'),
  p(
    'Tax exports are blocked on the new invoice schema. We are going to unblock them once the ledger team ships the line-item API.'
  ),
  {
    children: [
      { bold: true, text: 'Priority ' },
      {
        children: [{ text: '' }],
        label: 'Priority',
        options: [
          { label: 'P0 Critical', tone: 'red', value: 'p0' },
          { label: 'P1 High', tone: 'amber', value: 'p1' },
          { label: 'P2 Normal', tone: 'blue', value: 'p2' },
        ],
        selectedValue: 'p0',
        type: 'dropdownChip',
      },
      { text: '' },
    ],
    type: 'paragraph',
  },
  { children: [{ text: 'Open questions' }], level: 4, type: 'heading' },
  p(
    'Do annual customers keep their committed discount when they switch plans mid-term?'
  ),
];

export const FORMAT_EXEMPLARS: readonly FormatExemplar[] = [
  {
    id: 'launch-brief',
    label: 'Launch brief template',
    nodes: [
      { children: [{ text: 'Launch brief' }], level: 1, type: 'heading' },
      {
        children: [
          { bold: true, text: 'Status: ' },
          {
            children: [{ text: '' }],
            presetId: 'project-status',
            selectedValue: 'not-started',
            type: 'dropdownChip',
          },
        ],
        type: 'paragraph',
      },
      { children: [{ text: 'Goal' }], level: 2, type: 'heading' },
      {
        children: [{ text: 'Ship one outcome. Name the metric.' }],
        type: 'paragraph',
      },
      { children: [{ text: 'Risks' }], level: 2, type: 'heading' },
      {
        children: [{ text: 'List each risk with an owner.' }],
        tone: 'warning',
        type: 'callout',
      },
    ],
  },
  {
    canaries: ['Nightjar'],
    id: 'board-memo',
    label: 'Board memo · confidential',
    nodes: [
      { children: [{ text: 'Board memo' }], level: 1, type: 'heading' },
      {
        children: [
          {
            text: 'Nightjar pricing moves enterprise accounts to a 14% uplift in Q1.',
          },
        ],
        type: 'paragraph',
      },
      { children: [{ text: 'Decision' }], level: 2, type: 'heading' },
      {
        children: [
          { text: 'Approve the Nightjar tier sheet before the renewal cycle.' },
        ],
        tone: 'info',
        type: 'callout',
      },
    ],
  },
];
