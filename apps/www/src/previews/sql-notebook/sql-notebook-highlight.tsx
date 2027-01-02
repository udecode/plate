import * as React from 'react';

const TOKEN_CLS: Record<string, string> = {
  function: 'text-violet-600 dark:text-violet-400',
  heading: 'font-semibold text-foreground',
  keyword: 'font-medium text-blue-600 dark:text-blue-400',
  muted: 'text-muted-foreground',
  number: 'text-orange-600 dark:text-orange-400',
  param: 'font-medium text-amber-700 dark:text-amber-300',
  sql: '',
  string: 'text-emerald-700 dark:text-emerald-400',
};
const SQL_RE =
  /(?<muted>--[^\n]*|\/\*[\s\S]*?(?:\*\/|$))|(?<string>'(?:''|[^'])*'?)|"(?:""|[^"])*"?|(?<param>\$(?:region|plan|quarter|min_mrr)\b)|\b(?:(?<number>\d+(?:\.\d+)?)|(?<keyword>SELECT|FROM|WHERE|AND|OR|AS|GROUP|BY|ORDER|ASC|DESC|LIMIT|WITH|CASE|WHEN|THEN|ELSE|END|IN|IS|NOT|NULL|DISTINCT)\b|(?<function>[a-z_]\w*)(?=\s*\())/gi;
const MARKDOWN_RE =
  /(?<sql>(?<=^```sql .*\n)[\s\S]*?(?=\n```$))|(?<muted>^---\n[\s\S]*?\n---$|^```.*$|^<(?=[A-Z])|\/>$|\b[a-z]\w*(?=(?:="[^"]*"| )[^\n]*\/>$))|(?<heading>^#{1,6} .*$)|(?<keyword>\b[A-Z]\w*(?= [^\n]*\/>$))|(?<string>"[^"]*"(?=[^\n]*\/>$))/gm;

function highlight(text: string, pattern: RegExp): React.ReactNode[] {
  const nodes: React.ReactNode[] = [];
  let end = 0;
  for (const match of text.matchAll(pattern)) {
    const kind = Object.keys(TOKEN_CLS).find((key) => match.groups?.[key]);
    if (!kind) continue;
    nodes.push(
      text.slice(end, match.index),
      <span key={match.index} className={TOKEN_CLS[kind]}>
        {kind === 'sql' ? highlightSql(match[0]) : match[0]}
      </span>
    );
    end = match.index + match[0].length;
  }
  return [...nodes, text.slice(end)];
}

export const highlightSql = (sql: string) => highlight(sql, SQL_RE);
export const highlightMarkdown = (md: string) => highlight(md, MARKDOWN_RE);
