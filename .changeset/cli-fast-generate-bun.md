---
'@platejs/cli': patch
---

Speed up `plate generate` by lazily loading other subcommands and evaluating editor modules directly under Bun.
