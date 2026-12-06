#![allow(dead_code)]
#![allow(clippy::collapsible_if)]
#![allow(clippy::derivable_impls)]
#![allow(clippy::field_reassign_with_default)]
#![allow(clippy::manual_clamp)]
#![allow(clippy::manual_is_multiple_of)]
#![allow(clippy::map_entry)]
#![allow(clippy::print_literal)]
#![allow(clippy::result_large_err)]
#![allow(clippy::too_many_arguments)]
#![allow(clippy::type_complexity)]
#![allow(clippy::upper_case_acronyms)]
#![allow(clippy::while_let_on_iterator)]
#![allow(clippy::wrong_self_convention)]

//! Tronclass Rollcall — 程式進入點
//!
//! 負責：
//! 1. 解析命令列參數（設定檔路徑）
//! 2. 初始化日誌（tracing）
//! 3. 載入並驗證設定（config.toml + accounts.db）
//! 4. 建立監控器上下文（每帳號各自登錄 + 共用 Line Bot）
//! 5. 啟動 Webhook 伺服器（若 Line Bot 啟用）
//! 6. 進入主監控循環
//! 7. 優雅關閉（捕捉 Ctrl+C / SIGTERM）
//!
//! Credits:
//! [KrsMt-0113/XMU-Rollcall-Bot](https://github.com/KrsMt-0113/XMU-Rollcall-Bot)

mod account;
mod adapters;
mod api;
mod atomic_write;
mod auth;
mod class_reminders;
mod credits_sync;
mod config;
mod dashboard_auth;
// LOGIN_GEO_ALERT_V1：登入 IP 國家判定（新位置登入告警只在境外／異常時發）。
mod geoip;
mod db;
mod detection_schedule;
mod holidays;
mod homework_cache;
mod homework_reminders;
// HOSTING_IP_BLOCK_V1：判定來源 IP 是否屬於雲端／VPS／機房代管商（全站封鎖用）。
mod hosting_ip;
mod logs;
mod metrics_history;
mod monitor;
mod monitor_alerts;
mod monitor_watchdog;
// RADAR_PANEL_V1（fix70）：雷達設定的執行期有效值（設定檔基準值＋面板覆寫）。
mod radar_settings;
mod qr_timing_log;
mod rollcalls;
mod runtime_settings;
mod secret_encryption;
mod session_client;
mod text_utils;
mod timetable_source;
mod timetable_sync;
mod trusted_ip;
// UPDATE_TIMES_PAGE_V1：各背景資料的最後更新時間登記簿。
mod update_times;
mod web_push_notifications;

use std::io::Read;
use std::path::PathBuf;
use std::sync::Arc;

use miette::Result;
use tracing::{error, info, warn};
use tracing_subscriber::{
    fmt::{self, format::Writer, time::FormatTime},
    prelude::*,
    EnvFilter,
};

// ─── 帳號管理子命令 ───────────────────────────────────────────────────────────

enum AccountCmd {
    List,
    Show {
        id: String,
    },
    Add {
        id: String,
        provider: String,
        username: String,
        password: String,
        line_user_id: String,
        discord_user_id: String,
        enabled: bool,
        is_admin: bool,
        /// VIEWER_NO_SCHOOL_API_V1：唯讀檢視者（不監控、不登入學校系統）。
        is_viewer: bool,
    },
    Bind {
        id: String,
        line_user_id: Option<String>,
        discord_user_id: Option<String>,
    },
    Remove {
        id: String,
    },
    Enable {
        id: String,
    },
    Disable {
        id: String,
    },
    SetAdmin {
        id: String,
        is_admin: bool,
    },
    /// 預先為 Web Dashboard 設定獨立密碼（從 stdin 讀取）。
    SetDashboardPassword {
        id: String,
        password: String,
    },
    /// 將既有帳號的密碼與 session cookie 重新寫入（以啟用 at-rest 加密）。
    Reencrypt,
    /// SECRET_ROTATE_CLI_V1：把所有密文收斂到目前 master key（含明文→加密、舊 key→新 key），
    /// 並回報解不開的帳號。`--dry-run` 只檢查不寫入。
    RotateSecret {
        dry_run: bool,
    },
}

impl AccountCmd {
    fn parse_from(args: &[String], i: &mut usize) -> Self {
        let subcmd = args.get(*i).map(String::as_str).unwrap_or("");
        match subcmd {
            "list" => Self::List,
            "show" => {
                *i += 1;
                let id = cli_require_positional(args, *i, "show", "<id>");
                Self::Show { id }
            }
            "add" => {
                *i += 1;
                let id = cli_require_positional(args, *i, "add", "<id>");
                let mut provider = String::new();
                let mut username = String::new();
                let mut password = String::new();
                // CLI_PASSWORD_STDIN_V1：上游密碼可改從 stdin 讀取，
                // 避免 -P 把密碼留在 shell 歷史紀錄與程序引數清單（/proc、ps 可見）。
                let mut password_stdin = false;
                let mut line_user_id = String::new();
                let mut discord_user_id = String::new();
                let mut enabled = true;
                let mut is_admin = false;
                let mut is_viewer = false;
                *i += 1;
                while *i < args.len() {
                    match args[*i].as_str() {
                        "-p" | "--provider" => {
                            *i += 1;
                            provider = cli_require_value(args, *i, "--provider");
                        }
                        "-u" | "--username" => {
                            *i += 1;
                            username = cli_require_value(args, *i, "--username");
                        }
                        "-P" | "--password" => {
                            *i += 1;
                            password = cli_require_value(args, *i, "--password");
                        }
                        "--password-stdin" | "--stdin" => password_stdin = true,
                        "--line-user-id" => {
                            *i += 1;
                            line_user_id = cli_require_value(args, *i, "--line-user-id");
                        }
                        "--discord-user-id" => {
                            *i += 1;
                            discord_user_id = cli_require_value(args, *i, "--discord-user-id");
                        }
                        "--disabled" => enabled = false,
                        "--admin" => is_admin = true,
                        "--viewer" => is_viewer = true,
                        other => {
                            eprintln!("未知引數：{other}");
                            std::process::exit(1);
                        }
                    }
                    *i += 1;
                }
                if provider.is_empty() {
                    eprintln!("錯誤：account add 需要 -p/--provider");
                    std::process::exit(1);
                }
                if username.is_empty() {
                    eprintln!("錯誤：account add 需要 -u/--username");
                    std::process::exit(1);
                }
                // CLI_PASSWORD_STDIN_V1：兩種密碼來源擇一。
                if password_stdin {
                    if !password.is_empty() {
                        eprintln!("錯誤：--password-stdin 與 -P/--password 不可同時使用");
                        std::process::exit(1);
                    }
                    password = read_password_from_stdin("Tronclass 密碼");
                } else if !password.is_empty() {
                    eprintln!(
                        "⚠️ 密碼以命令列引數傳入，將留在 shell 歷史紀錄與程序引數清單中；建議改用 --password-stdin"
                    );
                }
                if password.is_empty() {
                    eprintln!("錯誤：account add 需要 -P/--password 或 --password-stdin");
                    std::process::exit(1);
                }
                if is_admin && is_viewer {
                    eprintln!("錯誤：--admin 與 --viewer 互斥");
                    std::process::exit(1);
                }
                Self::Add {
                    id,
                    provider,
                    username,
                    password,
                    line_user_id,
                    discord_user_id,
                    enabled,
                    is_admin,
                    is_viewer,
                }
            }
            "bind" => {
                *i += 1;
                let id = cli_require_positional(args, *i, "bind", "<id>");
                let mut line_user_id = None;
                let mut discord_user_id = None;
                *i += 1;
                while *i < args.len() {
                    match args[*i].as_str() {
                        "--line-user-id" => {
                            *i += 1;
                            line_user_id = Some(cli_require_value(args, *i, "--line-user-id"));
                        }
                        "--discord-user-id" => {
                            *i += 1;
                            discord_user_id =
                                Some(cli_require_value(args, *i, "--discord-user-id"));
                        }
                        other => {
                            eprintln!("未知引數：{other}");
                            std::process::exit(1);
                        }
                    }
                    *i += 1;
                }
                if line_user_id.is_none() && discord_user_id.is_none() {
                    eprintln!("錯誤：account bind 至少需要一個綁定參數");
                    std::process::exit(1);
                }
                Self::Bind {
                    id,
                    line_user_id,
                    discord_user_id,
                }
            }
            "dashboard-password" | "set-dashboard-password" => {
                *i += 1;
                let id = cli_require_positional(args, *i, "dashboard-password", "<id>");
                *i += 1;
                match args.get(*i).map(String::as_str) {
                    Some("--stdin") | Some("--password-stdin") => {
                        *i += 1;
                    }
                    _ => {
                        eprintln!(
                            "錯誤：account dashboard-password 必須使用 --stdin，避免將 Dashboard 密碼暴露在命令列歷史紀錄中"
                        );
                        std::process::exit(1);
                    }
                }
                if *i < args.len() {
                    eprintln!("錯誤：account dashboard-password 不接受額外引數");
                    std::process::exit(1);
                }
                let password = read_password_from_stdin("Dashboard 密碼");
                Self::SetDashboardPassword { id, password }
            }
            "admin" => {
                *i += 1;
                let id = cli_require_positional(args, *i, "admin", "<id>");
                Self::SetAdmin { id, is_admin: true }
            }
            "unadmin" => {
                *i += 1;
                let id = cli_require_positional(args, *i, "unadmin", "<id>");
                Self::SetAdmin {
                    id,
                    is_admin: false,
                }
            }
            "remove" => {
                *i += 1;
                let id = cli_require_positional(args, *i, "remove", "<id>");
                Self::Remove { id }
            }
            "reencrypt" => Self::Reencrypt,
            "rotate-secret" => {
                let mut dry_run = false;
                while *i + 1 < args.len() {
                    match args[*i + 1].as_str() {
                        "--dry-run" => {
                            dry_run = true;
                            *i += 1;
                        }
                        other => {
                            eprintln!("rotate-secret 不認識的參數：{other}（可用 --dry-run）");
                            std::process::exit(1);
                        }
                    }
                }
                Self::RotateSecret { dry_run }
            }
            "enable" => {
                *i += 1;
                let id = cli_require_positional(args, *i, "enable", "<id>");
                Self::Enable { id }
            }
            "disable" => {
                *i += 1;
                let id = cli_require_positional(args, *i, "disable", "<id>");
                Self::Disable { id }
            }
            "" => {
                eprintln!(
                    "錯誤：account 需要子命令\n用法：account <list|show|add|bind|admin|unadmin|dashboard-password|remove|enable|disable|reencrypt|rotate-secret>"
                );
                std::process::exit(1);
            }
            other => {
                eprintln!("未知的 account 子命令：{other}");
                std::process::exit(1);
            }
        }
    }
}

fn cli_require_positional(args: &[String], i: usize, cmd: &str, name: &str) -> String {
    match args.get(i) {
        Some(v) if !v.starts_with('-') => v.clone(),
        _ => {
            eprintln!("錯誤：account {cmd} 需要 {name}");
            std::process::exit(1);
        }
    }
}

fn cli_require_value(args: &[String], i: usize, flag: &str) -> String {
    match args.get(i) {
        Some(v) => v.clone(),
        None => {
            eprintln!("錯誤：{flag} 需要一個值");
            std::process::exit(1);
        }
    }
}

/// Read a password from a pipe or redirected stdin.  Requiring stdin
/// keeps it out of shell history and process argument listings.
///
/// CLI_PASSWORD_STDIN_V1：從 dashboard-password 專用函式一般化，
/// 供 `account add --password-stdin` 重用（purpose 用於錯誤訊息）。
fn read_password_from_stdin(purpose: &str) -> String {
    let mut password = String::new();
    if let Err(error) = std::io::stdin().read_to_string(&mut password) {
        eprintln!("錯誤：無法從 stdin 讀取 {purpose}：{error}");
        std::process::exit(1);
    }
    let password = password.trim_end_matches(&['\r', '\n'][..]).to_string();
    if password.is_empty() {
        eprintln!("錯誤：{purpose}不可為空");
        std::process::exit(1);
    }
    password
}

// ─── 命令列引數 ───────────────────────────────────────────────────────────────

/// CLI 子命令
enum Subcommand {
    /// 正常啟動（預設）
    Run { validate_only: bool },
    /// 初始化設定檔
    Init { force: bool },
    /// 帳號管理
    Account(AccountCmd),
}

/// 命令列引數結構
struct CliArgs {
    /// 設定檔路徑（預設：`./config/config.toml`）
    config_path: PathBuf,

    /// 帳號資料庫路徑（預設：`./config/accounts.db`）
    accounts_path: PathBuf,

    /// 是否印出版本資訊後退出
    show_version: bool,

    /// 是否印出說明後退出
    show_help: bool,

    /// 子命令
    subcommand: Subcommand,
}

impl CliArgs {
    fn parse() -> Self {
        let args: Vec<String> = std::env::args().collect();
        let mut config_path = PathBuf::from("config/config.toml");
        let mut accounts_path = PathBuf::from("config/accounts.db");
        let mut show_version = false;
        let mut show_help = false;
        let mut validate_only = false;
        let mut init_force = false;
        let mut subcommand_tag: Option<&'static str> = None;
        let mut account_cmd: Option<AccountCmd> = None;

        let mut i = 1usize;
        while i < args.len() {
            match args[i].as_str() {
                "-v" | "--version" => show_version = true,
                "-h" | "--help" => show_help = true,
                "--validate" => validate_only = true,
                "--force" | "-f" => init_force = true,
                "-c" | "--config" => {
                    i += 1;
                    if i < args.len() {
                        config_path = PathBuf::from(&args[i]);
                    } else {
                        eprintln!("錯誤：-c/--config 需要指定路徑");
                        std::process::exit(1);
                    }
                }
                "-a" | "--accounts" => {
                    i += 1;
                    if i < args.len() {
                        accounts_path = PathBuf::from(&args[i]);
                    } else {
                        eprintln!("錯誤：-a/--accounts 需要指定路徑");
                        std::process::exit(1);
                    }
                }
                "init" => subcommand_tag = Some("init"),
                "account" => {
                    subcommand_tag = Some("account");
                    i += 1;
                    account_cmd = Some(AccountCmd::parse_from(&args, &mut i));
                    break;
                }
                other if !other.starts_with('-') && subcommand_tag.is_none() => {
                    config_path = PathBuf::from(other);
                }
                other => {
                    eprintln!("未知引數：{other}");
                    std::process::exit(1);
                }
            }
            i += 1;
        }

        let subcommand = match subcommand_tag {
            Some("init") => Subcommand::Init { force: init_force },
            // UNWRAP_SWEEP_V1：parse 迴圈保證 tag=account 時一定已設值；仍不 unwrap，
            // 缺值時給明確錯誤而不是 panic 訊息。
            Some("account") => match account_cmd {
                Some(cmd) => Subcommand::Account(cmd),
                None => {
                    eprintln!("錯誤：account 需要子命令");
                    std::process::exit(1);
                }
            },
            _ => Subcommand::Run { validate_only },
        };

        Self {
            config_path,
            accounts_path,
            show_version,
            show_help,
            subcommand,
        }
    }
}

// ─── 版本資訊 ─────────────────────────────────────────────────────────────────

const VERSION: &str = env!("CARGO_PKG_VERSION");
const PKG_NAME: &str = env!("CARGO_PKG_NAME");
const DESCRIPTION: &str = env!("CARGO_PKG_DESCRIPTION");

fn print_version() {
    println!("{PKG_NAME} v{VERSION}");
    println!("{DESCRIPTION}");
}

fn print_help() {
    println!("{PKG_NAME} v{VERSION}");
    println!("{DESCRIPTION}");
    println!();
    println!("用法：");
    println!("  {PKG_NAME} [選項] [設定檔路徑]");
    println!("  {PKG_NAME} init [--force] [-c <PATH>]");
    println!("  {PKG_NAME} account <子命令> [-a <PATH>]");
    println!();
    println!("子命令：");
    println!("  init                       產生預設 config.toml");
    println!("    --force, -f              覆蓋已存在的檔案");
    println!();
    println!("  account list               列出所有帳號");
    println!("  account show <id>          顯示帳號詳情");
    println!("  account add <id>           新增帳號");
    println!("    -p, --provider <name>      Provider 名稱（必填）");
    println!("    -u, --username <user>      使用者名稱（必填）");
    println!("    -P, --password <pass>      Tronclass 上游密碼（會留在 shell 歷史紀錄，建議改用 --password-stdin；首次網站登入後會強制改 Dashboard 密碼）");
    println!("    --password-stdin           從 stdin 讀取上游密碼，不留在 shell 歷史紀錄（建議）");
    println!("    --line-user-id <uid>       Line User ID（選填）");
    println!("    --discord-user-id <id>     Discord User ID（選填）");
    println!("    --admin                    新增時授予 Web 管理頁管理員權限");
    println!("    --viewer                   新增為唯讀檢視者（只能登入儀表板查看；不監控、不登入學校系統）");
    println!("    --disabled                 新增時停用帳號");
    println!("  account bind <id>           更新帳號的 adapter 使用者綁定");
    println!("    --line-user-id <uid>       更新 Line User ID");
    println!("    --discord-user-id <id>     更新 Discord User ID");
    println!("  account admin <id>          授予 Web 管理頁管理員權限");
    println!("  account unadmin <id>        移除 Web 管理頁管理員權限");
    println!("  account dashboard-password <id> --stdin");
    println!("                             從 stdin 設定獨立 Dashboard 密碼");
    println!("  account remove <id>        刪除帳號");
    println!("  account enable <id>        啟用帳號");
    println!("  account disable <id>       停用帳號");
    println!("  account reencrypt          將所有既有帳號的密碼/憑證重新寫入（啟用 at-rest 加密）");
    println!("  account rotate-secret [--dry-run]");
    println!("                             master key 輪替：把所有密文收斂到目前 TRONCLASS_MASTER_KEY，");
    println!("                             舊 key 放在 TRONCLASS_MASTER_KEY_OLD；完成且無錯誤後即可移除舊 key");
    println!();
    println!("選項：");
    println!("  -c, --config <PATH>    指定設定檔路徑（預設：config/config.toml）");
    println!("  -a, --accounts <PATH>  指定帳號資料庫路徑（預設：config/accounts.db）");
    println!("  --validate             只驗證設定檔，不啟動程式");
    println!("  -v, --version          顯示版本資訊");
    println!("  -h, --help             顯示此說明");
    println!();
    println!("環境變數：");
    println!("  TRONCLASS_ROLLCALL__PROVIDERS__<name>__BASE_URL  覆蓋設定中的 Base URL");
    println!("  RUST_LOG                                          控制日誌等級（info, debug…）");
}

// ─── 設定初始化 ───────────────────────────────────────────────────────────────

const CONFIG_EXAMPLE: &str = include_str!("../config/config.toml.example");

fn run_init(config_path: &PathBuf, force: bool) -> std::io::Result<()> {
    write_init_file(config_path, CONFIG_EXAMPLE, force)?;
    println!("💡 帳號資料庫將在首次啟動時自動建立（預設：config/accounts.db）");
    println!("💡 使用 `{PKG_NAME} account add` 新增帳號");
    Ok(())
}

fn write_init_file(path: &PathBuf, content: &str, force: bool) -> std::io::Result<()> {
    if path.exists() && !force {
        eprintln!("⚠️  已存在：{}（使用 --force 強制覆蓋）", path.display());
        return Ok(());
    }
    if let Some(parent) = path.parent() {
        std::fs::create_dir_all(parent)?;
    }
    std::fs::write(path, content)?;
    println!("✅ 已建立：{}", path.display());
    Ok(())
}

// ─── 帳號管理指令執行 ─────────────────────────────────────────────────────────

/// LOGIN_BEFORE_HTTP_V1：啟動所有帳號的監控（登入在背景進行，不阻斷 HTTP 服務）。
///
/// - 每個帳號一個背景任務，依序錯開 `STAGGER` 秒，避免同時對學校端發出大量登入。
/// - 每次嘗試都走 `MonitorSpawner::spawn_account`（讀 DB → 解析 → 登入 → 登錄 → 啟動循環）。
///   設定無效、密碼錯誤、學校暫時不可用，都只會排定下一次重試，不影響其他帳號與後台。
/// - 重試退避：60 秒起、每次加倍、上限 30 分鐘（避免對學校端連續嘗試錯誤密碼而觸發鎖定）。
/// - 帳號已在監控中（例如管理員已手動啟動）時自動停止。
fn spawn_account_startups(spawner: monitor::MonitorSpawner, account_ids: Vec<String>) {
    const STAGGER: std::time::Duration = std::time::Duration::from_secs(2);
    const FIRST_RETRY: std::time::Duration = std::time::Duration::from_secs(60);
    const MAX_RETRY: std::time::Duration = std::time::Duration::from_secs(30 * 60);
    for (index, account_id) in account_ids.into_iter().enumerate() {
        let spawner = spawner.clone();
        let tracker = spawner.clone();
        let first_wait = STAGGER * (index as u32);
        let handle = tokio::spawn(async move {
            let mut wait = first_wait;
            let mut backoff = FIRST_RETRY;
            loop {
                tokio::time::sleep(wait).await;
                if spawner.is_active(&account_id) {
                    break;
                }
                match spawner.spawn_account(&account_id).await {
                    Ok(started) => {
                        info!(account = %started.account_id, "帳號已開始監控");
                        break;
                    }
                    Err(reason) => {
                        // B1：學校明確回報帳密錯誤時，重試不會成功，只會累積學校端的失敗紀錄。
                        // 停止背景重試；使用者在後台改密碼後，set_password 會呼叫 respawn_account 重新啟動。
                        if reason.starts_with(monitor::CREDENTIAL_ERROR_PREFIX) {
                            warn!(
                                account = %account_id,
                                error = %reason,
                                "學校回報帳號或密碼錯誤，已停止背景自動重試（請在後台更新密碼）"
                            );
                            break;
                        }
                        warn!(
                            account = %account_id,
                            retry_in_secs = backoff.as_secs(),
                            error = %reason,
                            "帳號啟動失敗，稍後背景重試"
                        );
                        wait = backoff;
                        backoff = (backoff * 2).min(MAX_RETRY);
                    }
                }
            }
        });
        // GRACEFUL_SHUTDOWN_V2：登記背景登入任務，關閉時一併中止。
        tracker.track_startup_task(handle.abort_handle());
    }
}

async fn run_account_cmd(db: db::AccountsDb, cmd: AccountCmd) -> Result<()> {
    use account::RawAccountConfig;

    match cmd {
        AccountCmd::List => {
            let accounts = db.list().await?;
            if accounts.is_empty() {
                println!("（沒有帳號）");
            } else {
                println!(
                    "{:<20} {:<12} {:<30} {:<8} {:<7} {:<10} {:<34} {}",
                    "ID",
                    "Provider",
                    "Username",
                    "Enabled",
                    "Admin",
                    "Dashboard",
                    "Line User ID",
                    "Discord User ID"
                );
                println!("{}", "─".repeat(136));
                for a in &accounts {
                    println!(
                        "{:<20} {:<12} {:<30} {:<8} {:<7} {:<10} {:<34} {}",
                        a.id,
                        a.provider,
                        a.username,
                        if a.enabled { "✓" } else { "✗" },
                        // VIEWER_NO_SCHOOL_API_V1：Admin 欄以 V 標示檢視者
                        if a.is_admin { "✓" } else if a.is_viewer { "V" } else { "" },
                        if a.dashboard_password_hash.is_empty() {
                            "首次登入"
                        } else {
                            "已設定"
                        },
                        a.line_user_id,
                        a.discord_user_id,
                    );
                }
                println!();
                println!("共 {} 個帳號", accounts.len());
            }
        }
        AccountCmd::Show { id } => match db.get(&id).await? {
            None => {
                eprintln!("找不到帳號：{id}");
                std::process::exit(1);
            }
            Some(a) => {
                println!("ID:           {}", a.id);
                println!("Provider:     {}", a.provider);
                println!("Username:     {}", a.username);
                println!("Password:     {}", "*".repeat(a.password.len().min(16)));
                println!(
                    "Dashboard password: {}",
                    if a.dashboard_password_hash.is_empty() {
                        "未設定（首次可用 Tronclass 密碼登入，且會強制建立新 Dashboard 密碼）"
                    } else {
                        "已設定"
                    }
                );
                println!("Enabled:      {}", if a.enabled { "是" } else { "否" });
                println!("Admin:        {}", if a.is_admin { "是" } else { "否" });
                // VIEWER_NO_SCHOOL_API_V1
                println!(
                    "Viewer:       {}",
                    if a.is_viewer { "是（唯讀，不連線學校系統）" } else { "否" }
                );
                println!(
                    "Line User ID: {}",
                    if a.line_user_id.is_empty() {
                        "(未設定)"
                    } else {
                        &a.line_user_id
                    }
                );
                println!(
                    "Discord User ID: {}",
                    if a.discord_user_id.is_empty() {
                        "(未設定)"
                    } else {
                        &a.discord_user_id
                    }
                );
            }
        },
        AccountCmd::Add {
            id,
            provider,
            username,
            password,
            line_user_id,
            discord_user_id,
            enabled,
            is_admin,
            is_viewer,
        } => {
            let account = RawAccountConfig {
                id: id.clone(),
                provider,
                username,
                password,
                enabled,
                line_user_id,
                discord_user_id,
                session_cookie: String::new(),
                is_admin,
                is_viewer,
                dashboard_password_hash: String::new(),
            };
            db.insert(&account).await?;
            // VIEWER_NO_SCHOOL_API_V1：is_viewer 是獨立欄位，insert 不含它，需另外設定。
            if is_viewer {
                db.set_viewer(&id, true).await?;
                println!("✅ 已新增檢視者帳號：{id}（唯讀，不監控、不登入學校系統）");
            } else {
                println!("✅ 已新增帳號：{id}");
            }
            println!(
                "ℹ️ Dashboard 密碼尚未設定；首次可用 Tronclass 密碼登入網站，且系統會強制立即設定新的 Dashboard 密碼。"
            );
        }
        AccountCmd::Bind {
            id,
            line_user_id,
            discord_user_id,
        } => {
            if let Some(value) = line_user_id {
                if !db.set_line_user_id(&id, &value).await? {
                    eprintln!("找不到帳號：{id}");
                    std::process::exit(1);
                }
            }
            if let Some(value) = discord_user_id {
                if !db.set_discord_user_id(&id, &value).await? {
                    eprintln!("找不到帳號：{id}");
                    std::process::exit(1);
                }
            }
            println!("✅ 已更新帳號綁定：{id}");
        }
        AccountCmd::Remove { id } => {
            if db.delete(&id).await? {
                crate::session_client::invalidate(&id);
                println!("✅ 已刪除帳號：{id}");
            } else {
                eprintln!("找不到帳號：{id}");
                std::process::exit(1);
            }
        }
        AccountCmd::Enable { id } => {
            if db.set_enabled(&id, true).await? {
                println!("✅ 已啟用帳號：{id}");
            } else {
                eprintln!("找不到帳號：{id}");
                std::process::exit(1);
            }
        }
        AccountCmd::Disable { id } => {
            if db.set_enabled(&id, false).await? {
                println!("✅ 已停用帳號：{id}");
            } else {
                eprintln!("找不到帳號：{id}");
                std::process::exit(1);
            }
        }
        AccountCmd::SetAdmin { id, is_admin } => {
            if db.set_admin(&id, is_admin).await? {
                println!(
                    "✅ 已{}帳號管理員權限：{id}",
                    if is_admin { "授予" } else { "移除" }
                );
            } else {
                eprintln!("找不到帳號：{id}");
                std::process::exit(1);
            }
        }
        AccountCmd::SetDashboardPassword { id, password } => {
            let Some(account) = db.get(&id).await? else {
                eprintln!("找不到帳號：{id}");
                std::process::exit(1);
            };
            crate::dashboard_auth::validate_admin_password_length(&password, account.is_admin)?;
            let password_hash =
                crate::dashboard_auth::hash_dashboard_password(&password, &account.password)?;
            if db.set_dashboard_password_hash(&id, &password_hash).await? {
                println!("✅ 已設定帳號 `{id}` 的獨立 Dashboard 密碼");
                println!("   Tronclass 密碼僅用於背景監控，不能再用於網站登入。");
            } else {
                eprintln!("找不到帳號：{id}");
                std::process::exit(1);
            }
        }
        AccountCmd::Reencrypt => {
            // REENCRYPT_CLI_SAFE_V2：舊版是 list()（解不開→空字串）→ upsert() 寫回，
            // 會把無法解開的密文永久清空。改為 rotate_all_secrets：只處理密文欄位，
            // 無法解開的值原樣保留並列出，請營運者補 TRONCLASS_MASTER_KEY_OLD 後再跑。
            if !crate::secret_encryption::is_encryption_enabled() {
                eprintln!("❌ 未設定有效的 TRONCLASS_MASTER_KEY（需 64 個 hex 字元），無法重新加密。");
                eprintln!("   產生新 key：openssl rand -hex 32");
                std::process::exit(1);
            }
            let report = db.rotate_all_secrets(false).await?;
            println!(
                "✅ 完成：共 {} 個帳號；新加密 {}；升級舊信封 {}；已是最新 {}；寫回 {}；寫入失敗 {}",
                report.total,
                report.encrypted_plaintext,
                report.rewrapped,
                report.already_current,
                report.updated,
                report.write_failed.len()
            );
            for id in &report.undecryptable_password {
                eprintln!("⚠️ 密碼無法解開（原密文已保留）：{id}");
            }
            for id in &report.undecryptable_cookie {
                eprintln!("⚠️ session cookie 無法解開（原密文已保留，重登即可重建）：{id}");
            }
            for line in &report.write_failed {
                eprintln!("⚠️ 寫入失敗：{line}");
            }
        }
        // SECRET_ROTATE_CLI_V1
        AccountCmd::RotateSecret { dry_run } => {
            if !crate::secret_encryption::is_encryption_enabled() {
                eprintln!("❌ 未設定有效的 TRONCLASS_MASTER_KEY（需 64 個 hex 字元），無法輪替。");
                eprintln!("   產生新 key：openssl rand -hex 32");
                std::process::exit(1);
            }
            let key_id = crate::secret_encryption::current_key_id().unwrap_or_default();
            let old_keys = crate::secret_encryption::old_key_count();
            println!(
                "{}master key 輪替：目前 key id = {key_id}，舊 key 數 = {old_keys}",
                if dry_run { "[dry-run] " } else { "" }
            );
            let report = db.rotate_all_secrets(dry_run).await?;
            println!("  帳號總數：{}", report.total);
            println!("  已是目前 key：{}", report.already_current);
            println!("  明文 → 加密：{}", report.encrypted_plaintext);
            println!("  舊 key → 目前 key：{}", report.rewrapped);
            if dry_run {
                println!("  將更新（未寫入）：{}", report.would_update);
            } else {
                println!("  已寫入：{}", report.updated);
            }
            let mut has_problem = false;
            if !report.undecryptable_password.is_empty() {
                has_problem = true;
                eprintln!(
                    "⚠️ 以下帳號的密碼以目前與舊 key 都解不開（自動重登會失敗）：{}",
                    report.undecryptable_password.join(", ")
                );
                eprintln!("   請確認 TRONCLASS_MASTER_KEY_OLD 是否包含寫入當時的 key，或以 `account add`／儀表板重新儲存密碼。");
            }
            if !report.undecryptable_cookie.is_empty() {
                eprintln!(
                    "ℹ️ 以下帳號的 session cookie 解不開（影響小：下次重登會重建）：{}",
                    report.undecryptable_cookie.join(", ")
                );
            }
            if !report.write_failed.is_empty() {
                has_problem = true;
                for line in &report.write_failed {
                    eprintln!("❌ 寫回失敗：{line}");
                }
            }
            if has_problem {
                eprintln!("⚠️ 輪替未完全成功，請先解決上述問題再移除 TRONCLASS_MASTER_KEY_OLD。");
                std::process::exit(2);
            }
            if dry_run {
                println!("✅ dry-run 完成，未寫入任何變更。");
            } else {
                println!("✅ 輪替完成。所有密文皆以目前 key 加密，現在可以安全移除 TRONCLASS_MASTER_KEY_OLD。");
            }
        }
    }

    Ok(())
}

// ─── 日誌初始化 ───────────────────────────────────────────────────────────────

/// 初始化 tracing 日誌系統
///
/// 優先順序：
/// 1. `RUST_LOG` 環境變數
/// 2. `config.logging.level` 設定
/// 3. 預設 `info`
fn init_tracing(log_level: &str) {
    let filter = if std::env::var("RUST_LOG").is_ok() {
        EnvFilter::from_default_env()
    } else {
        EnvFilter::try_new(log_level).unwrap_or_else(|_| EnvFilter::new("info"))
    };

    tracing_subscriber::registry()
        .with(
            fmt::layer()
                .with_timer(LocalTimestamp)
                .with_target(true)
                .with_thread_ids(false)
                .with_file(false)
                .with_line_number(false)
                .with_ansi(supports_ansi()),
        )
        .with(crate::logs::MemoryLogLayer::new())
        .with(filter)
        .init();
}

#[derive(Debug, Clone, Copy, Default)]
struct LocalTimestamp;

impl FormatTime for LocalTimestamp {
    fn format_time(&self, w: &mut Writer<'_>) -> std::fmt::Result {
        write!(w, "{}", chrono::Local::now().format("%Y-%m-%dT%H:%M:%S%:z"))
    }
}

/// Set the process timezone once during startup, before the runtime or any
/// other threads exist. Changing the environment concurrently with readers in
/// Rust or native libraries is not safe on Unix.
///
/// # Safety
/// The caller must ensure that this is called before any other thread can read
/// or write the process environment, and that no later code changes `TZ`.
unsafe fn apply_startup_timezone(timezone: &str) -> Result<()> {
    let timezone = timezone.trim();
    if timezone.is_empty() {
        return Err(miette::miette!("time.timezone 不可為空"));
    }
    if timezone.as_bytes().contains(&0) {
        return Err(miette::miette!("time.timezone 不可包含 NUL"));
    }

    if timezone.eq_ignore_ascii_case("local") {
        std::env::remove_var("TZ");
    } else {
        std::env::set_var("TZ", timezone);
    }

    #[cfg(unix)]
    // SAFETY: the caller guarantees single-threaded startup; tzset takes no
    // arguments and reads the TZ environment just established above.
    unsafe {
        tzset();
    }

    Ok(())
}

fn supports_ansi() -> bool {
    #[cfg(unix)]
    {
        use std::io::IsTerminal;
        std::io::stderr().is_terminal()
    }
    #[cfg(not(unix))]
    {
        true
    }
}

#[cfg(unix)]
unsafe extern "C" {
    fn tzset();
    fn umask(mask: u32) -> u32;
}

/// Make every newly created local secret private by default. The accounts
/// database contains upstream credentials by design, and SQLite may create
/// -wal/-shm sidecars after a restart. A process-level umask keeps those new
/// files at 0600 (and newly created directories at 0700) even if the service
/// manager inherited a permissive default umask.
#[cfg(unix)]
fn enforce_private_process_umask() {
    // PRIVATE_FILE_UMASK_V1
    // SAFETY: umask accepts this valid mode mask, accesses no Rust memory and
    // is called once during single-threaded startup before files are created or
    // Tokio worker threads start. The process-wide change is intentional.
    unsafe {
        umask(0o077);
    }
}

#[cfg(not(unix))]
fn enforce_private_process_umask() {
    // Windows permission handling is delegated to the service account / ACL.
}

// ─── 主函式 ───────────────────────────────────────────────────────────────────

/// Compile timestamp baked in at build time via the `TRONCLASS_BUILD_STAMP`
/// env var (set by ptero-start.sh); falls back to "unknown" for plain builds.
fn compile_time_stamp() -> &'static str {
    option_env!("TRONCLASS_BUILD_STAMP").unwrap_or("unknown")
}

/// Only complete, app-named snapshots may be pruned. Never match temporary
/// files or arbitrary files that happen to share the prefix.
fn is_db_backup_name(name: &str, prefix: &str) -> bool {
    let Some(rest) = name.strip_prefix(prefix) else { return false; };
    if rest.len() == 8 && rest.bytes().all(|b| b.is_ascii_digit()) {
        return true; // legacy YYYYMMDD
    }
    // New format YYYYMMDDTHHMMSS-<32 hex uuid>, UTC and lexically sortable.
    let Some((stamp, id)) = rest.split_once('-') else { return false; };
    stamp.len() == 15 && stamp.as_bytes()[8] == b'T'
        && stamp.bytes().enumerate().all(|(i, b)| i == 8 || b.is_ascii_digit())
        && id.len() == 32 && id.bytes().all(|b| b.is_ascii_hexdigit())
}

fn prune_db_backups(db_path: &std::path::Path, keep: usize) -> std::io::Result<()> {
    let dir = db_path.parent().filter(|p| !p.as_os_str().is_empty())
        .unwrap_or_else(|| std::path::Path::new("."));
    let stem = db_path.file_stem().and_then(|s| s.to_str()).unwrap_or("accounts");
    let prefix = format!("{stem}.backup-");
    let mut files: Vec<std::path::PathBuf> = std::fs::read_dir(dir)?
        .filter_map(|entry| entry.ok())
        .filter(|entry| entry.file_type().map(|t| t.is_file()).unwrap_or(false))
        .map(|entry| entry.path())
        .filter(|p| p.file_name().and_then(|n| n.to_str())
            .is_some_and(|n| is_db_backup_name(n, &prefix)))
        .collect();
    files.sort();
    while files.len() > keep {
        let oldest = files.remove(0);
        match std::fs::remove_file(&oldest) {
            Ok(()) => tracing::info!(path = %oldest.display(), "已輪替刪除舊資料庫快照"),
            Err(e) => tracing::warn!(path = %oldest.display(), error = %e, "刪除舊資料庫快照失敗"),
        }
    }
    Ok(())
}

#[cfg(test)]
mod snapshot_name_tests {
    use super::is_db_backup_name;
    #[test]
    fn matches_only_complete_legacy_and_new_names() {
        let p = "accounts.backup-";
        assert!(is_db_backup_name("accounts.backup-20261118", p));
        assert!(is_db_backup_name("accounts.backup-20261118T133553-0123456789abcdef0123456789abcdef", p));
        assert!(!is_db_backup_name("accounts.backup-20261118.tmp", p));
        assert!(!is_db_backup_name("accounts.backup-20261118-notes", p));
        assert!(!is_db_backup_name("other.backup-20261118", p));
    }
}

// Process-wide startup must precede creation of the multi-thread runtime.
fn main() -> Result<()> {
    // Build marker: proves at a glance whether the running binary actually
    // contains the current source. Printed before logging is configured so it
    // always reaches the Pterodactyl console.
    println!(
        "[BUILD] tronclass_rollcall AUTHFIX-14 compiled {} {}",
        env!("CARGO_PKG_VERSION"),
        compile_time_stamp()
    );

    enforce_private_process_umask();

    // ── 1. 解析命令列引數 ──────────────────────────────────────────────────────
    let args = CliArgs::parse();

    if args.show_version {
        print_version();
        return Ok(());
    }

    if args.show_help {
        print_help();
        return Ok(());
    }

    // The account/init commands do not require config.toml. For normal service
    // startup load it exactly once before any async runtime or database worker.
    let startup_config = match &args.subcommand {
        Subcommand::Run { validate_only } => {
            eprintln!("🎓 {PKG_NAME} v{VERSION} 啟動中...");
            let config = match config::AppConfig::load(&args.config_path) {
                Ok(cfg) => cfg,
                Err(e) => {
                    error!(error = %e, config_path = %args.config_path.display(), "設定檔載入失敗");
                    eprintln!("\n❌ 設定檔載入失敗：{e}");
                    eprintln!("\n💡 提示：");
                    eprintln!("  - 請確認設定檔路徑正確：{}", args.config_path.display());
                    eprintln!("  - 執行 `{PKG_NAME} init` 產生預設設定檔");
                    return Err(e);
                }
            };
            // --validate previously returned before applying the timezone.
            if !*validate_only {
                // SAFETY: main has not built the Tokio runtime, opened SQLite,
                // started workers, or otherwise spawned threads. No later code
                // writes TZ. Config loading and CLI parsing above are synchronous.
                unsafe { apply_startup_timezone(&config.time.timezone)?; }
            }
            Some(config)
        }
        _ => None,
    };

    // Equivalent to #[tokio::main]'s default multi-thread runtime, but after
    // the process-global startup operations above.
    let runtime = tokio::runtime::Builder::new_multi_thread()
        .enable_all()
        .build()
        .map_err(|e| miette::miette!("無法建立 Tokio runtime：{e}"))?;
    runtime.block_on(async_main(args, startup_config))
}

async fn async_main(args: CliArgs, startup_config: Option<config::AppConfig>) -> Result<()> {
    // ── 子命令分發 ─────────────────────────────────────────────────────────────
    let validate_only = match args.subcommand {
        Subcommand::Init { force } => {
            run_init(&args.config_path, force).map_err(|e| miette::miette!("init 失敗：{e}"))?;
            return Ok(());
        }
        Subcommand::Account(cmd) => {
            let db = db::AccountsDb::open(&args.accounts_path)
                .await
                .map_err(|e| miette::miette!("無法開啟帳號資料庫：{e}"))?;
            return run_account_cmd(db, cmd).await;
        }
        Subcommand::Run { validate_only } => validate_only,
    };
    let config = startup_config.ok_or_else(|| miette::miette!("啟動設定未載入"))?;

    let accounts_db = match db::AccountsDb::open(&args.accounts_path).await {
        Ok(db) => {
            info!(
                accounts_path = %args.accounts_path.display(),
                "帳號資料庫開啟成功"
            );
            db
        }
        Err(e) => {
            error!(
                error = %e,
                accounts_path = %args.accounts_path.display(),
                "帳號資料庫開啟失敗"
            );
            eprintln!("\n❌ 帳號資料庫開啟失敗：{e}");
            eprintln!("  - 執行 `{PKG_NAME} account add` 新增帳號");
            return Err(e);
        }
    };

    // RADAR_PANEL_V1（fix70）：雷達設定＝設定檔當基準、面板（資料庫）當覆寫。
    // 先把設定檔的每組雷達設定登記成基準值，再把面板存過的覆寫載入記憶體；
    // 之後 monitor 每次雷達簽到都取用這一份，面板改設定即時生效、重啟也不會消失。
    radar_settings::set_baselines(
        &config
            .providers
            .iter()
            .map(|(name, provider)| (name.clone(), provider.radar.clone()))
            .collect(),
    )
    .await;
    match radar_settings::load_from_db(&accounts_db).await {
        Ok(count) if count > 0 => {
            info!(providers = count, "已載入面板的雷達設定（覆寫設定檔預設值）");
        }
        Ok(_) => {}
        Err(e) => {
            warn!(error = %e, "載入面板的雷達設定失敗，本次啟動沿用設定檔預設值");
        }
    }

    if let Err(e) = logs::init_sqlite(&args.accounts_path).await {
        eprintln!("⚠️ 系統紀錄 SQLite 初始化失敗，暫時只使用記憶體紀錄：{e}");
    }

    // ── 3. 驗證設定 ────────────────────────────────────────────────────────────
    if let Err(e) = config.validate() {
        error!(error = %e, "設定驗證失敗");
        eprintln!("\n❌ 設定驗證失敗：{e}");
        return Err(e);
    }

    // LOGIN_FAILURE_NONFATAL_V1：正式啟動時逐帳號解析——單一帳號設定錯誤（密碼為空、
    // 無法解開的加密密碼、provider 不存在…）只記錄並由背景重試，不讓整個服務（含 Admin
    // 後台，也就是管理員修正問題的唯一途徑）跟著退出。`--validate` 仍維持嚴格檢查。
    let (accounts, account_failures) = if validate_only {
        match accounts_db.resolve(&config).await {
            Ok(accounts) => (accounts, Vec::new()),
            Err(e) => {
                error!(error = %e, "帳號設定驗證失敗");
                eprintln!("\n❌ 帳號設定驗證失敗：{e}");
                return Err(e);
            }
        }
    } else {
        match accounts_db.resolve_tolerant(&config).await {
            Ok((accounts, failures)) => {
                if accounts.is_empty() && failures.is_empty() {
                    let e = miette::miette!("accounts database must contain at least one enabled non-viewer account");
                    error!(error = %e, "帳號設定驗證失敗");
                    eprintln!("\n❌ 帳號設定驗證失敗：{e}");
                    return Err(e);
                }
                for (id, reason) in &failures {
                    error!(account = %id, error = %reason, "帳號設定無效，已略過（不阻斷服務），將於背景重試");
                    eprintln!("\n⚠️ 帳號 `{id}` 設定無效，已略過：{reason}");
                    logs::record_system(
                        "ERROR",
                        "account",
                        format!("帳號 {id} 設定無效已略過：{reason}；修正後可於後台重新啟動"),
                        None,
                    );
                }
                (accounts, failures)
            }
            Err(e) => {
                error!(error = %e, "帳號設定驗證失敗");
                eprintln!("\n❌ 帳號設定驗證失敗：{e}");
                return Err(e);
            }
        }
    };

    // AT_REST_AUTO_REENCRYPT_V1
    // 當 master key 已啟用時，把既有（可能為明文的）帳號憑證重新寫入以加密。
    // 每次啟動只做一次，成本低（帳號數通常不多），確保「下載 .db 不會看到
    // 明文密碼」。讀出時已解密成明文，寫回時會走加密路徑。
    // AT_REST_AUTO_REENCRYPT_V2：改走 rotate_all_secrets（密文層級處理）。
    // 舊版是 list()→upsert()：無法解開的密文會被解成空字串再寫回，永久清空憑證。
    // 新版無法解開的值原樣保留，並在日誌中列出帳號，等營運者補 TRONCLASS_MASTER_KEY_OLD。
    if !validate_only && crate::secret_encryption::is_encryption_enabled() {
        match accounts_db.rotate_all_secrets(false).await {
            Ok(report) => {
                if report.updated > 0 {
                    info!(updated = report.updated, "啟動時已將既有帳號憑證重新寫入（at-rest 加密）");
                }
                if !report.undecryptable_password.is_empty() || !report.undecryptable_cookie.is_empty() {
                    error!(
                        password_accounts = ?report.undecryptable_password,
                        cookie_accounts = ?report.undecryptable_cookie,
                        "部分帳號的加密憑證無法以目前／舊 master key 解開，已保留原密文未改寫；請檢查 TRONCLASS_MASTER_KEY_OLD 或於後台重新儲存該帳號密碼"
                    );
                }
                if !report.write_failed.is_empty() {
                    warn!(failed = ?report.write_failed, "部分帳號的加密憑證寫回失敗");
                }
            }
            Err(e) => {
                warn!(error = %e, "啟動時重寫既有帳號憑證失敗");
            }
        }
    }

    info!(account_count = accounts.len(), "設定驗證通過");

    if validate_only {
        println!("✅ 設定檔驗證通過：{}", args.config_path.display());
        println!("✅ 帳號資料庫驗證通過：{}", args.accounts_path.display());
        println!("啟用帳號數：{}", accounts.len());
        println!("{config}");
        return Ok(());
    }

    // DB_SNAPSHOT_BACKUP_V1（fix123）：資料庫損毀韌性——accounts.db 是單一
    // SQLite 檔，一旦毀損／誤刪／磁碟故障，所有帳號設定（含 at-rest 加密
    // 憑證）就全數遺失。這裡以 SQLite 的線上安全快照（VACUUM INTO，WAL 下
    // 免停服）維護一份「每日輪替」副本：啟動 5 分鐘後做第一份（先讓
    // schema 遷移與 auto-reencrypt 跑完），之後每 24 小時一份，同目錄
    // 每次使用唯一檔名並先寫暫存檔，再發布完整快照；保留最近 7 份。
    {
        let backup_db = accounts_db.clone();
        let backup_base = args.accounts_path.clone();
        tokio::spawn(async move {
            const START_DELAY: std::time::Duration = std::time::Duration::from_secs(5 * 60);
            const INTERVAL: std::time::Duration = std::time::Duration::from_secs(24 * 60 * 60);
            const KEEP: usize = 7;
            tokio::time::sleep(START_DELAY).await;
            loop {
                let stamp = chrono::Utc::now().format("%Y%m%dT%H%M%S").to_string();
                let id = uuid::Uuid::new_v4().simple().to_string();
                // Both paths are in the source DB directory. VACUUM INTO requires
                // a nonexistent destination, including after same-day restarts.
                let dest = backup_base.with_extension(format!("backup-{stamp}-{id}"));
                let temp = backup_base.with_extension(format!("snapshot-tmp-{id}"));
                match backup_db.backup_snapshot(&temp).await {
                    Ok(()) => match tokio::fs::rename(&temp, &dest).await {
                        Ok(()) => {
                            tracing::info!(path = %dest.display(), "accounts.db 每日安全快照完成");
                            if let Err(e) = prune_db_backups(&backup_base, KEEP) {
                                tracing::warn!(error = %e, "清理舊資料庫快照失敗");
                            }
                        }
                        Err(e) => {
                            tracing::warn!(error = %e, "資料庫快照發布失敗；未輪替舊快照");
                            if let Err(cleanup) = tokio::fs::remove_file(&temp).await {
                                tracing::warn!(error = %cleanup, path = %temp.display(), "清理快照暫存檔失敗");
                            }
                        }
                    },
                    Err(e) => {
                        // Debug includes the underlying SQLite error, not just the
                        // outer context. Failure never removes any prior backup.
                        tracing::warn!(error = ?e, "accounts.db 每日安全快照失敗");
                        if let Err(cleanup) = tokio::fs::remove_file(&temp).await {
                            if cleanup.kind() != std::io::ErrorKind::NotFound {
                                tracing::warn!(error = %cleanup, path = %temp.display(), "清理快照暫存檔失敗");
                            }
                        }
                    }
                }
                tokio::time::sleep(INTERVAL).await;
            }
        });
    }

    // config 載入後才初始化 tracing，確保使用設定檔中的等級
    // Background best-effort QR timing storage must never gate attendance.
    if let Err(e) = crate::qr_timing_log::init(&args.accounts_path) {
        eprintln!("QR timing writer unavailable: {e}");
    }
    init_tracing(&config.logging.level);
    logs::install_panic_hook();

    // AT_REST_ENCRYPTION_STATUS_V1
    // 明確印出 at-rest 加密是否啟用，方便診斷「加密後無法登入」。
    info!(
        at_rest_encryption = crate::secret_encryption::is_encryption_enabled(),
        "at-rest 加密狀態（需 TRONCLASS_MASTER_KEY 環境變數為有效的 64 hex）"
    );
    // New sensitive writes fail closed; existing plaintext remains readable
    // until an operator performs a backed-up migration. Do not stop attendance.
    if !crate::secret_encryption::is_encryption_enabled() {
        tracing::error!(
            "安全警告：TRONCLASS_MASTER_KEY 未設定或無效；敏感資料新增／更新已拒絕，舊資料不會因此自動加密。請找回原金鑰；不要任意產生新金鑰覆蓋舊金鑰。"
        );
        tokio::spawn(async move {
            let mut interval = tokio::time::interval(std::time::Duration::from_secs(3600));
            interval.tick().await;
            loop {
                interval.tick().await;
                if crate::secret_encryption::is_encryption_enabled() { break; }
                tracing::warn!("安全提醒：主密鑰無效，敏感資料寫入仍被拒絕；請找回原金鑰並檢查備份。");
            }
        });
    }

    info!(
        version = VERSION,
        config = %args.config_path.display(),
        accounts_db = %args.accounts_path.display(),
        timezone = %config.time.timezone,
        log_level = %config.logging.level,
        "設定載入完成"
    );

    // GLOBAL_CONFIG_INIT_V1
    // 現在 `AppConfig::load()` 已在內部自動填入全域設定單例（AUTO_GLOBAL_CONFIG_V1），
    // 因此這裡不再需要手動 `set_global_config()`。`try_get_config()` 在設定載入後
    // 即可安全取得，避免「忘了初始化導致 panic」的腳本陷阱。
    adapters::discord::set_notification_preferences_db(accounts_db.clone());
    if let Err(error) = web_push_notifications::initialize(accounts_db.clone()).await {
        warn!(error = %error, "Web Push 初始化失敗；背景手機通知暫停使用");
    }

    let config = Arc::new(config);
    // UPDATE_TIMES_PAGE_V1：定格啟動時間並載入上次的更新時間紀錄。
    update_times::init();
    let line_bot = if config.adapters.line_bot.enabled {
        match adapters::line::client::LineBotClient::new(&config.adapters.line_bot) {
            Ok(bot) => Some(Arc::new(bot)),
            Err(e) => {
                warn!(error = %e, "Line Bot 初始化失敗，將在無 Line Bot 模式下運行");
                None
            }
        }
    } else {
        None
    };
    let discord_bot = if config.adapters.discord.enabled {
        match adapters::discord::DiscordBotClient::new(&config.adapters.discord) {
            Ok(bot) => Some(Arc::new(bot)),
            Err(e) => {
                warn!(error = %e, "Discord Bot 初始化失敗，將在無 Discord 模式下運行");
                None
            }
        }
    } else {
        None
    };

    // ── 4. 建立監控器上下文 ────────────────────────────────────────────────────
    info!(account_count = accounts.len(), "初始化監控器...");
    let mut adapter_messengers: Vec<Arc<dyn adapters::events::AdapterMessenger>> = vec![];
    if let Some(bot) = line_bot.as_ref() {
        adapter_messengers.push(Arc::clone(bot) as Arc<dyn adapters::events::AdapterMessenger>);
    }
    if let Some(bot) = discord_bot.as_ref() {
        adapter_messengers.push(Arc::clone(bot) as Arc<dyn adapters::events::AdapterMessenger>);
    }
    let adapter_hub = if adapter_messengers.is_empty() {
        None
    } else {
        Some(
            Arc::new(adapters::events::AdapterHub::new(adapter_messengers))
                as Arc<dyn adapters::events::AdapterMessenger>,
        )
    };
    // PUSH_STALE_CLEANUP_V1：Web Push 訂閱失效時，透過 Discord／LINE 提醒該使用者重新啟用。
    if let Some(hub) = adapter_hub.as_ref() {
        web_push_notifications::set_expired_notice_messenger(Arc::clone(hub));
    }
    // CLASS_REMINDER_SCHEDULER_START_V1
    // 只透過 Discord bot 發送「上課前提醒」DM；每位使用者可在 Web 通知頁設定分鐘數。
    if let Some(bot) = discord_bot.as_ref() {
        let class_reminder_messenger =
            Arc::clone(bot) as Arc<dyn adapters::events::AdapterMessenger>;
        class_reminders::start_class_reminder_scheduler(
            accounts_db.clone(),
            class_reminder_messenger,
        );
    }
    // CLASS_REMINDER_SCHEDULER_END_V1

    // HOMEWORK_REMINDER_SCHEDULER_START
    // 線上定時輪詢各帳號未繳交作業，於截止前 24h、6h、1h 發送倒數提醒
    homework_reminders::start_homework_reminder_scheduler(
        accounts_db.clone(),
        Arc::clone(&config),
        adapter_hub.as_ref().map(Arc::clone),
    );

    // ALWAYS_FRESH_ON_OPEN_V1
    // 背景預抓作業清單：開機後立刻抓一輪，之後每 4 分鐘刷新（短於快取 TTL），
    // 讓使用者一進作業頁就命中熱快取 —— 立即顯示且資料是最新的。
    homework_reminders::start_homework_prefetcher(
        accounts_db.clone(),
        Arc::clone(&config),
        adapter_hub.as_ref().map(Arc::clone),
    );
    // HOMEWORK_REMINDER_SCHEDULER_END

    // TIMETABLE_AUTO_SYNC_V1
    // 定期從學校校務系統爬取課表，覆寫 source='auto' 的列。
    // 預設所有帳號都是關閉的（opt-in），沒人開啟時這個 task 幾乎不耗資源。
    // 刻意獨立於 monitor loop：課表一天同步一次，點名是每幾秒一次，
    // 讓爬蟲逾時不會拖累點名偵測。
    timetable_sync::start_timetable_sync_scheduler(
        accounts_db.clone(),
        Arc::clone(&config),
        adapter_hub.as_ref().map(Arc::clone),
    );

    // CREDITS_AUTO_SYNC_V1：學分／成績自動同步（每帳號每月隨機一天；跟隨課表同步啟用清單）。
    // 同步差異觸發成績公布推播；同步日連續失敗觸發學校改版告警。
    credits_sync::start_credits_sync_scheduler(accounts_db.clone(), Arc::clone(&config));

    let interactive_adapter = adapter_hub.is_some() || config.adapters.admin_web.enabled;
    let scanner_registry = if interactive_adapter {
        let line_public_base_url = config.adapters.line_bot.public_base_url.trim();
        let discord_public_base_url = config.adapters.discord.public_base_url.trim();
        let public_base_url = if !line_public_base_url.is_empty() {
            line_public_base_url
        } else {
            discord_public_base_url
        };
        if public_base_url.is_empty() {
            warn!("scanner public_base_url 未設定，QR Code 將沿用 legacy scanner URL");
            None
        } else {
            Some(Arc::new(adapters::scanner::QrScannerRegistry::new(
                public_base_url.to_string(),
            )))
        }
    } else {
        None
    };

    // Best-effort cleanup only for expired QR groups without registered workers.
    if let Some(registry) = scanner_registry.as_ref() {
        adapters::scanner::QrScannerRegistry::start_qr_idle_cleanup(registry);
    }

    // ── 4b. 監控器改為背景啟動（LOGIN_BEFORE_HTTP_V1）──────────────────────
    // 舊行為：這裡依序「同步登入」所有帳號，Admin 後台／LINE webhook／掃碼頁／Discord
    // 必須等全部登入結束才會啟動；學校端慢或卡住時，後台完全打不開。
    // 新行為：先建好空的登錄簿、cascade 與 spawner（不登入），HTTP 服務立即啟動，
    // 帳號登入由背景任務逐一進行（見 spawn_account_startups）。
    let force_cascade = Arc::new(monitor::ForceCascade::new(Vec::new()));
    let webhook_accounts = adapters::requests::AccountRegistry::new(Vec::new());
    let monitor_spawner = monitor::MonitorSpawner::new(
        Arc::clone(&config),
        accounts_db.clone(),
        adapter_hub.as_ref().map(Arc::clone),
        interactive_adapter,
        scanner_registry.as_ref().map(Arc::clone),
        Arc::clone(&force_cascade),
        webhook_accounts.clone(),
    );

    // 所有需要啟動的帳號：設定有效者＋設定無效者（後者每次重試都會重新檢查 DB）。
    let mut startup_ids: Vec<String> = accounts.iter().map(|a| a.id.clone()).collect();
    startup_ids.extend(account_failures.iter().map(|(id, _)| id.clone()));
    let accounts_total = startup_ids.len();
    spawn_account_startups(monitor_spawner.clone(), startup_ids);

    // M4：營運者明確允許後台綁定非 loopback 位址時，啟動時留下警告（config.validate 已擋掉未授權的情況）。
    if config.adapters.admin_web.enabled && config.adapters.admin_web.allow_public_admin {
        let bind_addr = config.adapters.line_bot.webhook_bind_addr.trim();
        let is_loopback = bind_addr
            .parse::<std::net::IpAddr>()
            .map(|ip| ip.is_loopback())
            .unwrap_or(false);
        if !is_loopback {
            warn!(bind_addr = %bind_addr, "後台綁定在非 loopback 位址（allow_public_admin = true）；請確認防火牆與 HTTPS 已就緒");
        }
    }

    let admin_web_state = if config.adapters.admin_web.enabled {
        let default_poll_interval_secs = config
            .providers
            .values()
            .map(|provider| provider.api.poll_interval_secs)
            .min()
            .unwrap_or(10);
        Some(
            adapters::admin_web::AdminWebState::new(
                config.adapters.admin_web.access_token.clone(),
                webhook_accounts.clone(),
                accounts_db.clone(),
                scanner_registry.as_ref().map(Arc::clone),
                adapter_hub.as_ref().map(Arc::clone),
                default_poll_interval_secs,
            )
            .with_monitor_spawner(monitor_spawner.clone()),
        )
    } else {
        None
    };

    // BULLETIN_PUSH_V1: 有新課程公告時 Web Push 推播到手機。
    // BULLETIN_NOTIFY_SUMMARY_V1: 同時傳入 adapter messenger（Discord 等），
    // 讓公告通知帶 AI 重點摘要後同步推送到 Discord。
    if let Some(state) = admin_web_state.clone() {
        adapters::admin_web::start_bulletin_notifier(state, adapter_hub.as_ref().map(Arc::clone));
    }

    // MORNING_DIGEST_V1：晨間摘要推送（今日課表＋48h 截止作業＋最新公告）。
    if let Some(state) = admin_web_state.clone() {
        adapters::admin_web::start_morning_digest(state);
        // INDEXNOW_V1（fix105）：啟動後主動把公開首頁提交給 Bing（IndexNow；24 小時內只送一次）。
        adapters::admin_web::start_indexnow_auto_submit();
    }

    let webhook_handle = if line_bot.is_some() {
        if let Some(bot) = line_bot.as_ref() {
            let request_state = adapters::requests::RequestState::new(
                Arc::clone(bot) as Arc<dyn adapters::events::AdapterMessenger>,
                webhook_accounts.clone(),
            );
            let webhook_state = adapters::line::webhook::LineWebhookState::new(
                Arc::clone(bot),
                request_state,
                scanner_registry.as_ref().map(Arc::clone),
            )
            .with_admin_web(admin_web_state.clone());
            let port = config.adapters.line_bot.webhook_port;
            let bind_addr = config.adapters.line_bot.webhook_bind_addr.clone();
            let webhook_path = config.adapters.line_bot.webhook_path.clone();

            info!(bind_addr = %bind_addr, port = port, path = %webhook_path, "啟動 Line Bot Webhook 伺服器...");

            let handle = tokio::spawn(async move {
                if let Err(e) = adapters::line::webhook::start_webhook_server(
                    webhook_state,
                    &bind_addr,
                    port,
                    &webhook_path,
                )
                .await
                {
                    error!(error = %e, "Webhook 伺服器異常退出");
                }
            });

            tokio::time::sleep(std::time::Duration::from_millis(100)).await;
            info!(port = port, "✅ Webhook 伺服器已在 port {} 啟動", port);

            Some(handle)
        } else {
            warn!("Line Bot 啟用但客戶端未初始化，跳過 Webhook 伺服器");
            None
        }
    } else {
        info!("Line Bot 未啟用，跳過 Webhook 伺服器");
        None
    };

    let scanner_handle = if line_bot.is_none() {
        if let Some(scanner) = scanner_registry.as_ref() {
            let scanner = Arc::clone(scanner);
            let port = config.adapters.line_bot.webhook_port;
            let bind_addr = config.adapters.line_bot.webhook_bind_addr.clone();
            info!(bind_addr = %bind_addr, port = port, "啟動共用 QR scanner 伺服器...");
            let admin_web_state = admin_web_state.clone();
            Some(tokio::spawn(async move {
                if let Err(e) = adapters::scanner::start_scanner_server_with_admin(
                    scanner,
                    &bind_addr,
                    port,
                    admin_web_state,
                )
                .await
                {
                    error!(error = %e, "QR scanner 伺服器異常退出");
                }
            }))
        } else {
            None
        }
    } else {
        None
    };

    // ADMIN_ALWAYS_SERVED_V1：Admin 後台只掛在 LINE webhook／掃碼伺服器上。兩者都沒啟動時
    // （例如 LINE 未啟用且未設定 public_base_url），改由獨立的後台伺服器提供，確保管理員仍能進後台。
    let _admin_only_handle = match admin_web_state.as_ref() {
        Some(state) if webhook_handle.is_none() && scanner_handle.is_none() => {
            let port = config.adapters.line_bot.webhook_port;
            let bind_addr = config.adapters.line_bot.webhook_bind_addr.clone();
            warn!(bind_addr = %bind_addr, port = port, "LINE webhook 與掃碼伺服器皆未啟動，改由獨立的 Admin 後台伺服器提供服務");
            let state = state.clone();
            Some(tokio::spawn(async move {
                if let Err(e) = adapters::scanner::start_admin_only_server(state, &bind_addr, port).await {
                    error!(error = %e, "Admin 後台伺服器異常退出");
                }
            }))
        }
        _ => None,
    };

    let discord_handle = if let Some(bot) = discord_bot.as_ref() {
        let request_state = adapters::requests::RequestState::new_with_binding(
            Arc::clone(bot) as Arc<dyn adapters::events::AdapterMessenger>,
            webhook_accounts.clone(),
            adapters::requests::AdapterBindingKind::Discord,
        );
        let runtime = adapters::discord::DiscordRuntime::new(
            Arc::clone(bot),
            request_state,
            accounts_db.clone(),
            &config.adapters.discord,
        )
        .with_monitor_spawner(monitor_spawner.clone());

        info!("啟動 Discord Bot...");
        Some(tokio::spawn(async move {
            if let Err(e) = adapters::discord::start_discord_bot(runtime).await {
                error!(error = %e, "Discord Bot 異常退出");
            }
        }))
    } else {
        None
    };

    // METRICS_HISTORY_V1：每分鐘取一筆系統／輪詢延遲快照，維護頁畫 24h 折線。
    {
        let registry = webhook_accounts.clone();
        tokio::spawn(async move {
            let mut ticker = tokio::time::interval(metrics_history::SAMPLE_INTERVAL);
            ticker.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Delay);
            loop {
                ticker.tick().await;
                let accounts = registry.snapshot();
                let mut running = 0u32;
                let mut failures = 0u32;
                for account in accounts.iter() {
                    if *account.is_running.lock().await {
                        running += 1;
                    }
                    failures = failures
                        .saturating_add(account.monitor_status.lock().await.consecutive_failures);
                }
                metrics_history::push_sample(running, accounts.len() as u32, failures);
            }
        });
    }

    // HOSTING_IP_LOCAL_FALLBACK_V1：啟動時先抓一次 AWS／Google Cloud 官方
    // IP 範圍，之後重抓一次，讓「封鎖雲端／VPS機房 IP」功能在
    // ip-api.com 被限流／掛掉時，至少這兩家流量最大的雲端商還擋得住
    // （完整說明見 `hosting_ip` 模組文件）。抓取失敗只記 warn，不影響啟動
    // ——這層本來就是「有的話錦上添花」的備援，不是必要路徑。
    //
    // HOSTING_IP_LOCAL_FALLBACK_RETRY_V1：重抓間隔不是固定 12 小時——如果
    // 剛部署的那一次（或任何一次）抓取剛好失敗（服務剛啟動網路還沒穩定、
    // AWS／GCP 那端暫時不可用等），在「還沒成功抓到過一次」之前，改成每
    // 5 分鐘就重試一次；一旦成功過一次（`has_local_cloud_ranges()` 回傳
    // true），才切回正常的 12 小時排程。避免「萬一第一次就衰到抓失敗，
    // 整整 12 小時這層保護等於沒作用」的情況。
    tokio::spawn(async move {
        const RETRY_INTERVAL: std::time::Duration = std::time::Duration::from_secs(5 * 60);
        const STEADY_INTERVAL: std::time::Duration = std::time::Duration::from_secs(12 * 60 * 60);
        hosting_ip::refresh_known_cloud_ranges().await;
        loop {
            let wait = if hosting_ip::has_local_cloud_ranges() {
                STEADY_INTERVAL
            } else {
                RETRY_INTERVAL
            };
            tokio::time::sleep(wait).await;
            hosting_ip::refresh_known_cloud_ranges().await;
        }
    });

    // HOLIDAYS_REMOTE_V1：假日行事曆每日自動更新（背景，不阻塞啟動）。
    let holiday_refresh_handle = holidays::spawn_remote_refresh();

    // ── 6. 設定優雅關閉 ───────────────────────────────────────────────────────
    let shutdown_notify = Arc::new(tokio::sync::Notify::new());
    let shutdown_notify_clone = Arc::clone(&shutdown_notify);

    tokio::spawn(async move {
        wait_for_shutdown_signal().await;
        info!("收到關閉信號，準備優雅關閉...");
        shutdown_notify_clone.notify_one();
    });

    // ── 7. 進入主監控循環（帶優雅關閉） ──────────────────────────────────────
    info!(account_count = accounts_total, "🚀 開始監控簽到（登入於背景進行）...");

    // 監控循環已由 MonitorSpawner 在背景啟動（見 spawn_account_startups），
    // 不再掛在這個 JoinSet 上；保留 JoinSet 只為了沿用下方的關閉流程。
    let mut monitor_tasks: tokio::task::JoinSet<std::result::Result<String, (String, String)>> =
        tokio::task::JoinSet::new();

    // MONITOR_WATCHDOG_V1：啟動看門狗（每 30 秒掃心跳；卡死 → 中止 + 重生 + 通知管理員）。
    let watchdog_handle = {
        let default_poll_interval_secs = config
            .providers
            .values()
            .map(|provider| provider.api.poll_interval_secs)
            .min()
            .unwrap_or(10);
        monitor_watchdog::spawn(monitor_spawner.clone(), default_poll_interval_secs)
    };

    // MONITOR_WATCHDOG_V1：看門狗 abort 掉的任務會以 JoinError::is_cancelled 回到這裡，
    // 那不是程式錯誤（新循環已由 spawner 另外 spawn），要繼續等下一個 join 而不是結束服務。
    let monitor_result = loop {
        let outcome = tokio::select! {
            joined = monitor_tasks.join_next() => Some(joined),
            _ = shutdown_notify.notified() => {
                info!("收到關閉通知，開始優雅關閉");
                None
            }
        };
        match outcome {
            Some(Some(Err(join_err))) if join_err.is_cancelled() => {
                info!("監控循環任務已被看門狗中止並重生，主程序繼續執行");
                continue;
            }
            // MONITOR_WATCHDOG_V1：單一帳號的循環異常結束不再拖垮整個服務
            // （舊行為：return Err → 整個面板／Bot 一起退出，等 Pterodactyl 重啟）。
            // 任務已在結束前呼叫 mark_loop_crashed()，看門狗會在下一輪掃描（30 秒內）
            // 重新登入並重生該帳號，並通知管理員；其他帳號與 Web／Discord 不受影響。
            // PANIC_ISOLATION_V1：單一監控任務 panic 不再拖垮整個服務（舊行為：return Err → 全部退出）。
            // panic 時 JoinError 不含帳號 id，且心跳不再更新；看門狗會依 stale 判定中止並重生該帳號。
            Some(Some(Err(join_err))) => {
                error!(error = %join_err, "監控循環任務 panic，服務繼續運行，交由看門狗依心跳重生");
                logs::record_system(
                    "ERROR",
                    "monitor",
                    format!("監控循環任務 panic：{join_err}；看門狗將依心跳自動重生"),
                    None,
                );
                continue;
            }
            Some(Some(Ok(Err((account_id, err))))) => {
                error!(account = %account_id, error = %err, "監控循環異常結束，交由看門狗重生");
                logs::record_system(
                    "ERROR",
                    "monitor",
                    format!("帳號 {account_id} 的監控循環異常結束：{err}；看門狗將自動重生"),
                    None,
                );
                continue;
            }
            Some(Some(Ok(Ok(account_id)))) => {
                warn!(account = %account_id, "監控循環提前正常結束");
                continue;
            }
            // JoinSet 已空（所有初始循環都結束／被看門狗接手）：不能就此退出服務——
            // 重生後的循環是由 MonitorSpawner 另行 spawn，不在這個 JoinSet 裡。
            // 改為單純等待關閉信號。
            Some(None) => {
                info!("初始監控任務集合已清空，重生後的循環由看門狗管理；主程序等待關閉信號");
                shutdown_notify.notified().await;
                info!("收到關閉通知，開始優雅關閉");
                break None;
            }
            other => break other,
        }
    };

    if let Some(joined) = monitor_result {
        match joined {
            Some(Ok(Ok(account_id))) => {
                warn!(account = %account_id, "監控循環提前正常結束");
            }
            // NO_EXIT_ON_MONITOR_FAILURE_V1：上方迴圈已把所有監控任務的結束情況
            // 以 `continue` 交給看門狗，這裡理論上不會再到達。保留為只記錄、不退出，
            // 避免日後有人重新引入「單一帳號失敗 → 整個服務（含後台）退出」的路徑。
            Some(Ok(Err((account_id, err)))) => {
                error!(account = %account_id, error = %err, "監控循環異常結束（不退出服務）");
            }
            Some(Err(join_err)) => {
                error!(error = %join_err, "監控任務 join 失敗（不退出服務）");
            }
            None => {}
        }
    }

    // ── 8. 清理資源 ───────────────────────────────────────────────────────────
    info!("清理資源...");

    // GRACEFUL_SHUTDOWN_V2：先停看門狗（不再重生），再通知監控層停止啟動與新批次、
    // 最多等 20 秒讓送出中的簽到完成，最後中止所有監控循環。
    watchdog_handle.abort();
    monitor_spawner
        .shutdown_monitors(std::time::Duration::from_secs(20))
        .await;
    monitor_tasks.abort_all();
    holiday_refresh_handle.abort();

    if let Some(handle) = webhook_handle {
        handle.abort();
        info!("Webhook 伺服器已關閉");
    }

    if let Some(handle) = scanner_handle {
        handle.abort();
        info!("QR scanner 伺服器已關閉");
    }

    if let Some(handle) = discord_handle {
        handle.abort();
        info!("Discord Bot 已關閉");
    }

    info!("👋 {} 已關閉，再見！", PKG_NAME);

    Ok(())
}

// ─── 關閉信號 ─────────────────────────────────────────────────────────────────

async fn wait_for_shutdown_signal() {
    #[cfg(unix)]
    {
        use tokio::signal::unix::{signal, SignalKind};

        // UNWRAP_SWEEP_V1：信號註冊失敗（極罕見：容器 seccomp 限制等）時不 panic，
        // 退回只等 ctrl_c；ctrl_c 也失敗就永久等待（服務照常跑，只是不能優雅關閉）。
        let sigterm = signal(SignalKind::terminate());
        let sigint = signal(SignalKind::interrupt());
        match (sigterm, sigint) {
            (Ok(mut sigterm), Ok(mut sigint)) => {
                tokio::select! {
                    _ = sigterm.recv() => {
                        info!("收到 SIGTERM 信號");
                    }
                    _ = sigint.recv() => {
                        info!("收到 SIGINT (Ctrl+C) 信號");
                    }
                }
            }
            (sigterm, sigint) => {
                if let Err(e) = &sigterm {
                    warn!(error = %e, "無法註冊 SIGTERM handler");
                }
                if let Err(e) = &sigint {
                    warn!(error = %e, "無法註冊 SIGINT handler");
                }
                if tokio::signal::ctrl_c().await.is_err() {
                    warn!("無法註冊 Ctrl+C handler，服務將無法以信號優雅關閉");
                    std::future::pending::<()>().await;
                }
                info!("收到 Ctrl+C 信號");
            }
        }
    }

    #[cfg(not(unix))]
    {
        if tokio::signal::ctrl_c().await.is_err() {
            warn!("無法註冊 Ctrl+C handler，服務將無法以信號優雅關閉");
            std::future::pending::<()>().await;
        }
        info!("收到 Ctrl+C 信號");
    }
}
