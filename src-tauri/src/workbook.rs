//! Limits on a workbook the manager chooses, checked before it is read.

use std::io::{self, Cursor, Read};
use zip::ZipArchive;

/// The largest workbook file that is opened.
const FILE_LIMIT: usize = 2_000_000;
/// A workbook holds a few dozen parts.
const PART_LIMIT: usize = 1_000;
/// The most a workbook may unpack to: fifty times the largest file.
const UNPACKED_LIMIT: u64 = 100_000_000;

pub(crate) enum Refused {
    TooLarge,
    Unreadable,
}

/// A workbook is a zip file, and a small one can unpack to more than memory
/// holds. The sheet reader sets no limit of its own, so this unpacks every
/// part once, keeping nothing, and refuses a workbook that runs past the limit.
pub(crate) fn check(bytes: &[u8]) -> Result<(), Refused> {
    if bytes.len() > FILE_LIMIT {
        return Err(Refused::TooLarge);
    }
    let mut parts = ZipArchive::new(Cursor::new(bytes)).map_err(|_| Refused::Unreadable)?;
    if parts.len() > PART_LIMIT {
        return Err(Refused::TooLarge);
    }
    let mut left = UNPACKED_LIMIT;
    for index in 0..parts.len() {
        let part = parts.by_index(index).map_err(|_| Refused::Unreadable)?;
        let size =
            io::copy(&mut part.take(left + 1), &mut io::sink()).map_err(|_| Refused::Unreadable)?;
        left = left.checked_sub(size).ok_or(Refused::TooLarge)?;
    }
    Ok(())
}
