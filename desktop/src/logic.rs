//! Platform-independent pieces of the desktop shell (E9), unit-tested on any host.
//!
//! - which command-line arguments are `.ifc` files to open;
//! - the registry of files the page may read through `https://gubim-file.localhost/<token>`;
//! - the `WM_COPYDATA` payload a second instance sends to the first;
//! - the JSON messages between the page and the host;
//! - the query string of a save request.

use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::collections::HashMap;
use std::fs;
use std::path::{Path, PathBuf};

/// Origin the app is served from (WebView2 virtual host mapped to the `app` folder).
pub const APP_HOST: &str = "app.gubim.localhost";
/// Host the page reads local IFC files from and posts saved files to.
pub const FILE_HOST: &str = "gubim-file.localhost";
/// `dwData` tag of the `WM_COPYDATA` a second instance sends ("GUBI").
pub const COPYDATA_OPEN_FILES: usize = 0x4755_4249;

pub fn app_origin() -> String {
    format!("https://{APP_HOST}")
}

/// A file the page may read, as the page sees it.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct FileToken {
    pub token: String,
    pub name: String,
    pub size: u64,
}

pub fn is_ifc_path(path: &Path) -> bool {
    path.extension()
        .and_then(|e| e.to_str())
        .is_some_and(|e| e.eq_ignore_ascii_case("ifc"))
}

/// The `.ifc` files among the arguments after the program name. Flags (`--x`) and the value
/// that follows a flag taking one are skipped; anything that is not an existing `.ifc` file
/// is ignored.
pub fn collect_ifc_args<I, S>(args: I) -> Vec<PathBuf>
where
    I: IntoIterator<Item = S>,
    S: AsRef<str>,
{
    let mut out = Vec::new();
    let mut skip_value = false;
    for raw in args.into_iter().skip(1) {
        let arg = raw.as_ref().trim().trim_matches('"');
        if skip_value {
            skip_value = false;
            continue;
        }
        if let Some(flag) = arg.strip_prefix("--") {
            skip_value = FLAGS_WITH_VALUE.contains(&flag) && !flag.contains('=');
            continue;
        }
        if arg.is_empty() || arg.starts_with('-') {
            continue;
        }
        let p = PathBuf::from(arg);
        if is_ifc_path(&p) && p.is_file() {
            out.push(p);
        }
    }
    out
}

/// Flags of this program that take a value in the next argument.
pub const FLAGS_WITH_VALUE: &[&str] = &["dev-url", "app-dir"];

/// Value of `--name value` or `--name=value`.
pub fn flag_value<S: AsRef<str>>(args: &[S], name: &str) -> Option<String> {
    let long = format!("--{name}");
    let eq = format!("--{name}=");
    let mut it = args.iter().map(|a| a.as_ref());
    while let Some(a) = it.next() {
        if a == long {
            return it.next().map(str::to_string);
        }
        if let Some(v) = a.strip_prefix(&eq) {
            return Some(v.to_string());
        }
    }
    None
}

/// Files the page has been allowed to read, by opaque token. Only files the user picked,
/// double-clicked or dropped get a token; the page cannot name an arbitrary path.
#[derive(Default)]
pub struct FileRegistry {
    next_id: u64,
    paths: HashMap<String, PathBuf>,
}

impl FileRegistry {
    pub fn register(&mut self, path: &Path) -> Option<FileToken> {
        let canonical = fs::canonicalize(path).ok()?;
        let meta = fs::metadata(&canonical).ok()?;
        if !meta.is_file() {
            return None;
        }
        let name = canonical
            .file_name()
            .and_then(|n| n.to_str())
            .unwrap_or("modelo.ifc")
            .to_string();
        self.next_id += 1;
        let token = format!("f-{}", self.next_id);
        self.paths.insert(token.clone(), canonical);
        Some(FileToken { token, name, size: meta.len() })
    }

    pub fn resolve(&self, token: &str) -> Option<&Path> {
        self.paths.get(token).map(PathBuf::as_path)
    }

    /// True when the user already gave the shell this file (picked, double-clicked, passed on the
    /// command line or dropped), so the page may ask for it again by path.
    pub fn is_granted(&self, path: &Path) -> bool {
        fs::canonicalize(path).is_ok_and(|canonical| self.paths.values().any(|p| *p == canonical))
    }
}

/// Files waiting for the page: launch arguments and files that arrive before the page asks.
#[derive(Default)]
pub struct PendingFiles {
    queue: Vec<FileToken>,
    /// True once the current page has drained the queue; later files go out as events.
    drained: bool,
}

impl PendingFiles {
    /// Queues the file, or returns it if the page is ready to receive it as an event.
    pub fn offer(&mut self, file: FileToken) -> Option<FileToken> {
        if self.drained {
            Some(file)
        } else {
            self.queue.push(file);
            None
        }
    }

    pub fn take_all(&mut self) -> Vec<FileToken> {
        self.drained = true;
        std::mem::take(&mut self.queue)
    }

    /// A new page is loading: it has not subscribed yet.
    pub fn page_reloading(&mut self) {
        self.drained = false;
    }
}

/// `WM_COPYDATA` payload: absolute paths as UTF-16, each followed by a NUL.
pub fn encode_open_request(paths: &[PathBuf]) -> Vec<u16> {
    let mut out = Vec::new();
    for p in paths {
        out.extend(p.to_string_lossy().encode_utf16());
        out.push(0);
    }
    out
}

pub fn decode_open_request(data: &[u16]) -> Vec<PathBuf> {
    data.split(|&c| c == 0)
        .filter(|s| !s.is_empty())
        .map(|s| PathBuf::from(String::from_utf16_lossy(s)))
        .collect()
}

/// A request from the page: `{ id, cmd, args }`.
#[derive(Debug, Deserialize, PartialEq)]
pub struct HostRequest {
    pub id: u64,
    pub cmd: String,
    #[serde(default)]
    pub args: Value,
}

pub fn parse_request(json: &str) -> Option<HostRequest> {
    serde_json::from_str(json).ok()
}

pub fn reply_ok(id: u64, result: Value) -> String {
    serde_json::json!({ "id": id, "ok": true, "result": result }).to_string()
}

pub fn reply_err(id: u64, message: &str) -> String {
    serde_json::json!({ "id": id, "ok": false, "error": message }).to_string()
}

pub fn reply_kernel_err(
    id: u64,
    code: &str,
    message: &str,
    offset: Option<usize>,
    fatal: bool,
) -> String {
    let mut reply = serde_json::json!({ "id": id, "ok": false, "code": code, "error": message });
    if let Some(off) = offset {
        reply["offset"] = serde_json::json!(off);
    }
    if fatal {
        reply["fatal"] = serde_json::json!(true);
    }
    reply.to_string()
}

pub fn kernel_progress_event(id: u64, phase: &str, percent: u32) -> String {
    serde_json::json!({
        "event": "kernel-progress",
        "id": id,
        "phase": phase,
        "percent": percent
    })
    .to_string()
}

pub fn open_file_event(file: &FileToken) -> String {
    serde_json::json!({ "event": "open-file", "file": file }).to_string()
}

pub fn percent_decode(input: &str) -> String {
    let bytes = input.as_bytes();
    let mut out = Vec::with_capacity(bytes.len());
    let mut i = 0;
    while i < bytes.len() {
        if bytes[i] == b'%' && i + 2 < bytes.len() {
            let hex = std::str::from_utf8(&bytes[i + 1..i + 3]).ok();
            if let Some(v) = hex.and_then(|h| u8::from_str_radix(h, 16).ok()) {
                out.push(v);
                i += 3;
                continue;
            }
        }
        out.push(bytes[i]);
        i += 1;
    }
    String::from_utf8_lossy(&out).into_owned()
}

/// What the page asks for when it posts a file to save.
#[derive(Debug, PartialEq, Eq)]
pub struct SaveRequest {
    pub default_name: String,
    pub filter_name: String,
    pub extensions: Vec<String>,
}

/// Reads `name`, `filter` and `ext` (comma-separated) from a URL query string.
pub fn parse_save_query(query: &str) -> SaveRequest {
    let mut req = SaveRequest {
        default_name: String::new(),
        filter_name: String::new(),
        extensions: Vec::new(),
    };
    for pair in query.trim_start_matches('?').split('&') {
        let (k, v) = pair.split_once('=').unwrap_or((pair, ""));
        let v = percent_decode(v);
        match k {
            "name" => req.default_name = sanitize_file_name(&v),
            "filter" => req.filter_name = v,
            "ext" => {
                req.extensions = v
                    .split(',')
                    .map(|e| e.trim().trim_start_matches('.').to_string())
                    .filter(|e| !e.is_empty() && e.chars().all(|c| c.is_ascii_alphanumeric()))
                    .collect()
            }
            _ => {}
        }
    }
    req
}

/// Largest byte range one request may ask for. WebView2 copies a response several times inside
/// the host process before sending it on (measured: a 300 MB response peaked at 2.4 GB), so
/// files are read in ranges and the host's memory stays bounded whatever the file size (E4).
pub const MAX_RANGE: u64 = 16 << 20;

/// `start`/`end` (end exclusive) of a file-read URL's query, checked against the file size.
/// `Err` with the HTTP status when the range is missing, malformed, out of bounds or too large.
pub fn parse_range(url: &str, file_size: u64) -> Result<(u64, u64), u16> {
    let query = url.split_once('?').map(|(_, q)| q).unwrap_or("");
    let (mut start, mut end) = (None, None);
    for pair in query.split('&') {
        match pair.split_once('=') {
            Some(("start", v)) => start = v.parse::<u64>().ok(),
            Some(("end", v)) => end = v.parse::<u64>().ok(),
            _ => {}
        }
    }
    let (Some(start), Some(end)) = (start, end) else { return Err(400) };
    if start > end || end > file_size {
        return Err(416);
    }
    if end - start > MAX_RANGE {
        return Err(413);
    }
    Ok((start, end))
}

/// A default file name the save dialog can show: no folders, no characters Windows refuses.
pub fn sanitize_file_name(name: &str) -> String {
    let base = name.rsplit(['/', '\\']).next().unwrap_or("");
    base.chars()
        .filter(|c| !matches!(c, '<' | '>' | ':' | '"' | '|' | '?' | '*') && !c.is_control())
        .collect::<String>()
        .trim()
        .trim_matches('.')
        .to_string()
}

/// The token in a `https://gubim-file.localhost/<token>` URL, if that is what it is.
pub fn file_token_from_url(url: &str) -> Option<String> {
    let rest = url.strip_prefix(&format!("https://{FILE_HOST}/"))?;
    let path = rest.split(['?', '#']).next()?;
    (!path.is_empty() && !path.contains('/')).then(|| percent_decode(path))
}

/// The query of a `https://gubim-file.localhost/__save?...` URL.
pub fn save_query_from_url(url: &str) -> Option<&str> {
    let rest = url.strip_prefix(&format!("https://{FILE_HOST}/__save"))?;
    Some(rest.strip_prefix('?').unwrap_or(rest))
}

/// True for `https://gubim-file.localhost/__kernel_upload` (binary payload upload to native kernel).
pub fn is_kernel_upload_url(url: &str) -> bool {
    let prefix = format!("https://{FILE_HOST}/__kernel_upload");
    url == prefix || url.starts_with(&format!("{prefix}?"))
}

/// The numeric buffer id in `https://gubim-file.localhost/__kernel_bin/<id>` (SharedBuffer fallback).
pub fn kernel_bin_id_from_url(url: &str) -> Option<u64> {
    let rest = url.strip_prefix(&format!("https://{FILE_HOST}/__kernel_bin/"))?;
    let id_str = rest.split(['?', '#']).next()?;
    id_str.parse::<u64>().ok()
}

/// May the main frame go to this URL? Only the app itself (or the dev server in dev mode);
/// anything else opens in the user's browser.
pub fn is_app_url(url: &str, dev_url: Option<&str>) -> bool {
    let app = format!("{}/", app_origin());
    if url.starts_with(&app) || url == app_origin() {
        return true;
    }
    if let Some(dev) = dev_url {
        let dev = dev.trim_end_matches('/');
        return url == dev || url.starts_with(&format!("{dev}/"));
    }
    false
}

/// The name of the internal same-origin secondary view of `url` (the planner or the budget), which
/// opens in a native child WebView2 window instead of the external OS browser.
pub fn internal_popup_name(url: &str, dev_url: Option<&str>) -> Option<&'static str> {
    if !is_app_url(url, dev_url) {
        return None;
    }
    let without_hash = url.split('#').next().unwrap_or(url);
    let (_, query) = without_hash.split_once('?')?;
    query.split('&').find_map(|pair| match pair {
        "view=gantt" => Some("Gantt 4D"),
        "view=budget" => Some("BC3 5D"),
        _ => None,
    })
}

pub fn is_external_web_url(url: &str) -> bool {
    url.starts_with("https://") || url.starts_with("http://") || url.starts_with("mailto:")
}

/// `\\?\D:\x` -> `D:\x`; `\\?\UNC\server\share` -> `\\server\share`; anything else unchanged.
pub fn without_verbatim_prefix(path: &Path) -> PathBuf {
    let s = path.to_string_lossy();
    if let Some(rest) = s.strip_prefix(r"\\?\UNC\") {
        PathBuf::from(format!(r"\\{rest}"))
    } else if let Some(rest) = s.strip_prefix(r"\\?\") {
        PathBuf::from(rest)
    } else {
        path.to_path_buf()
    }
}

/// Most files kept in the grant list; the oldest are forgotten first.
pub const MAX_FILE_GRANTS: usize = 256;

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
struct GrantEntry {
    id: String,
    path: PathBuf,
}

/// Files the user picked for plugins (`pickFile`) or left open in the viewer (`keepFile`), kept
/// across sessions so the page can open them again later (`fetchExternalFile`) by grant id or by their exact path. Like
/// [`FileRegistry`], the page can never name a file the user did not choose: a path is only
/// compared as text against the list and never touched on disk unless it is in it, so an
/// unknown UNC path does not make Windows connect to that server.
#[derive(Debug, Default, Serialize, Deserialize)]
pub struct FileGrants {
    #[serde(default)]
    next_id: u64,
    /// Oldest first.
    #[serde(default)]
    entries: Vec<GrantEntry>,
}

/// Comparable form of a path: verbatim prefix and quotes removed, `\` separators, lower case
/// (Windows paths are case-insensitive), no trailing separator.
fn path_key(path: &str) -> String {
    let plain = without_verbatim_prefix(Path::new(path.trim().trim_matches('"')));
    plain
        .to_string_lossy()
        .replace('/', "\\")
        .trim_end_matches('\\')
        .to_lowercase()
}

impl FileGrants {
    /// The list saved at `file`, or an empty one if it is missing or unreadable.
    pub fn load(file: &Path) -> Self {
        fs::read(file)
            .ok()
            .and_then(|bytes| serde_json::from_slice(&bytes).ok())
            .unwrap_or_default()
    }

    /// Writes the list atomically (temporary file, then rename).
    pub fn save(&self, file: &Path) -> std::io::Result<()> {
        if let Some(dir) = file.parent() {
            fs::create_dir_all(dir)?;
        }
        let tmp = file.with_extension("json.tmp");
        fs::write(&tmp, serde_json::to_vec_pretty(self)?)?;
        fs::rename(&tmp, file)
    }

    /// Records a file the user picked and returns its grant id (the same id if already granted).
    pub fn grant(&mut self, path: &Path) -> Option<String> {
        let canonical = without_verbatim_prefix(&fs::canonicalize(path).ok()?);
        let key = path_key(&canonical.to_string_lossy());
        if let Some(pos) = self.entries.iter().position(|e| path_key(&e.path.to_string_lossy()) == key) {
            let entry = self.entries.remove(pos);
            let id = entry.id.clone();
            self.entries.push(entry);
            return Some(id);
        }
        self.next_id += 1;
        let id = format!("g-{}", self.next_id);
        self.entries.push(GrantEntry { id: id.clone(), path: canonical });
        if self.entries.len() > MAX_FILE_GRANTS {
            let excess = self.entries.len() - MAX_FILE_GRANTS;
            self.entries.drain(..excess);
        }
        Some(id)
    }

    /// The granted file named by `source`: a grant id, or the exact path of a granted file.
    /// Returns the grant id with the path. Never reads the disk for a path not in the list.
    pub fn resolve(&self, source: &str) -> Option<(String, PathBuf)> {
        let source = source.trim().trim_matches('"');
        if let Some(entry) = self.entries.iter().find(|e| e.id == source) {
            return Some((entry.id.clone(), entry.path.clone()));
        }
        let key = path_key(source);
        self.entries
            .iter()
            .find(|e| path_key(&e.path.to_string_lossy()) == key)
            .map(|e| (e.id.clone(), e.path.clone()))
    }
}

/// Hosts `fetchExternalFile` may hand to Excel: Microsoft 365 / OneDrive only.
const CLOUD_HOSTS: &[&str] = &["onedrive.live.com", "d.docs.live.net"];
/// Host suffixes for SharePoint and OneDrive for Business (`<tenant>-my.sharepoint.com`).
const CLOUD_HOST_SUFFIXES: &[&str] = &[".sharepoint.com"];

/// True if `source` is meant as a URL rather than a file (it has a scheme).
pub fn looks_like_url(source: &str) -> bool {
    source.contains("://")
}

/// True if `path`'s extension matches one of `allowed_exts` (case-insensitive, without `.`).
pub fn has_allowed_extension(path: &Path, allowed_exts: &[String]) -> bool {
    path.extension()
        .and_then(|e| e.to_str())
        .is_some_and(|e| allowed_exts.iter().any(|a| a.eq_ignore_ascii_case(e)))
}

/// True if `candidate` resolves to an existing file strictly inside `root` (after canonicalizing
/// both paths so `..` segments or junctions outside `root` are rejected).
pub fn is_within_dir(candidate: &Path, root: &Path) -> bool {
    let (Ok(cand), Ok(base)) = (fs::canonicalize(candidate), fs::canonicalize(root)) else {
        return false;
    };
    if !cand.is_file() || !base.is_dir() {
        return false;
    }
    let cand_plain = without_verbatim_prefix(&cand)
        .to_string_lossy()
        .replace('/', "\\")
        .to_lowercase();
    let mut base_prefix = without_verbatim_prefix(&base)
        .to_string_lossy()
        .replace('/', "\\")
        .trim_end_matches('\\')
        .to_lowercase();
    base_prefix.push('\\');
    cand_plain.starts_with(&base_prefix)
}

/// May `fetchExternalFile` open this cloud document? `https` on a Microsoft 365 / OneDrive host
/// only: no other scheme, no credentials or port in the authority, no spaces, control characters,
/// backslashes, or `.` / `..` path traversal segments (raw or percent-encoded).
pub fn is_allowed_cloud_url(url: &str) -> bool {
    if url.len() > 4096
        || url
            .chars()
            .any(|c| c.is_control() || c.is_whitespace() || c == '\\')
    {
        return false;
    }
    let Some(rest) = url.strip_prefix("https://") else { return false };
    let authority = rest.split(['/', '?', '#']).next().unwrap_or("");
    if authority.is_empty() || authority.contains(['@', ':']) {
        return false;
    }
    let host = authority.to_ascii_lowercase();
    if !host.chars().all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '.') {
        return false;
    }
    let host_ok = CLOUD_HOSTS.contains(&host.as_str())
        || CLOUD_HOST_SUFFIXES
            .iter()
            .any(|suffix| host.len() > suffix.len() && host.ends_with(suffix));
    if !host_ok {
        return false;
    }
    let after_host = &rest[authority.len()..];
    let raw_path = after_host.split(['?', '#']).next().unwrap_or("");
    let decoded_path = percent_decode(raw_path);
    let lower_decoded = decoded_path.to_ascii_lowercase();
    if decoded_path.contains(['\\', '\0'])
        || lower_decoded.contains("%2e")
        || lower_decoded.contains("%2f")
        || lower_decoded.contains("%5c")
    {
        return false;
    }
    for check in [raw_path, decoded_path.as_str()] {
        if check.split('/').any(|seg| seg == "." || seg == "..") {
            return false;
        }
    }
    true
}

/// The process id in a `EXCELPID|<n>` line of [`CLOUD_FETCH_SCRIPT`]'s output.
pub fn parse_excel_pid(line: &str) -> Option<u32> {
    line.trim().strip_prefix("EXCELPID|")?.trim().parse().ok().filter(|&pid| pid != 0)
}

/// Environment variable carrying the document URL into [`CLOUD_FETCH_SCRIPT`].
pub const CLOUD_SRC_ENV: &str = "GUBIM_SRC_URL";
/// Environment variable carrying the snapshot path into [`CLOUD_FETCH_SCRIPT`].
pub const CLOUD_DEST_ENV: &str = "GUBIM_DEST_PATH";

/// Resolves a Microsoft 365 document URL to a local file. The URL and destination arrive in
/// environment variables, never in the script text, so no character of the URL can end a string
/// and run as code. 1. a OneDrive / SharePoint folder synced on this PC; 2. otherwise a read-only
/// snapshot saved by Excel through COM, with macros forced off and events disabled.
pub const CLOUD_FETCH_SCRIPT: &str = r#"
$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [System.Text.Encoding]::UTF8
$SourceUrl = $env:GUBIM_SRC_URL
$DestPath = $env:GUBIM_DEST_PATH
if ([string]::IsNullOrEmpty($SourceUrl) -or [string]::IsNullOrEmpty($DestPath)) { throw 'missing input' }
$cleanUrl = ($SourceUrl -split '[?#]')[0]
# Excel needs the query (onedrive.live.com/edit.aspx?resid=...), but never the fragment.
$openUrl = ($SourceUrl -split '#')[0]
$unescapedUrl = [System.Uri]::UnescapeDataString($cleanUrl)

$regRoot = 'HKCU:\Software\SyncEngines\Providers\OneDrive'
if (Test-Path $regRoot) {
    $bestNs = ''
    $bestMount = ''
    foreach ($sub in Get-ChildItem $regRoot -ErrorAction SilentlyContinue) {
        $props = Get-ItemProperty $sub.PSPath -ErrorAction SilentlyContinue
        if ($props.UrlNamespace -and $props.MountPoint) {
            $ns = ([System.Uri]::UnescapeDataString($props.UrlNamespace).TrimEnd('/')) + '/'
            if ($unescapedUrl.StartsWith($ns, [System.StringComparison]::OrdinalIgnoreCase) -and $ns.Length -gt $bestNs.Length) {
                $bestNs = $ns
                $bestMount = $props.MountPoint
            }
        }
    }
    if ($bestNs -ne '' -and $bestMount -ne '') {
        $rel = $unescapedUrl.Substring($bestNs.Length).TrimStart('/')
        $mountFull = [System.IO.Path]::GetFullPath($bestMount).TrimEnd('\') + '\'
        $candFull = [System.IO.Path]::GetFullPath((Join-Path $mountFull ($rel -replace '/', '\')))
        if ($candFull.StartsWith($mountFull, [System.StringComparison]::OrdinalIgnoreCase) -and (Test-Path -LiteralPath $candFull -PathType Leaf)) {
            [Console]::Out.WriteLine('ONEDRIVE|' + $mountFull + '|' + $candFull)
            exit 0
        }
    }
}

if (Test-Path -LiteralPath $DestPath) { Remove-Item -LiteralPath $DestPath -Force }
$excel = $null
$wb = $null
try {
    $excel = New-Object -ComObject Excel.Application
    # Tell the shell which Excel this is, so a timeout can end it (Excel is not our child process).
    try {
        Add-Type -Namespace GuBim -Name Win32 -MemberDefinition '[DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(System.IntPtr hWnd, out uint pid);'
        $excelPid = [uint32]0
        [void][GuBim.Win32]::GetWindowThreadProcessId([System.IntPtr][int64]$excel.Hwnd, [ref]$excelPid)
        if ($excelPid -ne 0) { [Console]::Out.WriteLine('EXCELPID|' + $excelPid); [Console]::Out.Flush() }
    } catch {}
    $excel.Visible = $false
    $excel.DisplayAlerts = $false
    $excel.AskToUpdateLinks = $false
    $excel.EnableEvents = $false
    # msoAutomationSecurityForceDisable: no macro in the workbook may run.
    $excel.AutomationSecurity = 3
    # UpdateLinks = 0, ReadOnly = true
    $wb = $excel.Workbooks.Open($openUrl, 0, $true)
    $wb.SaveCopyAs($DestPath)
    [Console]::Out.WriteLine('CLOUD|' + $DestPath)
}
finally {
    if ($wb -ne $null) {
        try { $wb.Close($false) } catch {}
        [void][System.Runtime.InteropServices.Marshal]::ReleaseComObject($wb)
    }
    if ($excel -ne $null) {
        try { $excel.Quit() } catch {}
        [void][System.Runtime.InteropServices.Marshal]::ReleaseComObject($excel)
    }
    [GC]::Collect()
    [GC]::WaitForPendingFinalizers()
}
"#;

/// Standard base64 (RFC 4648, with padding).
pub fn base64_encode(bytes: &[u8]) -> String {
    const ALPHABET: &[u8; 64] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
    let mut out = String::with_capacity(bytes.len().div_ceil(3) * 4);
    for chunk in bytes.chunks(3) {
        let b = [chunk[0], *chunk.get(1).unwrap_or(&0), *chunk.get(2).unwrap_or(&0)];
        let n = (u32::from(b[0]) << 16) | (u32::from(b[1]) << 8) | u32::from(b[2]);
        for (i, shift) in [18, 12, 6, 0].into_iter().enumerate() {
            if i <= chunk.len() {
                out.push(ALPHABET[(n >> shift & 63) as usize] as char);
            } else {
                out.push('=');
            }
        }
    }
    out
}

/// `powershell.exe` arguments that run `script` as given. `-EncodedCommand` (UTF-16LE, base64)
/// avoids every command-line quoting rule; data goes in environment variables, never in `script`.
pub fn powershell_args(script: &str) -> Vec<String> {
    let utf16: Vec<u8> = script.encode_utf16().flat_map(u16::to_le_bytes).collect();
    vec![
        "-NoProfile".into(),
        "-NonInteractive".into(),
        "-EncodedCommand".into(),
        base64_encode(&utf16),
    ]
}

#[cfg(test)]
mod tests {
    use super::*;

    fn temp_dir(tag: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!("gubim-e9-{tag}-{}", std::process::id()));
        let _ = fs::create_dir_all(&dir);
        dir
    }

    #[test]
    fn collect_ifc_args_skips_flags_flag_values_and_non_ifc() {
        let dir = temp_dir("args");
        let ifc = dir.join("Sample.IFC");
        let other = dir.join("b.ifc");
        let txt = dir.join("readme.txt");
        fs::write(&ifc, b"ISO-10303-21;").unwrap();
        fs::write(&other, b"ISO-10303-21;").unwrap();
        fs::write(&txt, b"x").unwrap();
        let missing = dir.join("missing.ifc");
        let args = vec![
            "app.exe".to_string(),
            "--dev-url".to_string(),
            other.to_string_lossy().into_owned(), // value of --dev-url, not a file to open
            "--app-dir=C:\\x".to_string(),
            txt.to_string_lossy().into_owned(),
            missing.to_string_lossy().into_owned(),
            format!("\"{}\"", ifc.to_string_lossy()),
        ];
        assert_eq!(collect_ifc_args(&args), vec![ifc.clone()]);
        assert_eq!(flag_value(&args, "dev-url").as_deref(), Some(other.to_str().unwrap()));
        assert_eq!(flag_value(&args, "app-dir").as_deref(), Some("C:\\x"));
        assert_eq!(flag_value(&args, "nope"), None);
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn registry_gives_tokens_only_for_existing_files() {
        let dir = temp_dir("reg");
        let ifc = dir.join("modelo planta 1.ifc");
        fs::write(&ifc, b"ISO-10303-21;").unwrap();
        let mut reg = FileRegistry::default();
        let a = reg.register(&ifc).expect("file");
        let b = reg.register(&ifc).expect("file");
        assert_eq!(a.name, "modelo planta 1.ifc");
        assert_eq!(a.size, 13);
        assert_ne!(a.token, b.token);
        assert_eq!(reg.resolve(&a.token), Some(fs::canonicalize(&ifc).unwrap().as_path()));
        assert!(reg.resolve("f-999").is_none());
        assert!(reg.register(&dir).is_none(), "a folder is not a file");
        assert!(reg.register(&dir.join("nope.ifc")).is_none());
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn only_a_file_the_user_gave_counts_as_granted() {
        let dir = temp_dir("granted");
        let given = dir.join("dado.ifc");
        let other = dir.join("otro.ifc");
        fs::write(&given, b"ISO").unwrap();
        fs::write(&other, b"ISO").unwrap();
        let mut reg = FileRegistry::default();
        assert!(!reg.is_granted(&given));
        reg.register(&given).expect("file");
        assert!(reg.is_granted(&given));
        // The same file by another spelling of its path is still that file.
        assert!(reg.is_granted(&dir.join(".").join("dado.ifc")));
        assert!(!reg.is_granted(&other), "a file the user never gave is not granted");
        assert!(!reg.is_granted(&dir.join("nope.ifc")));
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn pending_files_queue_until_drained_then_become_events_until_reload() {
        let tok = |n: &str| FileToken { token: n.into(), name: n.into(), size: 1 };
        let mut p = PendingFiles::default();
        assert_eq!(p.offer(tok("a")), None);
        assert_eq!(p.offer(tok("b")), None);
        assert_eq!(p.take_all(), vec![tok("a"), tok("b")]);
        assert_eq!(p.offer(tok("c")), Some(tok("c")));
        p.page_reloading();
        assert_eq!(p.offer(tok("d")), None);
        assert_eq!(p.take_all(), vec![tok("d")]);
    }

    #[test]
    fn copydata_payload_round_trips_unicode_paths() {
        let paths = vec![
            PathBuf::from(r"C:\Proyectos\Puente Ñandú\modelo.ifc"),
            PathBuf::from(r"D:\b.ifc"),
        ];
        let data = encode_open_request(&paths);
        assert_eq!(*data.last().unwrap(), 0);
        assert_eq!(decode_open_request(&data), paths);
        assert!(decode_open_request(&[]).is_empty());
    }

    #[test]
    fn requests_and_replies_are_json() {
        let r = parse_request(r#"{"id":7,"cmd":"registerIfcPath","args":{"path":"C:\\a.ifc"}}"#).unwrap();
        assert_eq!(r.id, 7);
        assert_eq!(r.cmd, "registerIfcPath");
        assert_eq!(r.args["path"], "C:\\a.ifc");
        assert_eq!(parse_request(r#"{"id":1,"cmd":"takePendingFiles"}"#).unwrap().args, Value::Null);
        assert!(parse_request("not json").is_none());
        let ok: Value = serde_json::from_str(&reply_ok(7, serde_json::json!([1]))).unwrap();
        assert_eq!(ok["ok"], true);
        assert_eq!(ok["result"][0], 1);
        let err: Value = serde_json::from_str(&reply_err(8, "fallo")).unwrap();
        assert_eq!(err["ok"], false);
        assert_eq!(err["error"], "fallo");
        let ev: Value = serde_json::from_str(&open_file_event(&FileToken {
            token: "f-1".into(),
            name: "a.ifc".into(),
            size: 5,
        }))
        .unwrap();
        assert_eq!(ev["event"], "open-file");
        assert_eq!(ev["file"]["token"], "f-1");
    }

    #[test]
    fn save_query_is_decoded_and_cleaned() {
        let q = parse_save_query("?name=..%2F..%2Fplano%20%C3%B1%3F.dxf&filter=Plano%20DXF&ext=dxf,.svg,b%2Fad,");
        assert_eq!(q.default_name, "plano ñ.dxf");
        assert_eq!(q.filter_name, "Plano DXF");
        assert_eq!(q.extensions, vec!["dxf", "svg"]);
        assert_eq!(parse_save_query(""), SaveRequest {
            default_name: String::new(),
            filter_name: String::new(),
            extensions: vec![]
        });
        assert_eq!(percent_decode("a%2"), "a%2");
        assert_eq!(percent_decode("a%zz"), "a%zz");
    }

    #[test]
    fn ranges_are_checked_against_the_file_and_the_cap() {
        let url = |q: &str| format!("https://gubim-file.localhost/f-1?{q}");
        assert_eq!(parse_range(&url("start=0&end=10"), 10), Ok((0, 10)));
        assert_eq!(parse_range(&url("end=7&start=3"), 10), Ok((3, 7)));
        assert_eq!(parse_range(&url("start=5&end=5"), 10), Ok((5, 5)));
        assert_eq!(parse_range("https://gubim-file.localhost/f-1", 10), Err(400));
        assert_eq!(parse_range(&url("start=0"), 10), Err(400));
        assert_eq!(parse_range(&url("start=-1&end=3"), 10), Err(400));
        assert_eq!(parse_range(&url("start=6&end=5"), 10), Err(416));
        assert_eq!(parse_range(&url("start=0&end=11"), 10), Err(416));
        let big = MAX_RANGE * 4;
        assert_eq!(parse_range(&url(&format!("start=0&end={MAX_RANGE}")), big), Ok((0, MAX_RANGE)));
        assert_eq!(parse_range(&url(&format!("start=0&end={}", MAX_RANGE + 1)), big), Err(413));
    }

    #[test]
    fn urls_are_classified() {
        assert_eq!(file_token_from_url("https://gubim-file.localhost/f-3"), Some("f-3".into()));
        assert_eq!(file_token_from_url("https://gubim-file.localhost/f-3?x=1"), Some("f-3".into()));
        assert_eq!(file_token_from_url("https://gubim-file.localhost/a/b"), None);
        assert_eq!(file_token_from_url("https://gubim-file.localhost/"), None);
        assert_eq!(file_token_from_url("https://evil.localhost/f-3"), None);
        assert_eq!(save_query_from_url("https://gubim-file.localhost/__save?name=a"), Some("name=a"));
        assert_eq!(save_query_from_url("https://gubim-file.localhost/f-1"), None);
        assert!(is_kernel_upload_url("https://gubim-file.localhost/__kernel_upload"));
        assert!(is_kernel_upload_url("https://gubim-file.localhost/__kernel_upload?x=1"));
        assert!(!is_kernel_upload_url("https://gubim-file.localhost/__kernel_upload_other"));
        assert_eq!(kernel_bin_id_from_url("https://gubim-file.localhost/__kernel_bin/42"), Some(42));
        assert_eq!(kernel_bin_id_from_url("https://gubim-file.localhost/__kernel_bin/abc"), None);

        assert!(is_app_url("https://app.gubim.localhost/index.html", None));
        assert!(is_app_url("https://app.gubim.localhost", None));
        assert!(!is_app_url("https://app.gubim.localhost.evil.com/", None));
        assert!(!is_app_url("http://localhost:5173/", None));
        assert!(is_app_url("http://localhost:5173/", Some("http://localhost:5173")));
        assert!(!is_app_url("http://localhost:51730/", Some("http://localhost:5173/")));
        assert_eq!(
            internal_popup_name(
                "https://app.gubim.localhost/index.html?view=gantt&channel=abc",
                None
            ),
            Some("Gantt 4D")
        );
        assert_eq!(
            internal_popup_name(
                "http://localhost:5173/?channel=abc&view=gantt",
                Some("http://localhost:5173")
            ),
            Some("Gantt 4D")
        );
        assert_eq!(
            internal_popup_name("https://app.gubim.localhost/index.html?view=budget&channel=abc", None),
            Some("BC3 5D")
        );
        assert!(internal_popup_name("https://app.gubim.localhost/index.html", None).is_none());
        assert!(internal_popup_name("https://app.gubim.localhost/index.html#view=gantt", None).is_none());
        assert!(internal_popup_name("https://evil.example.com/?view=gantt", None).is_none());
        assert!(is_external_web_url("https://www.ign.es/"));
        assert_eq!(without_verbatim_prefix(Path::new(r"\\?\D:\app")), PathBuf::from(r"D:\app"));
        assert_eq!(
            without_verbatim_prefix(Path::new(r"\\?\UNC\srv\share\app")),
            PathBuf::from(r"\\srv\share\app")
        );
        assert_eq!(without_verbatim_prefix(Path::new(r"D:\app")), PathBuf::from(r"D:\app"));
        assert!(!is_external_web_url("file:///C:/x"));
    }

    #[test]
    fn grants_resolve_only_picked_files_by_id_or_exact_path() {
        let dir = temp_dir("grants");
        let book = dir.join("Medición Puente.xlsx");
        let other = dir.join("secret.xlsx");
        fs::write(&book, b"PK").unwrap();
        fs::write(&other, b"PK").unwrap();
        let mut grants = FileGrants::default();
        let id = grants.grant(&book).expect("granted");
        assert_eq!(grants.grant(&book).as_deref(), Some(id.as_str()), "same file, same id");

        let (rid, rpath) = grants.resolve(&id).expect("by id");
        assert_eq!(rid, id);
        assert_eq!(fs::canonicalize(&rpath).unwrap(), fs::canonicalize(&book).unwrap());
        let by_path = rpath.to_string_lossy().to_uppercase();
        assert_eq!(grants.resolve(&format!("\"{by_path}\"")).map(|g| g.0), Some(id.clone()));

        assert!(grants.resolve(&other.to_string_lossy()).is_none(), "never picked");
        assert!(grants.resolve(r"\\attacker\share\x.xlsx").is_none());
        assert!(grants.resolve("g-999").is_none());
        assert!(grants.grant(&dir.join("missing.xlsx")).is_none());

        let file = dir.join("grants").join("file-grants.json");
        grants.save(&file).unwrap();
        let loaded = FileGrants::load(&file);
        assert_eq!(loaded.resolve(&id).map(|g| g.0), Some(id.clone()));
        assert!(FileGrants::load(&dir.join("nope.json")).resolve(&id).is_none());
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn grants_forget_the_oldest_past_the_cap() {
        let dir = temp_dir("grants-cap");
        let mut grants = FileGrants::default();
        let mut ids = Vec::new();
        for i in 0..MAX_FILE_GRANTS + 2 {
            let f = dir.join(format!("b{i}.xlsx"));
            fs::write(&f, b"PK").unwrap();
            ids.push(grants.grant(&f).unwrap());
        }
        assert!(grants.resolve(&ids[0]).is_none());
        assert!(grants.resolve(&ids[1]).is_none());
        assert!(grants.resolve(&ids[2]).is_some());
        assert!(grants.resolve(ids.last().unwrap()).is_some());
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn only_https_microsoft_365_urls_are_fetched() {
        for ok in [
            "https://contoso.sharepoint.com/sites/obra/Shared%20Documents/Medici%C3%B3n.xlsx",
            "https://contoso-my.sharepoint.com/personal/a_b/Documents/x.xlsx?web=1",
            "https://onedrive.live.com/edit.aspx?resid=1",
            "https://d.docs.live.net/abc/x.xlsx",
            "https://d.docs.live.net/abc/x.xlsx#Sheet1",
            "https://contoso.sharepoint.com/x/Nick\u{2019}s.xlsx",
        ] {
            assert!(is_allowed_cloud_url(ok), "{ok}");
        }
        for bad in [
            "http://contoso.sharepoint.com/x.xlsx",
            "https://sharepoint.com/x.xlsx",
            "https://evil.com/.sharepoint.com/x.xlsx",
            "https://contoso.sharepoint.com.evil.com/x.xlsx",
            "https://user@contoso.sharepoint.com/x.xlsx",
            "https://contoso.sharepoint.com:8443/x.xlsx",
            "https://contoso.sharepoint.com/a b.xlsx",
            "https://contoso.sharepoint.com/x\n.xlsx",
            "https://evil.com\\@contoso.sharepoint.com/x.xlsx",
            "https://d.docs.live.net/abc/../secret.xlsx",
            "https://d.docs.live.net/abc/%2e%2e/%2e%2e/.ssh/id_rsa",
            "https://d.docs.live.net/abc/%252e%252e/secret.xlsx",
            "https://contoso.sharepoint.com/sites/obra/./x.xlsx",
            "https://contoso.sharepoint.com/sites/obra%5c..%5cx.xlsx",
            "file:///C:/x.xlsx",
            "C:\\x.xlsx",
            "",
        ] {
            assert!(!is_allowed_cloud_url(bad), "{bad}");
        }
        assert!(looks_like_url("https://x"));
        assert!(!looks_like_url(r"C:\x.xlsx"));

        assert_eq!(parse_excel_pid("EXCELPID|4242\r\n"), Some(4242));
        assert_eq!(parse_excel_pid("EXCELPID|0"), None);
        assert_eq!(parse_excel_pid("CLOUD|C:\\x.xlsx"), None);
        assert_eq!(parse_excel_pid("EXCELPID|abc"), None);
        assert!(CLOUD_FETCH_SCRIPT.contains("'EXCELPID|' + $excelPid"));

        let dir = temp_dir("within");
        let mount = dir.join("OneDrive");
        let outside = dir.join("outside.txt");
        fs::create_dir_all(&mount).unwrap();
        let inside = mount.join("book.XLSX");
        fs::write(&inside, b"PK").unwrap();
        fs::write(&outside, b"secret").unwrap();
        assert!(is_within_dir(&inside, &mount));
        assert!(!is_within_dir(&mount.join("..").join("outside.txt"), &mount));
        assert!(has_allowed_extension(&inside, &["xlsx".into()]));
        assert!(!has_allowed_extension(&outside, &["xlsx".into()]));
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn base64_matches_rfc4648_vectors() {
        for (input, expected) in [
            ("", ""),
            ("f", "Zg=="),
            ("fo", "Zm8="),
            ("foo", "Zm9v"),
            ("foob", "Zm9vYg=="),
            ("fooba", "Zm9vYmE="),
            ("foobar", "Zm9vYmFy"),
        ] {
            assert_eq!(base64_encode(input.as_bytes()), expected);
        }
    }

    #[test]
    fn cloud_fetch_script_takes_its_data_from_the_environment_only() {
        let args = powershell_args(CLOUD_FETCH_SCRIPT);
        assert_eq!(args[..3], ["-NoProfile", "-NonInteractive", "-EncodedCommand"]);
        assert_eq!(args.len(), 4);
        assert!(!args.iter().any(|a| a.contains("Bypass")));
        assert!(CLOUD_FETCH_SCRIPT.contains(&format!("$env:{CLOUD_SRC_ENV}")));
        assert!(CLOUD_FETCH_SCRIPT.contains(&format!("$env:{CLOUD_DEST_ENV}")));
        assert!(CLOUD_FETCH_SCRIPT.contains("$excel.AutomationSecurity = 3"));
        assert!(CLOUD_FETCH_SCRIPT.contains("$excel.EnableEvents = $false"));
        let open = CLOUD_FETCH_SCRIPT.find("Workbooks.Open").unwrap();
        assert!(CLOUD_FETCH_SCRIPT.find("AutomationSecurity").unwrap() < open);
        assert!(!CLOUD_FETCH_SCRIPT.contains("param("));
    }

    /// The URL reaches PowerShell as data: quotes of every kind, `$()` and backticks come back
    /// unchanged instead of ending a string and running (the 65c08fd injection).
    #[cfg(windows)]
    #[test]
    fn hostile_urls_reach_powershell_unchanged() {
        use std::process::Command;
        let echo = format!(
            "[Console]::OutputEncoding = [System.Text.Encoding]::UTF8\n\
             [Console]::Out.Write($env:{CLOUD_SRC_ENV})"
        );
        for url in [
            "https://x.sharepoint.com/a\u{2019}; Write-Output INJECTED; Write-Output \u{2018}",
            "https://x.sharepoint.com/a'; Write-Output INJECTED; '",
            "https://x.sharepoint.com/$(Write-Output INJECTED)`n\"",
            "https://x.sharepoint.com/Medici%C3%B3n \u{201A}\u{201B}.xlsx",
        ] {
            let out = Command::new("powershell")
                .args(powershell_args(&echo))
                .env(CLOUD_SRC_ENV, url)
                .output()
                .expect("powershell runs");
            assert!(out.status.success(), "{}", String::from_utf8_lossy(&out.stderr));
            assert_eq!(String::from_utf8_lossy(&out.stdout), url);
        }
    }
}
