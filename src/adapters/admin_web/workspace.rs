//! V6 navigation metadata and scoped assets. Existing handlers own authorization.
use super::{static_assets::admin_static_asset, Response};
use axum::http::{header, HeaderValue};
use axum::response::IntoResponse;

const ROUTES: &str = include_str!("static/workspace/routes.json");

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
pub(super) fn decorate(html: String, route: &'static str) -> String {
    if !cfg!(feature = "workspace_v6") {
        return html;
    }
    const ASSETS: &str = concat!(
        r#"<link rel="stylesheet" href="/admin/static/workspace/workspace.css">"#,
        r#"<script defer src="/admin/static/workspace/navigation.js"></script>"#,
    );
    let marker = format!("<html data-workspace-route=\"{route}\"");
    html.replacen("<html", &marker, 1)
        .replacen("</head>", &(ASSETS.to_string() + "</head>"), 1)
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

    #[cfg(feature = "workspace_v6")]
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
