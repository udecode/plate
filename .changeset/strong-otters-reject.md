---
"@platejs/suggestion": patch
---

Remove inserted inline elements in the same `removeNodes` pass as inserted text when rejecting a suggestion, so an inline void element that follows inserted text is removed along with the suggestion instead of removing the text after it.
