---
"@platejs/code-block": patch
---

- Fix a normalization loop when a code block is left with a bare text child, for example after "Turn into" in suggestion mode (#5510). The text is now wrapped in a code line instead of getting `type: 'code_line'` set on the text leaf itself.
