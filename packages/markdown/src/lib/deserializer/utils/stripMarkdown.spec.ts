import {
  stripMarkdown,
  stripMarkdownBlocks,
  stripMarkdownInline,
} from './stripMarkdown';

describe('stripMarkdownBlocks', () => {
  it('removes block markdown syntax and preserves text content', () => {
    const input = [
      '# Heading',
      '> Quote',
      '- bullet',
      '1. ordered',
      '```ts',
      'const x = 1;',
      '```',
      'tail<br>line',
    ].join('\n');

    expect(stripMarkdownBlocks(input)).toBe(
      ['Heading', 'Quote', 'bullet', 'ordered', '', 'tail', 'line'].join('\n')
    );
  });

  it('preserves blank lines and handles long runs of newlines', () => {
    expect(stripMarkdownBlocks('a\n\n> quote\n\n- item')).toBe(
      'a\n\nquote\n\nitem'
    );

    const blankLines = '\n'.repeat(50_000);
    expect(stripMarkdownBlocks(blankLines)).toBe(blankLines);

    const spacedLines = ' \n'.repeat(25_000);
    expect(stripMarkdownBlocks(spacedLines)).toBe(spacedLines);
  });
});

describe('stripMarkdownInline', () => {
  it('removes inline markdown syntax and decodes entities', () => {
    const input =
      '**bold** _italic_ [link](https://example.com) `code` &lt;&gt;&amp;&nbsp;';

    expect(stripMarkdownInline(input)).toBe('bold italic link code <>& ');
  });

  it('handles malformed, empty, long, and unclosed link syntax linearly', () => {
    expect(
      stripMarkdownInline(
        '[](https://example.com) [empty]() [[nested](https://example.com) [a][b](https://example.com)'
      )
    ).toBe('[](https://example.com) [empty]() [nested [a]b');

    const longLabel = 'a'.repeat(3000);
    const longUrl = `https://example.com/${'b'.repeat(3000)}`;
    expect(stripMarkdownInline(`[${longLabel}](${longUrl})`)).toBe(longLabel);

    const unclosedBrackets = '['.repeat(50_000);
    expect(stripMarkdownInline(unclosedBrackets)).toBe(unclosedBrackets);

    const unclosedUrls = '[a]('.repeat(12_500);
    expect(stripMarkdownInline(unclosedUrls)).toBe(unclosedUrls);
  });
});

describe('stripMarkdown', () => {
  it('combines block and inline stripping', () => {
    const input = '# Heading\n- **bold** [link](https://example.com)<br>`code`';

    expect(stripMarkdown(input)).toBe('Heading\nbold link\ncode');
  });
});
