//! Sunbird native library for the clip-upload plugin (Windows x86_64).
//!
//! Two exports, called from JS via `phoenix.native.call(lib, name, json)`:
//! - `pick_clip_file` {} -> {ok, path, filename, size, brand, codecs,
//!   durationSecs, width, height, hasClipFooter, footerMetadata, appendBytes}
//!   | {ok:false, cancelled}
//! - `upload_clip` {path, uploadUrl, appendFooter} -> {ok, status, bytesSent}
//!   | {ok:false, error}
//!
//! Why this exists: Sunbird JS cannot read local files, and Phoenix (the
//! native client) has no webpack `updateClipMetadata` to call. It turns out
//! that call only appends a marker to the MP4: the ASCII text `uuid`, the
//! hardcoded 16-byte UUID a1c85299-3346-4db8-88f0-83f57a75a5ef, then the
//! metadata JSON (the gist passes "{}"). Discord's server checks for that
//! marker when an attachment is sent with `is_clip: true`; without it the
//! message POST fails with code 50174 "Not a valid clip".
//!
//! So this DLL never modifies the user's file. `upload_clip` streams the
//! file to Discord's presigned upload_url and appends the 22 footer bytes
//! (`uuid` + UUID + `{}`) in flight, unless the file already carries the
//! marker (a real Discord clip), in which case it uploads as-is.
//!
//! The DLL never sees the account token; JS owns every authenticated
//! Discord request (upload slot + message POST). ABI per
//! crates/runtime/src/native.rs (Api version 1), same as attachment-replace.

// The inspect helpers are only reached through the Windows file dialog;
// on other platforms they exist for the unit tests.
#![cfg_attr(not(windows), allow(dead_code))]

use std::ffi::c_void;
use std::io::{Read, Seek, SeekFrom};
use std::sync::atomic::{AtomicUsize, Ordering};

type Reply = unsafe extern "C" fn(slot: *mut c_void, bytes: *const u8, len: usize);

#[repr(C)]
pub struct Api {
    pub version: u32,
    pub context: usize,
    pub log: unsafe extern "C" fn(context: usize, level: u32, text: *const u8, len: usize),
    // Remaining function pointers are not used.
    pub _rest: [usize; 11],
}

static CONTEXT: AtomicUsize = AtomicUsize::new(0);
static LOG_FN: AtomicUsize = AtomicUsize::new(0);

fn log(level: u32, text: &str) {
    let f = LOG_FN.load(Ordering::SeqCst);
    if f != 0 {
        let log_fn: unsafe extern "C" fn(usize, u32, *const u8, usize) =
            unsafe { std::mem::transmute(f) };
        unsafe {
            log_fn(CONTEXT.load(Ordering::SeqCst), level, text.as_ptr(), text.len());
        }
    }
}

#[no_mangle]
pub unsafe extern "C" fn sunbird_native_init(api: *const Api) -> i32 {
    if api.is_null() {
        return 1;
    }
    let api = &*api;
    if api.version != 1 {
        return 1;
    }
    CONTEXT.store(api.context, Ordering::SeqCst);
    LOG_FN.store(api.log as usize, Ordering::SeqCst);
    log(2, "clip-upload-native: init ok");
    0
}

#[no_mangle]
pub unsafe extern "C" fn sunbird_native_unload() {}

fn dispatch(
    arg: *const u8,
    len: usize,
    reply: Reply,
    slot: *mut c_void,
    name: &str,
    handler: fn(&serde_json::Value) -> serde_json::Value,
) {
    let json = if arg.is_null() || len == 0 {
        String::new()
    } else {
        String::from_utf8_lossy(unsafe { std::slice::from_raw_parts(arg, len) }).into_owned()
    };
    let out = std::panic::catch_unwind(|| {
        let value: serde_json::Value =
            serde_json::from_str(&json).unwrap_or(serde_json::Value::Null);
        handler(&value).to_string()
    })
    .unwrap_or_else(|_| {
        serde_json::json!({"ok": false, "error": format!("internal panic in {name}")}).to_string()
    });
    log(2, &format!("clip-upload-native: {name} -> {out}"));
    unsafe { reply(slot, out.as_ptr(), out.len()) };
}

/// phoenix.native.call(lib, "pick_clip_file", "{}")
#[no_mangle]
pub unsafe extern "C" fn pick_clip_file(
    arg: *const u8,
    len: usize,
    reply: Reply,
    slot: *mut c_void,
) {
    dispatch(arg, len, reply, slot, "pick_clip_file", |_| {
        pick_clip_file_impl()
    });
}

/// phoenix.native.call(lib, "upload_clip", json)
/// {"path": "...", "uploadUrl": "https://...", "appendFooter": true}
#[no_mangle]
pub unsafe extern "C" fn upload_clip(
    arg: *const u8,
    len: usize,
    reply: Reply,
    slot: *mut c_void,
) {
    dispatch(arg, len, reply, slot, "upload_clip", upload_clip_impl);
}

fn err(message: impl Into<String>) -> serde_json::Value {
    serde_json::json!({"ok": false, "error": message.into()})
}

/// The clip marker Discord's validator looks for: ASCII "uuid" followed by
/// the hardcoded UUID a1c85299-3346-4db8-88f0-83f57a75a5ef in binary.
const CLIP_MARKER: [u8; 20] = [
    0x75, 0x75, 0x69, 0x64, // "uuid"
    0xA1, 0xC8, 0x52, 0x99, 0x33, 0x46, 0x4D, 0xB8, //
    0x88, 0xF0, 0x83, 0xF5, 0x7A, 0x75, 0xA5, 0xEF,
];

/// A real clip's footer is a proper MP4 uuid box at EOF:
/// [u32 BE box size]["uuid"][16-byte clip UUID][metadata JSON]
/// (verified 2027-01-02 on a clip-library file: uuid box size 54788,
/// JSON with id/createdAt/version 6/users/length/thumbnail/...).
/// Appending the marker without the size prefix makes an invalid box
/// (size reads as "uuid" = 0x75756964) and Discord answered HTTP 500.
fn clip_footer_box(json: &str) -> Vec<u8> {
    let total = 4 + CLIP_MARKER.len() + json.len();
    let mut out = Vec::with_capacity(total);
    out.extend_from_slice(&(total as u32).to_be_bytes());
    out.extend_from_slice(&CLIP_MARKER);
    out.extend_from_slice(json.as_bytes());
    out
}

fn clip_footer() -> Vec<u8> {
    clip_footer_box("{}")
}

fn pick_clip_file_impl() -> serde_json::Value {
    #[cfg(windows)]
    {
        match windows_pick() {
            Ok(Some(path)) => inspect_file(&path),
            Ok(None) => serde_json::json!({"ok": false, "cancelled": true}),
            Err(e) => err(e),
        }
    }
    #[cfg(not(windows))]
    {
        err("pick_clip_file 只支援 Windows")
    }
}

#[cfg(windows)]
fn windows_pick() -> Result<Option<String>, String> {
    use windows_sys::Win32::UI::Controls::Dialogs::{
        CommDlgExtendedError, GetOpenFileNameW, OFN_EXPLORER, OFN_FILEMUSTEXIST,
        OFN_NOCHANGEDIR, OFN_PATHMUSTEXIST, OPENFILENAMEW,
    };

    // Filter: "MP4 影片 (*.mp4)\0*.mp4\0所有檔案\0*.*\0\0" as UTF-16.
    let filter: Vec<u16> = "MP4 影片 (*.mp4)\0*.mp4\0所有檔案\0*.*\0\0"
        .encode_utf16()
        .collect();
    let title: Vec<u16> = "選擇要以 Clip 上傳的 MP4\0".encode_utf16().collect();
    let mut file_buf = vec![0u16; 32768];
    let mut ofn: OPENFILENAMEW = unsafe { std::mem::zeroed() };
    ofn.lStructSize = std::mem::size_of::<OPENFILENAMEW>() as u32;
    ofn.lpstrFilter = filter.as_ptr();
    ofn.nFilterIndex = 1;
    ofn.lpstrFile = file_buf.as_mut_ptr();
    ofn.nMaxFile = file_buf.len() as u32;
    ofn.lpstrTitle = title.as_ptr();
    ofn.Flags = OFN_EXPLORER | OFN_FILEMUSTEXIST | OFN_PATHMUSTEXIST | OFN_NOCHANGEDIR;

    let ok = unsafe { GetOpenFileNameW(&mut ofn) };
    if ok == 0 {
        let code = unsafe { CommDlgExtendedError() };
        if code == 0 {
            return Ok(None); // user cancelled
        }
        return Err(format!("選檔對話框錯誤（CommDlgExtendedError {code}）"));
    }
    let end = file_buf.iter().position(|&c| c == 0).unwrap_or(file_buf.len());
    Ok(Some(String::from_utf16_lossy(&file_buf[..end])))
}

/// Read-only inspection: ftyp brand, track codecs, duration, dimensions,
/// and whether the clip marker is already present (with its metadata JSON
/// summarised when it parses). Never writes to the file.
pub fn inspect_file(path: &str) -> serde_json::Value {
    let mut file = match std::fs::File::open(path) {
        Ok(f) => f,
        Err(e) => return err(format!("打不開檔案：{e}")),
    };
    let size = match file.metadata() {
        Ok(m) if m.is_file() => m.len(),
        Ok(_) => return err("選到的不是檔案"),
        Err(e) => return err(format!("讀不到檔案資訊：{e}")),
    };
    let filename = std::path::Path::new(path)
        .file_name()
        .map(|n| n.to_string_lossy().into_owned())
        .unwrap_or_default();
    if filename.is_empty() {
        return err("檔名是空的");
    }

    // ftyp: [size][type "ftyp"][major brand][minor][compatible brands...]
    let mut head = [0u8; 64];
    let head_len = read_at(&mut file, 0, &mut head);
    let is_mp4 = head_len >= 12 && &head[4..8] == b"ftyp";
    let brand = if is_mp4 {
        fourcc(&head[8..12])
    } else {
        String::new()
    };
    let mut compatible = Vec::new();
    if is_mp4 {
        let box_size = u32::from_be_bytes([head[0], head[1], head[2], head[3]]) as usize;
        let end = box_size.min(head_len);
        let mut off = 16;
        while off + 4 <= end {
            compatible.push(fourcc(&head[off..off + 4]));
            off += 4;
        }
    }

    let marker_offset = scan_marker(&mut file, size);
    let footer_metadata = marker_offset.and_then(|off| read_footer_metadata(&mut file, off, size));

    let moov = read_moov(&mut file, size);
    let (codecs, duration_secs, width, height) = match &moov {
        Some(bytes) => parse_moov(bytes),
        None => (Vec::new(), None, 0, 0),
    };

    serde_json::json!({
        "ok": true,
        "path": path,
        "filename": filename,
        "size": size,
        "isMp4": is_mp4,
        "brand": brand,
        "compatibleBrands": compatible,
        "codecs": codecs,
        "durationSecs": duration_secs,
        "width": width,
        "height": height,
        "hasClipFooter": marker_offset.is_some(),
        "footerOffset": marker_offset,
        "footerMetadata": footer_metadata,
        "appendBytes": if marker_offset.is_some() { 0 } else { clip_footer().len() },
    })
}

fn fourcc(bytes: &[u8]) -> String {
    bytes
        .iter()
        .map(|&b| {
            if (0x20..0x7f).contains(&b) {
                b as char
            } else {
                '?'
            }
        })
        .collect()
}

fn read_at(file: &mut std::fs::File, offset: u64, buf: &mut [u8]) -> usize {
    if file.seek(SeekFrom::Start(offset)).is_err() {
        return 0;
    }
    let mut filled = 0;
    while filled < buf.len() {
        match file.read(&mut buf[filled..]) {
            Ok(0) => break,
            Ok(n) => filled += n,
            Err(_) => break,
        }
    }
    filled
}

/// Streaming search for the 20-byte clip marker, with overlap so a marker
/// straddling a chunk boundary is still found. Returns the first offset.
fn scan_marker(file: &mut std::fs::File, size: u64) -> Option<u64> {
    if size < CLIP_MARKER.len() as u64 {
        return None;
    }
    if file.seek(SeekFrom::Start(0)).is_err() {
        return None;
    }
    const CHUNK: usize = 64 * 1024;
    let overlap = CLIP_MARKER.len() - 1;
    let mut buf = vec![0u8; CHUNK + overlap];
    let mut base: u64 = 0; // file offset of buf[0]
    let mut carried = 0usize; // valid overlap bytes at buf[..carried]
    loop {
        let n = match file.read(&mut buf[carried..CHUNK + overlap]) {
            Ok(0) => return None,
            Ok(n) => n,
            Err(_) => return None,
        };
        let valid = carried + n;
        if let Some(pos) = find_subslice(&buf[..valid], &CLIP_MARKER) {
            return Some(base + pos as u64);
        }
        if n < CHUNK {
            return None; // EOF
        }
        // Keep the last `overlap` bytes for the next round.
        buf.copy_within(valid - overlap..valid, 0);
        base += (valid - overlap) as u64;
        carried = overlap;
    }
}

fn find_subslice(haystack: &[u8], needle: &[u8]) -> Option<usize> {
    if needle.is_empty() || haystack.len() < needle.len() {
        return None;
    }
    haystack
        .windows(needle.len())
        .position(|w| w == needle)
}

/// The metadata JSON after the marker, summarised to the fields the JS
/// side can use. Real clips carry e.g. {"id":...,"applicationId":...,
/// "applicationName":...,"users":[...],"version":...}. Returns None when
/// there is no parseable JSON (including our own "{}" stamp, which parses
/// to an empty object and summarises to {}).
fn read_footer_metadata(
    file: &mut std::fs::File,
    marker_offset: u64,
    size: u64,
) -> Option<serde_json::Value> {
    let start = marker_offset + CLIP_MARKER.len() as u64;
    if start >= size {
        return None;
    }
    let want = ((size - start).min(256 * 1024)) as usize;
    let mut buf = vec![0u8; want];
    let got = read_at(file, start, &mut buf);
    buf.truncate(got);
    let parsed: serde_json::Value = serde_json::from_slice(&buf).ok()?;
    let obj = parsed.as_object()?;
    let mut summary = serde_json::Map::new();
    // Diagnostic: every key present, plus the raw JSON (truncated), so a
    // real clip's footer can be compared field by field with ours.
    summary.insert(
        "_keys".to_string(),
        serde_json::Value::Array(
            obj.keys().map(|k| serde_json::Value::String(k.clone())).collect(),
        ),
    );
    summary.insert(
        "_raw".to_string(),
        serde_json::Value::String(
            String::from_utf8_lossy(&buf).chars().take(1500).collect(),
        ),
    );
    for key in ["id", "applicationId", "applicationName", "version"] {
        if let Some(v) = obj.get(key) {
            summary.insert(key.to_string(), v.clone());
        }
    }
    if let Some(users) = obj.get("users") {
        if users.is_array() {
            summary.insert("users".to_string(), users.clone());
        }
    }
    Some(serde_json::Value::Object(summary))
}

/// Walk top-level boxes to find `moov` and read it (capped; a moov larger
/// than the cap just means codecs/duration stay unknown, not an error).
fn read_moov(file: &mut std::fs::File, size: u64) -> Option<Vec<u8>> {
    const MOOV_CAP: u64 = 32 * 1024 * 1024;
    let mut offset: u64 = 0;
    let mut header = [0u8; 16];
    while offset + 8 <= size {
        let got = read_at(file, offset, &mut header);
        if got < 8 {
            return None;
        }
        let size32 = u32::from_be_bytes([header[0], header[1], header[2], header[3]]) as u64;
        let (box_size, header_len) = if size32 == 1 {
            if got < 16 {
                return None;
            }
            (
                u64::from_be_bytes(header[8..16].try_into().ok()?),
                16u64,
            )
        } else if size32 == 0 {
            (size - offset, 8u64) // extends to EOF
        } else {
            (size32, 8u64)
        };
        if box_size < header_len || offset + box_size > size + header_len {
            return None; // malformed; stop rather than guess
        }
        if &header[4..8] == b"moov" {
            let content_len = box_size.saturating_sub(header_len);
            if content_len > MOOV_CAP {
                return None;
            }
            let mut buf = vec![0u8; content_len as usize];
            let got = read_at(file, offset + header_len, &mut buf);
            buf.truncate(got);
            return Some(buf);
        }
        offset += box_size;
    }
    None
}

/// Iterate child boxes inside a byte slice: (type, content range).
fn child_boxes(bytes: &[u8]) -> Vec<([u8; 4], usize, usize)> {
    let mut out = Vec::new();
    let mut offset = 0usize;
    while offset + 8 <= bytes.len() {
        let size32 =
            u32::from_be_bytes([bytes[offset], bytes[offset + 1], bytes[offset + 2], bytes[offset + 3]])
                as usize;
        let (box_size, header_len) = if size32 == 1 {
            if offset + 16 > bytes.len() {
                break;
            }
            let large = u64::from_be_bytes(bytes[offset + 8..offset + 16].try_into().unwrap());
            (large as usize, 16usize)
        } else if size32 == 0 {
            (bytes.len() - offset, 8usize)
        } else {
            (size32, 8usize)
        };
        if box_size < header_len || offset + box_size > bytes.len() {
            break;
        }
        let mut ty = [0u8; 4];
        ty.copy_from_slice(&bytes[offset + 4..offset + 8]);
        out.push((ty, offset + header_len, offset + box_size));
        offset += box_size;
    }
    out
}

fn parse_moov(moov: &[u8]) -> (Vec<String>, Option<f64>, u32, u32) {
    let mut codecs = Vec::new();
    let mut duration_secs = None;
    let (mut width, mut height) = (0u32, 0u32);
    for (ty, start, end) in child_boxes(moov) {
        let content = &moov[start..end];
        match &ty {
            b"mvhd" => duration_secs = parse_mvhd(content),
            b"trak" => {
                let (mut trak_codecs, w, h) = parse_trak(content);
                codecs.append(&mut trak_codecs);
                if (w as u64) * (h as u64) > (width as u64) * (height as u64) {
                    width = w;
                    height = h;
                }
            }
            _ => {}
        }
    }
    (codecs, duration_secs, width, height)
}

fn parse_mvhd(content: &[u8]) -> Option<f64> {
    if content.len() < 20 {
        return None;
    }
    let version = content[0];
    let (timescale, duration) = if version == 1 {
        if content.len() < 32 {
            return None;
        }
        (
            u32::from_be_bytes(content[20..24].try_into().ok()?) as u64,
            u64::from_be_bytes(content[24..32].try_into().ok()?),
        )
    } else {
        (
            u32::from_be_bytes(content[12..16].try_into().ok()?) as u64,
            u32::from_be_bytes(content[16..20].try_into().ok()?) as u64,
        )
    };
    if timescale == 0 {
        return None;
    }
    Some(duration as f64 / timescale as f64)
}

fn parse_trak(trak: &[u8]) -> (Vec<String>, u32, u32) {
    let mut codecs = Vec::new();
    let (mut width, mut height) = (0u32, 0u32);
    for (ty, start, end) in child_boxes(trak) {
        let content = &trak[start..end];
        match &ty {
            b"tkhd" => {
                // Width/height are the last 8 bytes, 16.16 fixed point.
                if content.len() >= 8 {
                    let n = content.len();
                    width =
                        u32::from_be_bytes(content[n - 8..n - 4].try_into().unwrap()) >> 16;
                    height =
                        u32::from_be_bytes(content[n - 4..n].try_into().unwrap()) >> 16;
                }
            }
            b"mdia" => {
                for (ty2, s2, e2) in child_boxes(content) {
                    if &ty2 != b"minf" {
                        continue;
                    }
                    for (ty3, s3, e3) in child_boxes(&content[s2..e2]) {
                        if &ty3 != b"stbl" {
                            continue;
                        }
                        for (ty4, s4, e4) in child_boxes(&content[s2 + s3..s2 + e3]) {
                            if &ty4 == b"stsd" {
                                codecs.extend(parse_stsd(&content[s2 + s3 + s4..s2 + s3 + e4]));
                            }
                        }
                    }
                }
            }
            _ => {}
        }
    }
    (codecs, width, height)
}

/// stsd content: version/flags(4) + entry_count(4), then entries of
/// [size][type]... The entry type is the codec fourcc (avc1, hvc1, mp4a).
fn parse_stsd(content: &[u8]) -> Vec<String> {
    let mut out = Vec::new();
    if content.len() < 8 {
        return out;
    }
    let count = u32::from_be_bytes(content[4..8].try_into().unwrap()) as usize;
    let mut offset = 8usize;
    for _ in 0..count {
        if offset + 8 > content.len() {
            break;
        }
        let entry_size = u32::from_be_bytes(
            content[offset..offset + 4].try_into().unwrap(),
        ) as usize;
        if entry_size < 8 || offset + entry_size > content.len() {
            break;
        }
        out.push(fourcc(&content[offset + 4..offset + 8]));
        offset += entry_size;
    }
    out
}

/// The exact byte stream PUT to Discord: the file as-is, plus the clip
/// footer when the file does not already carry the marker.
fn upload_reader(
    file: std::fs::File,
    append_footer: bool,
    footer_json: Option<&str>,
) -> impl Read {
    let footer: Vec<u8> = if append_footer {
        match footer_json {
            // Marker + caller-supplied metadata JSON (diagnostic: real
            // clips carry id/applicationId/users, not just "{}").
            Some(json) => clip_footer_box(json),
            None => clip_footer(),
        }
    } else {
        Vec::new()
    };
    file.chain(std::io::Cursor::new(footer))
}

fn valid_upload_url(url: &str) -> bool {
    // Only ever PUT to an https URL Discord handed the plugin.
    url.starts_with("https://") && url.len() > "https://".len()
}

fn upload_clip_impl(req: &serde_json::Value) -> serde_json::Value {
    let path = req.get("path").and_then(|v| v.as_str()).unwrap_or("");
    let url = req.get("uploadUrl").and_then(|v| v.as_str()).unwrap_or("");
    let append_footer = req
        .get("appendFooter")
        .and_then(|v| v.as_bool())
        .unwrap_or(false);
    let footer_json = req.get("footerJson").and_then(|v| v.as_str());
    if path.is_empty() {
        return err("缺少 path");
    }
    if !valid_upload_url(url) {
        return err("uploadUrl 不是 https 網址，已拒絕上傳");
    }
    let file = match std::fs::File::open(path) {
        Ok(f) => f,
        Err(e) => return err(format!("打不開檔案：{e}")),
    };
    let size = match file.metadata() {
        Ok(m) if m.is_file() => m.len(),
        Ok(_) => return err("選到的不是檔案"),
        Err(e) => return err(format!("讀不到檔案資訊：{e}")),
    };

    // Stream the file, then the clip footer in flight. The file on disk is
    // never touched.
    let footer_len = if append_footer {
        footer_json.map(|j| 24 + j.len()).unwrap_or(clip_footer().len()) as u64
    } else {
        0
    };
    let total = size + footer_len;
    let reader = upload_reader(file, append_footer, footer_json);

    let agent = ureq::AgentBuilder::new()
        .timeout(std::time::Duration::from_secs(1800))
        .build();
    let result = agent
        .put(url)
        .set("Content-Type", "video/mp4")
        .set("Content-Length", &total.to_string())
        .send(reader);
    match result {
        Ok(resp) => {
            let status = resp.status();
            if (200..300).contains(&status) {
                serde_json::json!({
                    "ok": true,
                    "status": status,
                    "bytesSent": total,
                    "appendedFooter": append_footer,
                })
            } else {
                err(format!("上傳被拒（HTTP {status}）"))
            }
        }
        Err(ureq::Error::Status(status, _)) => err(format!("上傳被拒（HTTP {status}）")),
        Err(e) => err(format!("上傳失敗：{e}")),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::Write;

    #[test]
    fn footer_is_uuid_box_plus_empty_json() {
        let footer = clip_footer();
        assert_eq!(footer.len(), 26);
        assert_eq!(&footer[..4], &26u32.to_be_bytes());
        assert_eq!(&footer[24..], b"{}");
        assert_eq!(&footer[4..8], b"uuid");
        assert_eq!(
            &footer[8..24],
            &[
                0xA1, 0xC8, 0x52, 0x99, 0x33, 0x46, 0x4D, 0xB8, 0x88, 0xF0, 0x83, 0xF5, 0x7A, 0x75,
                0xA5, 0xEF
            ]
        );
    }

    fn temp_file(name: &str, bytes: &[u8]) -> String {
        let path = std::env::temp_dir().join(format!("clip-upload-test-{name}"));
        let mut f = std::fs::File::create(&path).unwrap();
        f.write_all(bytes).unwrap();
        path.to_string_lossy().into_owned()
    }

    fn bx(ty: &[u8; 4], content: &[u8]) -> Vec<u8> {
        let mut out = Vec::new();
        out.extend_from_slice(&((content.len() + 8) as u32).to_be_bytes());
        out.extend_from_slice(ty);
        out.extend_from_slice(content);
        out
    }

    fn synthetic_mp4(codec: &[u8; 4]) -> Vec<u8> {
        // ftyp isom, minor 512, compatible isom/iso2/avc1/mp41
        let mut ftyp_content = Vec::new();
        ftyp_content.extend_from_slice(b"isom");
        ftyp_content.extend_from_slice(&512u32.to_be_bytes());
        for brand in [b"isom", b"iso2", b"avc1", b"mp41"] {
            ftyp_content.extend_from_slice(brand);
        }
        // mvhd v0: version/flags, creation, modification, timescale 1000, duration 30500
        let mut mvhd = vec![0u8; 100];
        mvhd[12..16].copy_from_slice(&1000u32.to_be_bytes());
        mvhd[16..20].copy_from_slice(&30500u32.to_be_bytes());
        // tkhd: width/height last 8 bytes, 1920x1080 in 16.16
        let mut tkhd = vec![0u8; 84];
        tkhd[76..80].copy_from_slice(&(1920u32 << 16).to_be_bytes());
        tkhd[80..84].copy_from_slice(&(1080u32 << 16).to_be_bytes());
        // stsd: version/flags + count 1 + one entry [size][codec][padding]
        let mut stsd = Vec::new();
        stsd.extend_from_slice(&[0, 0, 0, 0]);
        stsd.extend_from_slice(&1u32.to_be_bytes());
        stsd.extend_from_slice(&16u32.to_be_bytes());
        stsd.extend_from_slice(codec);
        stsd.extend_from_slice(&[0u8; 8]);
        let stbl = bx(b"stbl", &bx(b"stsd", &stsd));
        let minf = bx(b"minf", &stbl);
        let mdia = bx(b"mdia", &minf);
        let mut trak_content = bx(b"tkhd", &tkhd);
        trak_content.extend_from_slice(&mdia);
        let trak = bx(b"trak", &trak_content);
        let mut moov_content = bx(b"mvhd", &mvhd);
        moov_content.extend_from_slice(&trak);
        let moov = bx(b"moov", &moov_content);
        let mdat = bx(b"mdat", &[0u8; 32]);

        let mut out = bx(b"ftyp", &ftyp_content);
        out.extend_from_slice(&mdat);
        out.extend_from_slice(&moov);
        out
    }

    #[test]
    fn inspect_plain_mp4() {
        let bytes = synthetic_mp4(b"avc1");
        let path = temp_file("plain.mp4", &bytes);
        let out = inspect_file(&path);
        assert_eq!(out["ok"], true);
        assert_eq!(out["isMp4"], true);
        assert_eq!(out["brand"], "isom");
        assert_eq!(out["codecs"], serde_json::json!(["avc1"]));
        assert_eq!(out["durationSecs"], 30.5);
        assert_eq!(out["width"], 1920);
        assert_eq!(out["height"], 1080);
        assert_eq!(out["hasClipFooter"], false);
        assert_eq!(out["appendBytes"], 26);
        assert_eq!(out["size"], bytes.len());
    }

    #[test]
    fn inspect_hevc_and_stamped_clip() {
        let mut bytes = synthetic_mp4(b"hvc1");
        bytes.extend_from_slice(&CLIP_MARKER);
        bytes.extend_from_slice(
            br#"{"id":"123","applicationId":"456","applicationName":"Game","users":["111","222"],"version":1}"#,
        );
        let path = temp_file("stamped.mp4", &bytes);
        let out = inspect_file(&path);
        assert_eq!(out["codecs"], serde_json::json!(["hvc1"]));
        assert_eq!(out["hasClipFooter"], true);
        assert_eq!(out["appendBytes"], 0);
        assert_eq!(out["footerMetadata"]["applicationId"], "456");
        assert_eq!(out["footerMetadata"]["applicationName"], "Game");
        assert_eq!(
            out["footerMetadata"]["users"],
            serde_json::json!(["111", "222"])
        );
    }

    #[test]
    fn marker_across_chunk_boundary() {
        // Marker starts 10 bytes before the 64KiB chunk boundary.
        let mut bytes = vec![0u8; 64 * 1024 - 10];
        bytes.extend_from_slice(&CLIP_MARKER);
        bytes.extend_from_slice(b"{}");
        let path = temp_file("boundary.mp4", &bytes);
        let mut file = std::fs::File::open(&path).unwrap();
        assert_eq!(
            scan_marker(&mut file, bytes.len() as u64),
            Some((64 * 1024 - 10) as u64)
        );
    }

    #[test]
    fn inspect_rejects_non_mp4_brand() {
        let path = temp_file("notmp4.bin", b"this is not an mp4 file at all........");
        let out = inspect_file(&path);
        assert_eq!(out["ok"], true);
        assert_eq!(out["isMp4"], false);
        assert_eq!(out["hasClipFooter"], false);
    }

    #[test]
    fn upload_reader_appends_footer_in_flight() {
        let original = synthetic_mp4(b"avc1");
        let path = temp_file("reader.mp4", &original);

        let mut sent = Vec::new();
        upload_reader(std::fs::File::open(&path).unwrap(), true, None)
            .read_to_end(&mut sent)
            .unwrap();
        assert_eq!(sent.len(), original.len() + 26);
        assert_eq!(&sent[..original.len()], &original[..]);
        assert_eq!(&sent[original.len()..], &clip_footer()[..]);
        // The file on disk is untouched.
        assert_eq!(std::fs::read(&path).unwrap(), original);

        let mut sent = Vec::new();
        upload_reader(std::fs::File::open(&path).unwrap(), false, None)
            .read_to_end(&mut sent)
            .unwrap();
        assert_eq!(sent, original);
    }

    #[test]
    fn upload_url_must_be_https() {
        assert!(valid_upload_url(
            "https://discord-attachments-uploads-prd.storage.googleapis.com/x"
        ));
        assert!(!valid_upload_url("http://example.com/x"));
        assert!(!valid_upload_url("https://"));
        assert!(!valid_upload_url(""));
    }

    #[test]
    fn upload_rejects_bad_requests_without_network() {
        let out = upload_clip_impl(&serde_json::json!({"path": "", "uploadUrl": "https://x/y"}));
        assert_eq!(out["ok"], false);
        let out = upload_clip_impl(&serde_json::json!({
            "path": "/nonexistent/file.mp4", "uploadUrl": "http://example.com/x"
        }));
        assert_eq!(out["ok"], false);
        assert!(out["error"].as_str().unwrap().contains("https"));
    }
}
