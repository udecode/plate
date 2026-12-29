---
'platejs': patch
---

- Read HTML by the same rules in the browser, on a server, and from the clipboard
- Leave out a property that the schema does not allow on its block, such as an indent on a quote, with a warning, so that parsed content loads
- Return an error for a mark without an HTML mapping under `lossPolicy: 'reject'`; pass `{ lossPolicy: 'allow' }` to drop it with a warning
- Keep tables and other content as they are when the page also holds a formula
- Keep spaces and line endings under `white-space: break-spaces` and `white-space-collapse: preserve`
- Read each line of a code block that the page shows as a table with line numbers
- Fix the extra space after a word copied from an app on Windows
- Fix elements with a content root, whose blocks appeared again in the text of the element
- Keep the `title` of images, and the color of a table cell on the cell
- Pass `has` and `report` to `prepareDocument` in HTML mappings
- Report half of a UTF-16 surrogate pair as `html-malformed-text`, and remove the unused code `html-schema-repair`
