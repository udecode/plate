---
'platejs': patch
---

Inline safe `<style>` CSS rules (including in-body style blocks and unconditional `@media screen`/`all` rules) during HTML parsing in both browser and server entrypoints while preserving inline-style precedence, `!important`, resource-bearing CSS filtering (including CRLF hex escapes), and linear-time CSS/URL parsing.
