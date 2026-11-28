/**
 * Tag parsing (#tag and #tag/subtag).
 *
 * Ported from vaultiel-rs/src/parser/tag.rs
 */

import type { Tag } from "../types.js";
import { CodeBlockLookup, findCodeBlockRanges, LineIndex } from "./code-block.js";

// Tag pattern: # followed by letter/underscore, then word chars, hyphens, and slashes.
// Must not be preceded by a word character or &.
const TAG = /(?:^|[^\w&])#([a-zA-Z_][\w/-]*)/g;

/**
 * Check if a position is inside a wikilink: the nearest `[[` before it is not
 * closed before it, and a `]]` follows. Searches in place rather than slicing,
 * since this runs once per tag.
 */
function isInWikilink(content: string, pos: number): boolean {
  // A two-character marker ending at or before `pos` starts at or before `pos - 2`.
  const lastOpen = pos >= 2 ? content.lastIndexOf("[[", pos - 2) : -1;
  if (lastOpen === -1) return false;
  const lastClose = content.lastIndexOf("]]", pos - 2);
  if (lastClose !== -1 && lastClose > lastOpen) return false;
  return content.indexOf("]]", pos) !== -1;
}

/** Parse all tags from content. */
export function parseTags(content: string): Tag[] {
  const code = new CodeBlockLookup(findCodeBlockRanges(content));
  const lines = new LineIndex(content);
  const tags: Tag[] = [];

  TAG.lastIndex = 0;
  let cap: RegExpExecArray | null;
  while ((cap = TAG.exec(content)) !== null) {
    const tagMatch = cap[1];
    // The # is just before the captured group
    const hashPos = cap.index + cap[0].indexOf("#");
    const end = hashPos + 1 + tagMatch.length;

    // Check that tag isn't followed by more word chars or /
    if (end < content.length) {
      const nextChar = content[end];
      if (/[\w/]/.test(nextChar)) continue;
    }

    // Skip if inside code block
    if (code.inCode(hashPos)) continue;

    // Skip if inside a wikilink
    if (isInWikilink(content, hashPos)) continue;

    const tagName = `#${tagMatch}`;

    const line = lines.lineAt(hashPos);

    tags.push({ name: tagName, line });
  }

  return tags;
}
