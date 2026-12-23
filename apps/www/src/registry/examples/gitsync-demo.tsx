'use client';

import { createCommentValue } from '@/registry/components/editor/comment';
import {
  type GitSyncRawEditPreset,
  type GitSyncReviewComment,
  GitSyncWorkbench,
} from '@/registry/components/editor/gitsync';

const PARAGRAPH_2_EDIT = {
  from: 'starts at 250 ms and caps at 8 seconds',
  label: 'Edit paragraph 2',
  revertLabel: 'Revert paragraph 2',
  to: 'starts at 400 ms and caps at 12 seconds',
} satisfies GitSyncRawEditPreset;

const INITIAL_RFC_MDX = `---
# Keep reviewer comments and key ordering intact across visual edits
title: "RFC-042: Hibernation-safe Realtime Sync Rooms"
status: in-review
owner: '@alex'
visibility: public
---

import { Callout } from '@/components/callout';

<Callout type="info">
  Rollout is gated on the staging reconnect soak: 99.9% of clients must resume without a full snapshot.
</Callout>

## Summary

Each sync room runs as one Durable Object that hibernates between bursts. On wake it rebuilds presence and the op log from SQLite storage, so clients resume inside a 2 second recovery window instead of refetching the whole document.

Clients reconnect with jittered exponential backoff that ${PARAGRAPH_2_EDIT.from}. Outbound ops are batched every 50 ms, so a flaky mobile link sends one frame per batch instead of one per keystroke.

* Hibernation restores room state cleanly from SQLite storage
* Sync wire contracts follow [the sync protocol spec][sync-spec]

## Engineering acceptance checklist

- [x] Pin optimistic base commit SHA on every outbound PR @file:git-provider.ts
- [ ] Verify Durable Object hibernation recovery under reconnect bursts @file:room-worker.ts
- [ ] Add the 30-minute idle p99 wake number to the rollout gate @file:room-worker.ts

[sync-spec]: ./sync-protocol.mdx "Sync Protocol Specification"
`;

// The branch opens one paragraph edit ahead of main, so Preview PR has a real diff to show.
const BRANCH_RFC_MDX = INITIAL_RFC_MDX.replace(
  PARAGRAPH_2_EDIT.from,
  PARAGRAPH_2_EDIT.to
);

const DEMO_REPO_FILES = {
  'docs/rfcs/sync-protocol.mdx': `# Sync Protocol Specification

## Wire framing

Rooms authenticate every frame before admission.
`,
};

const REVIEW: GitSyncReviewComment = {
  phrase: '2 second recovery window',
  thread: {
    createdAt: '2026-11-30T16:20:00.000Z',
    id: 'rfc-042-recovery-window',
    messages: [
      {
        body: createCommentValue(
          'Is 2 seconds measured on a cold SQLite read? The staging soak showed a p99 wake of 3.4s after 30 minutes idle.'
        ),
        createdAt: '2026-11-30T16:20:00.000Z',
        id: 'rfc-042-recovery-window-1',
        userId: 'maya',
      },
      {
        body: createCommentValue(
          'Cold read. I will add the idle-30m number to the rollout gate before this merges.'
        ),
        createdAt: '2026-11-30T17:05:00.000Z',
        id: 'rfc-042-recovery-window-2',
        userId: 'alex',
      },
    ],
    resolution: null,
    userId: 'maya',
  },
  users: {
    alex: {
      avatarUrl: 'https://api.dicebear.com/9.x/glass/svg?seed=alex-rfc',
      id: 'alex',
      name: 'Alex Rivera',
    },
    maya: {
      avatarUrl: 'https://api.dicebear.com/9.x/glass/svg?seed=maya-chen',
      id: 'maya',
      name: 'Maya Chen',
    },
  },
  viewerId: 'alex',
};

export default function GitSyncDemo() {
  return (
    <div className="mx-auto w-full max-w-6xl p-4 sm:p-6">
      <GitSyncWorkbench
        branch="gitsync/rfc-042-sync"
        defaultBranch="main"
        filePath="docs/rfcs/rfc-042-sync.mdx"
        initialDraftSource={BRANCH_RFC_MDX}
        initialSource={INITIAL_RFC_MDX}
        rawEditPreset={PARAGRAPH_2_EDIT}
        repoFiles={DEMO_REPO_FILES}
        repoName="acme/engineering-rfcs"
        review={REVIEW}
      />
    </div>
  );
}
