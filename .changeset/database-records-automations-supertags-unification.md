---
'platejs': patch
---

- Compute the formulas of `platejs/labs/workspace/supertags` in exact decimals: `0.1 + 0.2` is `0.3`, `round(1.005, 2)` is `1.01`, and `round(-2.5, 0)` is `-3`, because ties round away from zero. `formatted` keeps every digit. `value` and the numbers of supertag front matter stay JavaScript numbers, which round whole numbers above 2^53
- Allow deeper parentheses and function calls in supertag formulas, join text with `+`, and count numeric text and `true` as numbers in function arguments, so `sum(4, "2", true)` is `7`. An aggregate over a supertag, such as `sum(#deal.amount)`, still adds only the values that are numbers
- Return `#BUDGET!` from record formulas, and `limit-exceeded` from supertag formulas, when a result reaches 10^26
- Refuse XLSX export with `tableio-budget-exceeded` when a relational workspace is over budget or any evaluated cell holds `#BUDGET!`, while keeping single-cell decimal overflows local so other portal rows stay visible
- Read folded `>` text, lists over several lines and nested lists in the front matter of `platejs/database/records`, and keep an indented `---` or `...` as a part of its text
- Keep `#deal` as text in the front matter of `platejs/database/records` wherever a value or a list item starts with it
- Stop counting a front matter map such as `{kind: decimal, value: "12"}` as a number in `platejs/database/records`
- Read supertag front matter and `.base` views as YAML 1.2, with trailing comments and with `|` and `>` text

  **Migration:** Put a space after each colon, and put quotes around digits that are text:

  ```yaml
  tags: [#deal]
  amount: 12 # net
  code: "007"
  ```

- Refuse supertag front matter that puts several tags in one text, such as `tags: task, #deal` or `tags: task, deal`, so that the restricted fields of a tag cannot show. `platejs/database/records` still reads such a text as a plain property, without any tag

  **Migration:** Write the tags as a list:

  ```yaml
  tags: [task, deal]
  ```

- Keep every column of a CSV or XLSX file when a repeated header gets the name of another one: `Price,Price,Price (2)` is read as `Price`, `Price (3)` and `Price (2)`
- Keep the non-public fields of an invalid supertag schema out of search text
- Stop a chain of row automations with `rule-cycle-detected` as soon as a rule comes back, also through another row
- Keep `lastEditedBy` when a system actor answers an update request
