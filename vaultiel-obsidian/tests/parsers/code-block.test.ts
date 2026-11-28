import { describe, it, expect } from "vitest";
import {
  CodeBlockLookup,
  findCodeBlockRanges,
  isInCodeBlock,
  isLineInFencedCodeBlock,
  LineIndex,
} from "../../src/parsers/code-block.js";
import { parseTasks } from "../../src/parsers/tasks.js";
import { parseLinks } from "../../src/parsers/links.js";
import { parseTags } from "../../src/parsers/tags.js";

const countLine = (s: string, offset: number) => s.slice(0, offset).split("\n").length;

describe("LineIndex", () => {
  it("gives the 1-indexed line of any offset, newline characters included", () => {
    const s = "ab\ncd\n\nef";
    const idx = new LineIndex(s);
    for (let i = 0; i <= s.length; i++) expect(idx.lineAt(i)).toBe(countLine(s, i));
  });

  it("handles content with no newlines", () => {
    const idx = new LineIndex("abc");
    expect(idx.lineAt(0)).toBe(1);
    expect(idx.lineAt(3)).toBe(1);
  });
});

describe("findCodeBlockRanges", () => {
  const content = [
    "intro `one` and ``two `x` two``", // 1
    "```ts", // 2
    "const a = `inside`;", // 3
    "```", // 4
    "after `three`", // 5
  ].join("\n");

  it("finds fenced, double and single inline code with their lines", () => {
    const ranges = findCodeBlockRanges(content);
    expect(ranges.map((r) => [content.slice(r.start, r.end).split("\n")[0], r.startLine, r.endLine, r.isFenced])).toEqual([
      ["`one`", 1, 1, false],
      ["``two `x` two``", 1, 1, false],
      ["```ts", 2, 4, true],
      ["`three`", 5, 5, false],
    ]);
  });

  it("CodeBlockLookup answers like the linear scans", () => {
    const ranges = findCodeBlockRanges(content);
    const lookup = new CodeBlockLookup(ranges);
    for (let i = 0; i <= content.length; i++) expect(lookup.inCode(i)).toBe(isInCodeBlock(i, ranges));
    for (let l = 0; l <= 6; l++) expect(lookup.inFencedLine(l)).toBe(isLineInFencedCodeBlock(l, ranges));
  });
});

describe("parsing a large note with many inline code spans", () => {
  // A spec-like note: ~3,000 lines, each with inline code, a task, a link and a tag.
  // Line numbers used to be found by counting newlines from the start of the note
  // for every span, which took seconds per note this size.
  const lines: string[] = [];
  for (let i = 0; i < 3000; i++) {
    lines.push(`- [ ] call \`fn_${i}(x)\` then \`fn_${i}_b\` see [[Note ${i}]] #topic/t${i % 7}`);
    if (i % 100 === 0) lines.push("```", "`not a span` [[Not a link]]", "```");
  }
  const content = lines.join("\n");

  it("parses in well under a second, with correct line numbers", () => {
    const t0 = performance.now();
    const ranges = findCodeBlockRanges(content);
    const tasks = parseTasks(content, "big.md", { fields: [] } as never);
    const links = parseLinks(content);
    const tags = parseTags(content);
    const elapsed = performance.now() - t0;

    expect(ranges.filter((r) => r.isFenced)).toHaveLength(30);
    expect(tasks).toHaveLength(3000);
    expect(links).toHaveLength(3000);
    expect(tags).toHaveLength(3000);
    const last = lines.length;
    expect(tasks[tasks.length - 1]!.line).toBe(last);
    expect(links[links.length - 1]!.line).toBe(last);
    expect(tags[tags.length - 1]!.line).toBe(last);
    expect(elapsed).toBeLessThan(1000);
  });
});
