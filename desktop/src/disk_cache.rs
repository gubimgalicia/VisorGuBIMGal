//! Local disk geometry cache for the native desktop kernel (E8).
//!
//! Mirrors the browser OPFS geometry cache (`src/infrastructure/kernel/geometryCache.ts`):
//! - First open of an IFC file leaves a `.seen` marker (zero hashing/writing overhead).
//! - Second open writes a `.gbc` file atomically (`.tmp` -> rename) containing the summary JSON,
//!   encoded `WireBatch` records, `complete` JSON, and spatial tree JSON.
//! - Third and subsequent opens replay directly from disk without parsing the IFC file;
//!   `LoadedModel` is opened lazily only if a query (`details`, `find`, `mesh`, `drawing`,
//!   `clash`, etc.) needs it.
//! - Enforces a 2 GiB LRU cap and drops entries from other kernel builds.

use std::fs::{self, File, OpenOptions};
use std::io::{Read, Seek, SeekFrom, Write};
use std::path::{Path, PathBuf};
use std::time::{Duration, SystemTime, UNIX_EPOCH};

const MAGIC: &[u8; 8] = b"GUBIMNC1";
const FORMAT_VERSION: u32 = 1;
const HEADER_BYTES: usize = 80;
const KEY_SAMPLE_BYTES: usize = 1024 * 1024;
const MAX_CACHE_BYTES: u64 = 2 * 1024 * 1024 * 1024;
const SEEN_MAX_AGE_SECS: u64 = 30 * 86_400;

const KIND_SUMMARY: u32 = 1;
const KIND_BATCH: u32 = 2;
const KIND_COMPLETE: u32 = 3;
const KIND_TREE: u32 = 4;
const KIND_END: u32 = 5;

/// Minimal FIPS 180-4 SHA-256 implementation (zero external crates).
pub struct Sha256 {
    state: [u32; 8],
    buf: [u8; 64],
    buf_len: usize,
    total_bits: u64,
}

impl Default for Sha256 {
    fn default() -> Self {
        Self::new()
    }
}

impl Sha256 {
    const K: [u32; 64] = [
        0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4,
        0xab1c5ed5, 0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe,
        0x9bdc06a7, 0xc19bf174, 0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f,
        0x4a7484aa, 0x5cb0a9dc, 0x76f988da, 0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7,
        0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967, 0x27b70a85, 0x2e1b2138, 0x4d2c6dfc,
        0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85, 0xa2bfe8a1, 0xa81a664b,
        0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070, 0x19a4c116,
        0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
        0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7,
        0xc67178f2,
    ];

    pub fn new() -> Self {
        Self {
            state: [
                0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a, 0x510e527f, 0x9b05688c,
                0x1f83d9ab, 0x5be0cd19,
            ],
            buf: [0; 64],
            buf_len: 0,
            total_bits: 0,
        }
    }

    pub fn update(&mut self, mut data: &[u8]) {
        self.total_bits = self.total_bits.wrapping_add((data.len() as u64).wrapping_mul(8));
        if self.buf_len > 0 {
            let take = (64 - self.buf_len).min(data.len());
            self.buf[self.buf_len..self.buf_len + take].copy_from_slice(&data[..take]);
            self.buf_len += take;
            data = &data[take..];
            if self.buf_len == 64 {
                let block = self.buf;
                self.compress(&block);
                self.buf_len = 0;
            }
        }
        while data.len() >= 64 {
            let mut block = [0u8; 64];
            block.copy_from_slice(&data[..64]);
            self.compress(&block);
            data = &data[64..];
        }
        if !data.is_empty() {
            self.buf[..data.len()].copy_from_slice(data);
            self.buf_len = data.len();
        }
    }

    pub fn finalize(mut self) -> [u8; 32] {
        let bits = self.total_bits;
        self.buf[self.buf_len] = 0x80;
        self.buf_len += 1;
        if self.buf_len > 56 {
            self.buf[self.buf_len..64].fill(0);
            let block = self.buf;
            self.compress(&block);
            self.buf_len = 0;
        }
        self.buf[self.buf_len..56].fill(0);
        self.buf[56..64].copy_from_slice(&bits.to_be_bytes());
        let block = self.buf;
        self.compress(&block);

        let mut out = [0u8; 32];
        for (i, word) in self.state.iter().enumerate() {
            out[i * 4..i * 4 + 4].copy_from_slice(&word.to_be_bytes());
        }
        out
    }

    fn compress(&mut self, block: &[u8; 64]) {
        let mut w = [0u32; 64];
        for i in 0..16 {
            w[i] = u32::from_be_bytes([
                block[i * 4],
                block[i * 4 + 1],
                block[i * 4 + 2],
                block[i * 4 + 3],
            ]);
        }
        for i in 16..64 {
            let s0 = w[i - 15].rotate_right(7) ^ w[i - 15].rotate_right(18) ^ (w[i - 15] >> 3);
            let s1 = w[i - 2].rotate_right(17) ^ w[i - 2].rotate_right(19) ^ (w[i - 2] >> 10);
            w[i] = w[i - 16]
                .wrapping_add(s0)
                .wrapping_add(w[i - 7])
                .wrapping_add(s1);
        }
        let [mut a, mut b, mut c, mut d, mut e, mut f, mut g, mut h] = self.state;
        for (i, &wi) in w.iter().enumerate() {
            let s1 = e.rotate_right(6) ^ e.rotate_right(11) ^ e.rotate_right(25);
            let ch = (e & f) ^ ((!e) & g);
            let t1 = h
                .wrapping_add(s1)
                .wrapping_add(ch)
                .wrapping_add(Self::K[i])
                .wrapping_add(wi);
            let s0 = a.rotate_right(2) ^ a.rotate_right(13) ^ a.rotate_right(22);
            let maj = (a & b) ^ (a & c) ^ (b & c);
            let t2 = s0.wrapping_add(maj);

            h = g;
            g = f;
            f = e;
            e = d.wrapping_add(t1);
            d = c;
            c = b;
            b = a;
            a = t1.wrapping_add(t2);
        }
        self.state[0] = self.state[0].wrapping_add(a);
        self.state[1] = self.state[1].wrapping_add(b);
        self.state[2] = self.state[2].wrapping_add(c);
        self.state[3] = self.state[3].wrapping_add(d);
        self.state[4] = self.state[4].wrapping_add(e);
        self.state[5] = self.state[5].wrapping_add(f);
        self.state[6] = self.state[6].wrapping_add(g);
        self.state[7] = self.state[7].wrapping_add(h);
    }
}

pub fn sha256_bytes(data: &[u8]) -> [u8; 32] {
    let mut h = Sha256::new();
    h.update(data);
    h.finalize()
}

pub fn sha256_file(path: &Path) -> std::io::Result<[u8; 32]> {
    let mut file = File::open(path)?;
    let mut h = Sha256::new();
    let mut buf = vec![0u8; 1024 * 1024];
    loop {
        let n = file.read(&mut buf)?;
        if n == 0 {
            break;
        }
        h.update(&buf[..n]);
    }
    Ok(h.finalize())
}

fn hex_str(bytes: &[u8]) -> String {
    let mut out = String::with_capacity(bytes.len() * 2);
    for &b in bytes {
        use std::fmt::Write as _;
        let _ = write!(&mut out, "{b:02x}");
    }
    out
}

/// Fast key of an IFC file from disk: length + first MiB + last MiB.
pub fn file_quick_key(path: &Path) -> std::io::Result<[u8; 32]> {
    let mut file = File::open(path)?;
    let len = file.metadata()?.len();
    let sample = (KEY_SAMPLE_BYTES as u64).min(len.div_ceil(2)) as usize;
    let mut h = Sha256::new();
    h.update(&len.to_le_bytes());
    if sample > 0 {
        let mut head = vec![0u8; sample];
        file.read_exact(&mut head)?;
        h.update(&head);
        let tail_start = len.saturating_sub(sample as u64);
        file.seek(SeekFrom::Start(tail_start))?;
        let mut tail = vec![0u8; sample];
        file.read_exact(&mut tail)?;
        h.update(&tail);
    }
    Ok(h.finalize())
}

/// Fast key from an in-memory buffer.
pub fn bytes_quick_key(data: &[u8]) -> [u8; 32] {
    let len = data.len() as u64;
    let sample = KEY_SAMPLE_BYTES.min(data.len().div_ceil(2));
    let mut h = Sha256::new();
    h.update(&len.to_le_bytes());
    if sample > 0 {
        h.update(&data[..sample]);
        h.update(&data[data.len() - sample..]);
    }
    h.finalize()
}

/// Stable kernel build fingerprint: invalidates disk cache whenever the desktop binary changes.
pub fn kernel_fingerprint(max_triangles_per_batch: usize) -> [u8; 32] {
    let mut h = Sha256::new();
    h.update(MAGIC);
    h.update(&FORMAT_VERSION.to_le_bytes());
    h.update(kernel_core::kernel_version().as_bytes());
    h.update(&(max_triangles_per_batch as u64).to_le_bytes());
    if let Ok(exe) = std::env::current_exe() {
        if let Ok(meta) = fs::metadata(&exe) {
            h.update(&meta.len().to_le_bytes());
            if let Ok(modified) = meta.modified() {
                if let Ok(dur) = modified.duration_since(UNIX_EPOCH) {
                    h.update(&dur.as_secs().to_le_bytes());
                    h.update(&dur.subsec_nanos().to_le_bytes());
                }
            }
        }
    }
    h.finalize()
}

#[derive(Debug, Clone)]
pub struct DiskCache {
    dir: PathBuf,
    kernel_id: [u8; 32],
}

#[derive(Debug, Clone, Copy)]
struct RecordSpan {
    kind: u32,
    offset: u64,
    len: usize,
}

pub enum CachedBatchStep {
    Batch(Vec<u8>),
    Complete(String),
}

pub struct DiskCacheReader {
    path: PathBuf,
    file: File,
    records: Vec<RecordSpan>,
    next_batch_idx: usize,
}

impl DiskCacheReader {
    fn open(path: &Path, expected_file: &[u8; 32], expected_kernel: &[u8; 32]) -> Option<Self> {
        let mut file = File::open(path).ok()?;
        let size = file.metadata().ok()?.len();
        if size < HEADER_BYTES as u64 {
            return None;
        }
        let mut head = [0u8; HEADER_BYTES];
        file.read_exact(&mut head).ok()?;
        if &head[0..8] != MAGIC {
            return None;
        }
        let ver = u32::from_le_bytes(head[8..12].try_into().ok()?);
        if ver != FORMAT_VERSION {
            return None;
        }
        if &head[16..48] != expected_file || &head[48..80] != expected_kernel {
            return None;
        }

        let mut records = Vec::new();
        let mut at = HEADER_BYTES as u64;
        let mut rhead = [0u8; 8];
        loop {
            if at + 8 > size {
                return None;
            }
            file.seek(SeekFrom::Start(at)).ok()?;
            file.read_exact(&mut rhead).ok()?;
            let kind = u32::from_le_bytes(rhead[0..4].try_into().ok()?);
            let len = u32::from_le_bytes(rhead[4..8].try_into().ok()?) as usize;
            let payload_at = at + 8;
            if payload_at + len as u64 > size {
                return None;
            }
            records.push(RecordSpan { kind, offset: payload_at, len });
            at = payload_at + len as u64;
            if kind == KIND_END {
                break;
            }
        }
        if at != size || records.len() < 4 {
            return None;
        }
        if records[0].kind != KIND_SUMMARY {
            return None;
        }
        let n = records.len();
        if records[n - 3].kind != KIND_COMPLETE
            || records[n - 2].kind != KIND_TREE
            || records[n - 1].kind != KIND_END
        {
            return None;
        }
        if !records[1..n - 3].iter().all(|r| r.kind == KIND_BATCH) {
            return None;
        }
        Some(Self {
            path: path.to_path_buf(),
            file,
            records,
            next_batch_idx: 1,
        })
    }

    /// Closes the reader and deletes the backing `.gbc` file so a corrupted entry is not replayed.
    pub fn purge(self) {
        let path = self.path;
        drop(self.file);
        let _ = fs::remove_file(path);
    }

    fn read_bytes(&mut self, span: RecordSpan) -> std::io::Result<Vec<u8>> {
        self.file.seek(SeekFrom::Start(span.offset))?;
        let mut buf = vec![0u8; span.len];
        self.file.read_exact(&mut buf)?;
        Ok(buf)
    }

    fn read_string(&mut self, span: RecordSpan) -> std::io::Result<String> {
        let bytes = self.read_bytes(span)?;
        String::from_utf8(bytes)
            .map_err(|e| std::io::Error::new(std::io::ErrorKind::InvalidData, e))
    }

    pub fn summary(&mut self) -> std::io::Result<String> {
        self.read_string(self.records[0])
    }

    pub fn tree(&mut self) -> std::io::Result<Option<String>> {
        let idx = self.records.len() - 2;
        let json = self.read_string(self.records[idx])?;
        Ok(if json == "null" { None } else { Some(json) })
    }

    pub fn rewind(&mut self) {
        self.next_batch_idx = 1;
    }

    pub fn next_step(&mut self) -> std::io::Result<CachedBatchStep> {
        let span = self.records[self.next_batch_idx];
        if span.kind == KIND_COMPLETE {
            return Ok(CachedBatchStep::Complete(self.read_string(span)?));
        }
        self.next_batch_idx += 1;
        Ok(CachedBatchStep::Batch(self.read_bytes(span)?))
    }
}

pub struct DiskCacheWriter {
    tmp_path: PathBuf,
    final_path: PathBuf,
    file: Option<File>,
    dir: PathBuf,
    kernel_tag: String,
    finished: bool,
}

impl DiskCacheWriter {
    fn create(
        dir: PathBuf,
        final_path: PathBuf,
        file_hash: &[u8; 32],
        kernel_id: &[u8; 32],
        summary_json: &str,
    ) -> std::io::Result<Self> {
        let _ = fs::create_dir_all(&dir);
        let tmp_path = final_path.with_extension(format!("gbc.tmp.{}", std::process::id()));
        let mut file = File::create(&tmp_path)?;
        let mut head = [0u8; HEADER_BYTES];
        head[0..8].copy_from_slice(MAGIC);
        head[8..12].copy_from_slice(&FORMAT_VERSION.to_le_bytes());
        head[16..48].copy_from_slice(file_hash);
        head[48..80].copy_from_slice(kernel_id);
        file.write_all(&head)?;
        let mut writer = Self {
            tmp_path,
            final_path,
            file: Some(file),
            dir,
            kernel_tag: hex_str(&kernel_id[..8]),
            finished: false,
        };
        writer.write_record(KIND_SUMMARY, summary_json.as_bytes())?;
        Ok(writer)
    }

    fn write_record(&mut self, kind: u32, payload: &[u8]) -> std::io::Result<()> {
        let file = self
            .file
            .as_mut()
            .ok_or_else(|| std::io::Error::other("cache writer closed"))?;
        let mut head = [0u8; 8];
        head[0..4].copy_from_slice(&kind.to_le_bytes());
        head[4..8].copy_from_slice(&(payload.len() as u32).to_le_bytes());
        file.write_all(&head)?;
        file.write_all(payload)?;
        Ok(())
    }

    pub fn write_batch(&mut self, wire_bytes: &[u8]) -> std::io::Result<()> {
        self.write_record(KIND_BATCH, wire_bytes)
    }

    pub fn write_complete(&mut self, json: &str) -> std::io::Result<()> {
        self.write_record(KIND_COMPLETE, json.as_bytes())
    }

    pub fn finish(mut self, tree_json: Option<&str>) -> std::io::Result<()> {
        self.write_record(KIND_TREE, tree_json.unwrap_or("null").as_bytes())?;
        self.write_record(KIND_END, &[])?;
        if let Some(mut file) = self.file.take() {
            file.flush()?;
            let _ = file.sync_all();
        }
        self.finished = true;
        let _ = fs::remove_file(&self.final_path);
        fs::rename(&self.tmp_path, &self.final_path)?;
        let _ = fs::remove_file(self.final_path.with_extension("seen"));
        evict_dir(
            &self.dir,
            self.final_path.file_name().and_then(|n| n.to_str()),
            &self.kernel_tag,
        );
        Ok(())
    }

    pub fn abort(mut self) {
        self.finished = true;
        let _ = self.file.take();
        let _ = fs::remove_file(&self.tmp_path);
    }
}

impl Drop for DiskCacheWriter {
    fn drop(&mut self) {
        let _ = self.file.take();
        if !self.finished {
            let _ = fs::remove_file(&self.tmp_path);
        }
    }
}

impl DiskCache {
    pub fn new(dir: PathBuf, max_triangles_per_batch: usize) -> Self {
        Self { dir, kernel_id: kernel_fingerprint(max_triangles_per_batch) }
    }

    pub fn default_dir() -> PathBuf {
        std::env::var_os("LOCALAPPDATA")
            .map(PathBuf::from)
            .unwrap_or_else(std::env::temp_dir)
            .join("VisorGuBIMGal")
            .join("geometry-cache")
    }

    fn cache_path(&self, quick_key: &[u8; 32]) -> PathBuf {
        let name = format!("{}-{}.gbc", hex_str(quick_key), hex_str(&self.kernel_id[..8]));
        self.dir.join(name)
    }

    fn seen_path(&self, quick_key: &[u8; 32]) -> PathBuf {
        let name = format!("{}-{}.seen", hex_str(quick_key), hex_str(&self.kernel_id[..8]));
        self.dir.join(name)
    }

    /// Tries to open a valid cached replay for `(quick_key, full_hash)`.
    pub fn try_open_reader(
        &self,
        quick_key: &[u8; 32],
        full_hash: impl FnOnce() -> Option<[u8; 32]>,
    ) -> Option<DiskCacheReader> {
        let path = self.cache_path(quick_key);
        if !path.is_file() {
            return None;
        }
        let file_hash = full_hash()?;
        match DiskCacheReader::open(&path, &file_hash, &self.kernel_id) {
            Some(reader) => {
                // Touch file modification time for LRU accounting (best effort).
                if let Ok(f) = OpenOptions::new().write(true).open(&path) {
                    let _ = f.set_modified(SystemTime::now());
                }
                Some(reader)
            }
            None => {
                let _ = fs::remove_file(&path);
                None
            }
        }
    }

    /// On first open leaves a `.seen` marker and returns `None`; on second open starts a writer.
    pub fn maybe_start_writer(
        &self,
        quick_key: &[u8; 32],
        full_hash: impl FnOnce() -> Option<[u8; 32]>,
        summary_json: &str,
    ) -> Option<DiskCacheWriter> {
        let _ = fs::create_dir_all(&self.dir);
        let seen = self.seen_path(quick_key);
        if !seen.is_file() {
            let _ = File::create(&seen);
            return None;
        }
        let file_hash = full_hash()?;
        let final_path = self.cache_path(quick_key);
        DiskCacheWriter::create(
            self.dir.clone(),
            final_path,
            &file_hash,
            &self.kernel_id,
            summary_json,
        )
        .ok()
    }

    pub fn usage(&self) -> (usize, u64) {
        let Ok(entries) = fs::read_dir(&self.dir) else {
            return (0, 0);
        };
        let mut count = 0usize;
        let mut bytes = 0u64;
        for entry in entries.flatten() {
            let p = entry.path();
            if p.extension().and_then(|e| e.to_str()) == Some("gbc") {
                if let Ok(meta) = entry.metadata() {
                    count += 1;
                    bytes = bytes.saturating_add(meta.len());
                }
            }
        }
        (count, bytes)
    }

    pub fn clear(&self) {
        let Ok(entries) = fs::read_dir(&self.dir) else {
            return;
        };
        for entry in entries.flatten() {
            let p = entry.path();
            let ext = p.extension().and_then(|e| e.to_str()).unwrap_or("");
            if ext == "gbc" || ext == "seen" || p.to_string_lossy().contains(".gbc.tmp.") {
                let _ = fs::remove_file(p);
            }
        }
    }
}

fn evict_dir(dir: &Path, keep_name: Option<&str>, kernel_tag: &str) {
    let Ok(entries) = fs::read_dir(dir) else {
        return;
    };
    let now = SystemTime::now();
    let mut files: Vec<(PathBuf, String, u64, SystemTime)> = Vec::new();
    for entry in entries.flatten() {
        let path = entry.path();
        let Some(name) = path.file_name().and_then(|n| n.to_str()).map(str::to_string) else {
            continue;
        };
        let Ok(meta) = entry.metadata() else { continue };
        if !meta.is_file() {
            continue;
        }
        let mtime = meta.modified().unwrap_or(UNIX_EPOCH);
        let stale_kernel = !name.contains(&format!("-{kernel_tag}."));
        if name.ends_with(".seen") {
            let expired = now
                .duration_since(mtime)
                .is_ok_and(|d| d > Duration::from_secs(SEEN_MAX_AGE_SECS));
            if stale_kernel || expired {
                let _ = fs::remove_file(&path);
            }
            continue;
        }
        if name.ends_with(".gbc") {
            if stale_kernel && keep_name != Some(name.as_str()) {
                let _ = fs::remove_file(&path);
            } else {
                files.push((path, name, meta.len(), mtime));
            }
        }
    }
    files.sort_by_key(|a| std::cmp::Reverse(a.3));
    let mut total = 0u64;
    for (path, name, len, _) in files {
        total = total.saturating_add(len);
        if keep_name != Some(name.as_str()) && total > MAX_CACHE_BYTES {
            total = total.saturating_sub(len);
            let _ = fs::remove_file(path);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn sha256_matches_nist_vectors() {
        assert_eq!(
            hex_str(&sha256_bytes(b"")),
            "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855"
        );
        assert_eq!(
            hex_str(&sha256_bytes(b"abc")),
            "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad"
        );
    }

    #[test]
    fn disk_cache_marks_on_first_writes_on_second_and_replays_on_third() {
        let dir = std::env::temp_dir().join(format!("gubim-disk-cache-test-{}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        let cache = DiskCache::new(dir.clone(), 65_536);
        let payload = b"ISO-10303-21;HEADER;ENDSEC;DATA;ENDSEC;END-ISO-10303-21;";
        let qk = bytes_quick_key(payload);
        let full = sha256_bytes(payload);

        // 1st open: miss + leaves .seen, no writer yet
        assert!(cache.try_open_reader(&qk, || Some(full)).is_none());
        assert!(cache.maybe_start_writer(&qk, || Some(full), r#"{"schema":"IFC4"}"#).is_none());

        // 2nd open: still miss, starts writer and finishes
        assert!(cache.try_open_reader(&qk, || Some(full)).is_none());
        let mut writer = cache
            .maybe_start_writer(&qk, || Some(full), r#"{"schema":"IFC4"}"#)
            .expect("writer on 2nd open");
        writer.write_batch(&[1, 2, 3, 4]).unwrap();
        writer.write_complete(r#"{"meshCount":1,"diagnostics":[]}"#).unwrap();
        writer.finish(Some(r#"{"root":{}}"#)).unwrap();

        assert_eq!(cache.usage().0, 1);

        // 3rd open: cache hit and exact replay
        let mut reader = cache
            .try_open_reader(&qk, || Some(full))
            .expect("cache hit on 3rd open");
        assert_eq!(reader.summary().unwrap(), r#"{"schema":"IFC4"}"#);
        assert_eq!(reader.tree().unwrap().as_deref(), Some(r#"{"root":{}}"#));
        match reader.next_step().unwrap() {
            CachedBatchStep::Batch(b) => assert_eq!(b, vec![1, 2, 3, 4]),
            _ => panic!("expected batch"),
        }
        match reader.next_step().unwrap() {
            CachedBatchStep::Complete(json) => {
                assert_eq!(json, r#"{"meshCount":1,"diagnostics":[]}"#);
            }
            _ => panic!("expected complete"),
        }

        cache.clear();
        assert_eq!(cache.usage().0, 0);
        let _ = fs::remove_dir_all(&dir);
    }
}
