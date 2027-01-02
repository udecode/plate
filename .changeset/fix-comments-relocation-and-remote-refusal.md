---
'platejs': patch
---

- Require surrounding context agreement for fuzzy quote relocation so deleted comments do not reattach to similar text in unrelated paragraphs after reload
- Wait for the initial server delivery attempt in `remoteComments` comment actions so online refusals return `rejected` instead of `applied` and keep composer text intact
