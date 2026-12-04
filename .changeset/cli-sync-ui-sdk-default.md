---
'@platejs/cli': patch
---

- Default `plate sync` style resolution to `ui-sdk-nova` when `components.json` omits `style`
- Preserve `import { cn } from 'cn'` during `plate sync` so files installed with `npx shadcn@latest add` match without false-positive review conflicts
