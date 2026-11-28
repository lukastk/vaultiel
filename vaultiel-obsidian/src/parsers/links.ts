/**
 * Wikilink and embed parsing.
 *
 * Ported from vaultiel-rs/src/parser/wikilink.rs
 */

import type { Link } from "../types.js";
import { CodeBlockLookup, findCodeBlockRanges, LineIndex } from "./code-block.js";

// Wikilink pattern: [[target]] or [[target|alias]] or [[target#heading]] or [[target#^block]]
// Groups: (1) ! for embed, (2) target path, (3) block ref, (4) heading ref, (5) alias
const WIKILINK =
  /(!?)\[\[([^\]\|#]+)(?:#\^([a-zA-Z0-9_-]+))?(?:#([^\]\|]+))?(?:\|([^\]]+))?\]\]/g;

/** Parse all wikilinks and embeds from content. */
export function parseLinks(content: string): Link[] {
  const code = new CodeBlockLookup(findCodeBlockRanges(content));
  const lines = new LineIndex(content);
  const links: Link[] = [];

  WIKILINK.lastIndex = 0;
  let cap: RegExpExecArray | null;
  while ((cap = WIKILINK.exec(content)) !== null) {
    const start = cap.index;

    // Skip if inside code block
    if (code.inCode(start)) continue;

    const isEmbed = cap[1] === "!";
    const target = (cap[2] || "").trim();
    const blockId = cap[3] || undefined;
    const heading = cap[4] || undefined;
    const alias = cap[5] || undefined;

    const line = lines.lineAt(start);

    links.push({
      target,
      alias,
      heading,
      blockId,
      embed: isEmbed,
      line,
    });
  }

  return links;
}
