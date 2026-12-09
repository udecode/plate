import type { EditorDocumentValue } from 'platejs';
import type { SavedComments } from 'platejs/comments';

export const homeAiStarterValue: EditorDocumentValue = {
  children: [
    {
      id: 'rr.title',
      type: 'heading',
      level: 1,
      children: [
        {
          text: 'Billing v2 release readiness',
        },
      ],
    },
    {
      id: 'rr.plan.title',
      type: 'heading',
      level: 2,
      children: [
        {
          text: 'Rollout plan',
        },
      ],
    },
    {
      id: 'rr.plan',
      type: 'paragraph',
      children: [
        {
          text: 'Cut over EU workspaces first, then US and APAC ',
        },
        {
          authored: [
            {
              at: 1_789_665_010_637,
              author: 'ai',
              change: 'caa24de5-ebfe-449c-8cdd-06ea90f55981',
              kind: 'delete',
            },
          ],
          text: 'one week later',
        },
        {
          authored: [
            {
              at: 1_789_665_010_637,
              author: 'ai',
              change: 'caa24de5-ebfe-449c-8cdd-06ea90f55981',
              kind: 'insert',
            },
          ],
          text: 'after 48 hours of clean invoices',
        },
        {
          text: '. Rollback stays one flag flip away.',
        },
      ],
    },
    {
      id: 'rr.check.title',
      type: 'heading',
      level: 2,
      children: [
        {
          text: 'Go/no-go checklist',
        },
      ],
    },
    {
      id: 'rr.check.1',
      type: 'paragraph',
      checked: true,
      indent: 1,
      listId: 'rr-checklist',
      listType: 'task',
      children: [
        {
          text: 'Invoice backfill dry run on staging',
        },
      ],
    },
    {
      id: 'rr.check.3',
      type: 'paragraph',
      checked: false,
      indent: 1,
      listId: 'rr-checklist',
      listType: 'task',
      children: [
        {
          text: 'Email workspace admins 48 hours before cutover',
        },
      ],
    },
    {
      id: 'rr.hint',
      type: 'callout',
      icon: '✨',
      children: [
        {
          id: 'rr.hint.p',
          type: 'paragraph',
          children: [
            {
              text: 'Press ',
            },
            {
              kbd: true,
              text: '⌘+J',
            },
            {
              text: ' or ',
            },
            {
              kbd: true,
              text: 'Space',
            },
            {
              text: ' on an empty line to ask AI to draft the admin email.',
            },
          ],
        },
      ],
    },
    {
      id: 'rr.tail',
      type: 'paragraph',
      children: [
        {
          text: '',
        },
      ],
    },
  ],
  records: {
    'authored-events': {
      '["caa24de5-ebfe-449c-8cdd-06ea90f55981",1789665010637]': {
        at: 1_789_665_010_637,
        author: 'ai',
        change: 'caa24de5-ebfe-449c-8cdd-06ea90f55981',
        clock: 1,
        lamport: 1,
        scope: '9324kfrlvspa',
        vv: {
          '9324kfrlvspa': 1,
        },
      },
    },
  },
};

export const homeAiStarterComments: SavedComments = {
  anchors: {
    rollback: {
      end: {
        elementId: 'rr.plan',
        offset: 129,
      },
      quote: {
        exact: 'Rollback stays one flag flip away.',
        prefix: 'ter 48 hours of clean invoices. ',
        suffix: '\nGo/no-go checklist\nInvoice back',
      },
      revision: '1kh8z2q044t7a2',
      start: {
        elementId: 'rr.plan',
        offset: 95,
      },
    },
  },
  threads: [
    {
      createdAt: '2026-11-24T16:02:00.000Z',
      excerpt: 'Rollback stays one flag flip away.',
      id: 'rollback',
      messages: [
        {
          body: [
            {
              children: [
                {
                  text: 'Did we test the flag flip on the EU replica?',
                },
              ],
              type: 'paragraph',
            },
          ],
          createdAt: '2026-11-24T16:02:00.000Z',
          id: 'rollback-question',
          userId: 'user',
        },
        {
          body: [
            {
              children: [
                {
                  text: 'Yes. Rollback restored 1,204 invoices in 38s on the staging replica.',
                },
              ],
              type: 'paragraph',
            },
          ],
          createdAt: '2026-11-24T16:04:00.000Z',
          id: 'rollback-answer',
          userId: 'ai',
        },
      ],
      resolution: null,
      target: {
        type: 'range',
      },
      userId: 'user',
    },
  ],
};
