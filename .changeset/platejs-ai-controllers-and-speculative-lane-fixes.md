---
'platejs': patch
---

- Export `useInlineAIController` from `platejs/ai/react` to own inline Ask AI request context, streaming previews, read-only fencing, follow-up refinement, and transport abort settlement.
- Export headless AI Block runtime utilities (`listAiBlockHeadingSections`, `collectAiBlockSections`, `computeAiBlockSourceHash`, `readAiBlockSourceRecord`, `setAiBlockSourceStorage`, `clearAiBlockSourceRecords`, `subscribeAiBlockSourceRecords`, `getAiBlockRefreshChanges`, `applyAiBlockRefresh`, `refreshAiBlock`) from `platejs/ai`, and remove `BaseAiBlockKit` from `platejs/ai`.
- Make `executeApprovedTool` optional on `WorkspaceAiSessionClient` and `ExecuteWorkspaceAiToolProposalOptions`, and preserve edited `draftThread` messages across functional `setThreads` updates in `useWorkspaceAiSession`.
- Enforce `SpeculativeLane` transaction session ownership, `onConflict` (`'abort'` / `'remap'`), aborted-tx lane retirement, displaced-lane retirement, and swapped/destroyed owner pruning in `platejs/core`.
