//! V6 navigation metadata and scoped assets. Existing handlers own authorization.
use super::{static_assets::admin_static_asset, Response};
use axum::extract::Path;
use axum::http::{header, HeaderValue, StatusCode};
use axum::response::IntoResponse;

const ROUTES: &str = include_str!("static/workspace/routes.json");

/// SHELL_PAGE_ASSETS_V1：遷移頁面的 factory 與頁面專用 CSS 白名單。
///
/// 這兩個檔案是 App Shell 唯一會動態載入的頁面資源。**刻意寫成靜態表**而不是
/// 由路徑組檔名再 `include_str!`：檔名必須在編譯期就固定，執行期只做完全比對
/// （`==`），因此不可能出現 `..`、絕對路徑、編碼繞過或讀到白名單外的檔案。
///
/// 新增一個遷移頁面時，這裡要同步加一筆，並在 `routes.json` 的
/// `factory`／`styles` 指向同一個檔名；`shell_page_assets_match_registry`
/// 測試會擋下「routes.json 指了但白名單沒有」的情況。
const PAGE_SCRIPTS: &[(&str, &str)] = &[
    (
        "detection-schedule.js",
        include_str!("static/workspace/pages/detection-schedule.js"),
    ),
    ("homework.js", include_str!("static/workspace/pages/homework.js")),
    ("credits.js", include_str!("static/workspace/pages/credits.js")),
    ("bulletins.js", include_str!("static/workspace/pages/bulletins.js")),
    ("settings.js", include_str!("static/workspace/pages/settings.js")),
    ("notifications.js", include_str!("static/workspace/pages/notifications.js")),
    ("devices.js", include_str!("static/workspace/pages/devices.js")),
    ("rest-days.js", include_str!("static/workspace/pages/rest-days.js")),
    ("update-times.js", include_str!("static/workspace/pages/update-times.js")),
    ("activity.js", include_str!("static/workspace/pages/activity.js")),
    ("shares.js", include_str!("static/workspace/pages/shares.js")),
    ("blacklist.js", include_str!("static/workspace/pages/blacklist.js")),
    ("suspensions.js", include_str!("static/workspace/pages/suspensions.js")),
    ("logs.js", include_str!("static/workspace/pages/logs.js")),
    ("health.js", include_str!("static/workspace/pages/health.js")),
    ("timetable.js", include_str!("static/workspace/pages/timetable.js")),
    ("radar.js", include_str!("static/workspace/pages/radar.js")),
    ("radar-input.js", include_str!("static/workspace/pages/radar-input.js")),
    ("files.js", include_str!("static/workspace/pages/files.js")),
    ("ai.js", include_str!("static/workspace/pages/ai.js")),
];

const PAGE_STYLES: &[(&str, &str)] = &[
    (
        "detection-schedule.css",
        include_str!("static/workspace/pages/detection-schedule.css"),
    ),
    (
        "homework.css",
        include_str!("static/workspace/pages/homework.css"),
    ),
    (
        "credits.css",
        include_str!("static/workspace/pages/credits.css"),
    ),
    (
        "bulletins.css",
        include_str!("static/workspace/pages/bulletins.css"),
    ),
    (
        "settings.css",
        include_str!("static/workspace/pages/settings.css"),
    ),
    (
        "notifications.css",
        include_str!("static/workspace/pages/notifications.css"),
    ),
    (
        "devices.css",
        include_str!("static/workspace/pages/devices.css"),
    ),
    (
        "rest-days.css",
        include_str!("static/workspace/pages/rest-days.css"),
    ),
    (
        "suspensions.css",
        include_str!("static/workspace/pages/suspensions.css"),
    ),
    (
        "logs.css",
        include_str!("static/workspace/pages/logs.css"),
    ),
    (
        "timetable.css",
        include_str!("static/workspace/pages/timetable.css"),
    ),
    (
        "radar.css",
        include_str!("static/workspace/pages/radar.css"),
    ),
    (
        "radar-input.css",
        include_str!("static/workspace/pages/radar-input.css"),
    ),
    (
        "files.css",
        include_str!("static/workspace/pages/files.css"),
    ),
    (
        "ai.css",
        include_str!("static/workspace/pages/ai.css"),
    ),
    (
        "health.css",
        include_str!("static/workspace/pages/health.css"),
    ),
    (
        "blacklist.css",
        include_str!("static/workspace/pages/blacklist.css"),
    ),
    (
        "shares.css",
        include_str!("static/workspace/pages/shares.css"),
    ),
    (
        "activity.css",
        include_str!("static/workspace/pages/activity.css"),
    ),
    (
        "update-times.css",
        include_str!("static/workspace/pages/update-times.css"),
    ),
];

pub(super) async fn registry() -> Response {
    admin_static_asset("application/json; charset=utf-8", ROUTES)
}

pub(super) async fn controller() -> Response {
    admin_static_asset(
        "application/javascript; charset=utf-8",
        include_str!("static/workspace/navigation.js"),
    )
}

pub(super) async fn styles() -> Response {
    admin_static_asset(
        "text/css; charset=utf-8",
        include_str!("static/workspace/workspace.css"),
    )
}

/// GET /admin/static/workspace/pages/{file}
///
/// 單一進入點，先查 JS 白名單再查 CSS 白名單（兩者檔名不可能重複：副檔名不同）。
/// 完全比對、不做任何字串拼接或路徑正規化，因此 `..`／絕對路徑／編碼繞過
/// 都不可能命中；非白名單一律 404（不回 403，避免洩漏白名單內容）。
pub(super) async fn page_asset(Path(file): Path<String>) -> Response {
    if let Some((_, body)) = PAGE_SCRIPTS.iter().find(|(name, _)| *name == file) {
        return admin_static_asset("application/javascript; charset=utf-8", body);
    }
    if let Some((_, body)) = PAGE_STYLES.iter().find(|(name, _)| *name == file) {
        return admin_static_asset("text/css; charset=utf-8", body);
    }
    (StatusCode::NOT_FOUND, "not found").into_response()
}

pub(super) async fn glow() -> Response {
    let mut response = (&include_bytes!("static/workspace/glow.png")[..]).into_response();
    response.headers_mut().insert(
        header::CONTENT_TYPE,
        HeaderValue::from_static("image/png"),
    );
    response.headers_mut().insert(
        header::CACHE_CONTROL,
        HeaderValue::from_static("public, max-age=86400"),
    );
    response
}

/// Opt-in applied after existing authentication and before CSP/ETag are computed.
///
/// SHELL_ASSETS_GLOBAL_V1：社群外殼資產（workspace.css／navigation.js）已改由
/// `pages::inject_theme()` 這個共用注入點統一掛載，這裡只負責補上「伺服器端已知
/// 的路由 id」（`<html data-workspace-route>`），讓 navigation.js 不必用 pathname
/// 猜路由。原本的 `cfg!(feature = "workspace_v6")` 判斷已移除——`Cargo.toml` 從未
/// 定義該 feature，那段程式在任何建置下都是死碼（這也是全站外殼從未生效的根因）。
pub(super) fn decorate(html: String, route: &'static str) -> String {
    const ASSETS: &str = concat!(
        r#"<link rel="stylesheet" href="/admin/static/workspace/workspace.css">"#,
        r#"<script defer src="/admin/static/workspace/navigation.js"></script>"#,
    );
    let marker = format!("<html data-workspace-route=\"{route}\"");
    let decorated = html.replacen("<html", &marker, 1);
    if decorated.contains("/admin/static/workspace/workspace.css") {
        return decorated;
    }
    decorated.replacen("</head>", &(ASSETS.to_string() + "</head>"), 1)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn workspace_registry_has_unique_ids_and_resolvable_parents() {
        let routes: Vec<serde_json::Value> = serde_json::from_str(ROUTES).unwrap();
        let mut ids = std::collections::HashSet::new();
        for route in &routes {
            assert!(ids.insert(route["id"].as_str().unwrap()));
            if let Some(url) = route["url"].as_str() {
                assert!(url.starts_with('/') && !url.starts_with("//"));
            }
        }
        for route in &routes {
            for key in ["parent", "back"] {
                if let Some(id) = route[key].as_str() {
                    assert!(ids.contains(id));
                }
            }
        }
    }

    // SHELL_PAGE_ASSETS_V1：routes.json 指到的 factory／styles 一定要在白名單裡，
    // 否則線上會 404（而且只有實際切到那一頁才會發現）。
    #[test]
    fn shell_page_assets_match_registry() {
        let routes: Vec<serde_json::Value> = serde_json::from_str(ROUTES).unwrap();
        for route in &routes {
            if route["shell"].as_bool() != Some(true) {
                continue;
            }
            let factory = route["factory"].as_str().expect("shell route 需要 factory");
            assert!(
                PAGE_SCRIPTS.iter().any(|(name, _)| *name == factory),
                "factory 不在 PAGE_SCRIPTS 白名單：{factory}"
            );
            for style in route["styles"].as_array().cloned().unwrap_or_default() {
                let style = style.as_str().expect("styles 必須是字串");
                let name = style
                    .strip_prefix("/admin/static/workspace/pages/")
                    .expect("styles 必須指向 pages/ 白名單目錄");
                assert!(
                    PAGE_STYLES.iter().any(|(registered, _)| *registered == name),
                    "styles 不在 PAGE_STYLES 白名單：{name}"
                );
            }
        }
    }

    // SHELL_PAGE_ASSETS_V1：白名單本身只允許扁平檔名（不可含路徑分隔或 `..`）。
    #[test]
    fn shell_page_asset_names_are_flat() {
        for (name, _) in PAGE_SCRIPTS.iter().chain(PAGE_STYLES.iter()) {
            assert!(!name.contains('/') && !name.contains('\\') && !name.contains(".."));
            assert!(name.ends_with(".js") || name.ends_with(".css"));
        }
    }

    // SHELL_ASSETS_GLOBAL_V1：decorate() 不再受（從未定義的）`workspace_v6` feature
    // 控制，這個測試原本因為 `cfg(feature = ...)` 而永遠不編譯，現在才會真的跑。
    #[test]
    fn workspace_decoration_is_external_and_preserves_page_body() {
        let original = "<html data-auth=\"ok\"><head></head><body><main id=\"files\">items</main></body></html>";
        let decorated = decorate(original.to_string(), "files");
        assert!(decorated.contains(r#"data-workspace-route="files" data-auth="ok""#));
        assert!(decorated.contains(r#"src="/admin/static/workspace/navigation.js""#));
        assert!(decorated.contains(r#"<main id="files">items</main>"#));
    }
}

#[cfg(all(test, feature = "workspace_v6"))]
#[tokio::test]
#[ignore = "explicit loopback-only fixture for Playwright"]
async fn workspace_browser_fixture() {
    use super::{build_admin_router, AdminWebState, LOCAL_SESSION_COOKIE, RequestAccountState};
    use std::{fs::OpenOptions, io::Write, os::unix::fs::OpenOptionsExt, path::PathBuf};

    let directory = PathBuf::from(std::env::var_os("TRONCLASS_V6_FIXTURE").expect("fixture directory"));
    assert!(directory.is_absolute());
    assert_eq!(
        std::env::var("TRONCLASS_ALLOW_INSECURE_LOCAL_HTTP").as_deref(),
        Ok("1"),
        "the existing loopback-only development switch must be explicit",
    );
    let sandbox = tempfile::tempdir_in(&directory).unwrap();
    std::env::set_current_dir(sandbox.path()).unwrap();
    let materials = sandbox.path().join("materials");
    std::fs::create_dir(&materials).unwrap();
    std::env::set_var("TRONCLASS_MATERIALS_DIR", &materials);
    let db = crate::db::AccountsDb::open(sandbox.path().join("fixture.db")).await.unwrap();
    let state = AdminWebState::new("", Vec::<RequestAccountState>::new(), db, None, None, 60);
    let admin = state.create_session("v6-fixture-admin".into(), true, false).await.unwrap();
    let member = state.create_session("v6-fixture-member".into(), false, false).await.unwrap();
    let mut logout = serde_json::Map::new();
    for engine in ["chromium", "firefox", "webkit"] {
        let token = state.create_session(format!("v6-logout-{engine}"), false, false).await.unwrap();
        logout.insert(engine.into(), serde_json::Value::String(token.access));
    }
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let manifest = serde_json::json!({
        "origin": format!("http://{}", listener.local_addr().unwrap()),
        "cookieName": LOCAL_SESSION_COOKIE,
        "admin": admin.access,
        "member": member.access,
        "logout": logout
    });
    let mut output = OpenOptions::new()
        .create_new(true)
        .write(true)
        .mode(0o600)
        .open(directory.join("sessions.json"))
        .unwrap();
    write!(output, "{manifest}").unwrap();
    output.sync_all().unwrap();
    axum::serve(listener, build_admin_router(state).into_make_service_with_connect_info::<std::net::SocketAddr>())
        .await
        .unwrap();
}
