/**
 * Code block detection for skipping parsing inside code.
 *
 * Ported from vaultiel-rs/src/parser/code_block.rs
 *
 * Every lookup here is linear or logarithmic in the note's size: notes with
 * thousands of inline code spans are common (API docs, specs), and the task,
 * link, tag and property parsers run on every note a view reads.
 */

export interface CodeBlockRange {
  /** Start byte offset (inclusive). */
  start: number;
  /** End byte offset (exclusive). */
  end: number;
  /** Line number where the code block starts (1-indexed). */
  startLine: number;
  /** Line number where the code block ends (1-indexed). */
  endLine: number;
  /** Whether this is a fenced code block (vs inline code). */
  isFenced: boolean;
}

const FENCE_OPEN = /^(`{3,}|~{3,})/gm;
const INLINE_CODE_SINGLE = /`[^`\n]+`/g;
const INLINE_CODE_DOUBLE = /``(?:[^`]|`[^`])*``/g;

/** Maps string offsets to 1-indexed line numbers, built once per content. */
export class LineIndex {
  /** Offsets of the first character of each line; `starts[0]` is 0. */
  private readonly starts: number[];

  constructor(content: string) {
    const starts = [0];
    for (let i = content.indexOf("\n"); i !== -1; i = content.indexOf("\n", i + 1)) {
      starts.push(i + 1);
    }
    this.starts = starts;
  }

  /** The 1-indexed line containing `offset` (the number of newlines before it, plus one). */
  lineAt(offset: number): number {
    // Last line start <= offset.
    let lo = 0;
    let hi = this.starts.length - 1;
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1;
      if (this.starts[mid]! <= offset) lo = mid;
      else hi = mid - 1;
    }
    return lo + 1;
  }
}

/** Index of the last range in `sorted` (by start, disjoint) whose start satisfies `pred`, or -1. */
function lastStartingAtOrBefore(sorted: CodeBlockRange[], offset: number, inclusive: boolean): number {
  let lo = 0;
  let hi = sorted.length - 1;
  let found = -1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    const s = sorted[mid]!.start;
    if (inclusive ? s <= offset : s < offset) {
      found = mid;
      lo = mid + 1;
    } else {
      hi = mid - 1;
    }
  }
  return found;
}

/**
 * Whether [start, end) starts inside, or ends inside, a range of `sorted`
 * (ascending by start, pairwise disjoint).
 */
function overlapsDisjoint(sorted: CodeBlockRange[], start: number, end: number): boolean {
  const a = lastStartingAtOrBefore(sorted, start, true);
  if (a !== -1 && start < sorted[a]!.end) return true;
  const b = lastStartingAtOrBefore(sorted, end, false);
  if (b !== -1 && end <= sorted[b]!.end) return true;
  return false;
}

/** Find all code block and inline code ranges in content. */
export function findCodeBlockRanges(content: string): CodeBlockRange[] {
  const lines = new LineIndex(content);
  // Each list is found left to right without overlaps, so each is sorted and disjoint.
  const fenced: CodeBlockRange[] = [];
  const doubles: CodeBlockRange[] = [];
  const singles: CodeBlockRange[] = [];
  const range = (start: number, end: number, isFenced: boolean): CodeBlockRange => ({
    start, end, startLine: lines.lineAt(start), endLine: lines.lineAt(end), isFenced,
  });

  // Find fenced code blocks
  let pos = 0;
  while (pos < content.length) {
    FENCE_OPEN.lastIndex = pos;
    const openMatch = FENCE_OPEN.exec(content);
    if (!openMatch) break;

    const absStart = openMatch.index;
    // Only match if at actual start of line (regex ^ handles this in multiline mode)
    const fenceStr = openMatch[1]!;
    const fenceChar = fenceStr[0]!;
    const fenceLen = fenceStr.length;

    // Find end of opening line
    const lineEndIdx = content.indexOf("\n", absStart);
    const lineEnd = lineEndIdx === -1 ? content.length : lineEndIdx + 1;

    // Look for matching closing fence
    let searchPos = lineEnd;
    let foundClose = false;

    while (searchPos < content.length) {
      const newlinePos = content.indexOf("\n", searchPos);
      if (newlinePos === -1) {
        // Check the last line
        const trimmed = content.slice(searchPos).trim();
        if (trimmed.length >= fenceLen && [...trimmed].every((c) => c === fenceChar)) {
          const absEnd = content.length;
          fenced.push(range(absStart, absEnd, true));
          pos = absEnd;
          foundClose = true;
        }
        break;
      }

      const nextLineStart = newlinePos + 1;
      if (nextLineStart < content.length) {
        // Find end of this line
        const nextNewline = content.indexOf("\n", nextLineStart);
        const closeLineEnd = nextNewline === -1 ? content.length : nextNewline;
        const trimmed = content.slice(nextLineStart, closeLineEnd).trim();

        if (trimmed.length >= fenceLen && [...trimmed].every((c) => c === fenceChar)) {
          const absEnd = closeLineEnd;
          fenced.push(range(absStart, absEnd, true));
          pos = absEnd;
          foundClose = true;
          break;
        }
      }
      searchPos = newlinePos + 1;
    }

    if (!foundClose) {
      pos = lineEnd;
    }
  }

  // Find inline code with double backticks (not inside fenced blocks)
  INLINE_CODE_DOUBLE.lastIndex = 0;
  let m: RegExpExecArray | null;
  while ((m = INLINE_CODE_DOUBLE.exec(content)) !== null) {
    const start = m.index;
    const end = start + m[0].length;
    const f = lastStartingAtOrBefore(fenced, start, true);
    if (f !== -1 && end <= fenced[f]!.end) continue;
    doubles.push(range(start, end, false));
  }

  // Find inline code with single backticks (not overlapping existing ranges)
  INLINE_CODE_SINGLE.lastIndex = 0;
  while ((m = INLINE_CODE_SINGLE.exec(content)) !== null) {
    const start = m.index;
    const end = start + m[0].length;
    if (overlapsDisjoint(fenced, start, end) || overlapsDisjoint(doubles, start, end)) continue;
    singles.push(range(start, end, false));
  }

  const ranges = [...fenced, ...doubles, ...singles];
  ranges.sort((a, b) => a.start - b.start);
  return ranges;
}

/**
 * Fast membership tests over the ranges of one content string. Build it once
 * per parse and query it per match or per line, instead of scanning the
 * ranges each time.
 */
export class CodeBlockLookup {
  /** The union of all ranges, as sorted, disjoint [start, end) intervals. */
  private readonly spans: Array<[number, number]> = [];
  /** Lines inside a fenced block (1-indexed, inclusive of the fence lines). */
  private readonly fencedLines = new Set<number>();

  constructor(ranges: CodeBlockRange[]) {
    const sorted = [...ranges].sort((a, b) => a.start - b.start);
    for (const r of sorted) {
      const last = this.spans[this.spans.length - 1];
      if (last && r.start <= last[1]) last[1] = Math.max(last[1], r.end);
      else this.spans.push([r.start, r.end]);
      if (r.isFenced) for (let l = r.startLine; l <= r.endLine; l++) this.fencedLines.add(l);
    }
  }

  /** Whether `offset` is inside any code range (same answer as {@link isInCodeBlock}). */
  inCode(offset: number): boolean {
    let lo = 0;
    let hi = this.spans.length - 1;
    while (lo <= hi) {
      const mid = (lo + hi) >> 1;
      const [s, e] = this.spans[mid]!;
      if (offset < s) hi = mid - 1;
      else if (offset >= e) lo = mid + 1;
      else return true;
    }
    return false;
  }

  /** Whether `line` is inside a fenced block (same answer as {@link isLineInFencedCodeBlock}). */
  inFencedLine(line: number): boolean {
    return this.fencedLines.has(line);
  }
}

/** Check if a byte offset is inside any code block. */
export function isInCodeBlock(offset: number, ranges: CodeBlockRange[]): boolean {
  return ranges.some((r) => offset >= r.start && offset < r.end);
}

/** Check if a line number is inside any fenced code block. */
export function isLineInFencedCodeBlock(line: number, ranges: CodeBlockRange[]): boolean {
  return ranges.some((r) => r.isFenced && line >= r.startLine && line <= r.endLine);
}
