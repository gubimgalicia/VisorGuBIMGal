//! Dual-channel signed desktop updater (E6):
//! - `stable`: `https://github.com/gubimgalicia/VisorGuBIMGal`
//! - `beta`: `https://github.com/NickNunes26/VisorGuBIMGal`
//!
//! Until the user picks one, a beta version follows `beta` and any other version `stable`.
//!
//! Security model:
//! 1. Manifests (`latest.json`) are fetched over HTTPS via Windows WinHTTP (never plain HTTP,
//!    never HTTPS->HTTP redirects).
//! 2. Each channel pins its own 32-byte Ed25519 public key (Base64). The manifest's Ed25519
//!    signature over a domain-separated canonical payload (channel, version, tag, url, sha256,
//!    size) MUST verify before a single installer byte is downloaded.
//! 3. The installer URL MUST start with the channel's exact GitHub Releases download prefix.
//! 4. During download, bytes are streamed directly to `%TEMP%` through SHA-256 and checked for
//!    exact byte length and SHA-256 equality before launching the silent NSIS installer.

use std::cmp::Ordering;
use std::fs;
use std::path::{Path, PathBuf};

use serde::{Deserialize, Serialize};

#[cfg(windows)]
use crate::disk_cache::Sha256;
use crate::ed25519;

/// Pinned Base64-encoded 32-byte Ed25519 public key for the `stable` channel
/// (`gubimgalicia/VisorGuBIMGal`). Generate with `node scripts/updater-sign.mjs keygen`
/// or override at build time via `GUBIM_UPDATER_STABLE_PUBKEY`.
const STABLE_PUBLIC_KEY: &str = "";

/// Pinned Base64-encoded 32-byte Ed25519 public key for the `beta` channel
/// (`NickNunes26/VisorGuBIMGal`). Generate with `node scripts/updater-sign.mjs keygen`
/// or override at build time via `GUBIM_UPDATER_BETA_PUBKEY`.
const BETA_PUBLIC_KEY: &str = "NCZqZJ0sWiJnPVhpIvxaA+eYytVvYRKHDPbDRxqE3WQ=";

const MAX_MANIFEST_BYTES: usize = 64 * 1024;
const MAX_INSTALLER_BYTES: u64 = 256 * 1024 * 1024;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum UpdateChannel {
    Stable,
    Beta,
}

impl UpdateChannel {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Stable => "stable",
            Self::Beta => "beta",
        }
    }

    pub fn parse(raw: &str) -> Option<Self> {
        match raw.trim().to_ascii_lowercase().as_str() {
            "stable" => Some(Self::Stable),
            "beta" => Some(Self::Beta),
            _ => None,
        }
    }

    pub fn repo(self) -> &'static str {
        match self {
            Self::Stable => "gubimgalicia/VisorGuBIMGal",
            Self::Beta => "NickNunes26/VisorGuBIMGal",
        }
    }

    pub fn manifest_url(self) -> String {
        format!("https://github.com/{}/releases/latest/download/latest.json", self.repo())
    }

    pub fn download_prefix(self) -> String {
        format!("https://github.com/{}/releases/download/", self.repo())
    }

    pub fn public_key_b64(self) -> &'static str {
        let from_env = match self {
            Self::Stable => option_env!("GUBIM_UPDATER_STABLE_PUBKEY"),
            Self::Beta => option_env!("GUBIM_UPDATER_BETA_PUBKEY"),
        };
        match from_env {
            Some(v) if !v.trim().is_empty() => v.trim(),
            _ => match self {
                Self::Stable => STABLE_PUBLIC_KEY,
                Self::Beta => BETA_PUBLIC_KEY,
            },
        }
    }
}

/// Returns the running app version (from `GUBIM_APP_VERSION` at release build time, else `Cargo.toml`).
pub fn current_version() -> &'static str {
    match option_env!("GUBIM_APP_VERSION") {
        Some(v) if !v.trim().is_empty() => v.trim(),
        _ => env!("CARGO_PKG_VERSION"),
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct UpdateManifest {
    pub schema: u32,
    pub channel: String,
    pub version: String,
    pub tag: String,
    #[serde(default)]
    pub pub_date: String,
    #[serde(default)]
    pub notes: String,
    pub url: String,
    pub sha256: String,
    pub size: u64,
    pub signature: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct UpdateInfo {
    pub channel: UpdateChannel,
    pub current_version: String,
    pub available_version: String,
    pub tag: String,
    pub pub_date: String,
    pub notes: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DownloadProgress {
    pub downloaded: u64,
    pub total: u64,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct UpdateStatus {
    pub supported: bool,
    pub channel: UpdateChannel,
    pub current_version: String,
    pub state: &'static str,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub update: Option<UpdateInfo>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub progress: Option<DownloadProgress>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub error: Option<String>,
}

impl UpdateStatus {
    pub fn idle(channel: UpdateChannel) -> Self {
        Self {
            supported: true,
            channel,
            current_version: current_version().to_string(),
            state: "idle",
            update: None,
            progress: None,
            error: None,
        }
    }

    pub fn checking(channel: UpdateChannel) -> Self {
        Self { state: "checking", ..Self::idle(channel) }
    }

    pub fn up_to_date(channel: UpdateChannel) -> Self {
        Self { state: "up-to-date", ..Self::idle(channel) }
    }

    pub fn available(channel: UpdateChannel, manifest: &UpdateManifest) -> Self {
        Self {
            state: "available",
            update: Some(UpdateInfo {
                channel,
                current_version: current_version().to_string(),
                available_version: manifest.version.clone(),
                tag: manifest.tag.clone(),
                pub_date: manifest.pub_date.clone(),
                notes: manifest.notes.clone(),
            }),
            ..Self::idle(channel)
        }
    }

    pub fn downloading(channel: UpdateChannel, manifest: &UpdateManifest, downloaded: u64, total: u64) -> Self {
        let mut s = Self::available(channel, manifest);
        s.state = "downloading";
        s.progress = Some(DownloadProgress { downloaded, total });
        s
    }

    pub fn installing(channel: UpdateChannel, manifest: &UpdateManifest) -> Self {
        let mut s = Self::available(channel, manifest);
        s.state = "installing";
        s
    }

    pub fn error(channel: UpdateChannel, message: impl Into<String>) -> Self {
        Self {
            state: "error",
            error: Some(message.into()),
            ..Self::idle(channel)
        }
    }
}

/// Canonical domain-separated message signed by the release Ed25519 private key.
pub fn canonical_payload(manifest: &UpdateManifest) -> String {
    format!(
        "VisorGuBIMGal-update-v1\nchannel={}\nversion={}\ntag={}\nurl={}\nsha256={}\nsize={}\n",
        manifest.channel,
        manifest.version,
        manifest.tag,
        manifest.url,
        manifest.sha256.to_ascii_lowercase(),
        manifest.size,
    )
}

/// Validates every field of `manifest` and verifies its Ed25519 signature against `pubkey_b64`.
pub fn verify_manifest(
    manifest: &UpdateManifest,
    expected_channel: UpdateChannel,
    pubkey_b64: &str,
) -> Result<(), String> {
    if manifest.schema != 1 {
        return Err(format!("Esquema de manifiesto no compatible ({}).", manifest.schema));
    }
    if manifest.channel != expected_channel.as_str() {
        return Err(format!(
            "El manifiesto pertenece al canal '{}' y no a '{}'.",
            manifest.channel,
            expected_channel.as_str()
        ));
    }
    if parse_semver(&manifest.version).is_none() {
        return Err(format!("Versión inválida en el manifiesto: '{}'.", manifest.version));
    }
    let prefix = expected_channel.download_prefix();
    if !manifest.url.starts_with(&prefix)
        || manifest.url.chars().any(|c| c.is_whitespace() || c.is_control())
    {
        return Err("La URL de descarga no pertenece al repositorio oficial del canal.".into());
    }
    if !is_sha256_hex(&manifest.sha256) {
        return Err("El manifiesto contiene un hash SHA-256 inválido.".into());
    }
    if manifest.size == 0 || manifest.size > MAX_INSTALLER_BYTES {
        return Err("Tamaño de instalador fuera de rango.".into());
    }
    if pubkey_b64.trim().is_empty() {
        return Err("signing-key-missing".into());
    }
    let pk_vec = ed25519::base64_decode(pubkey_b64)
        .ok_or_else(|| "Clave pública Ed25519 mal formada.".to_string())?;
    let pk: [u8; 32] = pk_vec
        .try_into()
        .map_err(|_| "Clave pública Ed25519 de longitud inválida.".to_string())?;

    let sig_vec = ed25519::base64_decode(&manifest.signature)
        .ok_or_else(|| "Firma Ed25519 mal formada.".to_string())?;
    let sig: [u8; 64] = sig_vec
        .try_into()
        .map_err(|_| "Firma Ed25519 de longitud inválida.".to_string())?;

    let payload = canonical_payload(manifest);
    if !ed25519::verify(&pk, payload.as_bytes(), &sig) {
        return Err("La firma Ed25519 de la actualización no es válida.".into());
    }
    Ok(())
}

fn is_sha256_hex(s: &str) -> bool {
    s.len() == 64 && s.bytes().all(|b| b.is_ascii_hexdigit())
}

pub fn hex_lower(bytes: &[u8]) -> String {
    const HEX: &[u8; 16] = b"0123456789abcdef";
    let mut out = String::with_capacity(bytes.len() * 2);
    for &b in bytes {
        out.push(HEX[(b >> 4) as usize] as char);
        out.push(HEX[(b & 0x0f) as usize] as char);
    }
    out
}

// ------------------------------------------------------------------------------------------
// SemVer 2.0.0 comparison (0.1.2 > 0.1.2-beta.2 > 0.1.2-beta.1 > 0.1.1)

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct SemVer {
    pub major: u64,
    pub minor: u64,
    pub patch: u64,
    pub prerelease: Vec<String>,
}

pub fn parse_semver(raw: &str) -> Option<SemVer> {
    let trimmed = raw.trim().strip_prefix('v').unwrap_or(raw.trim());
    let without_build = trimmed.split('+').next()?;
    let (core, pre) = match without_build.split_once('-') {
        Some((c, p)) => (c, Some(p)),
        None => (without_build, None),
    };
    let mut nums = core.split('.');
    let major = nums.next()?.parse::<u64>().ok()?;
    let minor = nums.next()?.parse::<u64>().ok()?;
    let patch = nums.next()?.parse::<u64>().ok()?;
    if nums.next().is_some() {
        return None;
    }
    let prerelease = match pre {
        Some(p) => {
            let parts: Vec<String> = p.split('.').map(str::to_string).collect();
            if parts.is_empty()
                || parts
                    .iter()
                    .any(|s| s.is_empty() || !s.chars().all(|c| c.is_ascii_alphanumeric() || c == '-'))
            {
                return None;
            }
            parts
        }
        None => Vec::new(),
    };
    Some(SemVer { major, minor, patch, prerelease })
}

impl Ord for SemVer {
    fn cmp(&self, other: &Self) -> Ordering {
        (self.major, self.minor, self.patch)
            .cmp(&(other.major, other.minor, other.patch))
            .then_with(|| match (self.prerelease.is_empty(), other.prerelease.is_empty()) {
                (true, true) => Ordering::Equal,
                (true, false) => Ordering::Greater,
                (false, true) => Ordering::Less,
                (false, false) => {
                    for (a, b) in self.prerelease.iter().zip(&other.prerelease) {
                        let ord = match (a.parse::<u64>(), b.parse::<u64>()) {
                            (Ok(na), Ok(nb)) => na.cmp(&nb),
                            (Ok(_), Err(_)) => Ordering::Less,
                            (Err(_), Ok(_)) => Ordering::Greater,
                            (Err(_), Err(_)) => a.cmp(b),
                        };
                        if ord != Ordering::Equal {
                            return ord;
                        }
                    }
                    self.prerelease.len().cmp(&other.prerelease.len())
                }
            })
    }
}

impl PartialOrd for SemVer {
    fn partial_cmp(&self, other: &Self) -> Option<Ordering> {
        Some(self.cmp(other))
    }
}

pub fn is_newer(remote: &str, current: &str) -> bool {
    match (parse_semver(remote), parse_semver(current)) {
        (Some(r), Some(c)) => r > c,
        _ => false,
    }
}

// ------------------------------------------------------------------------------------------
// Channel preference persistence (%LOCALAPPDATA%\VisorGuBIMGal\updater.json)

#[derive(Debug, Serialize, Deserialize)]
struct UpdaterPrefs {
    channel: UpdateChannel,
}

fn prefs_path() -> PathBuf {
    if let Some(dir) = std::env::var_os("GUBIM_DESKTOP_DATA_DIR") {
        if !dir.is_empty() {
            return PathBuf::from(dir).join("updater.json");
        }
    }
    std::env::var_os("LOCALAPPDATA")
        .map(PathBuf::from)
        .unwrap_or_else(std::env::temp_dir)
        .join("VisorGuBIMGal")
        .join("updater.json")
}

/// The channel of an app whose user never picked one: a beta comes from the beta repository, and
/// the stable one would never offer it the next beta.
pub fn default_channel(version: &str) -> UpdateChannel {
    match parse_semver(version) {
        Some(v) if v.prerelease.first().is_some_and(|p| p == "beta") => UpdateChannel::Beta,
        _ => UpdateChannel::Stable,
    }
}

pub fn load_channel_from(path: &Path, version: &str) -> UpdateChannel {
    fs::read_to_string(path)
        .ok()
        .and_then(|text| serde_json::from_str::<UpdaterPrefs>(&text).ok())
        .map(|p| p.channel)
        .unwrap_or_else(|| default_channel(version))
}

pub fn save_channel_to(path: &Path, channel: UpdateChannel) -> Result<(), String> {
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent).map_err(|e| format!("No se pudo crear {}: {e}", parent.display()))?;
    }
    let body = serde_json::to_string_pretty(&UpdaterPrefs { channel })
        .map_err(|e| format!("Error al serializar preferencias: {e}"))?;
    fs::write(path, body).map_err(|e| format!("No se pudo guardar {}: {e}", path.display()))
}

pub fn load_channel() -> UpdateChannel {
    load_channel_from(&prefs_path(), current_version())
}

pub fn save_channel(channel: UpdateChannel) -> Result<(), String> {
    save_channel_to(&prefs_path(), channel)
}

// ------------------------------------------------------------------------------------------
// HTTPS URL parser & Windows WinHTTP transport

fn parse_https_url(url: &str) -> Result<(String, u16, String), String> {
    let rest = url
        .strip_prefix("https://")
        .ok_or_else(|| "Solo se permiten descargas HTTPS.".to_string())?;
    let (authority, path) = match rest.find('/') {
        Some(idx) => (&rest[..idx], &rest[idx..]),
        None => (rest, "/"),
    };
    if authority.is_empty() || authority.contains('@') {
        return Err("URL HTTPS inválida.".into());
    }
    let (host, port) = match authority.rsplit_once(':') {
        Some((h, p)) if !h.contains(']') => {
            let port = p.parse::<u16>().map_err(|_| "Puerto HTTPS inválido.".to_string())?;
            (h, port)
        }
        _ => (authority, 443),
    };
    if host.is_empty() {
        return Err("Host HTTPS vacío.".into());
    }
    Ok((host.to_string(), port, path.to_string()))
}

/// Checks `channel` for a newer signed release manifest.
/// Returns `Ok(Some(manifest))` when a verified update newer than `current_version()` exists,
/// or `Ok(None)` when already up to date.
#[cfg(windows)]
pub fn check_channel(channel: UpdateChannel) -> Result<Option<UpdateManifest>, String> {
    let pubkey = channel.public_key_b64();
    if pubkey.is_empty() {
        return Err("signing-key-missing".into());
    }
    let url = channel.manifest_url();
    let bytes = winhttp_get_bytes(&url, MAX_MANIFEST_BYTES, 30_000)?;
    let manifest: UpdateManifest = serde_json::from_slice(&bytes)
        .map_err(|e| format!("No se pudo leer el manifiesto de actualización: {e}"))?;
    verify_manifest(&manifest, channel, pubkey)?;
    if is_newer(&manifest.version, current_version()) {
        Ok(Some(manifest))
    } else {
        Ok(None)
    }
}

/// Downloads a verified manifest's installer to `%TEMP%`, verifies exact size and SHA-256,
/// and returns the path to the verified installer executable.
#[cfg(windows)]
pub fn download_and_verify_installer<F>(
    channel: UpdateChannel,
    manifest: &UpdateManifest,
    mut on_progress: F,
) -> Result<PathBuf, String>
where
    F: FnMut(u64, u64),
{
    verify_manifest(manifest, channel, channel.public_key_b64())?;

    let safe_ver: String = manifest
        .version
        .chars()
        .map(|c| if c.is_ascii_alphanumeric() || c == '.' || c == '-' { c } else { '_' })
        .collect();
    let dest = std::env::temp_dir().join(format!(
        "VisorGuBIMGal-update-{}-{}.exe",
        safe_ver,
        std::process::id()
    ));

    let result = winhttp_download_verified(&manifest.url, &dest, manifest.size, &manifest.sha256, &mut on_progress);
    if result.is_err() {
        let _ = fs::remove_file(&dest);
    }
    result?;
    Ok(dest)
}

/// Launches the verified NSIS installer silently with `/S /RELAUNCH`.
#[cfg(windows)]
pub fn launch_silent_installer(installer_path: &Path) -> Result<(), String> {
    std::process::Command::new(installer_path)
        .args(["/S", "/RELAUNCH"])
        .spawn()
        .map_err(|e| format!("No se pudo iniciar el instalador: {e}"))?;
    Ok(())
}

#[cfg(windows)]
struct WinHttpHandle(*mut std::ffi::c_void);

#[cfg(windows)]
impl Drop for WinHttpHandle {
    fn drop(&mut self) {
        if !self.0.is_null() {
            unsafe {
                let _ = windows::Win32::Networking::WinHttp::WinHttpCloseHandle(self.0);
            }
        }
    }
}

#[cfg(windows)]
fn winhttp_open_request(
    url: &str,
    receive_timeout_ms: i32,
) -> Result<(WinHttpHandle, WinHttpHandle, WinHttpHandle, u64), String> {
    use std::ffi::c_void;
    use windows::core::{HSTRING, PCWSTR};
    use windows::Win32::Networking::WinHttp::*;

    let (host, port, path) = parse_https_url(url)?;
    let agent = HSTRING::from(format!("VisorGuBIMGal/{}", current_version()));
    let session = unsafe {
        WinHttpOpen(
            PCWSTR(agent.as_ptr()),
            WINHTTP_ACCESS_TYPE_AUTOMATIC_PROXY,
            PCWSTR::null(),
            PCWSTR::null(),
            0,
        )
    };
    if session.is_null() {
        return Err("No se pudo iniciar WinHTTP.".into());
    }
    let session = WinHttpHandle(session);
    unsafe {
        let _ = WinHttpSetTimeouts(session.0, 10_000, 10_000, 15_000, receive_timeout_ms);
    }

    let host_w = HSTRING::from(&host);
    let connect = unsafe { WinHttpConnect(session.0, PCWSTR(host_w.as_ptr()), port, 0) };
    if connect.is_null() {
        return Err(format!("No se pudo conectar con {host}."));
    }
    let connect = WinHttpHandle(connect);

    let verb = HSTRING::from("GET");
    let path_w = HSTRING::from(&path);
    let request = unsafe {
        WinHttpOpenRequest(
            connect.0,
            PCWSTR(verb.as_ptr()),
            PCWSTR(path_w.as_ptr()),
            PCWSTR::null(),
            PCWSTR::null(),
            std::ptr::null(),
            WINHTTP_FLAG_SECURE,
        )
    };
    if request.is_null() {
        return Err("No se pudo crear la solicitud HTTPS.".into());
    }
    let request = WinHttpHandle(request);

    // Explicitly disallow any HTTPS -> HTTP redirect downgrade.
    let policy: u32 = WINHTTP_OPTION_REDIRECT_POLICY_DISALLOW_HTTPS_TO_HTTP;
    unsafe {
        let _ = WinHttpSetOption(
            Some(request.0),
            WINHTTP_OPTION_REDIRECT_POLICY,
            Some(&policy.to_ne_bytes()),
        );
        WinHttpSendRequest(request.0, None, None, 0, 0, 0)
            .map_err(|e| format!("Error al conectar con GitHub Releases: {e}"))?;
        WinHttpReceiveResponse(request.0, std::ptr::null_mut())
            .map_err(|e| format!("Sin respuesta de GitHub Releases: {e}"))?;
    }

    let mut status: u32 = 0;
    let mut status_len = std::mem::size_of::<u32>() as u32;
    unsafe {
        WinHttpQueryHeaders(
            request.0,
            WINHTTP_QUERY_STATUS_CODE | WINHTTP_QUERY_FLAG_NUMBER,
            PCWSTR::null(),
            Some((&mut status as *mut u32).cast::<c_void>()),
            &mut status_len,
            std::ptr::null_mut(),
        )
        .map_err(|e| format!("No se pudo leer el estado HTTP: {e}"))?;
    }
    if status == 404 {
        return Err("no-release".into());
    }
    if status != 200 {
        return Err(format!("GitHub devolvió HTTP {status}."));
    }

    let mut content_length: u64 = 0;
    let mut cl_len = std::mem::size_of::<u64>() as u32;
    unsafe {
        let _ = WinHttpQueryHeaders(
            request.0,
            WINHTTP_QUERY_CONTENT_LENGTH | WINHTTP_QUERY_FLAG_NUMBER64,
            PCWSTR::null(),
            Some((&mut content_length as *mut u64).cast::<c_void>()),
            &mut cl_len,
            std::ptr::null_mut(),
        );
    }

    Ok((session, connect, request, content_length))
}

#[cfg(windows)]
fn winhttp_get_bytes(url: &str, max_bytes: usize, timeout_ms: i32) -> Result<Vec<u8>, String> {
    use std::ffi::c_void;
    use windows::Win32::Networking::WinHttp::WinHttpReadData;

    let (_s, _c, req, _) = winhttp_open_request(url, timeout_ms)?;
    let mut out = Vec::new();
    let mut buf = [0u8; 8192];
    loop {
        let mut read: u32 = 0;
        unsafe {
            WinHttpReadData(req.0, buf.as_mut_ptr().cast::<c_void>(), buf.len() as u32, &mut read)
                .map_err(|e| format!("Error leyendo respuesta HTTPS: {e}"))?;
        }
        if read == 0 {
            break;
        }
        if out.len() + read as usize > max_bytes {
            return Err("El manifiesto de actualización supera el tamaño máximo permitido.".into());
        }
        out.extend_from_slice(&buf[..read as usize]);
    }
    Ok(out)
}

#[cfg(windows)]
fn winhttp_download_verified<F>(
    url: &str,
    dest: &Path,
    expected_size: u64,
    expected_sha256: &str,
    on_progress: &mut F,
) -> Result<(), String>
where
    F: FnMut(u64, u64),
{
    use std::ffi::c_void;
    use std::io::Write;
    use windows::Win32::Networking::WinHttp::WinHttpReadData;

    let (_s, _c, req, content_length) = winhttp_open_request(url, 120_000)?;
    let total = if content_length > 0 { content_length } else { expected_size };
    let mut file = fs::File::create(dest)
        .map_err(|e| format!("No se pudo crear el instalador temporal: {e}"))?;
    let mut hasher = Sha256::new();
    let mut downloaded: u64 = 0;
    let mut last_reported: u64 = 0;
    let mut buf = vec![0u8; 64 * 1024];

    on_progress(0, total);
    loop {
        let mut read: u32 = 0;
        unsafe {
            WinHttpReadData(req.0, buf.as_mut_ptr().cast::<c_void>(), buf.len() as u32, &mut read)
                .map_err(|e| format!("Error descargando actualización: {e}"))?;
        }
        if read == 0 {
            break;
        }
        let chunk = &buf[..read as usize];
        downloaded = downloaded.saturating_add(read as u64);
        if downloaded > expected_size {
            return Err("El instalador descargado excede el tamaño firmado.".into());
        }
        file.write_all(chunk)
            .map_err(|e| format!("Error escribiendo el instalador: {e}"))?;
        hasher.update(chunk);

        if downloaded.saturating_sub(last_reported) >= 256 * 1024 || downloaded == total {
            last_reported = downloaded;
            on_progress(downloaded, total);
        }
    }
    file.flush()
        .map_err(|e| format!("Error cerrando el instalador: {e}"))?;

    if downloaded != expected_size {
        return Err(format!(
            "Descarga incompleta ({downloaded} bytes de {expected_size})."
        ));
    }
    let got_sha = hex_lower(&hasher.finalize());
    if !got_sha.eq_ignore_ascii_case(expected_sha256) {
        return Err("La comprobación SHA-256 del instalador descargado no coincide.".into());
    }
    on_progress(downloaded, expected_size);
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn semver_ordering_handles_stable_and_beta_prereleases() {
        assert!(is_newer("0.1.1", "0.1.0"));
        assert!(is_newer("0.1.1-beta.1", "0.1.0"));
        assert!(is_newer("0.1.1-beta.2", "0.1.1-beta.1"));
        assert!(is_newer("0.1.1-beta.10", "0.1.1-beta.2"));
        assert!(is_newer("0.1.1", "0.1.1-beta.10"));
        assert!(!is_newer("0.1.1-beta.1", "0.1.1"));
        assert!(!is_newer("0.1.0", "0.1.0"));
        assert!(!is_newer("0.0.9", "0.1.0"));
        assert!(is_newer("v0.2.0", "0.1.9"));
    }

    #[test]
    fn channel_urls_point_to_expected_github_repositories() {
        assert_eq!(
            UpdateChannel::Stable.manifest_url(),
            "https://github.com/gubimgalicia/VisorGuBIMGal/releases/latest/download/latest.json"
        );
        assert_eq!(
            UpdateChannel::Beta.manifest_url(),
            "https://github.com/NickNunes26/VisorGuBIMGal/releases/latest/download/latest.json"
        );
    }

    #[test]
    fn https_url_parser_rejects_plain_http() {
        assert!(parse_https_url("http://github.com/a/b").is_err());
        assert_eq!(
            parse_https_url("https://github.com/gubimgalicia/VisorGuBIMGal/releases/latest/download/latest.json").unwrap(),
            ("github.com".to_string(), 443, "/gubimgalicia/VisorGuBIMGal/releases/latest/download/latest.json".to_string())
        );
    }

    #[test]
    fn manifest_rejects_wrong_channel_wrong_repo_and_bad_signature() {
        let base = UpdateManifest {
            schema: 1,
            channel: "beta".into(),
            version: "0.1.2-beta.1".into(),
            tag: "v0.1.2-beta.1".into(),
            pub_date: "2026-12-11T10:00:00Z".into(),
            notes: "Test".into(),
            url: "https://github.com/NickNunes26/VisorGuBIMGal/releases/download/v0.1.2-beta.1/VisorGuBIMGal_0.1.2-beta.1_x64-setup.exe".into(),
            sha256: "a".repeat(64),
            size: 1024,
            signature: "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA==".into(),
        };
        // Wrong channel
        assert!(verify_manifest(&base, UpdateChannel::Stable, "11qYAYKxCrfVS/7TyWQHOg7hcvPapiMlrwIaaPcHURo=").is_err());
        // Missing pubkey
        assert_eq!(verify_manifest(&base, UpdateChannel::Beta, "").unwrap_err(), "signing-key-missing");
        // Wrong repo URL
        let mut bad_url = base.clone();
        bad_url.url = "https://evil.example.com/setup.exe".into();
        assert!(verify_manifest(&bad_url, UpdateChannel::Beta, "11qYAYKxCrfVS/7TyWQHOg7hcvPapiMlrwIaaPcHURo=").is_err());
        // Invalid signature
        assert!(verify_manifest(&base, UpdateChannel::Beta, "11qYAYKxCrfVS/7TyWQHOg7hcvPapiMlrwIaaPcHURo=").is_err());
    }

    #[test]
    fn verifies_node_crypto_ed25519_signed_manifest_and_rejects_tampering() {
        let pubkey = "11qYAYKxCrfVS/7TyWQHOg7hcvPapiMlrwIaaPcHURo=";
        let manifest = UpdateManifest {
            schema: 1,
            channel: "stable".into(),
            version: "0.2.0".into(),
            tag: "v0.2.0".into(),
            pub_date: "2026-12-11T10:00:00Z".into(),
            notes: "Release notes".into(),
            url: "https://github.com/gubimgalicia/VisorGuBIMGal/releases/download/v0.2.0/VisorGuBIMGal_0.2.0_x64-setup.exe".into(),
            sha256: "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855".into(),
            size: 2048,
            signature: "eUqgP+kR/dJMjN3cQ2gZ2W3oQwm/rji7UlToPtizj3Vw0qtmz3tiphYHDWHJ4qJgCTQPtURnqAj7pel8W9upAg==".into(),
        };
        assert_eq!(verify_manifest(&manifest, UpdateChannel::Stable, pubkey), Ok(()));

        // Tampering any signed field must break verification.
        let mut tampered_size = manifest.clone();
        tampered_size.size = 2049;
        assert!(verify_manifest(&tampered_size, UpdateChannel::Stable, pubkey).is_err());

        let mut tampered_version = manifest.clone();
        tampered_version.version = "0.2.1".into();
        assert!(verify_manifest(&tampered_version, UpdateChannel::Stable, pubkey).is_err());

        let mut tampered_sha = manifest.clone();
        tampered_sha.sha256 = "f3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855".into();
        assert!(verify_manifest(&tampered_sha, UpdateChannel::Stable, pubkey).is_err());

        // Replaying a stable manifest on the beta channel must fail.
        assert!(verify_manifest(&manifest, UpdateChannel::Beta, pubkey).is_err());
    }

    #[test]
    fn prefs_round_trip() {
        let dir = std::env::temp_dir().join(format!("gubim-updater-test-{}", std::process::id()));
        let path = dir.join("updater.json");
        // Nothing picked yet: the version decides.
        assert_eq!(load_channel_from(&path, "0.1.3"), UpdateChannel::Stable);
        assert_eq!(load_channel_from(&path, "0.1.3-beta.6.1"), UpdateChannel::Beta);
        assert_eq!(load_channel_from(&path, "0.1.3-rc.1"), UpdateChannel::Stable);
        // The user's choice wins, whatever the version.
        save_channel_to(&path, UpdateChannel::Beta).unwrap();
        assert_eq!(load_channel_from(&path, "0.1.3"), UpdateChannel::Beta);
        save_channel_to(&path, UpdateChannel::Stable).unwrap();
        assert_eq!(load_channel_from(&path, "0.1.3-beta.6.1"), UpdateChannel::Stable);
        let _ = fs::remove_dir_all(&dir);
    }
}
