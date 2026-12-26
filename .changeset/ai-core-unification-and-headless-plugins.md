---
'platejs': patch
---

- Export headless `BaseCopilotPlugin`, `BaseAiBlockPlugin`, and `BaseLiveBlockPlugin` (plus `createBaseLiveBlockPlugin`, `insertLiveBlock`, `liveBlockDocStateSet`, `liveBlockSessionStateSet`, `liveBlockToolSchema`, `createLiveBlockAgentAdapter`, and `liveBlockAgentAdapter`) from `platejs/ai`.
- Replace no-op `SpeculativeLane` stubs in `platejs/core` with a transaction-isolated, session-scoped speculative lane registry and simplify `useSpeculativeLane` / `useSpeculativeLanes` in `platejs/store/react`.
- Remove unused headless `AIPlugin` and legacy `ai*` exports from `platejs/ai`, remove `WEB_MCP_TOOL_REGISTRY`, `getRegisteredWebMCPTools`, `copilotIsSuggested`, `getSuggestionPlainText`, and `aiExportContextMarkdown` from `platejs/ai/react`, and replace `export * from './ai-contracts'` with explicit exports.
- Enforce `LockPolicyPort` locks on lens views across `aiDraftSession`, `editorAgentEdit`, and `BaseCopilotPlugin`.
- Fix `diffDocumentBlocks` to use monotone weighted LCS over exact matches and unique block IDs so cross-boundary edits emit separate deletes and inserts.
- Dispose headless `BaseCopilotPlugin` timers, in-flight completions, lanes, and subscriptions on `editor.destroy()`.
- Fix `authoredWithdraw` not to record a settled `authored-verdicts` entry so re-proposed tracked changes retain authored review marks.
