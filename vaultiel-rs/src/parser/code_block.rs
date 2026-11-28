//! Code block detection for skipping parsing inside code.

use regex::Regex;
use std::sync::LazyLock;

/// A range of characters that are inside a code block or inline code.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct CodeBlockRange {
    /// Start byte offset (inclusive).
    pub start: usize,
    /// End byte offset (exclusive).
    pub end: usize,
    /// Line number where the code block starts (1-indexed).
    pub start_line: usize,
    /// Line number where the code block ends (1-indexed).
    pub end_line: usize,
    /// Whether this is a fenced code block (vs inline code).
    pub is_fenced: bool,
}

// Matches the opening of a fenced code block: ``` or ~~~ at start of line
static FENCE_OPEN: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(r"(?m)^(`{3,}|~{3,})").unwrap()
});

// Matches inline code - simple pattern for single backticks
static INLINE_CODE_SINGLE: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(r"`[^`\n]+`").unwrap()
});

// Matches inline code with double backticks (can contain single backticks)
static INLINE_CODE_DOUBLE: LazyLock<Regex> = LazyLock::new(|| {
    // Matches `` followed by (non-backtick OR single-backtick-followed-by-non-backtick)* followed by ``
    Regex::new(r"``(?:[^`]|`[^`])*``").unwrap()
});

/// Maps byte offsets to 1-indexed line numbers, built once per content.
///
/// Parsers look up the line of every match; counting newlines from the start of
/// the content for each one is quadratic, and notes with thousands of inline
/// code spans or links are common.
pub struct LineIndex {
    /// Byte offset of the first character of each line; `starts[0]` is 0.
    starts: Vec<usize>,
}

impl LineIndex {
    pub fn new(content: &str) -> Self {
        let mut starts = vec![0];
        starts.extend(content.match_indices('\n').map(|(i, _)| i + 1));
        Self { starts }
    }

    /// The 1-indexed line containing `offset` (newlines before it, plus one).
    pub fn line_at(&self, offset: usize) -> usize {
        self.starts.partition_point(|&s| s <= offset)
    }

    /// Byte offset of the start of the line containing `offset`.
    pub fn line_start(&self, offset: usize) -> usize {
        self.starts[self.line_at(offset) - 1]
    }
}

/// Fast membership tests over the ranges of one content string. Build it once
/// per parse and query it per match or per line, instead of scanning the ranges.
pub struct CodeBlockLookup {
    /// The union of all ranges as sorted, disjoint `(start, end)` intervals.
    spans: Vec<(usize, usize)>,
    /// Lines inside a fenced block (1-indexed, fence lines included).
    fenced_lines: std::collections::HashSet<usize>,
}

impl CodeBlockLookup {
    pub fn new(ranges: &[CodeBlockRange]) -> Self {
        let mut sorted: Vec<&CodeBlockRange> = ranges.iter().collect();
        sorted.sort_by_key(|r| r.start);
        let mut spans: Vec<(usize, usize)> = Vec::new();
        let mut fenced_lines = std::collections::HashSet::new();
        for r in sorted {
            match spans.last_mut() {
                Some(last) if r.start <= last.1 => last.1 = last.1.max(r.end),
                _ => spans.push((r.start, r.end)),
            }
            if r.is_fenced {
                fenced_lines.extend(r.start_line..=r.end_line);
            }
        }
        Self { spans, fenced_lines }
    }

    /// Whether `offset` is inside any range (same answer as [`is_in_code_block`]).
    pub fn in_code(&self, offset: usize) -> bool {
        let i = self.spans.partition_point(|&(s, _)| s <= offset);
        i > 0 && offset < self.spans[i - 1].1
    }

    /// Whether `line` is inside a fenced block (same answer as [`is_line_in_fenced_code_block`]).
    pub fn in_fenced_line(&self, line: usize) -> bool {
        self.fenced_lines.contains(&line)
    }
}

/// Whether `[start, end)` starts inside, or ends inside, a range of `sorted`
/// (ascending by start, pairwise disjoint).
fn overlaps_disjoint(sorted: &[CodeBlockRange], start: usize, end: usize) -> bool {
    let a = sorted.partition_point(|r| r.start <= start);
    if a > 0 && start < sorted[a - 1].end {
        return true;
    }
    let b = sorted.partition_point(|r| r.start < end);
    b > 0 && end <= sorted[b - 1].end
}

/// Find all code block and inline code ranges in content.
///
/// These ranges should be excluded when parsing for links, tags, etc.
pub fn find_code_block_ranges(content: &str) -> Vec<CodeBlockRange> {
    let lines = LineIndex::new(content);
    // Each list is found left to right without overlaps, so each is sorted and disjoint.
    let mut fenced: Vec<CodeBlockRange> = Vec::new();
    let mut doubles: Vec<CodeBlockRange> = Vec::new();
    let mut singles: Vec<CodeBlockRange> = Vec::new();

    // Find fenced code blocks by manually tracking opening and closing fences
    let mut pos = 0;
    while pos < content.len() {
        if let Some(open_match) = FENCE_OPEN.find(&content[pos..]) {
            let fence_char = content[pos + open_match.start()..].chars().next().unwrap();
            let fence_len = open_match.len();
            let abs_start = pos + open_match.start();

            // Find the end of the opening line
            let line_end = content[abs_start..]
                .find('\n')
                .map(|i| abs_start + i + 1)
                .unwrap_or(content.len());

            // Look for matching closing fence
            let mut search_pos = line_end;
            let mut found_close = false;

            while search_pos < content.len() {
                // Look for a line starting with the same fence
                if let Some(newline_pos) = content[search_pos..].find('\n') {
                    let next_line_start = search_pos + newline_pos + 1;
                    if next_line_start < content.len() {
                        let rest = &content[next_line_start..];
                        // Check if line starts with matching fence
                        if rest.starts_with(&fence_char.to_string().repeat(fence_len)) {
                            // Verify it's a proper closing fence (only fence chars and whitespace)
                            let close_line_end = rest.find('\n').unwrap_or(rest.len());
                            let close_line = &rest[..close_line_end];
                            let trimmed = close_line.trim();
                            if trimmed.chars().all(|c| c == fence_char) && trimmed.len() >= fence_len {
                                let abs_end = next_line_start + close_line_end;

                                fenced.push(CodeBlockRange {
                                    start: abs_start,
                                    end: abs_end,
                                    start_line: lines.line_at(abs_start),
                                    end_line: lines.line_at(abs_end),
                                    is_fenced: true,
                                });

                                pos = abs_end;
                                found_close = true;
                                break;
                            }
                        }
                    }
                    search_pos = search_pos + newline_pos + 1;
                } else {
                    break;
                }
            }

            if !found_close {
                // No closing fence found, move past this potential opener
                pos = line_end;
            }
        } else {
            break;
        }
    }

    // Find inline code (but not inside fenced blocks)
    for m in INLINE_CODE_DOUBLE.find_iter(content) {
        let start = m.start();
        let end = m.end();

        // Skip if inside a fenced code block
        let f = fenced.partition_point(|r| r.start <= start);
        if f > 0 && end <= fenced[f - 1].end {
            continue;
        }

        doubles.push(CodeBlockRange {
            start,
            end,
            start_line: lines.line_at(start),
            end_line: lines.line_at(end),
            is_fenced: false,
        });
    }

    for m in INLINE_CODE_SINGLE.find_iter(content) {
        let start = m.start();
        let end = m.end();

        // Skip if overlapping with any existing range (fenced block or double backtick)
        if overlaps_disjoint(&fenced, start, end) || overlaps_disjoint(&doubles, start, end) {
            continue;
        }

        singles.push(CodeBlockRange {
            start,
            end,
            start_line: lines.line_at(start),
            end_line: lines.line_at(end),
            is_fenced: false,
        });
    }

    // Sort by start position
    let mut ranges = fenced;
    ranges.extend(doubles);
    ranges.extend(singles);
    ranges.sort_by_key(|r| r.start);

    ranges
}

/// Check if a byte offset is inside any code block.
pub fn is_in_code_block(offset: usize, ranges: &[CodeBlockRange]) -> bool {
    ranges.iter().any(|r| offset >= r.start && offset < r.end)
}

/// Check if a line number is inside any fenced code block.
pub fn is_line_in_fenced_code_block(line: usize, ranges: &[CodeBlockRange]) -> bool {
    ranges
        .iter()
        .any(|r| r.is_fenced && line >= r.start_line && line <= r.end_line)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_fenced_code_block() {
        let content = r#"Some text

```rust
let x = [[not a link]];
```

More text"#;

        let ranges = find_code_block_ranges(content);
        assert_eq!(ranges.len(), 1);
        assert!(ranges[0].is_fenced);
        assert_eq!(ranges[0].start_line, 3);
    }

    #[test]
    fn test_inline_code() {
        let content = "Some `inline [[code]]` here";
        let ranges = find_code_block_ranges(content);
        assert_eq!(ranges.len(), 1);
        assert!(!ranges[0].is_fenced);
    }

    #[test]
    fn test_double_backtick_inline() {
        let content = "Some ``inline `code` with backticks`` here";
        let ranges = find_code_block_ranges(content);
        assert_eq!(ranges.len(), 1);
    }

    #[test]
    fn test_nested_fenced_blocks() {
        let content = r#"```
outer
```

text

~~~
inner
~~~"#;

        let ranges = find_code_block_ranges(content);
        assert_eq!(ranges.len(), 2);
    }

    #[test]
    fn test_is_in_code_block() {
        let content = "before `code` after";
        let ranges = find_code_block_ranges(content);

        assert!(!is_in_code_block(0, &ranges)); // 'b' in 'before'
        assert!(is_in_code_block(8, &ranges)); // 'c' in 'code'
        assert!(!is_in_code_block(14, &ranges)); // 'a' in 'after'
    }

    #[test]
    fn test_line_index_matches_newline_count() {
        let content = "ab\ncd\n\nef";
        let idx = LineIndex::new(content);
        for i in 0..=content.len() {
            assert_eq!(idx.line_at(i), content[..i].matches('\n').count() + 1, "offset {i}");
            assert_eq!(idx.line_start(i), content[..i].rfind('\n').map(|j| j + 1).unwrap_or(0));
        }
    }

    #[test]
    fn test_lookup_matches_linear_scans() {
        let content = "intro `one` and ``two `x` two``\n```ts\nconst a = `inside`;\n```\nafter `three`";
        let ranges = find_code_block_ranges(content);
        let lookup = CodeBlockLookup::new(&ranges);
        for i in 0..=content.len() {
            assert_eq!(lookup.in_code(i), is_in_code_block(i, &ranges), "offset {i}");
        }
        for l in 0..=6 {
            assert_eq!(lookup.in_fenced_line(l), is_line_in_fenced_code_block(l, &ranges), "line {l}");
        }
    }

    #[test]
    fn test_many_inline_spans_parse_quickly() {
        // Line numbers used to be found by counting newlines from the start of
        // the content for every span: quadratic in a spec-like note.
        let content: String = (0..20_000).map(|i| format!("call `fn_{i}(x)` then `g_{i}`\n")).collect();
        let t0 = std::time::Instant::now();
        let ranges = find_code_block_ranges(&content);
        assert_eq!(ranges.len(), 40_000);
        assert_eq!(ranges.last().unwrap().start_line, 20_000);
        assert!(t0.elapsed().as_millis() < 500, "took {:?}", t0.elapsed());
    }
}
