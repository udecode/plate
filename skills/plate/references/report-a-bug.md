# Reporting a bug in Plate

Use this only when a failure reproduces inside `platejs`, not the consuming app.

1. **Isolate the repro:** reproduce with a minimal `createEditor` or React snippet without app logic or custom styles. Verify expected behavior in `node_modules/platejs/dist/docs/`.
2. **Search existing issues:** check open issues in `udecode/plate` to avoid duplicates.
3. **Draft and confirm first:** show the user the title, `platejs` version, browser/OS (for DOM/IME bugs), minimal repro, expected behavior, and actual behavior.
4. **Wait for explicit approval** before running `gh issue create` or commenting on GitHub.
