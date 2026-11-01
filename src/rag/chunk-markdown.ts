const HEADING = /^#{1,6}\s/;
const FENCE = /^ {0,3}(`{3,}|~{3,})/;
// Turns the paragraph above it into a heading: "Title" over a "=====" line.
const SETEXT_UNDERLINE = /^ {0,3}(=+|-+)\s*$/;
// Lines that start some other block, which an underline can't make a heading:
// list items, quotes, tables, and "---" itself (thematic breaks, front matter).
const NON_PARAGRAPH = /^ {0,3}([-*+]\s|\d+[.)]\s|>|\||(=+|-+)\s*$)/;
// About 400 tokens: small enough that a retrieved chunk stays on one topic.
const MAX_CHUNK_CHARS = 1500;

/** A heading's lines up to the next heading, as blank-line-separated paragraphs. */
interface Section {
  heading: string | null;
  paragraphs: string[][];
}

/**
 * Splits a markdown note into chunks: one per heading's section, with long
 * sections split between paragraphs. Each piece of a split section repeats
 * its heading so it still says what it's about.
 */
export function chunkMarkdown(markdown: string): string[] {
  return parseSections(markdown).flatMap(packSection);
}

function parseSections(markdown: string): Section[] {
  const sections: Section[] = [{ heading: null, paragraphs: [[]] }];
  // The open code fence's marker, e.g. "```"; its lines are never headings
  // and its blank lines don't end a paragraph.
  let fence: string | null = null;
  for (const line of markdown.split(/\r?\n/)) {
    const marker = FENCE.exec(line)?.[1];
    let section = sections[sections.length - 1];
    if (fence === null) {
      if (marker) {
        fence = marker;
      } else if (HEADING.test(line)) {
        section = { heading: line, paragraphs: [[]] };
        sections.push(section);
      } else if (SETEXT_UNDERLINE.test(line)) {
        const text = takeSetextText(section);
        if (text) {
          section = { heading: [...text, line].join('\n'), paragraphs: [text] };
          sections.push(section);
        }
      } else if (!line.trim()) {
        section.paragraphs.push([]);
        continue;
      }
    } else if (isClosingFence(line, marker, fence)) {
      fence = null;
    }
    section.paragraphs[section.paragraphs.length - 1].push(line);
  }
  return sections;
}

/**
 * Removes and returns the paragraph an underline makes a heading, or returns
 * null when the lines above the underline aren't a plain paragraph.
 */
function takeSetextText(section: Section): string[] | null {
  const paragraph = section.paragraphs[section.paragraphs.length - 1];
  // The section's own heading lines open its first paragraph; keep them.
  const headingLines =
    section.heading && section.paragraphs.length === 1
      ? section.heading.split('\n').length
      : 0;
  const text = paragraph.slice(headingLines);
  if (!text.length || NON_PARAGRAPH.test(text[0])) return null;
  paragraph.splice(headingLines);
  return text;
}

/** Joins a section's paragraphs into as few chunks as fit MAX_CHUNK_CHARS. */
function packSection({ heading, paragraphs }: Section): string[] {
  const chunks: string[] = [];
  let chunk = '';
  for (const paragraph of paragraphs) {
    const text = paragraph.join('\n').trim();
    if (!text) continue;
    if (!chunk) {
      // The section's first paragraph, which starts with its heading.
      chunk = text;
    } else if (
      // A bare heading is no use alone, so it takes its paragraph regardless.
      chunk === heading ||
      chunk.length + 2 + text.length <= MAX_CHUNK_CHARS
    ) {
      chunk += `\n\n${text}`;
    } else {
      chunks.push(chunk);
      chunk = heading ? `${heading}\n\n${text}` : text;
    }
  }
  if (chunk) chunks.push(chunk);
  return chunks;
}

/** A fence closes with the same character, at least as many, and no info. */
function isClosingFence(
  line: string,
  marker: string | undefined,
  fence: string,
): boolean {
  return (
    marker !== undefined &&
    marker[0] === fence[0] &&
    marker.length >= fence.length &&
    line.trim() === marker
  );
}
