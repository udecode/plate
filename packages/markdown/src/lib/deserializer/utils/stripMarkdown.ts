const stripInlineLinks = (text: string) => {
  const parts: string[] = [];
  let cursor = 0;
  let start = text.indexOf('[');

  while (start !== -1) {
    const labelEnd = text.indexOf(']', start + 1);

    if (labelEnd === -1) break;

    if (labelEnd === start + 1 || text[labelEnd + 1] !== '(') {
      start = text.indexOf('[', labelEnd + 1);
      continue;
    }

    const end = text.indexOf(')', labelEnd + 2);

    if (end === -1) break;
    if (end === labelEnd + 2) {
      start = text.indexOf('[', end + 1);
      continue;
    }

    parts.push(text.slice(cursor, start), text.slice(start + 1, labelEnd));
    cursor = end + 1;
    start = text.indexOf('[', cursor);
  }

  if (cursor === 0) return text;

  parts.push(text.slice(cursor));

  return parts.join('');
};

export const stripMarkdownBlocks = (text: string) => {
  let result = text;

  // Remove headers
  result = result.replaceAll(/^#{1,6}[^\S\r\n]+/gm, '');

  // Remove blockquotes
  result = result.replaceAll(/^[^\S\r\n]*>[^\S\r\n]?/gm, '');

  // Remove horizontal rules
  result = result.replaceAll(/^([*_-]){3,}[^\S\r\n]*$/gm, '');

  // Remove list symbols
  result = result.replaceAll(/^([^\S\r\n]*)([*+-]|\d+\.)[^\S\r\n]/gm, '$1');

  // Remove code blocks
  result = result.replaceAll(/^```[\S\s]*?^```/gm, '');

  // Replace <br> with \n
  result = result.replaceAll('<br>', '\n');

  return result;
};

export const stripMarkdownInline = (text: string) => {
  let result = text;

  // Remove emphasis (bold, italic)
  result = result.replaceAll(/(\*\*|__)(.*?)\1/g, '$2');
  result = result.replaceAll(/(\*|_)(.*?)\1/g, '$2');

  // Remove links
  result = stripInlineLinks(result);

  // Remove inline code
  result = result.replaceAll(/`(.+?)`/g, '$1');

  // Replace HTML entities
  result = result.replaceAll('&nbsp;', ' ');
  result = result.replaceAll('&lt;', '<');
  result = result.replaceAll('&gt;', '>');
  result = result.replaceAll('&amp;', '&');

  return result;
};

export const stripMarkdown = (text: string) => {
  let result = stripMarkdownBlocks(text);
  result = stripMarkdownInline(result);

  // Remove HTML tags (including <br>)
  // result = result.replace(/<[^>]*>/g, '');

  // Replace HTML entities
  // result = result.replace('&nbsp;', ' ');
  // result = result.replace('&lt;', '<');
  // result = result.replace('&gt;', '>');
  // result = result.replace('&amp;', '&');

  return result;
};
