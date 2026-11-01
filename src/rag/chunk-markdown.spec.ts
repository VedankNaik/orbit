import { chunkMarkdown } from './chunk-markdown.js';

describe('chunkMarkdown', () => {
  it('starts a new chunk at each heading', () => {
    const markdown = [
      'Intro line.',
      '',
      '# Projects',
      'Orbit is a personal assistant.',
      '',
      '## Stack',
      'NestJS and Chroma.',
    ].join('\n');

    expect(chunkMarkdown(markdown)).toEqual([
      'Intro line.',
      '# Projects\nOrbit is a personal assistant.',
      '## Stack\nNestJS and Chroma.',
    ]);
  });

  it('ignores heading-like lines inside code fences', () => {
    const markdown = [
      '# Setup',
      '```bash',
      '# install deps',
      'npm install',
      '```',
      '~~~',
      '# still code',
      '~~~',
    ].join('\n');

    expect(chunkMarkdown(markdown)).toEqual([markdown]);
  });

  it('splits a long section at paragraph boundaries, repeating its heading', () => {
    const [a, b, c] = ['a', 'b', 'c'].map((ch) => ch.repeat(800));
    const markdown = ['## Journal', a, '', b, '', '', c].join('\n');

    expect(chunkMarkdown(markdown)).toEqual([
      `## Journal\n${a}`,
      `## Journal\n\n${b}`,
      `## Journal\n\n${c}`,
    ]);
  });

  it('keeps short paragraphs of a long section together', () => {
    const long = 'x'.repeat(1600);
    const markdown = ['# Notes', long, '', 'short one', '', 'short two'].join(
      '\n',
    );

    expect(chunkMarkdown(markdown)).toEqual([
      `# Notes\n${long}`,
      '# Notes\n\nshort one\n\nshort two',
    ]);
  });

  it('never splits a long section inside a code fence', () => {
    const code = ['```ts', 'a'.repeat(900), '', 'b'.repeat(900), '```'].join(
      '\n',
    );
    const markdown = ['# Snippet', '', code].join('\n');

    expect(chunkMarkdown(markdown)).toEqual([markdown]);
  });

  it('starts a new chunk at each underlined (setext) heading', () => {
    const markdown = [
      'Intro line.',
      '',
      'Projects',
      '========',
      'Orbit is a personal assistant.',
      '',
      'Stack',
      '-----',
      'NestJS and Chroma.',
    ].join('\n');

    expect(chunkMarkdown(markdown)).toEqual([
      'Intro line.',
      'Projects\n========\nOrbit is a personal assistant.',
      'Stack\n-----\nNestJS and Chroma.',
    ]);
  });

  it.each([
    ['a thematic break', 'Before.\n\n---\n\nAfter.'],
    ['a list item', '- milk\n- eggs\n---\nAfter.'],
    ['YAML front matter', '---\ntitle: Groceries\n---\nAfter.'],
  ])('does not take --- after %s for a heading', (_, markdown) => {
    expect(chunkMarkdown(markdown)).toEqual([markdown]);
  });
});
