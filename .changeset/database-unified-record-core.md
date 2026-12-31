---
'platejs': patch
---

- Unify `platejs/database` onto one `RecordSource` core (`createDocRecordSource`, `createExternalRecordSource`, `createMemoryRecordSource`), one `DatabasePlugin` (removing the duplicate `platejs/database/react` plugin override), columnar `createViews` / `useDatabaseView`, exact decimal aggregates, and per-row `orderToken` move safety
- Add pending-action reservations (`reserve`) to `createHistoryCoordinator` in `platejs/history`, replacing `databaseHistory`
- Enforce non-empty branded `DatabaseId` in `databaseInsert` and transaction record budgets via `DatabasePlugin`

**Migration:** Import `DatabasePlugin` from `platejs/database` and wrap database views in `<DatabaseProvider host={host}>` from `platejs/database/react`:

```tsx
import { DatabasePlugin } from 'platejs/database';
import { DatabaseProvider } from 'platejs/database/react';
```
