//! Materials file-manager page/API handlers for Admin Web.

use super::*;
use hmac::{Hmac, Mac};
use sha2::Sha256;
use tokio::io::{AsyncReadExt, AsyncSeekExt, AsyncWriteExt};
use tokio::sync::Semaphore;

#[derive(Debug, Deserialize)]
pub(super) struct AdminFilesQuery {
    #[serde(default)]
    token: String,
    #[serde(default)]
    path: Option<String>,
}

#[derive(Debug, Deserialize)]
pub(super) struct AdminFilesHistoryQuery {
    #[serde(default)]
    token: String,
    #[serde(default)]
    limit: Option<i64>,
}

#[derive(Debug, Deserialize)]
pub(super) struct AdminFileDeleteRequest {
    path: String,
}

#[derive(Debug, Deserialize)]
pub(super) struct AdminFolderCreateRequest {
    path: String,
}

const MATERIALS_LIST_CACHE_TTL: Duration = Duration::from_secs(3);
/// PREVIEW_REVALIDATE_V1（fix52）：預覽回應改為「一律回瀏覽器快取驗證」。
///
/// 原本是 `no-store`：每次打開預覽（含圖片、PDF）都重新把整份檔案抓一次，重複看同
/// 一份教材等於重複下載。搭配檔案串流的 ETag，`must-revalidate` ＋ `max-age=0`
/// 保證內容不會過期（每次都會問伺服器），但內容沒變時只回 304（沒有 body），
/// 瀏覽器直接用快取——重開同一份教材幾乎立刻出現。
///
/// 維持 `private`：教材是登入後才看得到的內容，不能被共享快取留存。
const PREVIEW_CACHE_CONTROL: &str = "private, max-age=0, must-revalidate";
const MAX_MULTIPART_FIELDS: usize = 32;
const MAX_UPLOAD_FILES: usize = 16;
const MAX_MATERIAL_FILENAME_BYTES: usize = 255;
// MATERIAL_UPLOAD_PARALLEL_V1（fix61）：同時進行的上傳請求數。
//
// fix54 之所以序列化（=1），是因為「先掃描總容量、再寫入」的檢查會被兩個同時進來的
// 請求繞過：兩個請求都看到同一個「上傳前」的容量，各自以為還有空間。放寬到 3 之後，
// 配額改由**保留量**守住——每個請求在寫入每一片之前，先把這片的位元組加進全域
// `MATERIALS_INFLIGHT_BYTES`，檢查時把這個值算進去，請求結束（成功、失敗、中斷都算）
// 再由 guard 扣回。於是「磁碟上既有的容量 ＋ 所有正在寫入的位元組」永遠不會超過
// `MATERIALS_MAX_TOTAL_SIZE`，而三條上傳可以真正同時跑。
//
// 註：教材 iClass 匯入是另一條路徑（直接寫磁碟、不經這裡），它自己的下載號誌仍獨立；
// 併發上傳＋同時匯入的極端情況下，暫存位元組不列入這裡的保留量（見報告的限制說明）。
const MATERIAL_UPLOAD_CONCURRENCY: usize = 3;

static MATERIAL_UPLOAD_SEMAPHORE: once_cell::sync::Lazy<Semaphore> =
    once_cell::sync::Lazy::new(|| Semaphore::new(MATERIAL_UPLOAD_CONCURRENCY));

/// 所有進行中上傳「已保留、還沒寫進正式檔名」的位元組總量。
static MATERIALS_INFLIGHT_BYTES: std::sync::atomic::AtomicU64 =
    std::sync::atomic::AtomicU64::new(0);

/// 目前全站保留中的上傳位元組（配額檢查用）。
fn materials_inflight_bytes() -> u64 {
    MATERIALS_INFLIGHT_BYTES.load(std::sync::atomic::Ordering::SeqCst)
}

/// 一次上傳請求的配額保留量；`Drop` 時把這個請求借走的位元組全部還回去，
/// 所以「請求提早 return、暫存檔被刪掉」也不會漏還。
struct MaterialsInflightReservation {
    bytes: u64,
}

impl MaterialsInflightReservation {
    fn new() -> Self {
        Self { bytes: 0 }
    }

    /// 先保留 `n` 個位元組，回傳保留後的全站總量（＝配額檢查要用的值）。
    fn reserve(&mut self, n: u64) -> u64 {
        self.bytes = self.bytes.saturating_add(n);
        MATERIALS_INFLIGHT_BYTES
            .fetch_add(n, std::sync::atomic::Ordering::SeqCst)
            .saturating_add(n)
    }
}

impl Drop for MaterialsInflightReservation {
    fn drop(&mut self) {
        if self.bytes > 0 {
            MATERIALS_INFLIGHT_BYTES.fetch_sub(self.bytes, std::sync::atomic::Ordering::SeqCst);
        }
    }
}

// UPLOAD_WRITE_BUFFER_V1（fix51）：上傳時的寫入合併緩衝。
//
// multer 每次交給我們的片段大小由上游 body frame 決定（通常是 8–64 KiB）。照原本
// 「收到一片就 write 一次」的寫法，一個 50 MB 教材等於一千次左右的 write 系統呼叫，
// 每一次都還要經過一次 tokio 的工作排程往返；合併成 8 MiB 之後同一個檔案只要 7 次，
// 系統呼叫與排程開銷直接少兩個數量級，CPU 也就不再是上傳速度的天花板。
//
// 緩衝以「池」的形式保留一份重複使用（上限 8 MiB 常駐），連續上傳不必每次重新配置。
//
// UPLOAD_WRITE_BUFFER_RESET_V1：池裡的 Vec **寫出後必須 clear**。
// `extend_from_slice` 是接在 `len` 後面，不是覆蓋開頭。舊實作只把「已寫長度」
// 計數歸零、沒清 Vec，下一次 extend 把新資料接在舊 8 MiB 後面，寫出時卻切
// `buffer[..計數]`（舊資料的開頭）→ 超過 8 MiB 的 zip／exe 會變成
// 「檔案開頭那 8 MiB 反覆重貼」，解不開、執行不了；第二個以後的檔案從 byte 0
// 就是上一個檔的殘留。不變量：`buffer` 裡永遠只有還沒寫出的位元組。
const UPLOAD_WRITE_BUFFER_SIZE: usize = 8 * 1024 * 1024;

static UPLOAD_WRITE_BUFFER_POOL: once_cell::sync::Lazy<std::sync::Mutex<Vec<Vec<u8>>>> =
    once_cell::sync::Lazy::new(|| std::sync::Mutex::new(Vec::new()));

/// 取一個至少 `UPLOAD_WRITE_BUFFER_SIZE` 的**空**緩衝；池空時新建。
fn take_upload_write_buffer() -> Vec<u8> {
    let mut buffer = UPLOAD_WRITE_BUFFER_POOL
        .lock()
        .ok()
        .and_then(|mut pool| pool.pop())
        .filter(|buffer| buffer.capacity() >= UPLOAD_WRITE_BUFFER_SIZE)
        .unwrap_or_else(|| Vec::with_capacity(UPLOAD_WRITE_BUFFER_SIZE));
    // UPLOAD_WRITE_BUFFER_RESET_V1：池裡可能還留著上一個檔的位元組。
    buffer.clear();
    buffer
}

/// 把緩衝還回池中。只保留一份；容量不對的直接丟掉讓 allocator 回收。
fn return_upload_write_buffer(mut buffer: Vec<u8>) {
    if buffer.capacity() < UPLOAD_WRITE_BUFFER_SIZE {
        return;
    }
    // UPLOAD_WRITE_BUFFER_RESET_V1：還回去之前清掉，下一個檔不會吃到殘留。
    buffer.clear();
    if let Ok(mut pool) = UPLOAD_WRITE_BUFFER_POOL.lock() {
        if pool.is_empty() {
            pool.push(buffer);
        }
    }
}

async fn write_upload_buffer(out: &mut tokio::fs::File, buffer: &[u8]) -> std::io::Result<()> {
    if !buffer.is_empty() {
        out.write_all(buffer).await?;
    }
    Ok(())
}

/// UPLOAD_WRITE_BUFFER_RESET_V1：寫出目前緩衝並清空（len=0、capacity 保留）。
async fn flush_upload_buffer(
    out: &mut tokio::fs::File,
    buffer: &mut Vec<u8>,
) -> std::io::Result<()> {
    if buffer.is_empty() {
        return Ok(());
    }
    write_upload_buffer(out, buffer).await?;
    buffer.clear();
    Ok(())
}

/// UPLOAD_WRITE_BUFFER_RESET_V1：把一片上傳資料併進緩衝；若需要先沖出舊資料或
/// 併完後已滿，把該寫出的內容附加到 `flushed`。
///
/// 這是上傳迴圈的**唯一**合併邏輯（單元測試也走這裡），避免「計數歸零但 Vec
/// 沒清」再犯。`max` 在正式路徑是 [`UPLOAD_WRITE_BUFFER_SIZE`]。
fn absorb_upload_chunk(buffer: &mut Vec<u8>, chunk: &[u8], max: usize, flushed: &mut Vec<u8>) {
    if buffer.len() + chunk.len() > max && !buffer.is_empty() {
        flushed.extend_from_slice(buffer);
        buffer.clear();
    }
    buffer.extend_from_slice(chunk);
    if buffer.len() >= max {
        flushed.extend_from_slice(buffer);
        buffer.clear();
    }
}

/// 寫入失敗的回應（訊息與 fix50 之前完全一致，前端仍看得到同一句話）。
fn upload_write_error(e: std::io::Error) -> Response {
    (
        StatusCode::INTERNAL_SERVER_ERROR,
        Json(json!({ "error": super::public_error("寫入暫存檔失敗：", &e) })),
    )
        .into_response()
}

// MATERIALS_USAGE_CACHE_V1（fix51）：教材總用量快取。
//
// 上傳前的 10 GB 配額檢查原本是「每一個檔案都掃一次整棵教材樹」。教材累積到幾千個
// 檔案、又剛好冷快取時，第一個檔案的開頭會卡在這一輪 stat 上，而且每個檔案都要再來
// 一次。改成：
//   1. 讀取時最多沿用 60 秒內的結果（同一批上傳只有第一個檔案需要掃）；
//   2. 每個檔案寫入完成後，用「掃描值 + 已寫入位元組」把準確值寫回快取；
//   3. 刪檔／刪資料夾時直接失效——寧可多掃一次，也不要低估用量而超賣 10 GB 配額。
const MATERIALS_USAGE_CACHE_TTL: Duration = Duration::from_secs(60);

static MATERIALS_USAGE_CACHE: once_cell::sync::Lazy<
    tokio::sync::Mutex<Option<(PathBuf, Instant, u64)>>,
> = once_cell::sync::Lazy::new(|| tokio::sync::Mutex::new(None));

/// 教材總用量：60 秒內沿用快取，過期才真的掃一次（掃描在 blocking 執行緒上跑）。
async fn cached_materials_total_size(root: PathBuf) -> std::io::Result<u64> {
    {
        let cache = MATERIALS_USAGE_CACHE.lock().await;
        if let Some((cached_root, scanned_at, size)) = cache.as_ref() {
            if cached_root == &root && scanned_at.elapsed() <= MATERIALS_USAGE_CACHE_TTL {
                return Ok(*size);
            }
        }
    }
    let scan_root = root.clone();
    let size = match tokio::task::spawn_blocking(move || material_total_size(&scan_root)).await {
        Ok(Ok(size)) => size,
        Ok(Err(e)) => return Err(e),
        Err(join) => {
            return Err(std::io::Error::new(
                std::io::ErrorKind::Other,
                format!("教材用量掃描失敗：{join}"),
            ))
        }
    };
    store_materials_total_size(&root, size).await;
    Ok(size)
}

/// 用已知的準確值更新快取（上傳完成後呼叫，下一個檔案就不必再掃）。
async fn store_materials_total_size(root: &std::path::Path, size: u64) {
    let mut cache = MATERIALS_USAGE_CACHE.lock().await;
    *cache = Some((root.to_path_buf(), Instant::now(), size));
}

/// IMPORT_INVALIDATE_CACHE_V1（fix61）：`pub(super)` 讓 iClass 匯入在結束時也能呼叫。
///
/// 匯入是繞過上傳端點直接寫磁碟的，以前只有 files.rs 內部的操作會清快取，於是匯入剛
/// 跑完時，教材頁的「已使用容量」會有最多 60 秒的落差、列表最多 3 秒的落差。
pub(super) async fn invalidate_materials_usage_cache() {
    *MATERIALS_USAGE_CACHE.lock().await = None;
}

#[derive(Clone)]
struct MaterialsListSnapshot {
    root: PathBuf,
    updated_at: Instant,
    files: std::sync::Arc<Vec<MaterialFileEntry>>,
    folders: std::sync::Arc<Vec<String>>,
    truncated: bool,
}

fn session_materials_root(session: &AdminSession) -> PathBuf {
    let root = materials_root();
    // MATERIALS_EVERYONE_FULL_TREE_V1: 一般人(非 admin)也能看到全部資料夾。
    // 教材統一存於 materials_root()/<分班>/<課程>/<檔名>，管理員與一般帳號共用同一棵
    // 檔案樹；不再把一般帳號窄化到 root/教材，否則他們只看得到空的子目錄。
    // 若要再收緊(例：一般人只能讀、只能看自己分班)，請在各自的 handler 加 is_admin 判斷。
    let _ = session.is_admin;
    root
}

static MATERIALS_LIST_CACHE: once_cell::sync::Lazy<
    tokio::sync::Mutex<Option<MaterialsListSnapshot>>,
> = once_cell::sync::Lazy::new(|| tokio::sync::Mutex::new(None));

/// CLOUD_LIST_CACHE_SINGLE_FLIGHT_V1：未命中時只允許一條掃描；其餘等結果。
static MATERIALS_LIST_SCAN_LOCK: once_cell::sync::Lazy<tokio::sync::Mutex<()>> =
    once_cell::sync::Lazy::new(|| tokio::sync::Mutex::new(()));

/// 掃描進行中若有上傳／刪除，世代加一，掃描結果不得寫回快取。
static MATERIALS_LIST_CACHE_GEN: std::sync::atomic::AtomicU64 =
    std::sync::atomic::AtomicU64::new(0);

type MaterialsListResult = (
    std::sync::Arc<Vec<MaterialFileEntry>>,
    std::sync::Arc<Vec<String>>,
    bool,
);

/// IMPORT_INVALIDATE_CACHE_V1（fix61）：理由同 `invalidate_materials_usage_cache`。
pub(super) async fn invalidate_materials_list_cache() {
    MATERIALS_LIST_CACHE_GEN.fetch_add(1, std::sync::atomic::Ordering::SeqCst);
    *MATERIALS_LIST_CACHE.lock().await = None;
}

async fn materials_list_cache_hit(root: &Path) -> Option<MaterialsListResult> {
    let cache = MATERIALS_LIST_CACHE.lock().await;
    let snapshot = cache.as_ref()?;
    if snapshot.root == root && snapshot.updated_at.elapsed() <= MATERIALS_LIST_CACHE_TTL {
        Some((
            std::sync::Arc::clone(&snapshot.files),
            std::sync::Arc::clone(&snapshot.folders),
            snapshot.truncated,
        ))
    } else {
        None
    }
}

async fn cached_materials_list(root: PathBuf) -> std::result::Result<MaterialsListResult, Response> {
    let root = match root.canonicalize() {
        Ok(root) => root,
        Err(error) => return Err(material_path_error(&error, "materials folder not found")),
    };
    if let Some(hit) = materials_list_cache_hit(&root).await {
        return Ok(hit);
    }

    // CLOUD_LIST_CACHE_SINGLE_SCAN_V1 + SINGLE_FLIGHT_V1：
    // 檔案＋資料夾一次掃完；併發的 list 只讓第一個走 blocking，其餘等它。
    let _scan_guard = MATERIALS_LIST_SCAN_LOCK.lock().await;
    if let Some(hit) = materials_list_cache_hit(&root).await {
        return Ok(hit);
    }

    let gen = MATERIALS_LIST_CACHE_GEN.load(std::sync::atomic::Ordering::SeqCst);
    let scan_root = root.clone();
    let scan = tokio::task::spawn_blocking(move || list_material_tree(&scan_root))
        .await
        .map_err(|e| {
            (
                StatusCode::INTERNAL_SERVER_ERROR,
                Json(json!({ "error": super::public_error("教材列表背景掃描失敗：", &e) })),
            )
                .into_response()
        })?
        .map_err(|e| {
            (
                StatusCode::INTERNAL_SERVER_ERROR,
                Json(json!({ "error": super::public_error("讀取教材列表失敗：", &e) })),
            )
                .into_response()
        })?;

    let files = std::sync::Arc::new(scan.0);
    let folders = std::sync::Arc::new(scan.1);
    let truncated = scan.2;
    if MATERIALS_LIST_CACHE_GEN.load(std::sync::atomic::Ordering::SeqCst) == gen {
        *MATERIALS_LIST_CACHE.lock().await = Some(MaterialsListSnapshot {
            root,
            updated_at: Instant::now(),
            files: std::sync::Arc::clone(&files),
            folders: std::sync::Arc::clone(&folders),
            truncated,
        });
    }
    Ok((files, folders, truncated))
}

// RANGE_STREAM_V1: 64 KiB → 256 KiB。tokio::fs::File 每次 read 都是一趟
// spawn_blocking，區塊太小時 syscall／排程成本會吃掉頻寬（大檔尤其明顯）。
// DOWNLOAD_READAHEAD_V1（fix51）：下載／預覽的讀取單位由 256 KiB 提到 1 MiB。
// 一個 50 MB 教材原本是 200 次檔案讀取 + 200 個 body frame，現在只要 50 次；核心的
// readahead 本來就會預抓後續內容，所以放大單位不是「叫核心讀更多」，而是「少打擾
// 核心」——每個 frame 都代表一次喚醒、一次寫入與一次排程，越小越吃 CPU。邊下邊播
// （Range）與多個分段同時抓取時最有感。
const MATERIAL_STREAM_CHUNK_SIZE: usize = 1024 * 1024;

// SNIFF_CONTENT_TYPE_V1: 副檔名與內容不符時（例如「.ppt」其實是 PDF），依真實
// 魔數回 Content-Type，否則 <iframe> 的 PDF 檢視器認不出內容類型→全白。
async fn sniff_content_type(path: &std::path::Path) -> &'static str {
    let mut head = [0u8; 8];
    if let Ok(mut f) = tokio::fs::File::open(path).await {
        if let Ok(n) = f.read(&mut head).await {
            if n >= 4 && &head[0..4] == b"%PDF" {
                return "application/pdf";
            }
        }
    }
    material_content_type(path)
}

/// RANGE_STREAM_V1：單一 byte range 的解析結果。
#[derive(Debug, PartialEq, Eq)]
enum MaterialByteRange {
    /// 可滿足，`(start, end)` 皆為**含端點**的位元組索引。
    Partial(u64, u64),
    /// 語法正確但超出檔案範圍 → 依 RFC 9110 回 416。
    Unsatisfiable,
}

/// RANGE_STREAM_V1：解析 `Range: bytes=…`（只支援單一範圍）。
///
/// 回 `None` ＝「不認得這個 Range」→ 呼叫端照常回 200 全文。這比回 416 更寬容，
/// RFC 9110 允許伺服器忽略無法理解的 Range，而且對「PDF 檢視器只想拿部分內容」
/// 這種情境，回全文一定不會錯。
///
/// 多範圍（`bytes=0-9,20-29`）刻意回 `None`：multipart/byteranges 的回應對面板的
/// 下載／預覽沒有實益，徒增實作面積與出錯機會。
fn parse_material_range(raw: &str, total: u64) -> Option<MaterialByteRange> {
    let spec = raw.trim().strip_prefix("bytes=")?.trim();
    if spec.contains(',') {
        return None;
    }
    let (start_raw, end_raw) = spec.split_once('-')?;
    let start_raw = start_raw.trim();
    let end_raw = end_raw.trim();
    if total == 0 {
        // 空檔案沒有任何可滿足的範圍。
        return Some(MaterialByteRange::Unsatisfiable);
    }
    if start_raw.is_empty() {
        // suffix range：`bytes=-500` ＝ 最後 500 bytes。
        let len: u64 = end_raw.parse().ok()?;
        if len == 0 {
            return Some(MaterialByteRange::Unsatisfiable);
        }
        let start = total.saturating_sub(len);
        return Some(MaterialByteRange::Partial(start, total - 1));
    }
    let start: u64 = start_raw.parse().ok()?;
    if start >= total {
        return Some(MaterialByteRange::Unsatisfiable);
    }
    let end = if end_raw.is_empty() {
        total - 1
    } else {
        end_raw.parse::<u64>().ok()?.min(total - 1)
    };
    if end < start {
        return Some(MaterialByteRange::Unsatisfiable);
    }
    Some(MaterialByteRange::Partial(start, end))
}

async fn stream_material_file_response(
    path: PathBuf,
    disposition_prefix: &str,
    cache_control: Option<&str>,
    read_error_label: &str,
    build_error_label: &str,
    // RANGE_STREAM_V1：呼叫端傳入請求的 `Range` 標頭（原樣，不預先解析）。
    range: Option<&axum::http::HeaderValue>,
    // PREVIEW_REVALIDATE_V1（fix52）：呼叫端傳入請求的 `If-None-Match`。
    if_none_match: Option<&axum::http::HeaderValue>,
) -> Response {
    // CLOUD_FILE_STREAMING_V1: avoid loading downloads/previews into a single
    // Vec<u8>. Stream `MATERIAL_STREAM_CHUNK_SIZE` chunks from tokio::fs::File so
    // large PDFs/videos do not spike memory usage per request.
    // RANGE_STREAM_V1: 有 Range 時先 seek 到起點，再只讀約定的位元組數。
    let open_path = path.clone();
    let mut file = match tokio::task::spawn_blocking(move || open_material_file(&materials_root(), &open_path)).await {
        Ok(Ok(file)) => tokio::fs::File::from_std(file),
        _ => {
            return (
                StatusCode::NOT_FOUND,
                Json(json!({ "error": read_error_label })),
            )
                .into_response();
        }
    };
    let file_meta = file.metadata().await.ok();
    let content_len = file_meta.as_ref().map(std::fs::Metadata::len);
    // PREVIEW_REVALIDATE_V1（fix52）：以「長度 + 修改時間」組強 ETag。同一個檔案在
    // 客戶端快取裡有舊版時，重新開啟預覽只會拿到 304（沒有 body），不必再傳一次
    // 幾十 MB；檔案被換掉（長度或 mtime 變了）就自然失效。
    let etag = content_len.map(|len| {
        let (secs, nanos) = file_meta
            .as_ref()
            .and_then(|meta| meta.modified().ok())
            .and_then(|time| time.duration_since(std::time::UNIX_EPOCH).ok())
            .map(|delta| (delta.as_secs(), delta.subsec_nanos()))
            .unwrap_or((0, 0));
        format!("\"{len:x}-{secs:x}-{nanos:x}\"")
    });

    // 有 Range 的分段請求不做 304（範圍內容不能用整檔的標籤代替）。
    if range.is_none() {
        if let (Some(tag), Some(incoming)) = (
            etag.as_deref(),
            if_none_match.and_then(|value| value.to_str().ok()),
        ) {
            if incoming
                .split(',')
                .any(|candidate| candidate.trim() == tag || candidate.trim() == "*")
            {
                let mut builder = Response::builder()
                    .status(StatusCode::NOT_MODIFIED)
                    .header(header::ETAG, tag);
                if let Some(cache_control) = cache_control {
                    builder = builder.header(header::CACHE_CONTROL, cache_control);
                }
                return match builder.body(axum::body::Body::empty()) {
                    Ok(response) => response,
                    Err(e) => (
                        StatusCode::INTERNAL_SERVER_ERROR,
                        Json(json!({ "error": format!("{build_error_label}：{e}") })),
                    )
                        .into_response(),
                };
            }
        }
    }
    // SNIFF_CONTENT_TYPE_V1: 以真實魔數決定 Content-Type（.ppt 實為 PDF 時回 application/pdf）。
    let content_type = sniff_content_type(&path).await;
    let file_name = path.file_name().and_then(|v| v.to_str()).unwrap_or("file");
    let disposition = format_content_disposition(disposition_prefix, file_name);

    // RANGE_STREAM_V1：影音要能「邊下邊播、拖動時間軸」，PDF 檢視器也常先要一小段；
    // 沒有 206 時瀏覽器只能整份抓完才動作。只實作單一範圍（見 parse_material_range）。
    let mut status = StatusCode::OK;
    let mut offset: u64 = 0;
    let mut send_len = content_len;
    let mut content_range: Option<String> = None;
    if let (Some(raw), Some(total)) = (range.and_then(|v| v.to_str().ok()), content_len) {
        match parse_material_range(raw, total) {
            Some(MaterialByteRange::Partial(start, end)) => {
                status = StatusCode::PARTIAL_CONTENT;
                offset = start;
                send_len = Some(end - start + 1);
                content_range = Some(format!("bytes {start}-{end}/{total}"));
            }
            Some(MaterialByteRange::Unsatisfiable) => {
                return match Response::builder()
                    .status(StatusCode::RANGE_NOT_SATISFIABLE)
                    .header(header::CONTENT_RANGE, format!("bytes */{total}"))
                    .header(header::ACCEPT_RANGES, "bytes")
                    .body(axum::body::Body::empty())
                {
                    Ok(response) => response,
                    Err(e) => (
                        StatusCode::INTERNAL_SERVER_ERROR,
                        Json(json!({ "error": format!("{build_error_label}：{e}") })),
                    )
                        .into_response(),
                };
            }
            // 不認得的 Range（多範圍、語法怪異）→ 照常回 200 全文。
            None => {}
        }
    }
    if offset > 0 {
        if let Err(e) = file.seek(std::io::SeekFrom::Start(offset)).await {
            return (
                StatusCode::INTERNAL_SERVER_ERROR,
                Json(json!({ "error": format!("{read_error_label}：{e}") })),
            )
                .into_response();
        }
    }

    let stream = futures::stream::try_unfold(
        (file, send_len),
        |(mut file, remaining)| async move {
            // 有 range 時只讀約定的長度；沒有時讀到 EOF。
            let want = match remaining {
                Some(0) => return Ok(None),
                Some(left) => (left.min(MATERIAL_STREAM_CHUNK_SIZE as u64)) as usize,
                None => MATERIAL_STREAM_CHUNK_SIZE,
            };
            let mut chunk = vec![0u8; want];
            let read = file.read(&mut chunk).await?;
            if read == 0 {
                return Ok(None);
            }
            chunk.truncate(read);
            let next = remaining.map(|left| left.saturating_sub(read as u64));
            Ok::<Option<(Vec<u8>, (tokio::fs::File, Option<u64>))>, std::io::Error>(Some((
                chunk,
                (file, next),
            )))
        },
    );

    let mut builder = Response::builder()
        .status(status)
        .header(header::CONTENT_TYPE, content_type)
        .header(header::CONTENT_DISPOSITION, disposition)
        // 沒有這個標頭時，影音播放器不會嘗試分段抓取。
        .header(header::ACCEPT_RANGES, "bytes");
    if let Some(cache_control) = cache_control {
        builder = builder.header(header::CACHE_CONTROL, cache_control);
    }
    if let Some(content_range) = content_range {
        builder = builder.header(header::CONTENT_RANGE, content_range);
    }
    if let Some(send_len) = send_len {
        builder = builder.header(header::CONTENT_LENGTH, send_len.to_string());
    }
    if let Some(tag) = etag.as_deref() {
        builder = builder.header(header::ETAG, tag);
    }

    builder
        .body(axum::body::Body::from_stream(stream))
        .unwrap_or_else(|e| {
            (
                StatusCode::INTERNAL_SERVER_ERROR,
                Json(json!({ "error": format!("{build_error_label}：{e}") })),
            )
                .into_response()
        })
}

pub(super) async fn record_material_event(
    state: &AdminWebState,
    actor: &str,
    action: &str,
    path: &str,
    folder: &str,
    file_name: &str,
    size: u64,
    result: &str,
    details: &str,
) {
    let _ = state
        .accounts_db
        .record_material_event(MaterialEventInput {
            actor: actor.to_string(),
            action: action.to_string(),
            path: path.to_string(),
            folder: folder.to_string(),
            file_name: file_name.to_string(),
            size: size.min(i64::MAX as u64) as i64,
            result: result.to_string(),
            details: details.to_string(),
        })
        .await;
}

fn material_path_error(error: &std::io::Error, missing_message: &str) -> Response {
    let (status, message) = match error.kind() {
        std::io::ErrorKind::PermissionDenied => (
            StatusCode::FORBIDDEN,
            "invalid materials path",
        ),
        std::io::ErrorKind::NotFound => (StatusCode::NOT_FOUND, missing_message),
        _ => (
            StatusCode::INTERNAL_SERVER_ERROR,
            "materials storage unavailable",
        ),
    };
    (status, Json(json!({ "error": message }))).into_response()
}

fn secure_existing_material_path_response(
    root: &Path,
    rel: &Path,
    missing_message: &str,
) -> std::result::Result<PathBuf, Response> {
    secure_existing_material_path(root, rel).map_err(|error| material_path_error(&error, missing_message))
}



fn inject_dashboard_link(body: &[u8]) -> Vec<u8> {
    let mut html = String::from_utf8_lossy(body).into_owned();
    if html.contains("tronclass-dashboard-back-v1") {
        return html.into_bytes();
    }

    let dashboard_url = std::env::var("TRONCLASS_DASHBOARD_URL")
        .ok()
        .map(|value| value.trim().trim_end_matches('/').to_string())
        .filter(|value| !value.is_empty())
        .unwrap_or_else(|| "https://dashboard.jasoncloudserver.me/admin/dashboard".to_string());
    let dashboard_url = serde_json::to_string(&dashboard_url)
        .unwrap_or_else(|_| "\"https://dashboard.jasoncloudserver.me/admin/dashboard\"".to_string())
        .replace('<', "\\u003c")
        .replace('>', "\\u003e")
        .replace('&', "\\u0026");
    let script = format!(
        r#"
<script id="tronclass-dashboard-back-script-v1" data-marker="tronclass-dashboard-back-v1">
(function () {{
  if (document.getElementById('tronclass-dashboard-back')) return;
  var link = document.createElement('a');
  link.id = 'tronclass-dashboard-back';
  link.href = {dashboard_url};
  link.textContent = '← 回到 Dashboard';
  link.title = '回到 Tronclass Dashboard';
  link.setAttribute('aria-label', '回到 Tronclass Dashboard');
  link.setAttribute('rel', 'noopener');
  // Set individual CSS properties instead of cssText so the strict CSP's
  // style-src-attr policy does not block this trusted UI control.
  link.style.position = 'fixed';
  link.style.zIndex = '2147483647';
  // Place the navigation control at the far right of the workspace, below
  // Filebrowser's own toolbar. This avoids both the search field and the
  // action icons, while making the Dashboard return path easy to find.
  link.style.top = '82px';
  link.style.right = '24px';
  link.style.display = 'flex';
  link.style.alignItems = 'center';
  link.style.justifyContent = 'center';
  link.style.minHeight = '38px';
  link.style.boxSizing = 'border-box';
  link.style.padding = '0 14px';
  link.style.borderRadius = '10px';
  link.style.border = '1px solid rgba(37,99,235,.20)';
  link.style.background = '#f8fbff';
  link.style.color = '#1d4ed8';
  link.style.cursor = 'pointer';
  link.style.font = '600 14px/1.2 system-ui,-apple-system,BlinkMacSystemFont,"Segoe UI",sans-serif';
  link.style.textDecoration = 'none';
  link.style.boxShadow = '0 2px 10px rgba(30,64,175,.10)';
  link.style.whiteSpace = 'nowrap';
  link.style.transition = 'background .15s,color .15s,transform .15s,box-shadow .15s';
  link.addEventListener('mouseenter', function () {{
    link.style.background = '#e8f1ff';
    link.style.color = '#1e40af';
    link.style.boxShadow = '0 4px 14px rgba(30,64,175,.18)';
  }});
  link.addEventListener('mouseleave', function () {{
    link.style.background = '#f8fbff';
    link.style.color = '#1d4ed8';
    link.style.boxShadow = '0 2px 10px rgba(30,64,175,.10)';
  }});
  link.addEventListener('mousedown', function () {{ link.style.transform = 'translateY(1px)'; }});
  link.addEventListener('mouseup', function () {{ link.style.transform = 'none'; }});
  document.body.appendChild(link);
  var style = document.createElement('style');
  if (document.currentScript && document.currentScript.nonce) style.setAttribute('nonce', document.currentScript.nonce);
  style.textContent = '@media (min-width:721px) and (max-width:1180px) {{ #tronclass-dashboard-back {{ left:500px !important; right:auto !important; top:12px !important; }} }} @media (max-width:720px) {{ #tronclass-dashboard-back {{ display:none !important; }} #tronclass-dashboard-back.tronclass-dashboard-back-in-sidebar {{ position:static !important; display:flex !important; width:calc(100% - 28px) !important; min-height:40px !important; margin:10px 14px 6px !important; padding:0 12px !important; border-radius:10px !important; }} }}';
  document.head.appendChild(style);

  // On phones, a fixed control overlaps Filebrowser's slide-out drawer. Move
  // the link into that drawer instead, immediately below its "我的檔案" entry.
  // Until the drawer DOM is available the mobile rule above keeps it hidden;
  // showing no button is preferable to covering Filebrowser controls.
  function mountMobileDashboardLink() {{
    if (!window.matchMedia || !window.matchMedia('(max-width: 720px)').matches) {{
      if (link.parentNode !== document.body) document.body.appendChild(link);
      link.classList.remove('tronclass-dashboard-back-in-sidebar');
      return;
    }}
    var nodes = document.querySelectorAll('a,button,li,div,span');
    var row = null;
    for (var i = 0; i < nodes.length; i++) {{
      var node = nodes[i];
      if ((node.textContent || '').trim() !== '我的檔案') continue;
      row = node.closest && node.closest('a,button,li,[role="menuitem"]');
      if (!row) row = node.parentElement;
      if (row && row.parentElement) break;
      row = null;
    }}
    if (!row || !row.parentElement) return;
    var host = row.parentElement;
    if (link.parentNode !== host || link.previousSibling !== row) {{
      host.insertBefore(link, row.nextSibling);
    }}
    link.classList.add('tronclass-dashboard-back-in-sidebar');
  }}
  mountMobileDashboardLink();
  window.addEventListener('resize', mountMobileDashboardLink, {{ passive: true }});
  var mountObserver = new MutationObserver(mountMobileDashboardLink);
  mountObserver.observe(document.body, {{ childList: true, subtree: true }});
  window.setTimeout(function () {{ mountObserver.disconnect(); }}, 8000);
}})();
</script>
"#
    );

    if let Some(index) = html.to_ascii_lowercase().rfind("</body>") {
        html.insert_str(index, &script);
    } else {
        html.push_str(&script);
    }
    html.into_bytes()
}

pub(super) async fn admin_files_list_handler(
    State(state): State<AdminWebState>,
    Query(query): Query<AdminFilesQuery>,
) -> Response {
    let Some(session) = state.authorize(&query.token).await else {
        return unauthorized_response();
    };

    let root = session_materials_root(&session);
    if let Err(e) = std::fs::create_dir_all(&root) {
        return (
            StatusCode::INTERNAL_SERVER_ERROR,
            Json(json!({ "error": super::public_error("建立 materials 目錄失敗：", &e) })),
        )
            .into_response();
    }

    let (files, folders, truncated) = match cached_materials_list(root).await {
        Ok(list) => list,
        Err(resp) => return resp,
    };

    (
        StatusCode::OK,
        Json(json!({
            "is_admin": session.is_admin,
            // UPLOAD_ANY_TYPE_V1（fix39）：允許清單改回 null＝「不限制格式」。
            // UPLOAD_NO_FILE_CAP_V1（fix54）：單檔大小不限（unlimited＝true）；
            // 另外回報硬碟總容量，前端才能說明「只受總容量限制」。
            "max_file_size_mb": null,
            "max_file_size_unlimited": true,
            "max_total_size_mb": MATERIALS_MAX_TOTAL_SIZE / (1024 * 1024),
            "allowed_extensions": null,
            "folders": folders,
            "files": files,
            "truncated": truncated,
            "max_list_entries": MATERIALS_MAX_LIST_ENTRIES,
        })),
    )
        .into_response()
}

pub(super) async fn admin_files_download_handler(
    State(state): State<AdminWebState>,
    headers: HeaderMap,
    Query(query): Query<AdminFilesQuery>,
) -> Response {
    let Some(session) = state.authorize(&query.token).await else {
        return unauthorized_response();
    };
    if let Err(response) =
        validate_optional_admin_text(query.path.as_deref(), ADMIN_MAX_PATH_BYTES, "path")
    {
        return response;
    }

    let Some(rel) = query
        .path
        .as_deref()
        .and_then(safe_relative_path)
        .filter(|p| !p.as_os_str().is_empty())
    else {
        return (
            StatusCode::BAD_REQUEST,
            Json(json!({ "error": "invalid path" })),
        )
            .into_response();
    };

    let root = session_materials_root(&session);
    let full_path = match secure_existing_material_path_response(&root, &rel, "file not found") {
        Ok(path) => path,
        Err(response) => return response,
    };
    if !full_path.is_file() {
        return (
            StatusCode::NOT_FOUND,
            Json(json!({ "error": "file not found" })),
        )
            .into_response();
    }

    stream_material_file_response(
        full_path,
        "attachment",
        None,
        "讀取檔案失敗",
        "建立下載回應失敗",
        // RANGE_STREAM_V1：下載也能分段／續傳。
        headers.get(header::RANGE),
        headers.get(header::IF_NONE_MATCH),
    )
    .await
}

/// 可在瀏覽器內直接預覽的副檔名 —— **單一來源**。
///
/// 前端 `static/files.html` 的 `IMAGE_/VIDEO_/AUDIO_/TEXT_/OFFICE_/LEGACY_OFFICE_PREVIEW_EXTS`
/// 六份清單聯集必須與這裡一致；兩邊不同步時會出現「按了預覽卻收到 400」
/// （舊版 gif/bmp/webp 就是這樣壞掉的）。`tools/check_src.py` 會自動比對兩者。
///
/// # NO_LIBREOFFICE_PREVIEW_V1
/// 這裡的每一種格式都不需要伺服器轉檔，因此系統完全不依賴 LibreOffice：
///
/// | 類別 | 格式 | 渲染方式 |
/// |---|---|---|
/// | 圖片 | jpg/png/gif/bmp/webp/avif/ico/svg | 瀏覽器原生 `<img>` |
/// | 文件 | pdf | PDF.js（Firefox 同款，canvas 逐頁） |
/// | 影音 | mp4/webm/mov/m4v、mp3/wav/ogg/m4a/flac | 瀏覽器原生 `<video>`/`<audio>` |
/// | 純文字 | txt/md/log/csv/json/yaml/… | 前端 `<pre>` 或表格（經 `esc()` 跳脫） |
/// | Office 現代 | docx/pptx/xlsx/odf/rtf | 前端 office-view.js 本機解析（單一 container、無 LibreOffice） |
/// | Office 舊二進位 | doc/ppt/xls | 無純 JS 解析器→Office Online（需對外可達）或下載 |
pub(super) const PREVIEWABLE_EXTS: &[&str] = &[
    // 圖片
    "jpg", "jpeg", "png", "gif", "bmp", "webp", "avif", "ico", "svg",
    // 文件
    "pdf",
    // 影片
    "mp4", "webm", "mov", "m4v",
    // 音訊
    "mp3", "wav", "ogg", "m4a", "flac",
    // 純文字 / 資料 / 程式碼
    "txt", "text", "md", "markdown", "log", "csv", "tsv", "json", "xml", "yaml",
    "yml", "ini", "conf", "cfg", "srt", "vtt", "toml", "sql", "sh", "rs", "js",
    "ts", "jsx", "tsx", "css", "py", "java", "c", "h", "cpp", "hpp", "go", "php",
    // HTML 原始碼：只當純文字顯示，見 material_content_type 的說明
    "html", "htm",
    // Internet Shortcut：前端讀取內容的 URL= 後直接跳轉（URL_SHORTCUT_V1）
    "url",
    // Office（前端本機解析）
    "docx", "pptx", "xlsx", "odt", "ods", "odp", "rtf",
    // 舊二進位 Office：僅回原始位元組，前端顯示下載提示
    "doc", "ppt", "xls",
];

/// 副檔名是否可預覽。傳入值須已轉小寫。
pub(super) fn is_previewable_ext(ext: &str) -> bool {
    PREVIEWABLE_EXTS.contains(&ext)
}

// ─── OFFICE_ONLINE_V1（OneDrive 同款線上檢視）─────────────────────────────
// 舊版二進位 Office（.doc/.ppt/.xls）本機無法解析，改交給 Microsoft Office
// Online 檢視器。檢視器會「從微軟伺服器」抓取 src URL，因此檔案必須有一個
// 公開、有時效、防竄改的 URL。我們用 HMAC-SHA256 簽 {path|exp} 產生
// `/pub/office?path=&exp=&sig=`，過期或竄改即失效。不碰 LibreOffice。
//
// 安全模型：
// - 連結 TTL 僅 15 分鐘，且只簽「特定 path」，不能列舉其他檔案。
// - `/pub/office` 不帶任何 session/cookie 驗證，純靠簽章；黑名單 IP 仍會在外層
//   middleware 被擋。
// - 未設環境變數時用进程內隨機金鑰：重啟後舊連結失效（可接受，TTL 很短）。
const OFFICE_EMBED_TTL_SECS: u64 = 15 * 60;

/// 可交給 Office Online 的副檔名（微軟檢視器支援舊版與 OOXML）。
const OFFICE_ONLINE_EXTS: &[&str] = &["doc", "ppt", "xls", "docx", "pptx", "xlsx"];

static OFFICE_PREVIEW_SECRET: once_cell::sync::Lazy<String> = once_cell::sync::Lazy::new(|| {
    // .ok() 把 Result 轉 Option，才能接 map/filter/unwrap_or_else。
    if let Ok(v) = std::env::var("TRONCLASS_OFFICE_PREVIEW_SECRET") {
        let v = v.trim().to_string();
        if !v.is_empty() {
            return v;
        }
    }
    // SHARE_SECRET_PERSIST_V1: 沒環境變數時把隨機金鑰「持久化到 config/」，
    // 否則每次部署/重啟會換金鑰，導致先前核發的分享連結（含 Office Online 的
    // src 簽章）全部失效（微軟抓 /pub/office 拿 403 → 「An error occurred」）。
    let path = std::path::Path::new("config/office_preview.secret");
    if let Ok(existing) = std::fs::read_to_string(path) {
        let existing = existing.trim().to_string();
        if !existing.is_empty() {
            return existing;
        }
    }
    let mut b = [0u8; 32];
    // UNWRAP_SWEEP_V1：getrandom 失敗（極罕見，例如 /dev/urandom 不可讀）時
    // 退回 rand::random，不讓整個 Lazy 初始化 panic。
    if let Err(e) = getrandom::getrandom(&mut b) {
        tracing::warn!(error = %e, "getrandom 失敗，office preview 金鑰改用 rand 產生");
        b = rand::random::<[u8; 32]>();
    }
    let secret = hex::encode(b);
    // ATOMIC_WRITE_V1：HMAC 金鑰，權限 0600 且原子落盤（半截金鑰 = 所有分享連結失效）。
    if let Err(e) = crate::atomic_write::write_atomic_with_mode(path, &secret, 0o600) {
        tracing::warn!("無法持久化 office preview 金鑰，重啟後舊分享連結將失效：{e}");
    }
    secret
});

fn office_now_secs() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_secs())
        .unwrap_or(0)
}

fn office_sig(path: &str, exp: u64) -> String {
    let mut mac = Hmac::<Sha256>::new_from_slice(OFFICE_PREVIEW_SECRET.as_bytes())
        .expect("HMAC accepts any key length");
    mac.update(format!("office-preview|{path}|{exp}").as_bytes());
    hex::encode(mac.finalize().into_bytes())
}

fn pct(value: &str) -> String {
    // SHARE_LINK_MOBILE_V1: 空格用 %20 而非 '+'。form 編碼的 '+' 在手機訊息
    // App（LINE 等）點按/轉傳時常被轉成空格或截斷，導致 path 與簽章對不上。
    url::form_urlencoded::byte_serialize(value.as_bytes())
        .collect::<String>()
        .replace('+', "%20")
}

// Legacy sharing and short-lived Office embedding use distinct HMAC purposes.
// P0: Different purpose from legacy public sharing. Old Office-only URLs expire on upgrade.
fn office_embed_sig(path: &str, exp: u64) -> String {
    let mut mac = Hmac::<Sha256>::new_from_slice(OFFICE_PREVIEW_SECRET.as_bytes())
        .expect("HMAC accepts any key length");
    mac.update(format!("office-embed-v2|{path}|{exp}").as_bytes());
    hex::encode(mac.finalize().into_bytes())
}

fn verify_office_embed_sig(path: &str, exp: u64, sig: &str) -> bool {
    hex::decode(sig)
        .map(|raw| {
            let mut mac = Hmac::<Sha256>::new_from_slice(OFFICE_PREVIEW_SECRET.as_bytes())
                .expect("HMAC accepts any key length");
            mac.update(format!("office-embed-v2|{path}|{exp}").as_bytes());
            mac.verify_slice(&raw).is_ok()
        })
        .unwrap_or(false)
}

fn verify_office_sig(path: &str, exp: u64, sig: &str) -> bool {
    hex::decode(sig)
        .map(|raw| {
            let mut mac = Hmac::<Sha256>::new_from_slice(OFFICE_PREVIEW_SECRET.as_bytes())
                .expect("HMAC accepts any key length");
            mac.update(format!("office-preview|{path}|{exp}").as_bytes());
            mac.verify_slice(&raw).is_ok()
        })
        .unwrap_or(false)
}

/// 已登入後台：為單一檔案核發「限時簽章公開連結」（相對路徑）。
/// 絕對 URL 由前端以 `location.origin` 組出（後台 Host header 在 Pterodactyl/
/// Tunnel 後是容器內部位址，後端猜的 host 微軟抓不到 → 空白）。簽章只綁
/// path+exp，不含 host，故前端組 host 不影響安全。
pub(super) async fn admin_files_office_embed_handler(
    State(state): State<AdminWebState>,
    Query(query): Query<AdminFilesQuery>,
) -> Response {
    let Some(_session) = state.authorize(&query.token).await else {
        return unauthorized_response();
    };
    let Some(rel) = query
        .path
        .as_deref()
        .and_then(safe_relative_path)
        .filter(|p| !p.as_os_str().is_empty())
    else {
        return (StatusCode::BAD_REQUEST, Json(json!({ "error": "invalid path" }))).into_response();
    };
    let rel_str = rel.to_string_lossy().into_owned();
    let ext = rel
        .extension()
        .and_then(|v| v.to_str())
        .unwrap_or_default()
        .to_ascii_lowercase();
    if !OFFICE_ONLINE_EXTS.contains(&ext.as_str()) {
        return (
            StatusCode::BAD_REQUEST,
            Json(json!({ "error": "此格式不支援線上 Office 檢視" })),
        )
            .into_response();
    }
    let full = match secure_existing_material_path_response(&materials_root(), &rel, "not found") {
        Ok(path) => path, Err(response) => return response,
    };
    if !full.is_file() { return bad_request_response("只能預覽檔案"); }
    let exp = office_now_secs() + OFFICE_EMBED_TTL_SECS;
    let sig = office_embed_sig(&rel_str, exp);
    let public_path = format!("/pub/office?path={}&exp={exp}&sig={sig}", pct(&rel_str));
    (StatusCode::OK, Json(json!({ "public_path": public_path }))).into_response()
}

// SHARE_V1: 分享連結時效 7 天（比 Office 內嵌的 15 分鐘長，適合給人點開預覽）。
const SHARE_TTL_SECS: u64 = 7 * 24 * 60 * 60;

/// 已登入後台：核發「免登入、可預覽」的公開分享連結（/pub/share?path=&exp=&sig=）。
/// 簽章只綁 path+exp，時效內任何人點開都能預覽、不能列舉其他檔案。
// SHARE_ADMIN_V1: 已發出分享連結的記錄（檔案型 config/share_links.jsonl，免改 DB schema）。
// SHARE_V2: 新式分享連結（帶 sid）才會寫入下列欄位；舊紀錄反序列化後為預設值，
// 行為與舊版完全相同（v1 簽章、無密碼、無次數上限、無存取紀錄）。
#[derive(serde::Serialize, serde::Deserialize, Clone)]
pub(super) struct ShareLinkRecord {
    pub path: String,
    pub exp: i64,
    pub created: i64,
    #[serde(default)]
    pub revoked: bool,
    #[serde(default)]
    pub sid: String,
    // Argon2id PHC 字串；None 代表無密碼。
    #[serde(default)]
    pub password_hash: Option<String>,
    // 預覽頁開啟次數上限；None 代表不限。
    #[serde(default)]
    pub max_views: Option<u32>,
    #[serde(default)]
    pub views: u32,
    #[serde(default)]
    pub access: Vec<ShareAccessEntry>,
}

#[derive(serde::Serialize, serde::Deserialize, Clone)]
pub(super) struct ShareAccessEntry {
    pub time: i64,
    pub ip: String,
    pub ua: String,
    // view / download / unlock_ok / unlock_fail / blocked_limit
    pub action: String,
}

const SHARE_ACCESS_LOG_MAX: usize = 200;
const SHARE_TTL_CHOICES: [u64; 5] = [3600, 86_400, 259_200, 604_800, 2_592_000];
const SHARE_PASSWORD_MIN_CHARS: usize = 12;
const SHARE_PASSWORD_MAX_CHARS: usize = 64;
const SHARE_MAX_VIEWS_LIMIT: u32 = 10_000;
const SHARE_UNLOCK_RATE_LIMIT: u32 = 10;

fn share_links_file() -> std::path::PathBuf {
    std::path::Path::new("config/share_links.jsonl").to_path_buf()
}

static SHARE_LINKS: once_cell::sync::Lazy<std::sync::Mutex<Vec<ShareLinkRecord>>> =
    once_cell::sync::Lazy::new(|| {
        let mut v = Vec::new();
        if let Ok(text) = std::fs::read_to_string(share_links_file()) {
            for line in text.lines() {
                let line = line.trim();
                if line.is_empty() {
                    continue;
                }
                if let Ok(rec) = serde_json::from_str::<ShareLinkRecord>(line) {
                    v.push(rec);
                }
            }
        }
        std::sync::Mutex::new(v)
    });

fn persist_share_links(list: &[ShareLinkRecord]) -> bool {
    let mut out = String::new();
    for r in list {
        if let Ok(s) = serde_json::to_string(r) {
            out.push_str(&s);
            out.push('\n');
        }
    }
    let path = share_links_file();
    // ATOMIC_WRITE_V1
    if let Err(e) = crate::atomic_write::write_atomic(path, out) {
        tracing::warn!("無法寫入 share_links.jsonl：{e}");
        return false;
    }
    true
}

fn record_share_link(path: &str, exp: i64) {
    if let Ok(mut list) = SHARE_LINKS.lock() {
        if list.iter().any(|r| r.path == path && r.exp == exp) {
            return;
        }
        list.push(ShareLinkRecord {
            path: path.to_string(),
            exp,
            created: office_now_secs() as i64,
            revoked: false,
            sid: String::new(),
            password_hash: None,
            max_views: None,
            views: 0,
            access: Vec::new(),
        });
        persist_share_links(&list);
    }
}

fn revoke_share_link(path: &str, exp: i64) -> bool {
    if let Ok(mut list) = SHARE_LINKS.lock() {
        let mut changed = false;
        for r in list.iter_mut() {
            if r.sid.is_empty() && r.path == path && r.exp == exp && !r.revoked {
                r.revoked = true;
                changed = true;
            }
        }
        if changed && !persist_share_links(&list) { return false; }
        changed
    } else {
        false
    }
}

// SHARE_V1 紀錄（無 sid）才以 path+exp 比對，避免與 SHARE_V2 紀錄互相影響。
fn is_share_revoked(path: &str, exp: i64) -> bool {
    SHARE_LINKS
        .lock()
        .map(|l| {
            !l.iter()
                .any(|r| r.sid.is_empty() && r.path == path && r.exp == exp && !r.revoked)
        })
        .unwrap_or(true)
}

// SHARE_V2: 新式分享連結（帶 sid）。簽章綁定 sid，使用者無法移除 sid 來繞過
// 密碼或次數限制（移除後會變成 v1 驗證，而 v1 簽章不涵蓋 sid，因此會失敗）。
fn share_sig_v2(path: &str, exp: u64, sid: &str) -> String {
    let mut mac = Hmac::<Sha256>::new_from_slice(OFFICE_PREVIEW_SECRET.as_bytes())
        .expect("HMAC accepts any key length");
    mac.update(format!("share-v2|{path}|{exp}|{sid}").as_bytes());
    hex::encode(mac.finalize().into_bytes())
}

fn verify_share_sig_v2(path: &str, exp: u64, sid: &str, sig: &str) -> bool {
    hex::decode(sig)
        .map(|raw| {
            let mut mac = Hmac::<Sha256>::new_from_slice(OFFICE_PREVIEW_SECRET.as_bytes())
                .expect("HMAC accepts any key length");
            mac.update(format!("share-v2|{path}|{exp}|{sid}").as_bytes());
            mac.verify_slice(&raw).is_ok()
        })
        .unwrap_or(false)
}

/// 密碼解鎖 cookie 的值：綁定 sid 與 exp，由伺服器金鑰產生，不含密碼本身。
fn share_unlock_token(sid: &str, exp: u64) -> String {
    let mut mac = Hmac::<Sha256>::new_from_slice(OFFICE_PREVIEW_SECRET.as_bytes())
        .expect("HMAC accepts any key length");
    mac.update(format!("share-unlock|{sid}|{exp}").as_bytes());
    hex::encode(mac.finalize().into_bytes())
}

fn share_unlock_cookie_name(sid: &str) -> String {
    format!("share_unlock_{sid}")
}

/// sid 只接受 32 位十六進位（由伺服器產生），避免被拿來當 cookie 名稱或查詢注入。
fn share_sid_is_valid(sid: &str) -> bool {
    sid.len() == 32 && sid.bytes().all(|b| b.is_ascii_hexdigit())
}

fn new_share_sid() -> String {
    use argon2::password_hash::rand_core::RngCore;
    let mut buf = [0u8; 16];
    argon2::password_hash::rand_core::OsRng.fill_bytes(&mut buf);
    hex::encode(buf)
}

fn share_cookie_value(headers: &HeaderMap, want: &str) -> Option<String> {
    let cookies = headers.get(header::COOKIE)?.to_str().ok()?;
    for pair in cookies.split(';') {
        let Some((name, value)) = pair.trim().split_once('=') else {
            continue;
        };
        if name.trim() == want && !value.trim().is_empty() {
            return Some(value.trim().to_string());
        }
    }
    None
}

fn share_snapshot_by_sid(sid: &str) -> Option<ShareLinkRecord> {
    let list = SHARE_LINKS.lock().ok()?;
    let found = list.iter().find(|r| !r.sid.is_empty() && r.sid == sid).cloned();
    found
}

fn share_push_entry(rec: &mut ShareLinkRecord, ip: &str, ua: &str, action: &str) {
    rec.access.push(ShareAccessEntry {
        time: office_now_secs() as i64,
        ip: sanitize_log_field(ip, 64),
        ua: sanitize_log_field(ua, 160),
        action: action.to_string(),
    });
    let overflow = rec.access.len().saturating_sub(SHARE_ACCESS_LOG_MAX);
    if overflow > 0 {
        rec.access.drain(0..overflow);
    }
}

fn share_access_append(sid: &str, ip: &str, ua: &str, action: &str) {
    let Ok(mut list) = SHARE_LINKS.lock() else {
        return;
    };
    let Some(i) = list.iter().position(|r| !r.sid.is_empty() && r.sid == sid) else {
        return;
    };
    share_push_entry(&mut list[i], ip, ua, action);
    persist_share_links(&list);
}

/// 計算一次「開啟預覽頁」。回傳 false 代表已達次數上限（會記錄 blocked_limit，不再計數）。
fn share_count_view(sid: &str, ip: &str, ua: &str) -> bool {
    let Ok(mut list) = SHARE_LINKS.lock() else {
        return false;
    };
    let Some(i) = list.iter().position(|r| !r.sid.is_empty() && r.sid == sid) else {
        return false;
    };
    let limit_hit = list[i].max_views.is_some_and(|max| list[i].views >= max);
    if limit_hit {
        share_push_entry(&mut list[i], ip, ua, "blocked_limit");
    } else {
        list[i].views = list[i].views.saturating_add(1);
        share_push_entry(&mut list[i], ip, ua, "view");
    }
    persist_share_links(&list) && !limit_hit
}

fn revoke_share_by_sid(sid: &str) -> bool {
    let Ok(mut list) = SHARE_LINKS.lock() else {
        return false;
    };
    let Some(i) = list.iter().position(|r| !r.sid.is_empty() && r.sid == sid) else {
        return false;
    };
    if list[i].revoked {
        return false;
    }
    list[i].revoked = true;
    persist_share_links(&list)
}

/// 分享連結的公開網址（前端直接使用，不必再自行組 sig）。
fn share_public_path(rec: &ShareLinkRecord) -> String {
    let exp = rec.exp as u64;
    if rec.sid.is_empty() {
        let sig = office_sig(&rec.path, exp);
        format!("/pub/share?path={}&exp={exp}&sig={sig}", pct(&rec.path))
    } else {
        let sig = share_sig_v2(&rec.path, exp, &rec.sid);
        format!(
            "/pub/share?path={}&exp={exp}&sig={sig}&sid={}",
            pct(&rec.path),
            rec.sid
        )
    }
}

// 管理員：列出所有分享連結（含伺服器端重算的 sig，前端組出完整網址 + QR）。
// SHARE_ADMIN_V1: 以 session_token(headers+query) 認證，支援 HttpOnly cookie。
pub(super) async fn admin_shares_list_handler(
    State(state): State<AdminWebState>,
    headers: HeaderMap,
    Query(query): Query<AdminQuery>,
) -> Response {
    let token = session_token(&headers, &query.token);
    let Some(session) = state.authorize(&token).await else {
        return unauthorized_response();
    };
    if !session.is_admin {
        return (StatusCode::FORBIDDEN, Json(json!({ "error": "admin only" }))).into_response();
    }
    // Snapshot under lock, then check the filesystem outside the mutex.
    let records = SHARE_LINKS.lock().map(|list| list.clone()).unwrap_or_default();
    let root = materials_root();
    let items: Vec<serde_json::Value> = tokio::task::spawn_blocking(move || {
            records.iter()
                .map(|r| {
                    // SHARE_V2 統計：views／max_views／has_password／last_access，
                    // 以及最近 50 筆存取紀錄（新到舊）。舊紀錄這些欄位為預設值。
                    let access: Vec<serde_json::Value> = r
                        .access
                        .iter()
                        .rev()
                        .take(50)
                        .map(|a| {
                            json!({
                                "time": a.time,
                                "ip": a.ip,
                                "ua": a.ua,
                                "action": a.action,
                            })
                        })
                        .collect();
                    let target_state = match safe_relative_path(&r.path).filter(|p| !p.as_os_str().is_empty()) {
                        Some(path) => match secure_existing_material_path(&root, &path).and_then(std::fs::metadata) {
                            Ok(meta) if meta.is_file() => "present",
                            Ok(_) => "missing",
                            Err(e) if e.kind() == std::io::ErrorKind::NotFound => "missing",
                            Err(_) => "unknown",
                        },
                        None => "unknown",
                    };
                    json!({
                        "target_state": target_state,
                        "path": r.path,
                        "exp": r.exp,
                        "created": r.created,
                        "revoked": r.revoked,
                        "sig": if r.sid.is_empty() { office_sig(&r.path, r.exp as u64) } else { share_sig_v2(&r.path, r.exp as u64, &r.sid) },
                        "sid": r.sid,
                        "public_path": share_public_path(r),
                        "has_password": r.password_hash.is_some(),
                        "max_views": r.max_views,
                        "views": r.views,
                        "last_access": r.access.last().map(|a| a.time),
                        "access_total": r.access.len(),
                        "access": access,
                    })
                })
                .collect()
        }).await.unwrap_or_default();
    (StatusCode::OK, Json(json!({ "items": items }))).into_response()
}

#[derive(Debug, Deserialize)]
pub(super) struct RevokeShareRequest {
    #[serde(default)]
    path: String,
    #[serde(default)]
    exp: i64,
    // SHARE_V2: 有 sid 時以 sid 精準撤銷（同一檔案、同一到期時間的多條連結不會互相誤傷）。
    #[serde(default)]
    sid: String,
}

// 管理員：撤銷指定分享連結。
pub(super) async fn admin_shares_revoke_handler(
    State(state): State<AdminWebState>,
    headers: HeaderMap,
    Query(query): Query<AdminQuery>,
    Json(body): Json<RevokeShareRequest>,
) -> Response {
    let token = session_token(&headers, &query.token);
    let Some(session) = state.authorize(&token).await else {
        return unauthorized_response();
    };
    if !session.is_admin {
        return (StatusCode::FORBIDDEN, Json(json!({ "error": "admin only" }))).into_response();
    }
    let changed = if !body.sid.is_empty() {
        revoke_share_by_sid(&body.sid)
    } else {
        revoke_share_link(&body.path, body.exp)
    };
    (StatusCode::OK, Json(json!({ "revoked": changed }))).into_response()
}

pub(super) async fn admin_files_share_link_handler(
    State(state): State<AdminWebState>,
    Query(query): Query<AdminFilesQuery>,
) -> Response {
    let Some(session) = state.authorize(&query.token).await else {
        return unauthorized_response();
    };
    let Some(rel) = query
        .path
        .as_deref()
        .and_then(safe_relative_path)
        .filter(|p| !p.as_os_str().is_empty())
    else {
        return (StatusCode::BAD_REQUEST, Json(json!({ "error": "invalid path" }))).into_response();
    };
    let rel_str = rel.to_string_lossy().into_owned();
    let exp = office_now_secs() + SHARE_TTL_SECS;
    let root = session_materials_root(&session);
    let path = match secure_existing_material_path_response(&root, &rel, "file not found") {
        Ok(path) => path, Err(response) => return response,
    };
    if !path.is_file() { return bad_request_response("只能分享檔案"); }
    let record = ShareLinkRecord {
        path: rel_str, exp: exp as i64, created: office_now_secs() as i64,
        revoked: false, sid: new_share_sid(), password_hash: None,
        max_views: None, views: 0, access: Vec::new(),
    };
    let public_path = share_public_path(&record);
    let Ok(mut list) = SHARE_LINKS.lock() else {
        return (StatusCode::SERVICE_UNAVAILABLE, "share storage unavailable").into_response();
    };
    list.push(record);
    if !persist_share_links(&list) { list.pop(); return (StatusCode::SERVICE_UNAVAILABLE, "share storage unavailable").into_response(); }
    (StatusCode::OK, Json(json!({ "public_path": public_path }))).into_response()
}

#[derive(Debug, Deserialize)]
pub(super) struct AdminShareCreateRequest {
    #[serde(default)]
    path: String,
    // 有效期秒數；0 代表預設 7 天，其餘只接受 SHARE_TTL_CHOICES。
    #[serde(default)]
    ttl_secs: u64,
    // 空字串代表無密碼；否則 12–64 字元。
    #[serde(default)]
    password: String,
    // 0 代表不限；否則 1–SHARE_MAX_VIEWS_LIMIT。
    #[serde(default)]
    max_views: u32,
}

fn bad_request_response(message: &str) -> Response {
    (StatusCode::BAD_REQUEST, Json(json!({ "error": message }))).into_response()
}

fn material_rel_string(path: &std::path::Path) -> String {
    path.to_string_lossy().replace('\\', "/")
}

// SHARE_V2: 建立可自訂有效期／密碼／檢視次數上限的分享連結（新端點；舊 share-link 保留原行為）。
// 密碼只放在 JSON body（不進 query string、不進日誌），伺服器僅保存 Argon2id 雜湊。
pub(super) async fn admin_files_share_link2_handler(
    State(state): State<AdminWebState>,
    headers: HeaderMap,
    Query(query): Query<AdminQuery>,
    Json(req): Json<AdminShareCreateRequest>,
) -> Response {
    let token = session_token(&headers, &query.token);
    let Some(session) = state.authorize(&token).await else {
        return unauthorized_response();
    };
    if let Err(response) = validate_admin_text(&req.path, ADMIN_MAX_PATH_BYTES, "path") {
        return response;
    }
    let Some(rel) = safe_relative_path(&req.path).filter(|p| !p.as_os_str().is_empty()) else {
        return bad_request_response("invalid path");
    };
    let ttl = if req.ttl_secs == 0 {
        SHARE_TTL_SECS
    } else if SHARE_TTL_CHOICES.contains(&req.ttl_secs) {
        req.ttl_secs
    } else {
        return bad_request_response("有效期不在允許範圍內");
    };
    let password_chars = req.password.chars().count();
    if password_chars > 0
        && !(SHARE_PASSWORD_MIN_CHARS..=SHARE_PASSWORD_MAX_CHARS).contains(&password_chars)
    {
        return bad_request_response("分享密碼需為 12–64 個字元（留空代表不設密碼）");
    }
    if req.max_views > SHARE_MAX_VIEWS_LIMIT {
        return bad_request_response("檢視次數上限需介於 1–10000（0 代表不限）");
    }
    let max_views = if req.max_views == 0 { None } else { Some(req.max_views) };

    let root = session_materials_root(&session);
    let path = match secure_existing_material_path_response(&root, &rel, "file not found") {
        Ok(path) => path,
        Err(response) => return response,
    };
    if !path.is_file() {
        return bad_request_response("只能分享檔案");
    }
    let rel_str = rel.to_string_lossy().into_owned();

    let password_hash = if password_chars == 0 {
        None
    } else {
        let password = req.password.clone();
        match tokio::task::spawn_blocking(move || {
            crate::dashboard_auth::hash_share_password(&password)
        })
        .await
        {
            Ok(Ok(hash)) => Some(hash),
            _ => {
                return (
                    StatusCode::INTERNAL_SERVER_ERROR,
                    Json(json!({ "error": "分享密碼處理失敗" })),
                )
                    .into_response()
            }
        }
    };

    let now = office_now_secs();
    let exp = now + ttl;
    let sid = new_share_sid();
    let has_password = password_hash.is_some();
    let record = ShareLinkRecord {
        path: rel_str,
        exp: exp as i64,
        created: now as i64,
        revoked: false,
        sid: sid.clone(),
        password_hash,
        max_views,
        views: 0,
        access: Vec::new(),
    };
    let public_path = share_public_path(&record);
    match SHARE_LINKS.lock() {
        Ok(mut list) => {
            list.push(record);
            if !persist_share_links(&list) { list.pop(); return (StatusCode::SERVICE_UNAVAILABLE, "share storage unavailable").into_response(); }
        }
        Err(_) => {
            return (
                StatusCode::INTERNAL_SERVER_ERROR,
                Json(json!({ "error": "分享紀錄寫入失敗" })),
            )
                .into_response()
        }
    }
    crate::logs::record_audit(
        "web",
        &session.account_id,
        "material_share",
        None,
        Some(req.path.as_str()),
        format!(
            "建立分享連結（有效 {ttl} 秒{}{}）",
            if has_password { "，含密碼" } else { "" },
            max_views
                .map(|m| format!("，檢視上限 {m}"))
                .unwrap_or_default()
        ),
    );
    (
        StatusCode::OK,
        Json(json!({
            "public_path": public_path,
            "sid": sid,
            "exp": exp,
            "has_password": has_password,
            "max_views": max_views,
        })),
    )
        .into_response()
}

#[derive(Debug, Deserialize)]
pub(super) struct AdminFileRenameRequest {
    #[serde(default)]
    path: String,
    #[serde(default)]
    new_name: String,
}

#[derive(Debug, Deserialize)]
pub(super) struct AdminFileMoveRequest {
    #[serde(default)]
    path: String,
    // 目的資料夾的相對路徑；空字串代表教材根目錄。
    #[serde(default)]
    dest_folder: String,
}

// MATERIAL_ITEM_NAME_V1: 改名的名稱規則（只允許單一路徑段，防路徑穿越與跨平台問題）。
fn validate_material_item_name(raw: &str) -> std::result::Result<String, &'static str> {
    let name = raw.trim();
    if name.is_empty() {
        return Err("名稱不可為空");
    }
    if name.chars().count() > 200 {
        return Err("名稱過長（上限 200 字）");
    }
    if name == "." || name == ".." {
        return Err("名稱不合法");
    }
    if name.chars().any(|c| {
        c.is_control() || matches!(c, '/' | '\\' | ':' | '*' | '?' | '"' | '<' | '>' | '|')
    }) {
        return Err("名稱不可包含 / \\ : * ? \" < > | 或控制字元");
    }
    Ok(name.to_string())
}

// MATERIAL_RENAME_V1: 改名（同一資料夾內）。目標已存在一律回 409，不覆蓋。
pub(super) async fn admin_files_rename_handler(
    State(state): State<AdminWebState>,
    headers: HeaderMap,
    Query(query): Query<AdminQuery>,
    Json(req): Json<AdminFileRenameRequest>,
) -> Response {
    let token = session_token(&headers, &query.token);
    let Some(session) = state.authorize(&token).await else {
        return unauthorized_response();
    };
    if let Err(response) = validate_admin_text(&req.path, ADMIN_MAX_PATH_BYTES, "path") {
        return response;
    }
    let Some(rel) = safe_relative_path(&req.path).filter(|p| !p.as_os_str().is_empty()) else {
        return bad_request_response("invalid path");
    };
    let new_name = match validate_material_item_name(&req.new_name) {
        Ok(name) => name,
        Err(message) => return bad_request_response(message),
    };
    let root = session_materials_root(&session);
    let src = match secure_existing_material_path_response(&root, &rel, "file not found") {
        Ok(path) => path,
        Err(response) => return response,
    };
    let Some(parent) = src.parent().map(std::path::Path::to_path_buf) else {
        return bad_request_response("invalid path");
    };
    let old_name = src
        .file_name()
        .and_then(|v| v.to_str())
        .unwrap_or_default()
        .to_string();
    let rel_parent = rel
        .parent()
        .map(std::path::Path::to_path_buf)
        .unwrap_or_default();
    let new_rel = rel_parent.join(&new_name);
    let new_rel_str = material_rel_string(&new_rel);
    let old_rel_str = material_rel_string(&rel);
    if old_name == new_name {
        return (StatusCode::OK, Json(json!({ "ok": true, "path": new_rel_str }))).into_response();
    }
    let dst = parent.join(&new_name);
    // symlink_metadata 會把懸空符號連結也視為「已存在」，避免被覆寫。
    if std::fs::symlink_metadata(&dst).is_ok() {
        return (
            StatusCode::CONFLICT,
            Json(json!({ "error": "同名項目已存在" })),
        )
            .into_response();
    }
    let is_dir = src.is_dir();
    let size = if is_dir {
        0
    } else {
        std::fs::metadata(&src).map(|m| m.len()).unwrap_or(0)
    };
    let folder = material_rel_string(&rel_parent);
    match tokio::fs::rename(&src, &dst).await {
        Ok(()) => {
            record_material_event(
                &state,
                &session.account_id,
                "rename",
                &new_rel_str,
                &folder,
                &new_name,
                size,
                "success",
                &format!("material_rename_history:from={old_rel_str}"),
            )
            .await;
            invalidate_materials_list_cache().await;
            invalidate_materials_usage_cache().await;
            crate::logs::record_audit(
                "web",
                &session.account_id,
                "material_rename",
                None,
                Some(old_rel_str.as_str()),
                format!("改名為 {new_name}"),
            );
            (StatusCode::OK, Json(json!({ "ok": true, "path": new_rel_str }))).into_response()
        }
        Err(e) => (
            StatusCode::INTERNAL_SERVER_ERROR,
            Json(json!({ "error": super::public_error("改名失敗：", &e) })),
        )
            .into_response(),
    }
}

// MATERIAL_MOVE_V1: 移動檔案／資料夾到既有的目的資料夾。
// 規則：目的地必須是既有目錄（空字串 = 根目錄）；目標同名一律 409；
// 資料夾不可移入自己或其子資料夾；所有路徑都經 secure_existing_material_path 檢查。
pub(super) async fn admin_files_move_handler(
    State(state): State<AdminWebState>,
    headers: HeaderMap,
    Query(query): Query<AdminQuery>,
    Json(req): Json<AdminFileMoveRequest>,
) -> Response {
    let token = session_token(&headers, &query.token);
    let Some(session) = state.authorize(&token).await else {
        return unauthorized_response();
    };
    if let Err(response) = validate_admin_text(&req.path, ADMIN_MAX_PATH_BYTES, "path") {
        return response;
    }
    let Some(rel) = safe_relative_path(&req.path).filter(|p| !p.as_os_str().is_empty()) else {
        return bad_request_response("invalid path");
    };
    let root = session_materials_root(&session);
    let src = match secure_existing_material_path_response(&root, &rel, "file not found") {
        Ok(path) => path,
        Err(response) => return response,
    };

    let dest_rel: std::path::PathBuf = if req.dest_folder.trim().is_empty() {
        std::path::PathBuf::new()
    } else {
        if let Err(response) =
            validate_admin_text(&req.dest_folder, ADMIN_MAX_PATH_BYTES, "dest_folder")
        {
            return response;
        }
        match safe_relative_path(&req.dest_folder) {
            Some(path) => path,
            None => return bad_request_response("invalid dest_folder"),
        }
    };
    let dest_dir = if dest_rel.as_os_str().is_empty() {
        match root.canonicalize() {
            Ok(path) => path,
            Err(_) => return bad_request_response("目的資料夾不存在"),
        }
    } else {
        match secure_existing_material_path_response(&root, &dest_rel, "folder not found") {
            Ok(path) => path,
            Err(response) => return response,
        }
    };
    if !dest_dir.is_dir() {
        return bad_request_response("目的地不是資料夾");
    }
    let is_dir = src.is_dir();
    if is_dir && dest_dir.starts_with(&src) {
        return bad_request_response("不能移動到自己或其子資料夾");
    }
    let Some(name) = src.file_name().map(std::ffi::OsStr::to_os_string) else {
        return bad_request_response("invalid path");
    };
    if src.parent() == Some(dest_dir.as_path()) {
        return bad_request_response("項目已在該資料夾中");
    }
    let dst = dest_dir.join(&name);
    if std::fs::symlink_metadata(&dst).is_ok() {
        return (
            StatusCode::CONFLICT,
            Json(json!({ "error": "目的資料夾已有同名項目" })),
        )
            .into_response();
    }
    let name_str = name.to_string_lossy().into_owned();
    let new_rel = dest_rel.join(&name_str);
    let new_rel_str = material_rel_string(&new_rel);
    let old_rel_str = material_rel_string(&rel);
    let folder = material_rel_string(&dest_rel);
    let size = if is_dir {
        0
    } else {
        std::fs::metadata(&src).map(|m| m.len()).unwrap_or(0)
    };
    match tokio::fs::rename(&src, &dst).await {
        Ok(()) => {
            record_material_event(
                &state,
                &session.account_id,
                "move",
                &new_rel_str,
                &folder,
                &name_str,
                size,
                "success",
                &format!("material_move_history:from={old_rel_str}"),
            )
            .await;
            invalidate_materials_list_cache().await;
            invalidate_materials_usage_cache().await;
            crate::logs::record_audit(
                "web",
                &session.account_id,
                "material_move",
                None,
                Some(old_rel_str.as_str()),
                format!("移動到 {}", if folder.is_empty() { "/" } else { folder.as_str() }),
            );
            (StatusCode::OK, Json(json!({ "ok": true, "path": new_rel_str }))).into_response()
        }
        Err(e) => (
            StatusCode::INTERNAL_SERVER_ERROR,
            Json(json!({ "error": super::public_error("移動失敗：", &e) })),
        )
            .into_response(),
    }
}

#[derive(Debug, Deserialize)]
pub(super) struct PreviewLogRequest {
    #[serde(default)]
    path: String,
    #[serde(default)]
    ext: String,
    #[serde(default)]
    stage: String,
    #[serde(default)]
    message: String,
}

// PREVIEW_LOG_V1: 前端預覽/解析失敗時呼叫，伺服器以 warn 寫入日誌，
// 讓管理者在 Pterodactyl console 直接看到「哪個檔、哪一步、什麼錯」。
pub(super) async fn admin_files_preview_log_handler(
    State(state): State<AdminWebState>,
    Query(query): Query<AdminQuery>,
    Json(body): Json<PreviewLogRequest>,
) -> Response {
    let Some(_session) = state.authorize(&query.token).await else {
        return unauthorized_response();
    };
    tracing::warn!(
        stage = match body.stage.as_str() {
            "load" => "load", "magic" => "magic", "branch" => "branch",
            "local-result" => "local-result", "fail" => "fail", _ => "other",
        },
        "files preview client error"
    );
    (StatusCode::NO_CONTENT, ()).into_response()
}

// PUB_RATE_LIMIT_V1: 公開端點（/pub/share、/pub/office、/pub/preview-log）每 IP
// 固定窗限流，純防灌爆/DoS；HMAC 簽章本身無法暴力破解。
static PUB_RATE_LIMIT: once_cell::sync::Lazy<
    std::sync::Mutex<std::collections::HashMap<String, (u64, u32)>>,
> = once_cell::sync::Lazy::new(|| std::sync::Mutex::new(std::collections::HashMap::new()));

fn pub_rate_exceeded(ip: &str, limit: u32, window_secs: u64) -> bool {
    pub_rate_exceeded_scoped("", ip, limit, window_secs)
}

// SHARE_V2: 分享密碼解鎖使用獨立計數（scope 前綴），避免與一般分享頁請求互相影響。
fn pub_rate_exceeded_scoped(scope: &str, ip: &str, limit: u32, window_secs: u64) -> bool {
    // PUB_RATE_GROUP_KEY_V1（fix120）：原本以原始 IP 字串當鍵——攻擊者在 IPv6
    // 隱私位址空間逐請求輪換，即可無限繞過公開端點限速（分享頁 120/分、
    // 預覽紀錄 10/分），且每次輪換都讓記憶體多長一筆。改成與黑名單／登入節流
    // 同一把尺（IP_BLACKLIST_V6_GROUP_V1）：IPv6 收斂成 /64、IPv4-mapped 先收斂。
    let key = if scope == "unlock-share:" || scope == "unlock-global:" {
        format!("{scope}{ip}")
    } else { format!("{scope}{}", crate::trusted_ip::blacklist_group_key(ip)) };
    let now = office_now_secs();
    let Ok(mut map) = PUB_RATE_LIMIT.lock() else {
        return true;
    };

    if map.len() > 4096 {
        map.retain(|_, (start, _)| now.saturating_sub(*start) < 900);
    }

    if map.len() >= 8192 && !map.contains_key(&key) { return true; }
    let entry = map.entry(key).or_insert((now, 0));
    if now.saturating_sub(entry.0) >= window_secs {
        *entry = (now, 1);
        false
    } else {
        entry.1 = entry.1.saturating_add(1);
        entry.1 > limit
    }
}

fn too_many_requests_response() -> Response {
    (
        StatusCode::TOO_MANY_REQUESTS,
        Json(json!({ "error": "too many requests" })),
    )
        .into_response()
}

// LOG_SANITIZE_V1: 日誌欄位過濾控制字元（含 \n \r \t）並截斷，防 console 注入/灌爆。
fn sanitize_log_field(value: &str, max_chars: usize) -> String {
    value
        .chars()
        .filter(|c| !c.is_control())
        .take(max_chars)
        .collect()
}

// SHARE_V1d: 公開分享頁的用戶端回報端點（免登入）。分享頁把「魔數、分支、錯誤」
// POST 進來，後台以 warn 顯示，用於一次性定位預覽問題。不驗證 session。
pub(super) async fn public_share_log_handler(
    ClientIp(ip): ClientIp,
    Json(body): Json<PreviewLogRequest>,
) -> Response {
    if pub_rate_exceeded_scoped("preview-log:", &ip, 10, 60) {
        return too_many_requests_response();
    }
    tracing::warn!(
        stage = match body.stage.as_str() {
            "load" => "load", "magic" => "magic", "branch" => "branch",
            "local-result" => "local-result", "fail" => "fail", _ => "other",
        },
        "share page client report"
    );
    (StatusCode::NO_CONTENT, ()).into_response()
}

#[derive(Debug, Deserialize)]
pub(super) struct PublicOfficeQuery {
    #[serde(default)]
    path: Option<String>,
    #[serde(default)]
    exp: Option<u64>,
    #[serde(default)]
    sig: Option<String>,
    // SHARE_V1: dl=1 時改以 attachment 下載（分享頁右上「下載」按鈕），預設 inline 預覽。
    #[serde(default)]
    dl: Option<String>,
    // SHARE_V1b: raw=1 時 /pub/share 直接串流原始檔案（同一簽章驗證），
    // 讓分享頁 fetch 與 Office Online 的 src 都指向「已驗證有效」的同一端點。
    #[serde(default)]
    raw: Option<String>,
    // SHARE_V2: 新式分享連結的隨機 id（32 位十六進位）；缺省代表舊版 v1 連結。
    #[serde(default)]
    sid: Option<String>,
}

/// 公開端點：驗證簽章與時效後串流原始檔案（供微軟檢視器抓取）。不驗證 session。
pub(super) async fn public_office_file_handler(
    ClientIp(ip): ClientIp,
    headers: HeaderMap,
    Query(query): Query<PublicOfficeQuery>,
) -> Response {
    if pub_rate_exceeded(&ip, 120, 60) {
        return too_many_requests_response();
    }
    let (Some(path), Some(exp), Some(sig)) =
        (query.path.clone(), query.exp, query.sig.clone())
    else {
        tracing::warn!("pub office request missing params");
        return (StatusCode::BAD_REQUEST, Json(json!({ "error": "missing params" }))).into_response();
    };
    tracing::info!(exp, "pub office request received");
    if office_now_secs() > exp {
        tracing::warn!(exp, "pub office rejected: link expired");
        return (StatusCode::FORBIDDEN, Json(json!({ "error": "link expired" }))).into_response();
    }
    // 常數時間驗證：重新計算 HMAC 並比對簽章位元組。
    let sig_ok = verify_office_embed_sig(&path, exp, &sig);
    if !sig_ok {
        tracing::warn!(exp, "pub office rejected: bad signature");
        return (StatusCode::FORBIDDEN, Json(json!({ "error": "bad signature" }))).into_response();
    }
    let Some(rel) = safe_relative_path(&path).filter(|p| !p.as_os_str().is_empty()) else {
        return (StatusCode::BAD_REQUEST, Json(json!({ "error": "invalid path" }))).into_response();
    };
    let full = match secure_existing_material_path_response(&materials_root(), &rel, "not found") {
        Ok(path) => path, Err(response) => return response,
    };
    if !full.is_file() {
        return (StatusCode::NOT_FOUND, Json(json!({ "error": "not found" }))).into_response();
    }
    // SHARE_V1: dl=1 → attachment（下載）；否則 inline（預覽/供檢視器抓取）。
    let disposition = if query.dl.as_deref() == Some("1") { "attachment" } else { "inline" };
    tracing::info!(disposition, "pub office streaming file");
    stream_material_file_response(
        full,
        disposition,
        Some("no-store"),
        "讀取預覽檔失敗",
        "建立預覽回應失敗",
        headers.get(header::RANGE),
        headers.get(header::IF_NONE_MATCH),
    )
    .await
}

// Shared PDFs are embedded by the same-origin share page. The admin fallback
// CSP otherwise supplies frame-ancestors 'none' to raw /pub/share responses,
// blocking Chrome's PDF viewer. Never relax HTML, downloads, or errors.
fn allow_same_origin_shared_pdf_preview(response: &mut Response, inline: bool) {
    let is_pdf = response.headers().get(header::CONTENT_TYPE)
        .and_then(|v| v.to_str().ok())
        .is_some_and(|v| v.eq_ignore_ascii_case("application/pdf"));
    if inline && response.status().is_success() && is_pdf {
        response.headers_mut().insert(
            header::CONTENT_SECURITY_POLICY,
            HeaderValue::from_static("default-src 'none'; base-uri 'none'; form-action 'none'; frame-ancestors 'self'"),
        );
    }
}

// SHARE_V1: 免登入「可預覽」分享頁。
// 分享連結 = /pub/share?path=&exp=&sig=，純靠 HMAC 簽章＋時效驗證（與 /pub/office
// 同一套金鑰），不帶任何 session/cookie。頁面本身不串流檔案內容，而是讓瀏覽器
// 再去抓同一簽章的 /pub/office 原始位元組，在前端本機渲染（圖片/影音/PDF/文字/
// Office），因此拿到連結的人「不用登入就能預覽」，且不是直接下載頁。
const SHARE_PAGE: &str = r#"<!doctype html>
<html lang="zh-Hant">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>__TITLE__</title>
<link rel="stylesheet" href="/pub/static/css/share.css">
<link rel="stylesheet" href="/pub/static/css/material-preview.css">
<meta id="share-ext" content="__EXTATTR__">
<meta id="share-raw" content="__RAWATTR__">
<meta id="share-office" content="__OFFICEATTR__">
__SCRIPTS__
</head>
<body>
<header><span class="t">__TITLE__</span><a class="dl" href="__DLATTR__" download="__TITLE__">下載</a></header>
<div id="stage"><div class="msg">載入中…</div></div>
<script src="/pub/static/js/pdf.min.js?v=5.6.205"></script>
<script src="/pub/static/js/material-preview.js"></script>
<script src="/pub/static/js/share-preview.js?v=p0-1"></script>
</body>
</html>"#;

fn share_request_ua(headers: &HeaderMap) -> String {
    headers
        .get(header::USER_AGENT)
        .and_then(|v| v.to_str().ok())
        .unwrap_or_default()
        .to_string()
}

// SHARE_V2: 密碼頁。使用純 HTML 表單 POST（form-action 'self'），不需要 JS，也不需要 inline script／style。
const SHARE_GATE_PAGE: &str = r#"<!doctype html>
<html lang="zh-Hant">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="robots" content="noindex">
<title>需要密碼才能開啟</title>
<link rel="stylesheet" href="/pub/static/css/share.css">
</head>
<body>
<main>
<h1>此分享需要密碼</h1>
<p>請輸入分享者提供的密碼以開啟檔案。</p>
<form method="post" action="/pub/share/unlock">
<input type="hidden" name="path" value="__PATH__">
<input type="hidden" name="exp" value="__EXP__">
<input type="hidden" name="sig" value="__SIG__">
<input type="hidden" name="sid" value="__SID__">
<label>密碼 <input type="password" name="password" required maxlength="64" autocomplete="off" autofocus></label>
<button type="submit">開啟</button>
__ERROR__
</form>
</main>
</body>
</html>"#;

const SHARE_GATE_CSP: &str = "default-src 'none'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'; object-src 'none'; style-src 'self'; img-src 'self' data:";

fn share_password_gate_response(
    path: &str,
    exp: u64,
    sig: &str,
    sid: &str,
    error: Option<&str>,
    status: StatusCode,
) -> Response {
    let esc = |s: &str| {
        s.replace('&', "&amp;")
            .replace('<', "&lt;")
            .replace('>', "&gt;")
            .replace('"', "&quot;")
    };
    let error_html = error
        .map(|e| format!("<p role=\"alert\">{}</p>", esc(e)))
        .unwrap_or_default();
    let page = SHARE_GATE_PAGE
        .replace("__PATH__", &esc(path))
        .replace("__EXP__", &exp.to_string())
        .replace("__SIG__", &esc(sig))
        .replace("__SID__", &esc(sid))
        .replace("__ERROR__", &error_html);
    let page = super::asset_versions::rewrite_asset_versions(&page).into_owned();
    let mut res = Response::new(page.into());
    *res.status_mut() = status;
    let h = res.headers_mut();
    h.insert(
        header::CONTENT_TYPE,
        HeaderValue::from_static("text/html; charset=utf-8"),
    );
    h.insert(header::CACHE_CONTROL, HeaderValue::from_static("no-store"));
    h.insert(
        header::CONTENT_SECURITY_POLICY,
        HeaderValue::from_static(SHARE_GATE_CSP),
    );
    res
}

/// SHARE_V2: 分享密碼解鎖（POST /pub/share/unlock，表單欄位：path、exp、sig、sid、password）。
/// 成功後設定 HttpOnly 解鎖 cookie（Path=/pub，到期與連結相同）並導回分享頁；
/// 失敗回 401 密碼頁並記錄 unlock_fail。密碼只在 body 中傳遞，不進 URL 與日誌。
pub(super) async fn public_share_unlock_handler(
    ClientIp(ip): ClientIp,
    headers: HeaderMap,
    body: axum::body::Bytes,
) -> Response {
    if pub_rate_exceeded_scoped("unlock:", &ip, SHARE_UNLOCK_RATE_LIMIT, 60) {
        return too_many_requests_response();
    }
    if body.len() > 16 * 1024 { return (StatusCode::PAYLOAD_TOO_LARGE, "unlock payload too large").into_response(); }
    let mut form = std::collections::HashMap::<String, String>::new();
    for (key, value) in url::form_urlencoded::parse(&body) {
        form.insert(key.into_owned(), value.into_owned());
    }
    let field = |name: &str| form.get(name).cloned().unwrap_or_default();
    let path = field("path");
    let sid = field("sid");
    let sig = field("sig");
    let password = field("password");
    let exp: u64 = field("exp").parse().unwrap_or(0);
    if path.is_empty() || exp == 0 || !share_sid_is_valid(&sid) {
        return (StatusCode::BAD_REQUEST, "missing params").into_response();
    }
    if office_now_secs() > exp {
        return (StatusCode::FORBIDDEN, "分享連結已過期").into_response();
    }
    if !verify_share_sig_v2(&path, exp, &sid, &sig) {
        return (StatusCode::FORBIDDEN, "分享連結無效").into_response();
    }
    let Some(rec) = share_snapshot_by_sid(&sid).filter(|r| r.path == path) else {
        return (StatusCode::FORBIDDEN, "分享連結無效").into_response();
    };
    if rec.revoked {
        return (StatusCode::FORBIDDEN, "分享連結已撤銷").into_response();
    }
    let ua = share_request_ua(&headers);
    if let Some(hash) = rec.password_hash.clone() {
        // Valid signed share only: bound guesses across all IPs, before Argon2.
        if password.chars().count() > SHARE_PASSWORD_MAX_CHARS
            || pub_rate_exceeded_scoped("unlock-share:", &sid, 20, 900)
            || pub_rate_exceeded_scoped("unlock-global:", "global", 120, 60) {
            return too_many_requests_response();
        }
        let ok = crate::dashboard_auth::verify_dashboard_password_async(password, hash).await;
        if !ok {
            share_access_append(&sid, &ip, &ua, "unlock_fail");
            return share_password_gate_response(
                &path,
                exp,
                &sig,
                &sid,
                Some("密碼錯誤，請再試一次。"),
                StatusCode::UNAUTHORIZED,
            );
        }
        share_access_append(&sid, &ip, &ua, "unlock_ok");
    }
    let token = share_unlock_token(&sid, exp);
    let max_age = exp.saturating_sub(office_now_secs());
    let cookie = format!(
        "{}={token}; Path=/pub; Max-Age={max_age}; HttpOnly; Secure; SameSite=Lax",
        share_unlock_cookie_name(&sid)
    );
    let location = format!(
        "/pub/share?path={}&exp={exp}&sig={sig}&sid={sid}",
        pct(&path)
    );
    let mut res = StatusCode::SEE_OTHER.into_response();
    let h = res.headers_mut();
    if let Ok(v) = HeaderValue::from_str(&location) {
        h.insert(header::LOCATION, v);
    }
    if let Ok(v) = HeaderValue::from_str(&cookie) {
        h.append(header::SET_COOKIE, v);
    }
    h.insert(header::CACHE_CONTROL, HeaderValue::from_static("no-store"));
    res
}

/// 公開分享預覽頁：驗證簽章與時效後回傳一個免登入的預覽 HTML。不驗證 session。
pub(super) async fn public_share_preview_handler(
    ClientIp(ip): ClientIp,
    headers: HeaderMap,
    Query(query): Query<PublicOfficeQuery>,
) -> Response {
    if pub_rate_exceeded(&ip, 120, 60) {
        return too_many_requests_response();
    }
    let (Some(path), Some(exp), Some(sig)) =
        (query.path.clone(), query.exp, query.sig.clone())
    else {
        return (StatusCode::BAD_REQUEST, "missing params").into_response();
    };
    if office_now_secs() > exp {
        tracing::warn!(exp, "pub share rejected: link expired");
        return (StatusCode::FORBIDDEN, "分享連結已過期").into_response();
    }
    // SHARE_V2: 帶 sid 的連結改用 v2 簽章（綁定 sid），並讀取其密碼／次數狀態；
    // 不帶 sid 的舊連結維持 v1 行為。移除 sid 參數會讓 v2 簽章失效，無法繞過限制。
    let sid = query.sid.clone().filter(|s| !s.is_empty());
    let share_rec: Option<ShareLinkRecord> = match &sid {
        Some(sid) => {
            if !share_sid_is_valid(sid) || !verify_share_sig_v2(&path, exp, sid, &sig) {
                tracing::warn!(exp, "pub share rejected: bad v2 signature");
                return (StatusCode::FORBIDDEN, "分享連結無效").into_response();
            }
            match share_snapshot_by_sid(sid) {
                Some(rec) if rec.path == path => Some(rec),
                _ => return (StatusCode::FORBIDDEN, "分享連結無效").into_response(),
            }
        }
        None => {
            if !verify_office_sig(&path, exp, &sig) {
                tracing::warn!(exp, "pub share rejected: bad signature");
                return (StatusCode::FORBIDDEN, "分享連結無效").into_response();
            }
            None
        }
    };
    let revoked = match &share_rec {
        Some(rec) => rec.revoked,
        None => is_share_revoked(&path, exp as i64),
    };
    if revoked {
        tracing::warn!(exp, "pub share rejected: revoked");
        return (StatusCode::FORBIDDEN, "分享連結已撤銷").into_response();
    }
    let Some(rel) = safe_relative_path(&path).filter(|p| !p.as_os_str().is_empty()) else {
        return (StatusCode::BAD_REQUEST, "invalid path").into_response();
    };
    let full = match secure_existing_material_path_response(&materials_root(), &rel, "檔案不存在") {
        Ok(path) => path, Err(response) => return response,
    };
    if !full.is_file() {
        return (StatusCode::NOT_FOUND, "檔案不存在").into_response();
    }
    let ua = share_request_ua(&headers);
    // SHARE_V2: 有密碼的連結，沒有有效解鎖 cookie 一律先出密碼頁（raw 直接 403）。
    if let (Some(sid), Some(rec)) = (sid.as_deref(), share_rec.as_ref()) {
        if rec.password_hash.is_some() {
            let unlocked = share_cookie_value(&headers, &share_unlock_cookie_name(sid))
                .is_some_and(|t| {
                    crate::dashboard_auth::constant_time_eq(
                        t.as_bytes(),
                        share_unlock_token(sid, exp).as_bytes(),
                    )
                });
            if !unlocked {
                if query.raw.as_deref() == Some("1") {
                    return (
                        StatusCode::FORBIDDEN,
                        Json(json!({ "error": "password required" })),
                    )
                        .into_response();
                }
                return share_password_gate_response(&path, exp, &sig, sid, None, StatusCode::OK);
            }
        }
    }
    // SHARE_V1b: raw=1 → 同一簽章驗證後直接串流原始檔（分享頁 fetch 與
    // Office Online 的 src 都用這個），不再依賴 /pub/office，避免兩端點差異。
    // SHARE_V2: raw 不計入檢視次數（分享頁自己的 fetch 也走 raw）；只有 dl=1 的下載會留紀錄。
    if query.raw.as_deref() == Some("1") {
        if let Some(sid) = sid.as_deref() {
            if query.dl.as_deref() == Some("1") {
                share_access_append(sid, &ip, &ua, "download");
            }
        }
        let disposition = if query.dl.as_deref() == Some("1") { "attachment" } else { "inline" };
        tracing::info!(disposition, "pub share streaming raw file");
        let mut response = stream_material_file_response(
            full,
            disposition,
            Some("no-store"),
            "讀取分享檔失敗",
            "建立分享回應失敗",
            headers.get(header::RANGE),
            headers.get(header::IF_NONE_MATCH),
        )
        .await;
        allow_same_origin_shared_pdf_preview(&mut response, disposition == "inline");
        return response;
    }
    let rel_str = rel.to_string_lossy().into_owned();
    let ext = rel
        .extension()
        .and_then(|v| v.to_str())
        .unwrap_or_default()
        .to_ascii_lowercase();
    let title = rel
        .file_name()
        .and_then(|v| v.to_str())
        .unwrap_or("分享檔案")
        .to_string();
    // 現代格式本機解析：fetch 用與頁面「同一已驗證簽章」的 /pub/share?raw=1。
    // SHARE_V2: 頁面計次（開啟預覽頁才算一次；超過上限直接擋下）。
    if let Some(sid) = sid.as_deref() {
        if !share_count_view(sid, &ip, &ua) {
            return (StatusCode::FORBIDDEN, "已達檢視次數上限").into_response();
        }
    }
    let sid_q = sid.as_deref().map(|s| format!("&sid={s}")).unwrap_or_default();
    let raw_url = format!("/pub/share?path={}&exp={exp}&sig={sig}{sid_q}&raw=1", pct(&rel_str));
    let dl_url = format!("{raw_url}&dl=1");
    // 舊版格式：給 Office Online 一條與 app 內 office-embed「完全相同」的
    // 現簽 15 分鐘 /pub/office 連結（proven 可被微軟抓取）。
    // SHARE_V2: 帶 sid 的連結不輸出此連結——/pub/office 是 v1 簽章且 15 分鐘內
    // 不經密碼與次數檢查，會讓限制失效；舊版 Office 格式改由下載按鈕備援。
    // P0: never issue a fresh independent Office grant from a share URL;
    // an independent grant would survive revocation of its originating share.
    let office_src = if sid.is_some() { String::new() } else { raw_url.clone() };
    let is_modern_office = ["docx", "pptx", "xlsx", "odt", "ods", "odp", "rtf", "doc", "ppt", "xls"].contains(&ext.as_str());
    let scripts = if is_modern_office {
        "<script src=\"/pub/static/js/dompurify.min.js\"></script>\n<script src=\"/pub/static/js/jszip.min.js\"></script>\n<script src=\"/pub/static/js/office-view.js\"></script>"
    } else {
        ""
    };
    let esc = |s: &str| {
        s.replace('&', "&amp;").replace('<', "&lt;").replace('>', "&gt;")
    };
    let esc_attr = |s: &str| {
        s.replace('&', "&amp;").replace('<', "&lt;").replace('>', "&gt;").replace('"', "&quot;")
    };
    let page = SHARE_PAGE
        .replace("__TITLE__", &esc(&title))
        .replace("__EXT__", &esc(&ext))
        .replace("__SCRIPTS__", scripts)
        .replace("__EXTATTR__", &esc_attr(&ext))
        .replace("__RAWATTR__", &esc_attr(&raw_url))
        .replace("__OFFICEATTR__", &esc_attr(&office_src))
        .replace("__DLATTR__", &esc_attr(&dl_url));
    // ASSET_VERSION_AUTO_V1：分享頁直接由 Rust 回傳，這裡也要統一改寫 /pub/static/... 版號。
    let page = super::asset_versions::rewrite_asset_versions(&page).into_owned();
    tracing::info!("pub share page served");
    let mut res = Response::new(page.into());
    *res.status_mut() = StatusCode::OK;
    let h = res.headers_mut();
    h.insert(
        header::CONTENT_TYPE,
        HeaderValue::from_static("text/html; charset=utf-8"),
    );
    h.insert(header::CACHE_CONTROL, HeaderValue::from_static("no-store"));
    // SHARE_CSP_V1: 自訂 CSP（不帶 nonce/Trusted Types），允許外掛 'self' 資源與
    // data:/blob: 圖片（office 內嵌圖為 data URI）。middleware 見已有 CSP 就不覆蓋。
    h.insert(
        header::CONTENT_SECURITY_POLICY,
        HeaderValue::from_static(
            "default-src 'none'; base-uri 'self'; form-action 'self'; frame-ancestors 'none'; object-src 'none'; script-src 'self'; style-src 'self'; img-src 'self' data: blob:; media-src 'self' blob:; frame-src 'self' https://view.officeapps.live.com https://*.officeapps.live.com; connect-src 'self'; font-src 'self'; worker-src 'self' blob:",
        ),
    );
    res
}

// SINGLE_CONTAINER_V1: 單一 container、無 LibreOffice、無 Gotenberg。
// Office 預覽改由前端本機解析（office-view.js）；舊版二進位（doc/ppt/xls）
// 無純 JS 解析器，走 Office Online（需對外可達）或下載。
pub(super) async fn admin_files_preview_handler(
    State(state): State<AdminWebState>,
    headers: HeaderMap,
    Query(query): Query<AdminFilesQuery>,
) -> Response {
    let Some(session) = state.authorize(&query.token).await else {
        return unauthorized_response();
    };
    if let Err(response) =
        validate_optional_admin_text(query.path.as_deref(), ADMIN_MAX_PATH_BYTES, "path")
    {
        return response;
    }

    let Some(rel) = query
        .path
        .as_deref()
        .and_then(safe_relative_path)
        .filter(|p| !p.as_os_str().is_empty())
    else {
        return (
            StatusCode::BAD_REQUEST,
            Json(json!({ "error": "invalid path" })),
        )
            .into_response();
    };

    let root = session_materials_root(&session);
    let full_path = match secure_existing_material_path_response(&root, &rel, "file not found") {
        Ok(path) => path,
        Err(response) => return response,
    };
    if !full_path.is_file() {
        return (
            StatusCode::NOT_FOUND,
            Json(json!({ "error": "file not found" })),
        )
            .into_response();
    }

    let ext = full_path
        .extension()
        .and_then(|v| v.to_str())
        .unwrap_or_default()
        .to_ascii_lowercase();

    // PREVIEW_LOG_V1: 在後台 console 留下預覽請求紀錄（path/ext/大小），
    // 搭配前端 preview-log 端點，方便從 Pterodactyl 日誌排查預覽問題。
    let size = tokio::fs::metadata(&full_path).await.map(|m| m.len()).unwrap_or(0);
    tracing::info!("files preview requested");

    // NO_LIBREOFFICE_PREVIEW_V1 / PREVIEW_ENGINES_V1
    // 一律串流「原始檔案」位元組，伺服器不呼叫任何外部轉檔程式。
    // 渲染落在瀏覽器外部引擎：PDF→PDF.js；Office→Microsoft Office Online。
    // `inline` 讓瀏覽器把它當成可讀取資源。
    if !is_previewable_ext(&ext) {
        return (
            StatusCode::BAD_REQUEST,
            Json(json!({ "error": "此檔案格式不支援預覽，請下載查看" })),
        )
            .into_response();
    }

    stream_material_file_response(
        full_path,
        "inline",
        Some(PREVIEW_CACHE_CONTROL),
        "讀取預覽檔失敗",
        "建立預覽回應失敗",
        headers.get(header::RANGE),
        headers.get(header::IF_NONE_MATCH),
    )
    .await
}

pub(super) async fn admin_files_upload_handler(
    State(state): State<AdminWebState>,
    Query(query): Query<AdminQuery>,
    mut multipart: Multipart,
) -> Response {
    let Some(session) = state.authorize(&query.token).await else {
        return unauthorized_response();
    };
    let _upload_permit = match MATERIAL_UPLOAD_SEMAPHORE.try_acquire() {
        Ok(permit) => permit,
        Err(_) => {
            // MATERIAL_UPLOAD_PARALLEL_V1（fix61）：額度是 3 條並行上傳；滿了就回 429
            // （前端會退避重試）。附上目前正在寫入的位元組，回報問題時看得出是「真的
            // 有人在傳」還是「配額已經被保留光」。
            return (
                StatusCode::TOO_MANY_REQUESTS,
                Json(json!({
                    "error": format!(
                        "已有 {MATERIAL_UPLOAD_CONCURRENCY} 個檔案正在上傳（目前寫入中 {} 位元組），請稍後再試",
                        materials_inflight_bytes()
                    )
                })),
            )
                .into_response();
        }
    };
    let root = session_materials_root(&session);
    if let Err(e) = tokio::fs::create_dir_all(&root).await {
        return (
            StatusCode::INTERNAL_SERVER_ERROR,
            Json(json!({ "error": super::public_error("建立 materials 目錄失敗：", &e) })),
        )
            .into_response();
    }

    let mut folder = PathBuf::new();
    let mut saved_files = Vec::new();
    let mut current_materials_size: Option<u64> = None;
    // MATERIAL_UPLOAD_PARALLEL_V1（fix61）：這個請求借走的位元組（Drop 時歸還）。
    let mut reservation = MaterialsInflightReservation::new();
    // 這個請求「已經落地的檔案」位元組（同一批多檔時，後面的檔案要把它算進配額）。
    let mut session_committed: u64 = 0;
    let mut field_count = 0usize;
    let mut file_count = 0usize;

    loop {
        let mut field = match multipart.next_field().await {
            Ok(Some(field)) => field,
            Ok(None) => break,
            Err(e) => {
                return (
                    StatusCode::BAD_REQUEST,
                    Json(json!({ "error": super::public_error("讀取 multipart 失敗：", &e) })),
                )
                    .into_response();
            }
        };
        field_count = field_count.saturating_add(1);
        if field_count > MAX_MULTIPART_FIELDS {
            return (
                StatusCode::BAD_REQUEST,
                Json(json!({
                    "error": format!("too many multipart fields; max {MAX_MULTIPART_FIELDS}")
                })),
            )
                .into_response();
        }
        let field_name = field.name().unwrap_or_default();
        if let Err(response) = validate_admin_text(field_name, 64, "multipart field name") {
            return response;
        }
        let is_folder = field_name == "folder";
        let is_file = field_name == "file";

        if is_folder {
            // Do not call Field::text(): a malicious metadata field could consume
            // nearly the entire upload allowance in one String.
            let mut bytes = Vec::new();
            loop {
                let chunk = match field.chunk().await {
                    Ok(Some(chunk)) => chunk,
                    Ok(None) => break,
                    Err(e) => {
                        return (
                            StatusCode::BAD_REQUEST,
                            Json(json!({ "error": super::public_error("讀取資料夾欄位失敗：", &e) })),
                        )
                            .into_response();
                    }
                };
                if bytes.len().saturating_add(chunk.len()) > ADMIN_MAX_PATH_BYTES {
                    return (
                        StatusCode::BAD_REQUEST,
                        Json(json!({ "error": "資料夾路徑過長" })),
                    )
                        .into_response();
                }
                bytes.extend_from_slice(&chunk);
            }
            let text = match String::from_utf8(bytes) {
                Ok(text) => text,
                Err(_) => {
                    return (
                        StatusCode::BAD_REQUEST,
                        Json(json!({ "error": "資料夾路徑必須是 UTF-8" })),
                    )
                        .into_response();
                }
            };
            folder = match safe_relative_path(&text) {
                Some(path) => path,
                None => {
                    return (
                        StatusCode::BAD_REQUEST,
                        Json(json!({ "error": "資料夾路徑不合法" })),
                    )
                        .into_response();
                }
            };
            continue;
        }

        if !is_file {
            continue;
        }
        file_count = file_count.saturating_add(1);
        if file_count > MAX_UPLOAD_FILES {
            return (
                StatusCode::BAD_REQUEST,
                Json(json!({
                    "error": format!("too many uploaded files; max {MAX_UPLOAD_FILES}")
                })),
            )
                .into_response();
        }

        let raw_file_name = field.file_name().unwrap_or_default();
        if let Err(response) =
            validate_admin_text(raw_file_name, MAX_MATERIAL_FILENAME_BYTES, "file name")
        {
            return response;
        }
        let Some(file_name) = safe_file_name(raw_file_name) else {
            return (
                StatusCode::BAD_REQUEST,
                Json(json!({ "error": "檔名不合法" })),
            )
                .into_response();
        };
        // UPLOAD_ANY_TYPE_V1（fix39）：不再有副檔名白名單——任何檔案都能上傳。
        // `safe_file_name` 仍守住安全底線（無路徑分隔／控制字元、長度上限），
        // 單檔大小與總容量限制也照舊。

        // CLOUD_UPLOAD_STREAMING_V1: write multipart chunks directly to a temp
        // file instead of collecting the full field into memory with bytes().
        let known_materials_size = if let Some(size) = current_materials_size {
            size
        } else {
            // MATERIALS_USAGE_CACHE_V1（fix51）：同一批上傳只有第一個檔案需要真的掃描。
            match cached_materials_total_size(root.clone()).await {
                Ok(size) => size,
                Err(_) => {
                    return (
                        StatusCode::SERVICE_UNAVAILABLE,
                        Json(json!({ "error": "無法確認教材儲存空間，已停止上傳" })),
                    )
                        .into_response();
                }
            }
        };

        let dir = match secure_material_path_for_create(&root, &folder) {
            Ok(path) => path,
            Err(error) => return material_path_error(&error, "folder not found"),
        };
        if tokio::fs::create_dir_all(&dir).await.is_err() {
            return (
                StatusCode::INTERNAL_SERVER_ERROR,
                Json(json!({ "error": "unable to create materials folder" })),
            )
                .into_response();
        }
        let dest = unique_material_path(&dir, &file_name);
        let temp_path = dir.join(format!(".{}.uploading", Uuid::new_v4().simple()));
        let mut out = match tokio::fs::OpenOptions::new().write(true).create_new(true).open(&temp_path).await {
            Ok(file) => file,
            Err(e) => {
                return (
                    StatusCode::INTERNAL_SERVER_ERROR,
                    Json(json!({ "error": super::public_error("建立暫存檔失敗：", &e) })),
                )
                    .into_response();
            }
        };

        let mut written = 0u64;
        // UPLOAD_WRITE_BUFFER_V1（fix51）：先集中到 8 MiB 緩衝再一次寫。
        // UPLOAD_WRITE_BUFFER_RESET_V1：合併邏輯只走 `absorb_upload_chunk`（寫出後 clear）。
        let mut buffer = take_upload_write_buffer();
        let mut flushed = Vec::new();
        loop {
            let chunk = match field.chunk().await {
                Ok(Some(chunk)) => chunk,
                Ok(None) => break,
                Err(e) => {
                    let _ = tokio::fs::remove_file(&temp_path).await;
                    return (
                        StatusCode::BAD_REQUEST,
                        Json(json!({ "error": super::public_error("讀取上傳檔案失敗：", &e) })),
                    )
                        .into_response();
                }
            };
            let chunk_len = chunk.len() as u64;
            // UPLOAD_NO_FILE_CAP_V1（fix54）：不再有單檔大小上限（原本這裡比對 50 MiB）。
            // 仍然逐片段檢查「硬碟總容量」——超過就中止並刪掉暫存檔，所以一個超大
            // 檔案也不可能把配額撐爆。
            // 先把這一片「保留」下來，再檢查（先保留才不會有兩個請求同時看到還有空間）。
            let inflight_after_reserve = reservation.reserve(chunk_len);
            if known_materials_size.saturating_add(inflight_after_reserve)
                > MATERIALS_MAX_TOTAL_SIZE as u64
            {
                let _ = tokio::fs::remove_file(&temp_path).await;
                return (
                    StatusCode::PAYLOAD_TOO_LARGE,
                    Json(json!({ "error": "教材總容量不可超過 10GB" })),
                )
                    .into_response();
            }
            flushed.clear();
            absorb_upload_chunk(
                &mut buffer,
                &chunk,
                UPLOAD_WRITE_BUFFER_SIZE,
                &mut flushed,
            );
            if !flushed.is_empty() {
                if let Err(e) = write_upload_buffer(&mut out, &flushed).await {
                    let _ = tokio::fs::remove_file(&temp_path).await;
                    return upload_write_error(e);
                }
            }
            written = written.saturating_add(chunk_len);
        }
        if let Err(e) = flush_upload_buffer(&mut out, &mut buffer).await {
            let _ = tokio::fs::remove_file(&temp_path).await;
            return upload_write_error(e);
        }
        return_upload_write_buffer(buffer);
        if let Err(e) = out.flush().await {
            let _ = tokio::fs::remove_file(&temp_path).await;
            return (
                StatusCode::INTERNAL_SERVER_ERROR,
                Json(json!({ "error": super::public_error("寫入暫存檔失敗：", &e) })),
            )
                .into_response();
        }
        drop(out);

        // A plain rename may replace an existing file if another upload won
        // the same filename race. Create the destination with a non-overwriting
        // hard link first, then remove the temporary name.
        if let Err(e) = tokio::fs::hard_link(&temp_path, &dest).await {
            let _ = tokio::fs::remove_file(&temp_path).await;
            let status = if e.kind() == std::io::ErrorKind::AlreadyExists {
                StatusCode::CONFLICT
            } else {
                StatusCode::INTERNAL_SERVER_ERROR
            };
            return (
                status,
                Json(json!({ "error": "檔案名稱發生衝突，請重新上傳" })),
            )
                .into_response();
        }
        if let Err(e) = tokio::fs::remove_file(&temp_path).await {
            // The committed destination remains valid; report only a generic
            // server error and never expose the temporary path.
            tracing::warn!(error = %e, "清理教材上傳暫存檔失敗");
        }

        // `dest` can be canonical while `root` is relative; never fall back
        // to recording the absolute server path when prefix stripping fails.
        let rel = folder.join(dest.file_name().unwrap_or_default()).to_string_lossy().replace('\\', "/");
        session_committed = session_committed.saturating_add(written);
        let total_after_write = known_materials_size
            .saturating_add(session_committed)
            .saturating_add(written);
        current_materials_size = Some(total_after_write);
        // MATERIALS_USAGE_CACHE_V1：把剛算好的準確值寫回快取，同批下一個檔案不用再掃。
        store_materials_total_size(&root, total_after_write).await;
        let folder_label = folder.to_string_lossy().replace('\\', "/");
        record_material_event(
            &state,
            &session.account_id,
            "upload",
            &rel,
            &folder_label,
            &file_name,
            written,
            "success",
            "material_upload_history",
        )
        .await;
        saved_files.push(rel);
    }

    if saved_files.is_empty() {
        return (
            StatusCode::BAD_REQUEST,
            Json(json!({ "error": "沒有收到檔案" })),
        )
            .into_response();
    }

    invalidate_materials_list_cache().await;

    crate::logs::record_audit(
        "web",
        &session.account_id,
        "material_upload",
        None,
        Some(&format!("{} file(s)", saved_files.len())),
        "上傳教材檔案",
    );

    (
        StatusCode::OK,
        Json(json!({ "ok": true, "files": saved_files })),
    )
        .into_response()
}

pub(super) async fn admin_files_delete_handler(
    State(state): State<AdminWebState>,
    Query(query): Query<AdminQuery>,
    Json(req): Json<AdminFileDeleteRequest>,
) -> Response {
    let Some(session) = state.authorize(&query.token).await else {
        return unauthorized_response();
    };
    if let Err(response) = validate_admin_text(&req.path, ADMIN_MAX_PATH_BYTES, "path") {
        return response;
    }
    let Some(rel) = safe_relative_path(&req.path).filter(|p| !p.as_os_str().is_empty()) else {
        return (
            StatusCode::BAD_REQUEST,
            Json(json!({ "error": "invalid path" })),
        )
            .into_response();
    };
    let root = session_materials_root(&session);
    let path = match secure_existing_material_path_response(&root, &rel, "file not found") {
        Ok(path) => path,
        Err(response) => return response,
    };
    if !path.is_file() {
        return (
            StatusCode::NOT_FOUND,
            Json(json!({ "error": "file not found" })),
        )
            .into_response();
    }

    let event_size = std::fs::metadata(&path).map(|m| m.len()).unwrap_or(0);
    let event_file_name = path
        .file_name()
        .and_then(|v| v.to_str())
        .unwrap_or_default()
        .to_string();
    let event_folder = Path::new(&req.path)
        .parent()
        .map(|p| p.to_string_lossy().replace('\\', "/"))
        .unwrap_or_default();

    match tokio::fs::remove_file(&path).await {
        Ok(()) => {
            record_material_event(
                &state,
                &session.account_id,
                "delete_file",
                &req.path,
                &event_folder,
                &event_file_name,
                event_size,
                "success",
                "material_delete_file_history",
            )
            .await;
            invalidate_materials_list_cache().await;
            invalidate_materials_usage_cache().await;
            crate::logs::record_audit(
                "web",
                &session.account_id,
                "material_delete",
                None,
                Some(&req.path),
                "刪除教材檔案",
            );
            (StatusCode::OK, Json(json!({ "ok": true }))).into_response()
        }
        Err(e) => (
            StatusCode::INTERNAL_SERVER_ERROR,
            Json(json!({ "error": super::public_error("刪除失敗：", &e) })),
        )
            .into_response(),
    }
}

/// Delete a folder and everything inside it.
///
/// The dashboard has always had a "delete folder" button, but the matching
/// route was never registered, so it failed with a 404. `delete` cannot be
/// reused because it rejects anything that is not a plain file.
pub(super) async fn admin_files_rmdir_handler(
    State(state): State<AdminWebState>,
    Query(query): Query<AdminQuery>,
    Json(req): Json<AdminFolderCreateRequest>,
) -> Response {
    let Some(session) = state.authorize(&query.token).await else {
        return unauthorized_response();
    };
    // Both roles may delete folders, but the scoped root below prevents a
    // regular user from reaching anything outside /教材.
    if let Err(response) = validate_admin_text(&req.path, ADMIN_MAX_PATH_BYTES, "path") {
        return response;
    }

    let Some(rel) = safe_relative_path(&req.path).filter(|p| !p.as_os_str().is_empty()) else {
        return (
            StatusCode::BAD_REQUEST,
            Json(json!({ "error": "invalid path" })),
        )
            .into_response();
    };

    let root = session_materials_root(&session);
    // Resolve and validate the complete path before deleting. This rejects
    // traversal, symlinks and paths that escape the configured materials root.
    let canonical_dir = match secure_existing_material_path_response(&root, &rel, "folder not found") {
        Ok(path) => path,
        Err(response) => return response,
    };
    if !canonical_dir.is_dir() {
        return (
            StatusCode::NOT_FOUND,
            Json(json!({ "error": "folder not found" })),
        )
            .into_response();
    }

    let rel_label = rel.to_string_lossy().replace('\\', "/");
    match tokio::fs::remove_dir_all(&canonical_dir).await {
        Ok(()) => {
            record_material_event(
                &state,
                &session.account_id,
                "delete_folder",
                &rel_label,
                &rel_label,
                "",
                0,
                "success",
                "material_folder_delete_history",
            )
            .await;
            invalidate_materials_list_cache().await;
            invalidate_materials_usage_cache().await;
            crate::logs::record_audit(
                "web",
                &session.account_id,
                "material_folder_delete",
                None,
                Some(&rel_label),
                "刪除教材資料夾",
            );
            (StatusCode::OK, Json(json!({ "ok": true }))).into_response()
        }
        Err(e) => (
            StatusCode::INTERNAL_SERVER_ERROR,
            Json(json!({ "error": super::public_error("刪除資料夾失敗：", &e) })),
        )
            .into_response(),
    }
}

pub(super) async fn admin_files_mkdir_handler(
    State(state): State<AdminWebState>,
    Query(query): Query<AdminQuery>,
    Json(req): Json<AdminFolderCreateRequest>,
) -> Response {
    let Some(session) = state.authorize(&query.token).await else {
        return unauthorized_response();
    };
    if let Err(response) = validate_admin_text(&req.path, ADMIN_MAX_PATH_BYTES, "path") {
        return response;
    }

    let Some(rel) = safe_relative_path(&req.path).filter(|p| !p.as_os_str().is_empty()) else {
        return (
            StatusCode::BAD_REQUEST,
            Json(json!({ "error": "資料夾名稱不合法" })),
        )
            .into_response();
    };

    let root = session_materials_root(&session);
    if let Err(error) = tokio::fs::create_dir_all(&root).await {
        return material_path_error(&error, "materials folder unavailable");
    }
    let dir = match secure_material_path_for_create(&root, &rel) {
        Ok(path) => path,
        Err(error) => return material_path_error(&error, "folder not found"),
    };
    match tokio::fs::create_dir_all(&dir).await {
        Ok(()) => {
            let rel_label = rel.to_string_lossy().replace('\\', "/");
            record_material_event(
                &state,
                &session.account_id,
                "create_folder",
                &rel_label,
                &rel_label,
                "",
                0,
                "success",
                "material_folder_create_history",
            )
            .await;
            invalidate_materials_list_cache().await;
            crate::logs::record_audit(
                "web",
                &session.account_id,
                "material_folder_create",
                None,
                Some(&rel_label),
                "新增教材資料夾",
            );
            (
                StatusCode::OK,
                Json(json!({ "ok": true, "path": rel_label })),
            )
                .into_response()
        }
        Err(e) => (
            StatusCode::INTERNAL_SERVER_ERROR,
            Json(json!({ "error": super::public_error("建立資料夾失敗：", &e) })),
        )
            .into_response(),
    }
}

// Older material events may contain host filesystem paths. Keep the audit
// records untouched in SQLite but do not return absolute paths via the API.
fn sanitize_material_history_value(value: &str) -> String {
    let v = value.trim();
    if v.starts_with('/') || v.starts_with('\\')
        || (v.len() >= 3 && v.as_bytes()[1] == b':' && matches!(v.as_bytes()[2], b'/' | b'\\'))
    {
        "（內部路徑已隱藏）".to_string()
    } else {
        value.to_string()
    }
}

pub(super) async fn admin_files_history_handler(
    State(state): State<AdminWebState>,
    Query(query): Query<AdminFilesHistoryQuery>,
) -> Response {
    let Some(session) = state.authorize(&query.token).await else {
        return unauthorized_response();
    };
    if !session.is_admin {
        return (
            StatusCode::FORBIDDEN,
            Json(json!({ "error": "讀取教材操作紀錄需要管理員權限" })),
        )
            .into_response();
    }

    let limit = query.limit.unwrap_or(100).clamp(1, 200);
    match state.accounts_db.list_material_events(limit).await {
        // Keep both response keys for the files page and the combined activity page.
        Ok(mut events) => {
            for event in &mut events {
                event.path = sanitize_material_history_value(&event.path);
                event.folder = sanitize_material_history_value(&event.folder);
                // Details can contain historical from=/absolute/path text.
                if event.details.contains("=/") || event.details.contains("=\\") {
                    event.details = "（含內部路徑的詳情已隱藏）".to_string();
                }
            }
            (StatusCode::OK, Json(json!({ "events": events.clone(), "items": events }))).into_response()
        },
        Err(e) => (
            StatusCode::INTERNAL_SERVER_ERROR,
            Json(json!({ "error": super::public_error("讀取教材操作紀錄失敗：", &e) })),
        )
            .into_response(),
    }
}



#[cfg(test)]
mod shared_pdf_frame_policy_tests {
    use super::*;

    #[test]
    fn material_history_hides_absolute_paths() {
        assert_eq!(sanitize_material_history_value("/home/container/cloud/example.pdf"), "（內部路徑已隱藏）");
        assert_eq!(sanitize_material_history_value("C:\\server\\file.pdf"), "（內部路徑已隱藏）");
        assert_eq!(sanitize_material_history_value("courses/example.pdf"), "courses/example.pdf");
    }

    #[test]
    fn only_successful_inline_pdf_allows_same_origin_framing() {
        for (status, mime, inline, allowed) in [
            (StatusCode::OK, "application/pdf", true, true),
            (StatusCode::PARTIAL_CONTENT, "application/pdf", true, true),
            (StatusCode::OK, "application/pdf", false, false),
            (StatusCode::OK, "text/html", true, false),
            (StatusCode::FORBIDDEN, "application/pdf", true, false),
        ] {
            let mut response = Response::builder().status(status)
                .header(header::CONTENT_TYPE, mime)
                .body(axum::body::Body::empty()).unwrap();
            allow_same_origin_shared_pdf_preview(&mut response, inline);
            let policy = response.headers().get(header::CONTENT_SECURITY_POLICY);
            assert_eq!(policy.is_some(), allowed);
            if let Some(policy) = policy {
                assert!(policy.to_str().unwrap().contains("frame-ancestors 'self'"));
            }
        }
    }
}

#[cfg(test)]
mod p0_share_regression {
    use super::*;
    #[test]
    fn signed_purposes_are_not_interchangeable() {
        let path = "test/report.docx";
        let exp = 9_999_999_999;
        let legacy = office_sig(path, exp);
        let embed = office_embed_sig(path, exp);
        let share = share_sig_v2(path, exp, "test-sid");
        assert!(verify_office_sig(path, exp, &legacy));
        assert!(verify_office_embed_sig(path, exp, &embed));
        assert!(verify_share_sig_v2(path, exp, "test-sid", &share));
        assert!(!verify_office_embed_sig(path, exp, &legacy));
        assert!(!verify_office_embed_sig(path, exp, &share));
        assert!(!verify_office_sig(path, exp, &embed));
        assert!(!verify_office_sig(path, exp, &share));
        assert!(!verify_share_sig_v2(path, exp, "wrong-sid", &share));
        assert!(!verify_office_embed_sig(path, exp + 1, &embed));
    }
}
