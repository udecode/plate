---
'platejs': patch
---

- Keep native browser typing and combobox triggers active through DOM commit ticks so slash menus and input rules fire reliably
- Hydrate `AuthoredPlugin.configure({ saved })` before `mount()` when `authoredEditor(editor)` reads during React render
- Preserve marks and visible link text when `LinkRules.autolink` wraps typed URLs
- Resolve nested draggable blocks in keyboard move commands instead of assuming top-level depth
- Accept an optional `viewEditor` prop on `WorkspaceEditorShell` so hosted workspaces can pass `authoredEditor(editor)` to `EditorRoot` while keeping sync and save hooks on the base editor
