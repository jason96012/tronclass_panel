//! 公開介紹頁與 SEO（SEO_LANDING_V1，fix60）
//!
//! 需求原話：「我希望能在google打關鍵字就能搜尋到我的網站」。
//!
//! 為什麼需要這一支模組：整站（`/admin`、`/pub`、`/tc` 反向代理）都在登入牆後面，
//! Google 只看得到登入頁，任何關鍵字都不會有排名。搜尋引擎能收錄的只有「公開內容」，
//! 因此這裡提供三件事：
//!
//! 1. `GET /`：未登入時回公開介紹頁（`static/landing.html`），已登入時照舊 302 到
//!    `/admin`——對既有使用者完全無感。
//! 2. `GET /robots.txt`：明確「只允許首頁」被檢索，其餘路徑（含面板、分享連結、
//!    iClass 反向代理）全部不給爬；並附上 Sitemap 位置。
//! 3. `GET /sitemap.xml`：只列公開介紹頁（本站唯一該被收錄的網址）。
//! 4. INDEXNOW_V1（fix105）：`GET /{key}.txt` 由 `indexnow.rs` 提供（Bing 的所有權驗證檔），
//!    並在啟動後主動把首頁提交給 Bing（見該檔說明）。
//!
//! 另外面板與私有路徑的 `X-Robots-Tag: noindex` 由 `mod.rs` 的中間件統一補上——
//! robots.txt 只是「請不要爬」，`noindex` 才是「不要收錄」，兩者併用才乾淨。
//!
//! 不想被收錄的路徑請維持在 `super::path_is_private_for_search` 這一份清單裡。

use super::*;

/// 公開介紹頁（單檔、自帶樣式、無外部資源：不必等 CDN，也符合本站 CSP）。
pub(super) const LANDING_HTML: &str = include_str!("static/landing.html");

/// 沒有 `Host` 標頭（或標頭不合法）時的後備網域。
///
/// 只用於產生 canonical／og:url／sitemap 的絕對網址；真正上線的請求一定帶 `Host`，
/// 所以就算網域換了，只要請求是打到新網域，canonical 就會自動跟著換（不必改這裡）。
const DEFAULT_PUBLIC_HOST: &str = "dashboard.jasoncloudserver.me";

/// `Host` 標頭的合理長度上限（DNS 名稱 253 字元，另加埠號）。
const HOST_HEADER_MAX_CHARS: usize = 260;

/// 搜尋引擎提供的站台驗證 meta（使用者沒有 DNS 控制權，只能用 HTML 標記法）。
///
/// 值由環境變數提供，於啟動後第一次請求時讀取一次並快取：
///   `GOOGLE_SITE_VERIFICATION=<Search Console 給的值>`
///   `BING_SITE_VERIFICATION=<Bing Webmaster 給的值>`（可選）
///
/// 一律先過 `sanitize_verification_token`（只留 `[A-Za-z0-9_-]`），
/// 避免環境變數被寫入 HTML 屬性而注入其他標籤。
fn verification_meta_tags() -> &'static str {
    static TAGS: once_cell::sync::Lazy<String> = once_cell::sync::Lazy::new(|| {
        let mut out = String::new();
        for (env_key, meta_name) in [
            ("GOOGLE_SITE_VERIFICATION", "google-site-verification"),
            ("BING_SITE_VERIFICATION", "msvalidate.01"),
        ] {
            let Ok(raw) = std::env::var(env_key) else {
                continue;
            };
            let cleaned = sanitize_verification_token(&raw);
            if cleaned.is_empty() {
                continue;
            }
            out.push_str(&format!(
                "<meta name=\"{meta_name}\" content=\"{cleaned}\">\n"
            ));
        }
        out
    });
    TAGS.as_str()
}

/// 驗證值只允許英數與 `-` `_`（Google／Bing 給的都是這種字元），長度上限 200。
fn sanitize_verification_token(raw: &str) -> String {
    raw.trim()
        .chars()
        .filter(|c| c.is_ascii_alphanumeric() || matches!(c, '-' | '_'))
        .take(200)
        .collect()
}

/// 從 `Host` 標頭取出對外網域（含埠號），不合法時回 `None`。
///
/// 只接受英數、`.`、`-`、`:`（IPv6 不對外服務，直接略過）——避免標頭內容被寫進
/// HTML 屬性（canonical／og:url）或 XML（sitemap）。
fn host_header_value(headers: &HeaderMap) -> Option<String> {
    let raw = headers.get(header::HOST)?.to_str().ok()?.trim();
    if raw.is_empty() || raw.len() > HOST_HEADER_MAX_CHARS {
        return None;
    }
    if !raw
        .chars()
        .all(|c| c.is_ascii_alphanumeric() || matches!(c, '.' | '-' | ':'))
    {
        return None;
    }
    // 只留下「host」或「host:port」兩種形狀。
    let mut parts = raw.splitn(2, ':');
    let host = parts.next().unwrap_or_default();
    if host.is_empty() {
        return None;
    }
    if let Some(port) = parts.next() {
        if port.is_empty() || !port.chars().all(|c| c.is_ascii_digit()) {
            return None;
        }
    }
    Some(raw.to_string())
}

/// 本站對外 origin（`https://host`），供 canonical／og:url／sitemap 使用。
///
/// 本機開發（localhost／127.0.0.1）用 `http://`，其餘一律 `https://`
/// （正式站由 Cloudflare Tunnel 提供 TLS）。
pub(super) fn request_origin(headers: &HeaderMap) -> String {
    let host = host_header_value(headers).unwrap_or_else(|| DEFAULT_PUBLIC_HOST.to_string());
    let bare = host.split(':').next().unwrap_or_default();
    let scheme = if bare == "localhost" || bare == "127.0.0.1" || bare == "[::1]" {
        "http"
    } else {
        "https"
    };
    format!("{scheme}://{host}")
}

/// 正式站的對外 origin（`https://<DEFAULT_PUBLIC_HOST>`）。
///
/// INDEXNOW_V1（fix105）：IndexNow 的提交與金鑰檔都在這個網域底下；
/// 管理員手動提交也用同一個值（可用環境變數 `INDEXNOW_ORIGIN` 覆蓋，見 [`submit_origin`]）。
pub(super) fn default_public_origin() -> String {
    format!("https://{DEFAULT_PUBLIC_HOST}")
}

/// 提交給搜尋引擎時要用的對外 origin。
///
/// **刻意不讀請求的 `Host`**（fix106）：這個值只在管理員按「立即提交給 Bing」時用到，
/// 而 IndexNow 要的是「Bing 實際看到的那個網域」（金鑰檔也在同一個 host）。
/// 從請求推導的話，管理員用內網 IP／區網名稱開面板時就會把錯的網址送出去；
/// 改成固定用正式站網域，必要時用環境變數 `INDEXNOW_ORIGIN` 覆蓋（換網域不必改程式）。
pub(super) fn submit_origin() -> String {
    if let Ok(raw) = std::env::var("INDEXNOW_ORIGIN") {
        let cleaned = raw.trim().trim_end_matches('/').to_string();
        let host = cleaned.split("://").nth(1).unwrap_or_default();
        // 只接受「https ＋ 網域含點」的形狀（避免把 localhost／內網位址送去 IndexNow）。
        if cleaned.starts_with("https://")
            && host.contains('.')
            && !host.starts_with("localhost")
            && !host.starts_with("127.0.0.1")
            && host
                .chars()
                .all(|c| c.is_ascii_alphanumeric() || matches!(c, '.' | '-' | ':'))
        {
            return cleaned;
        }
        tracing::warn!(
            value = %raw,
            "INDEXNOW_ORIGIN 不是合法的公開 https 網址，改用預設公開網域"
        );
    }
    default_public_origin()
}

/// 組出要送出的介紹頁：換掉 origin、驗證 meta 與「最後更新日」三個佔位符。
///
/// `__LASTMOD__`（SEO_SITEMAP_LASTMOD，fix140）同時出現在頁尾與 JSON-LD 的
/// `dateModified`／`og:updated_time`，來源與 sitemap 的 `<lastmod>` 相同，
/// 三處永遠一致；取不到日期時填空字串，不會出現假日期。
fn landing_html(headers: &HeaderMap) -> String {
    LANDING_HTML
        .replace("__ORIGIN__", &request_origin(headers))
        .replace("__VERIFICATION_META__", verification_meta_tags())
        .replace("__LASTMOD__", &sitemap_lastmod().unwrap_or_default())
}

/// `GET /`：公開介紹頁。
///
/// 回應一律走 `html_page_response()`：統一補雜湊 CSP、資產版號改寫與 ETag／304。
/// 針對搜尋引擎（Bingbot / Googlebot）特意設置 `public` 快取與明確的 `X-Robots-Tag: index, follow`，
/// 避免預設的 `private` 快取導致 Bing 判定為私有頁面而無法索引。
pub(super) fn landing_page_response(headers: &HeaderMap) -> Response {
    let mut response = html_page_response(headers, landing_html(headers));
    response.headers_mut().insert(
        header::CACHE_CONTROL,
        HeaderValue::from_static("public, max-age=3600, stale-while-revalidate=86400"),
    );
    response.headers_mut().insert(
        HeaderName::from_static("x-robots-tag"),
        HeaderValue::from_static("index, follow, max-image-preview:large, max-snippet:-1"),
    );
    response
}

/// 公開／私人路由的**單一事實來源**（SEO_ROBOTS_V2，fix140）。
///
/// 為什麼要集中：舊版 robots.txt 與 `X-Robots-Tag` 是兩份手寫清單，還額外允許
/// `/admin/radar`、`/admin/bulletins`、`/admin/settings`、`/admin/blacklist` 被收錄，
/// 但這四頁對未登入的爬蟲一律回 403 —— 結果就是 Search Console 上一整排
/// 「已檢索但未建立索引」與「遭到封鎖 (403)」。現在兩份輸出都由此清單產生，
/// 不可能再出現「一邊封鎖、一邊允許」的矛盾。
///
/// 判定方式：只要路徑以清單中的任一前綴開頭就算私人（`/admin` 一併涵蓋 `/admin/...`）。
/// 只有 `/`、`/robots.txt`、`/sitemap.xml`、根目錄圖示與 IndexNow 金鑰檔是公開的。
pub(super) const PRIVATE_PATH_PREFIXES: &[&str] = &[
    "/admin",
    "/api/",
    "/pub/",
    "/tc/",
    "/course/",
    "/uploads/",
    "/static/",
    "/bulletin-list",
    "/homework",
    "/scanner",
    "/number",
    "/radar",
    "/healthz",
    "/csp-report",
    "/manifest.webmanifest",
    "/service-worker.js",
    "/.well-known/",
];

/// 這條路徑是否不該被搜尋引擎收錄（robots.txt 封鎖 ＋ `X-Robots-Tag: noindex`）。
pub(super) fn path_is_private_for_search(path: &str) -> bool {
    let path = path.split(['?', '#']).next().unwrap_or(path);
    PRIVATE_PATH_PREFIXES
        .iter()
        .any(|prefix| path.starts_with(prefix))
}

/// `GET /robots.txt`
///
/// 策略（SEO_ROBOTS_V2）：公開的只有介紹頁，其餘一律 `Disallow`。
///
/// 為什麼不再逐條 `Allow` 後台頁面：Google 對「同一個路徑同時出現在 Allow 與 Disallow」
/// 只取最長相符者，寫得越細越容易自相矛盾；而且後台頁面對爬蟲只會回 403／登入頁，
/// 讓它爬進來只會製造「已檢索但未建立索引」與 4xx 記錄。私人區域需要的是
/// **兩件事分開做**：robots.txt 擋爬取（省預算、避免 4xx 噪音）、`X-Robots-Tag: noindex`
/// 擋收錄（應付已經知道網址的情況）。兩份輸出現在都由 [`PRIVATE_PATH_PREFIXES`] 產生。
fn robots_txt(headers: &HeaderMap) -> String {
    let origin = request_origin(headers);
    let mut out = String::with_capacity(640);
    out.push_str("# jasonserver — 公開介紹頁允許檢索；後台、API、教材與代理路徑不允許爬取。\n");
    out.push_str("# 私人路徑同時以 X-Robots-Tag: noindex 標示：robots.txt 只擋爬取，\n");
    out.push_str("# noindex 才是要求「不要收錄」，兩件事分開做才不會互相抵銷。\n");
    out.push_str("User-agent: *\n");
    out.push_str("Allow: /\n");
    for prefix in PRIVATE_PATH_PREFIXES {
        out.push_str("Disallow: ");
        out.push_str(prefix);
        out.push('\n');
    }
    out.push('\n');
    out.push_str("Sitemap: ");
    out.push_str(&origin);
    out.push_str("/sitemap.xml\n");
    out
}

pub(super) async fn robots_txt_handler(headers: HeaderMap) -> Response {
    let mut response = robots_txt(&headers).into_response();
    response.headers_mut().insert(
        header::CONTENT_TYPE,
        HeaderValue::from_static("text/plain; charset=utf-8"),
    );
    response.headers_mut().insert(
        header::CACHE_CONTROL,
        HeaderValue::from_static("public, max-age=3600"),
    );
    response
}

/// INDEXNOW_V1（fix105）：搜尋引擎收錄狀態（設定頁「搜尋引擎收錄」卡片顯示用）。
#[derive(Debug, Clone, Serialize)]
pub(super) struct SeoStatus {
    /// Bing Webmaster Tools 的站台驗證 meta 是否已設定（環境變數 `BING_SITE_VERIFICATION`）。
    pub bing_verification: bool,
    /// Google Search Console 的站台驗證 meta 是否已設定（`GOOGLE_SITE_VERIFICATION`）。
    pub google_verification: bool,
    /// IndexNow 金鑰與最近一次提交結果。
    pub indexnow: super::indexnow::IndexNowStatus,
    /// 唯一該被收錄的網址（公開介紹頁）。
    pub landing: String,
    /// sitemap 的完整網址（要提交到搜尋引擎時可直接貼）。
    pub sitemap: String,
}

/// 站台驗證用的環境變數有沒有設（值是空的＝沒設）。
fn verification_env_set(name: &str) -> bool {
    std::env::var(name)
        .map(|raw| !sanitize_verification_token(&raw).is_empty())
        .unwrap_or(false)
}

pub(super) fn seo_status(headers: &HeaderMap) -> SeoStatus {
    let origin = request_origin(headers);
    SeoStatus {
        bing_verification: verification_env_set("BING_SITE_VERIFICATION"),
        google_verification: verification_env_set("GOOGLE_SITE_VERIFICATION"),
        indexnow: super::indexnow::status(&origin),
        landing: format!("{origin}/"),
        sitemap: format!("{origin}/sitemap.xml"),
    }
}

/// sitemap 的 `<lastmod>`（SEO_SITEMAP_LASTMOD，fix140）。
///
/// 誠實原則：不寫推測日期。取值順序
///   1. 環境變數 `SEO_LASTMOD=YYYY-MM-DD`（部署腳本可指定「內容實際更新日」）；
///   2. 執行檔的 mtime —— 本站是單一執行檔部署，內容更新必然跟著重新部署，mtime 就是
///      最接近「內容實際變更時間」的可用訊號；
///   3. 都取不到就整段省略（寧可沒有 lastmod，也不要寫一個假日期）。
fn sitemap_lastmod() -> Option<String> {
    if let Ok(raw) = std::env::var("SEO_LASTMOD") {
        let value = raw.trim().to_string();
        if is_iso_date(&value) {
            return Some(value);
        }
        tracing::warn!(
            value = %raw,
            "SEO_LASTMOD 不是 YYYY-MM-DD，改用執行檔時間"
        );
    }
    let exe = std::env::current_exe().ok()?;
    let modified = std::fs::metadata(exe).ok()?.modified().ok()?;
    let dt: chrono::DateTime<chrono::Utc> = modified.into();
    Some(dt.format("%Y-%m-%d").to_string())
}

/// 只接受 `YYYY-MM-DD`（避免環境變數把任意字串寫進 XML）。
fn is_iso_date(value: &str) -> bool {
    let bytes = value.as_bytes();
    bytes.len() == 10
        && bytes[4] == b'-'
        && bytes[7] == b'-'
        && bytes
            .iter()
            .enumerate()
            .all(|(i, b)| matches!(i, 4 | 7) || b.is_ascii_digit())
}

/// `GET /sitemap.xml`
///
/// 本站只有一個公開網址（介紹頁），其餘都在登入牆後 —— 不對外列出任何私人網址。
fn sitemap_xml(headers: &HeaderMap) -> String {
    let origin = request_origin(headers);
    let lastmod = match sitemap_lastmod() {
        Some(date) => format!("    <lastmod>{date}</lastmod>\n"),
        None => String::new(),
    };
    format!(
        r#"<?xml version="1.0" encoding="UTF-8"?>
<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">
  <url>
    <loc>{origin}/</loc>
{lastmod}  </url>
</urlset>
"#
    )
}

pub(super) async fn sitemap_xml_handler(headers: HeaderMap) -> Response {
    let mut response = sitemap_xml(&headers).into_response();
    response.headers_mut().insert(
        header::CONTENT_TYPE,
        HeaderValue::from_static("application/xml; charset=utf-8"),
    );
    response.headers_mut().insert(
        header::CACHE_CONTROL,
        HeaderValue::from_static("public, max-age=3600"),
    );
    response
}

/// 自訂 404 頁（SEO_404_PAGE，fix140）。
///
/// 舊版對未知路徑回的是「空 body 的 404」：狀態碼正確，但沒有任何導覽，
/// 對使用者與搜尋引擎都不友善（品質訊號也差）。這裡改成靜態 HTML 404 頁，
/// 並帶 `noindex` 與 `Cache-Control: no-store`；API／代理前綴維持純文字 404，
/// 避免前端既有的錯誤處理（依 status code 判斷）拿到 HTML。
const NOT_FOUND_HTML: &str = include_str!("static/404.html");

pub(super) async fn not_found_handler(
    headers: HeaderMap,
    uri: axum::http::Uri,
) -> Response {
    let path = uri.path();
    if path.starts_with("/api/")
        || path.starts_with("/admin/api/")
        || path.starts_with("/tc/")
        || path.starts_with("/pub/")
    {
        return (StatusCode::NOT_FOUND, "Not Found").into_response();
    }
    let mut response = html_page_response(&headers, NOT_FOUND_HTML.to_string());
    *response.status_mut() = StatusCode::NOT_FOUND;
    response.headers_mut().insert(
        header::CACHE_CONTROL,
        HeaderValue::from_static("no-store"),
    );
    response.headers_mut().insert(
        HeaderName::from_static("x-robots-tag"),
        HeaderValue::from_static("noindex, nofollow"),
    );
    response
}
