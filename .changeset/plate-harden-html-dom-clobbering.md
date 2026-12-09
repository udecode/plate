---
'platejs': patch
---

- Harden HTML clipboard parsing against `iframe[name]` and DOM property clobbering, align browser paste `maxDepth` limits on text and `<template>` nodes with server parsing, and compare static element props by own properties.
