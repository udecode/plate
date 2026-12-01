---
'platejs': patch
---

- Fix `BaseCommentsPlugin` `applyRemote` upserts to promote live orphan and pending composer anchors instead of detaching or Tier-3-teleporting them, and retire matching pending composers on remote commit handoff.
