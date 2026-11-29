# Reporting a bug in Plate

Follow these steps only when a failure reproduces inside `platejs` itself rather than in the consuming application.

1. **Isolate the repro.** Reproduce the bug with the smallest `createEditor` or minimal React component snippet without application business logic, auth, or unrelated styles. Confirm it still fails against the installed `platejs` version and check `node_modules/platejs/dist/docs/` to verify the expected contract.
2. **Search existing issues.** Check open issues in `udecode/plate` so you do not open a duplicate.
3. **Draft the report and confirm first.** Show the user the exact title, installed `platejs` version, browser/OS (for DOM/IME bugs), minimal reproduction code, expected behavior, and actual behavior.
4. **Wait for an explicit yes** before running `gh issue create` or posting any comment on GitHub.
