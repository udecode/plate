---
'platejs': patch
---

Wire `settleInput` and `subscribeTypedText` on mounted editors, prevent non-typing `beforeinput` paste/drop events from opening comboboxes, enforce `LockPolicyPort` vetoes, isolate multi-view and nested-editor combobox focus, and eliminate the extra mount re-render in `useCombobox`.
