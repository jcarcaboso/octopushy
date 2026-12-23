//! Splitting tool output into lines without unbounded buffering.

use tokio::io::{AsyncBufReadExt, AsyncRead, BufReader};

use crate::attempts::logs::MAX_LINE_BYTES;

/// Longest line read. It is more than a log line keeps, so that a secret across
/// [`MAX_LINE_BYTES`] reaches the masker whole.
pub const MAX_READ_BYTES: usize = 2 * MAX_LINE_BYTES;

/// Calls `f` for each line of `reader` (lossy UTF-8, without the newline). A line longer than
/// [`MAX_READ_BYTES`] is replaced by a note.
pub async fn for_each_line<R: AsyncRead + Unpin>(
    reader: R,
    mut f: impl FnMut(String),
) -> std::io::Result<()> {
    let mut reader = BufReader::with_capacity(64 * 1024, reader);
    let mut line: Vec<u8> = Vec::new();
    let mut total_bytes: usize = 0;
    let mut truncated = false;
    loop {
        let buf = reader.fill_buf().await?;
        if buf.is_empty() {
            if !line.is_empty() || truncated {
                f(finish(&line, total_bytes, truncated));
            }
            return Ok(());
        }
        let (chunk, consumed, end) = match buf.iter().position(|&b| b == b'\n') {
            Some(i) => (&buf[..i], i + 1, true),
            None => (buf, buf.len(), false),
        };
        total_bytes = total_bytes.saturating_add(chunk.len());
        let room = MAX_READ_BYTES.saturating_sub(line.len());
        if chunk.len() > room {
            line.extend_from_slice(&chunk[..room]);
            truncated = true;
        } else {
            line.extend_from_slice(chunk);
        }
        reader.consume(consumed);
        if end {
            f(finish(&line, total_bytes, truncated));
            line.clear();
            total_bytes = 0;
            truncated = false;
        }
    }
}

fn finish(line: &[u8], total_bytes: usize, truncated: bool) -> String {
    if truncated {
        // None of the line is kept, because the masker could not see a secret running past the cap.
        return format!(
            "[line dropped: {total_bytes} bytes exceeds the {} KiB masking limit]",
            MAX_READ_BYTES / 1024
        );
    }
    let mut s = String::from_utf8_lossy(line).into_owned();
    if s.ends_with('\r') {
        s.pop();
    }
    s
}

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test]
    async fn splits_and_caps() {
        let long = "y".repeat(MAX_READ_BYTES + 10);
        let input = format!("one\r\ntwo\n{long}\nlast");
        let mut lines = Vec::new();
        for_each_line(input.as_bytes(), |l| lines.push(l))
            .await
            .unwrap();
        assert_eq!(lines.len(), 4);
        assert_eq!(lines[0], "one");
        assert_eq!(lines[1], "two");
        assert_eq!(
            lines[2],
            format!(
                "[line dropped: {} bytes exceeds the {} KiB masking limit]",
                MAX_READ_BYTES + 10,
                MAX_READ_BYTES / 1024
            )
        );
        assert_eq!(lines[3], "last");
    }
}
