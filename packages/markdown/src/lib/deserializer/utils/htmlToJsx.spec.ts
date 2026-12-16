import { htmlToJsx } from './htmlToJsx';

describe('htmlToJsx', () => {
  it('convert br tags', () => {
    const input = 'Line 1<br>Line 2';
    const output = 'Line 1<br />Line 2';
    expect(htmlToJsx(input)).toBe(output);
  });

  it('convert img tags', () => {
    const input = '<img src="test.png">';
    const output = '<img src="test.png" />';
    expect(htmlToJsx(input)).toBe(output);
  });

  it('convert hr tags', () => {
    const input = '<hr>';
    const output = '<hr />';
    expect(htmlToJsx(input)).toBe(output);
  });

  it('handle already self-closing tags', () => {
    const input = '<img src="test.png" />';
    const output = '<img src="test.png" />';
    expect(htmlToJsx(input)).toBe(output);
  });

  it('convert HTML comments', () => {
    const input = `<!-- Figure comment -->
<figure>
  <img src="test.png">
  <figcaption>Caption</figcaption>
</figure>`;

    const result = htmlToJsx(input);
    expect(result).toContain('{/*');
    expect(result).toContain('Figure comment');
    expect(result).toContain('*/}');
  });

  it('convert class to className', () => {
    const input =
      '<figure class="hero"><img src="test.png"><figcaption>Title</figcaption></figure>';
    const result = htmlToJsx(input);
    expect(result).toContain('className="hero"');
    expect(result).toContain('<img src="test.png" />');
  });

  it('handle unquoted attributes', () => {
    const input = '<img src=images/fig1.png width=650 alt="test">';
    const result = htmlToJsx(input);
    expect(result).toContain('src="images/fig1.png"');
    expect(result).toContain('width="650"');
    expect(result).toContain('alt="test"');
  });

  it('handle boolean attributes', () => {
    const input = '<input type="checkbox" checked disabled>';
    const result = htmlToJsx(input);
    expect(result).toContain('checked="true"');
    expect(result).toContain('disabled="true"');
  });

  it('handle complex figure structure', () => {
    const input = `<figure class="figure">  
    <!-- This is a figure -->  
    <img src=images/fig1.png width=650 alt="Code Compilation" align=center checked>  
    <figcaption><em>Fig. 1: Compiled vs. Interpreted</em></figcaption>  
    <br>  
    <hr>  
    <input type="text" disabled>  
</figure>`;

    const result = htmlToJsx(input);

    expect(result).toContain('className="figure"');
    expect(result).toContain('{/* This is a figure */}');
    expect(result).toContain(
      '<img src="images/fig1.png" width="650" alt="Code Compilation" align="center" checked="true" />'
    );
    expect(result).toContain('<br />');
    expect(result).toContain('<hr />');
    expect(result).toContain('<input type="text" disabled="true" />');
    expect(result).not.toContain('<!--');
    expect(result).not.toMatch(/\sclass=/);
  });

  it('convert for attribute in label but not in other words', () => {
    const input = '<label for="email">Email</label>';
    const result = htmlToJsx(input);
    expect(result).toContain('htmlFor="email"');
    expect(result).not.toContain('htmlFor="email" for=');
  });

  it('does not convert for in transform attribute', () => {
    const input = '<div transform="rotate" for="partial">Test</div>';
    const result = htmlToJsx(input);
    expect(result).toContain('htmlFor="partial"');
    expect(result).toContain('transform="rotate"');
    expect(result).not.toContain('transform-htmlFor');
  });

  it('does not convert for in class in quoted values', () => {
    const input =
      '<input placeholder="Email for account registration." title="tools for developers">';
    const result = htmlToJsx(input);
    expect(result).toContain('placeholder="Email for account registration."');
    expect(result).toContain('title="tools for developers"');
    expect(result).not.toContain('htmlFor=');
  });

  it('does not convert class in x-class or other prefixed attributes', () => {
    const input = '<div x-class="active">Content</div>';
    const result = htmlToJsx(input);
    expect(result).not.toContain('className=');
    expect(result).toContain('x-class="active"');
  });

  it('convert class after other attributes', () => {
    const input = '<div id="main" class="container">Content</div>';
    const result = htmlToJsx(input);
    expect(result).toContain('className="container"');
    expect(result).toContain('id="main"');
  });

  it('keeps boolean attribute words inside quoted attribute values', () => {
    const input = '<note label="talks with multiple people" />';
    const result = htmlToJsx(input);
    expect(result).toContain('label="talks with multiple people"');
    expect(result).not.toContain('="true"');
  });

  it.each([
    'checked',
    'disabled',
    'readonly',
    'required',
    'multiple',
    'hidden',
  ])('leaves %s alone inside a quoted attribute value', (word) => {
    const input = `<div title="value ${word} value">Content</div>`;
    const result = htmlToJsx(input);
    expect(result).toContain(`title="value ${word} value"`);
    expect(result).not.toContain('="true"');
  });

  it('converts every bare boolean attribute', () => {
    const input = '<input checked disabled readonly required multiple hidden>';
    expect(htmlToJsx(input)).toBe(
      '<input checked="true" disabled="true" readOnly="true" required="true" multiple="true" hidden="true" />'
    );
  });

  it('does not rename class or for inside double- or single-quoted values', () => {
    expect(htmlToJsx('<div title="a class=b for=c">Content</div>')).toBe(
      '<div title="a class=b for=c">Content</div>'
    );
    expect(htmlToJsx("<div title='a class=b for=c'>Content</div>")).toBe(
      "<div title='a class=b for=c'>Content</div>"
    );
  });

  it('leaves JSX expression attributes verbatim without corrupting comparisons or escapes', () => {
    expect(htmlToJsx('<note ok={enabled && mode==="edit"} />')).toBe(
      '<note ok={enabled && mode==="edit"}/>'
    );
    expect(htmlToJsx('<note onClick={(e, x=fn("a")) => x} />')).toBe(
      '<note onClick={(e, x=fn("a")) => x} />'
    );
    expect(htmlToJsx('<note a={"5\\" disabled"} label="ok" />')).toBe(
      '<note a={"5\\" disabled"} label="ok"/>'
    );
    expect(htmlToJsx('<div a={"5\\" pipe"} id=main class="box" />')).toBe(
      '<div a={"5\\" pipe"} id="main" className="box"/>'
    );
    expect(htmlToJsx("<div a={`don't`} id=main b={`can't`} />")).toBe(
      '<div a={`don\'t`} id="main" b={`can\'t`}/>'
    );
    expect(htmlToJsx('<note label={`talks with multiple people`} />')).toBe(
      '<note label={`talks with multiple people`}/>'
    );
    expect(htmlToJsx('<div re={/"/} id=main class="box" />')).toBe(
      '<div re={/"/} id="main" className="box"/>'
    );
    expect(htmlToJsx('<div a={/* don\'t } */ 1} id=main class="box" />')).toBe(
      '<div a={/* don\'t } */ 1} id="main" className="box"/>'
    );
  });

  it('keeps trailing backslashes literal in plain HTML quoted attributes', () => {
    expect(htmlToJsx('<div path="C:\\" id=main class="box" />')).toBe(
      '<div path="C:\\" id="main" className="box"/>'
    );
  });
});

it('preserves a complete native email autolink during HTML conversion', () => {
  expect(htmlToJsx('<br@example.com>')).toBe('<br@example.com>');
});
