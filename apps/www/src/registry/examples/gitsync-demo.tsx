'use client';

import { GitSyncWorkbench } from '@/registry/components/editor/gitsync';

const INITIAL_RFC_MDX = `---
# Keep reviewer comments and key ordering intact across visual edits
title: "RFC-042: Cloudflare Durable Object Sync Rooms"
status: in-review
owner: '@alex'
visibility: public
---

import { Callout } from '@/components/callout';

<Callout type="info">
  This RFC tracks the rollout of Hibernation-safe Durable Object sync rooms and coding-agent review checklists.
</Callout>

## Architecture summary

Visual edits in Plate patch only the changed paragraph while leaving untouched sections, YAML comments, and MDX imports byte-identical.

* Hibernation restores room state cleanly from SQLite storage
* Sync wire contracts follow [the sync protocol spec][sync-spec]

## Engineering acceptance checklist

- [x] Pin optimistic base commit SHA on every outbound PR @file:git-provider.ts
- [ ] Verify Durable Object hibernation recovery under reconnect bursts @file:room-worker.ts
- [ ] Run offline relative link and anchor checks before merge @file:gitsync-engine.ts

[sync-spec]: ./sync-protocol.mdx "Sync Protocol Specification"
`;

const DEMO_REPO_FILES = {
  'docs/rfcs/sync-protocol.mdx': `# Sync Protocol Specification

## Wire framing

Rooms authenticate every frame before admission.
`,
};

export default function GitSyncDemo() {
  return (
    <div className="mx-auto w-full max-w-6xl p-4 sm:p-6">
      <GitSyncWorkbench
        branch="gitsync/rfc-042-sync"
        defaultBranch="main"
        filePath="docs/rfcs/rfc-042-sync.mdx"
        initialSource={INITIAL_RFC_MDX}
        repoFiles={DEMO_REPO_FILES}
        repoName="acme/engineering-rfcs"
      />
    </div>
  );
}
