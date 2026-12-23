use std::{collections::VecDeque, io::Read};

const LOG_LIMIT: usize = 48 * 1024;
const HEAD_LIMIT: usize = 16 * 1024;
const TAIL_LIMIT: usize = LOG_LIMIT - HEAD_LIMIT;
const REJECTION: &str =
    "Studio supports static Astro configuration with only site, base, and trailingSlash.";
const TRUNCATED: &str = "\n[output truncated]\n";

pub(super) fn read_log(mut reader: impl Read) -> String {
    let mut head = Vec::new();
    let mut tail = VecDeque::new();
    let mut overlap = Vec::new();
    let mut found_rejection = false;
    let mut truncated = false;
    let mut buffer = [0; 4096];
    while let Ok(count) = reader.read(&mut buffer) {
        if count == 0 {
            break;
        }
        let chunk = &buffer[..count];
        if !found_rejection {
            overlap.extend_from_slice(chunk);
            found_rejection = overlap
                .windows(REJECTION.len())
                .any(|part| part == REJECTION.as_bytes());
            let keep = overlap.len().saturating_sub(REJECTION.len() - 1);
            overlap.drain(..keep);
        }
        let take = count.min(HEAD_LIMIT - head.len());
        head.extend_from_slice(&chunk[..take]);
        tail.extend(&chunk[take..]);
        if tail.len() > TAIL_LIMIT {
            truncated = true;
            tail.drain(..tail.len() - TAIL_LIMIT);
        }
    }
    if !truncated {
        let mut complete = head.clone();
        complete.extend(tail.iter());
        let decoded = String::from_utf8_lossy(&complete);
        if decoded.len() <= LOG_LIMIT {
            return decoded.trim().to_owned();
        }
    }
    let head = String::from_utf8_lossy(&head);
    let tail_bytes: Vec<u8> = tail.into();
    let tail = String::from_utf8_lossy(&tail_bytes);
    let reserve = REJECTION.len() + TRUNCATED.len() + 1;
    let mut head_end = head.len().min(HEAD_LIMIT);
    while !head.is_char_boundary(head_end) {
        head_end -= 1;
    }
    let available = LOG_LIMIT - head_end - reserve;
    let mut tail_start = tail.len().saturating_sub(available);
    while !tail.is_char_boundary(tail_start) {
        tail_start += 1;
    }
    truncated |= head_end < head.len() || tail_start > 0;
    let sticky = found_rejection
        && !head[..head_end].contains(REJECTION)
        && !tail[tail_start..].contains(REJECTION);
    let mut output = String::with_capacity(LOG_LIMIT);
    output.push_str(&head[..head_end]);
    if truncated {
        output.push_str(TRUNCATED);
    }
    if sticky {
        output.push_str(REJECTION);
        output.push('\n');
    }
    output.push_str(&tail[tail_start..]);
    debug_assert!(output.len() <= LOG_LIMIT);
    output.trim().to_owned()
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::{self, Read};
    struct Chunks<'a> {
        data: &'a [u8],
        size: usize,
    }
    impl Read for Chunks<'_> {
        fn read(&mut self, output: &mut [u8]) -> io::Result<usize> {
            let n = self.data.len().min(self.size).min(output.len());
            output[..n].copy_from_slice(&self.data[..n]);
            self.data = &self.data[n..];
            Ok(n)
        }
    }
    #[test]
    fn keeps_short_output_unchanged() {
        assert_eq!(read_log(&b"first\nlast"[..]), "first\nlast");
    }
    #[test]
    fn short_multibyte_text_crossing_head_boundary_stays_intact() {
        let input = format!("{}文end", "x".repeat(HEAD_LIMIT - 1));
        assert_eq!(read_log(input.as_bytes()), input);
    }
    #[test]
    fn preserves_rejection_between_long_prefix_and_suffix_in_small_chunks() {
        let mut bytes = vec![b'a'; LOG_LIMIT * 2];
        bytes.extend_from_slice(REJECTION.as_bytes());
        bytes.extend(vec![b'z'; LOG_LIMIT * 2]);
        let output = read_log(Chunks {
            data: &bytes,
            size: 7,
        });
        assert!(output.contains(REJECTION));
        assert!(output.starts_with("aaaa"));
        assert!(output.ends_with("zzzz"));
        assert_eq!(output.matches(REJECTION).count(), 1);
        assert!(output.contains("[output truncated]"));
        assert!(output.len() <= LOG_LIMIT);
    }
    #[test]
    fn does_not_fabricate_partial_rejection_and_caps_invalid_utf8() {
        let mut bytes = vec![0xff; LOG_LIMIT * 2];
        bytes.extend_from_slice(&REJECTION.as_bytes()[..REJECTION.len() - 1]);
        let output = read_log(Chunks {
            data: &bytes,
            size: 11,
        });
        assert!(!output.contains(REJECTION));
        assert!(output.len() <= LOG_LIMIT);
    }
    #[test]
    fn rejects_no_data_and_keeps_tail_rejection_without_duplication() {
        assert!(read_log(&b""[..]).is_empty());
        let input = format!("{}{}", "x".repeat(LOG_LIMIT * 2), REJECTION);
        let output = read_log(input.as_bytes());
        assert_eq!(output.matches(REJECTION).count(), 1);
        assert!(output.len() <= LOG_LIMIT);
    }
}
