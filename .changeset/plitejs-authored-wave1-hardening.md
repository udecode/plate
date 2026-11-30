---
'plitejs': patch
---

- Fix wire-deserialized v4 `DocumentChange.fromJSON` compound `withdraw + propose` sync admission when withdrawing a structural wrap (at head and across remote gaps)
- Mint causal `authored-events` for explicit `tx.authored.propose(...)` and `api.authored.proposeComparison(...)` calls
- Refuse duplicate `tx.authored.propose(...)` calls in the same update and cap `authored-meta` `data` at 16 KiB UTF-8 with no own `__proto__` keys
- Reuse unchanged named roots and keep live-preview `nodes.byId` / `nodes.byUnique` directory updates O(changed named roots)
- Forward post-mount `view.api.authored.setView(...)` updates into uncontrolled `<EditorRoot editor={view}>`
