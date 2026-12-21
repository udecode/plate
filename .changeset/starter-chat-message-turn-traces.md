---
'platejs': patch
---

Add optional `traces` and `turn` metadata fields (`StarterChatTraceEntry`, `StarterChatTurnMeta`) to `StarterChatMessage` in `platejs/ai/starter` so chat threads can persist tool traces and artifact edit bindings across reloads.
