/**
 * Inline property parsing ([key::value]).
 *
 * Ported from vaultiel-rs/src/parser/inline_property.rs
 */

import type { InlineProperty } from "../types.js";
import { CodeBlockLookup, findCodeBlockRanges, LineIndex } from "./code-block.js";

// Inline property: [key::value] or [ key :: value ]
// Key: word chars and hyphens (optional surrounding spaces)
// Value: allows ]] inside (for wikilinks like [[Note]])
const INLINE_PROPERTY = /\[\s*([\w-]+)\s*::\s*([^\]]*(?:\]\][^\]]*)*)\s*\]/g;

/** Parse all inline properties from content. */
export function parseInlineProperties(content: string): InlineProperty[] {
  const code = new CodeBlockLookup(findCodeBlockRanges(content));
  const lines = new LineIndex(content);
  const props: InlineProperty[] = [];

  INLINE_PROPERTY.lastIndex = 0;
  let cap: RegExpExecArray | null;
  while ((cap = INLINE_PROPERTY.exec(content)) !== null) {
    const start = cap.index;

    // Skip if inside code block
    if (code.inCode(start)) continue;

    const key = cap[1];
    const value = cap[2].trim();

    const line = lines.lineAt(start);

    props.push({ key, value, line });
  }

  return props;
}
