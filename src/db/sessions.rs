//! Dashboard 登入 session（access + refresh token）。

use miette::{IntoDiagnostic, Result, WrapErr};
use serde::Serialize;
use sqlx::FromRow;

use super::AccountsDb;

#[derive(Debug, Clone, FromRow, Serialize)]
pub struct DashboardSessionRow {
    pub token: String,
    pub account_id: String,
    pub is_admin: bool,
    pub must_change_password: bool,
    pub created_at: i64,
    pub expires_at: i64,
    /// Rotatable long-lived refresh token. Short-lived access tokens are
    /// refreshed from this; rotation invalidates the previous refresh token.
    pub refresh_token: String,
    pub refresh_expires_at: i64,
    /// LOGIN_DEVICES_V1：登入來源 IP（登入當下解析的 client IP，不含 port）。
    #[sqlx(default)]
    #[serde(default)]
    pub ip: String,
    /// LOGIN_DEVICES_V1：登入時的 User-Agent（截斷至 256 bytes）。
    #[sqlx(default)]
    #[serde(default)]
    pub user_agent: String,
    /// LOGIN_DEVICES_V1：最近一次使用此 session 的 Unix 秒（每 60 秒最多回寫一次）。
    #[sqlx(default)]
    #[serde(default)]
    pub last_seen_at: i64,
    /// VIEWER_ROLE_V1：檢視者（唯讀）session。
    #[sqlx(default)]
    #[serde(default)]
    pub is_viewer: bool,
}

/// LOGIN_DEVICES_V1 / VIEWER_ROLE_V1：完整 session 寫入參數。
/// 舊的 7 參數 `insert_dashboard_session` 仍保留（測試與相容），內部轉呼叫此版本。
#[derive(Debug, Clone, Default)]
pub struct DashboardSessionInsert {
    pub token: String,
    pub account_id: String,
    pub is_admin: bool,
    pub is_viewer: bool,
    pub must_change_password: bool,
    pub expires_at: i64,
    pub refresh_token: String,
    pub refresh_expires_at: i64,
    pub ip: String,
    pub user_agent: String,
    /// 0 = 使用現在時間；refresh 輪換時傳入原 created_at 以保留「登入時間」。
    pub created_at: i64,
}

const SESSION_COLUMNS: &str = "token, account_id, is_admin, must_change_password, created_at, expires_at,
                    refresh_token, refresh_expires_at, ip, user_agent, last_seen_at, is_viewer";

// SESSION_TOKEN_HASH_V1（fix125）：Dashboard session token（access／refresh）
// 是 bearer credential——DB 一洩漏，常駐 session 就會被直接接管。現在**落盤
// 一律只存 SHA-256 hex(token)**：查／寫／刪在進 DB 前散列，資料庫裡再也沒有
// 可重放的明文。注意兩條約定：
//   1. 自本函式散列後，`row.token`／`row.refresh_token` 是**散列鍵**（lookup
//      key），不是明文；管理伺服器的 in-memory sessions map 也以同一把散列鍵
//      建鍵（見 admin_web/mod.rs）。
//   2. 所有以「DB 列值」回查的呼叫端，必須用不散列的 by_key 系列函式
//      （delete_dashboard_session_hashed_key），避免二次散列。
pub(crate) fn session_lookup_key(raw_token: &str) -> String {
    use sha2::{Digest, Sha256};
    hex::encode(Sha256::digest(raw_token.trim().as_bytes()))
}

impl AccountsDb {
    // ── Dashboard Session 持久化 ──────────────────────────────────────────────

    /// 儲存或更新 Web Dashboard Session（含 refresh token）。
    ///
    /// 相容版本：不帶登入來源（ip / user_agent）與 viewer 旗標。
    pub async fn insert_dashboard_session(
        &self,
        token: &str,
        account_id: &str,
        is_admin: bool,
        must_change_password: bool,
        expires_at: i64,
        refresh_token: &str,
        refresh_expires_at: i64,
    ) -> Result<()> {
        self.insert_dashboard_session_full(&DashboardSessionInsert {
            token: token.to_string(),
            account_id: account_id.to_string(),
            is_admin,
            is_viewer: false,
            must_change_password,
            expires_at,
            refresh_token: refresh_token.to_string(),
            refresh_expires_at,
            ip: String::new(),
            user_agent: String::new(),
            created_at: 0,
        })
        .await
    }

    /// LOGIN_DEVICES_V1 / VIEWER_ROLE_V1：完整版寫入（含登入來源與 viewer 旗標）。
    pub async fn insert_dashboard_session_full(&self, row: &DashboardSessionInsert) -> Result<()> {
        let now = chrono::Local::now().timestamp();
        let created_at = if row.created_at > 0 { row.created_at } else { now };
        sqlx::query(
            "INSERT OR REPLACE INTO dashboard_sessions
                (token, account_id, is_admin, must_change_password, created_at, expires_at,
                 refresh_token, refresh_expires_at, ip, user_agent, last_seen_at, is_viewer)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
        )
        .bind(session_lookup_key(&row.token))
        .bind(row.account_id.trim())
        .bind(row.is_admin)
        .bind(row.must_change_password)
        .bind(created_at)
        .bind(row.expires_at)
        .bind(session_lookup_key(&row.refresh_token))
        .bind(row.refresh_expires_at)
        .bind(row.ip.trim())
        .bind(row.user_agent.trim())
        .bind(now)
        .bind(row.is_viewer)
        .execute(&self.pool)
        .await
        .into_diagnostic()
        .wrap_err("寫入 dashboard_sessions 失敗")?;
        Ok(())
    }

    /// Atomically consume the old refresh row, create its successor, and record
    /// reuse evidence. Does not implement cross-process grace or session families.
    pub async fn rotate_dashboard_session_atomic(
        &self, old_refresh: &str, row: &DashboardSessionInsert, now: i64,
    ) -> Result<bool> {
        let mut tx = self.pool.begin().await.into_diagnostic().wrap_err("開始 session 輪換交易失敗")?;
        let removed = sqlx::query("DELETE FROM dashboard_sessions WHERE refresh_token = ? AND account_id = ? AND refresh_expires_at > ?")
            .bind(session_lookup_key(old_refresh)).bind(row.account_id.trim()).bind(now)
            .execute(&mut *tx).await.into_diagnostic().wrap_err("消耗舊 refresh 失敗")?.rows_affected();
        if removed != 1 {
            tx.rollback().await.into_diagnostic().wrap_err("回滾 session 輪換失敗")?;
            return Ok(false);
        }
        let created_at = if row.created_at > 0 { row.created_at } else { now };
        sqlx::query("INSERT INTO dashboard_sessions (token, account_id, is_admin, must_change_password, created_at, expires_at, refresh_token, refresh_expires_at, ip, user_agent, last_seen_at, is_viewer) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)")
            .bind(session_lookup_key(&row.token)).bind(row.account_id.trim()).bind(row.is_admin)
            .bind(row.must_change_password).bind(created_at).bind(row.expires_at)
            .bind(session_lookup_key(&row.refresh_token)).bind(row.refresh_expires_at)
            .bind(row.ip.trim()).bind(row.user_agent.trim()).bind(now).bind(row.is_viewer)
            .execute(&mut *tx).await.into_diagnostic().wrap_err("寫入輪換 session 失敗")?;
        sqlx::query("INSERT INTO refresh_token_tombstones (lookup_key, account_id, rotated_at) VALUES (?, ?, ?)")
            .bind(session_lookup_key(old_refresh)).bind(row.account_id.trim()).bind(now)
            .execute(&mut *tx).await.into_diagnostic().wrap_err("寫入 refresh 石碑失敗")?;
        sqlx::query("DELETE FROM refresh_token_tombstones WHERE rotated_at < ?")
            .bind(now - 8 * 24 * 60 * 60).execute(&mut *tx).await.into_diagnostic()
            .wrap_err("清理 refresh 石碑失敗")?;
        tx.commit().await.into_diagnostic().wrap_err("提交 session 輪換失敗")?;
        Ok(true)
    }

    /// LOGIN_DEVICES_V1：更新 session 最近活動時間（呼叫端已做 60 秒節流）。
    ///
    /// 同時「只在欄位仍為空時」回填 `ip` / `user_agent`：功能上線前就存在的
    /// session、或走過不含來源資訊路徑的 session，會在下一次活動時補齊，
    /// 裝置頁不會永遠顯示「未知裝置 / IP：-」。已有值的列不會被覆寫
    /// （保留「登入當下」的來源語意）。
    pub async fn touch_dashboard_session(
        &self,
        token: &str,
        last_seen_at: i64,
        ip: &str,
        user_agent: &str,
    ) -> Result<()> {
        sqlx::query(
            "UPDATE dashboard_sessions
             SET last_seen_at = ?,
                 ip = CASE WHEN ip = '' THEN ? ELSE ip END,
                 user_agent = CASE WHEN user_agent = '' THEN ? ELSE user_agent END
             WHERE token = ?",
        )
            .bind(last_seen_at)
            .bind(ip.trim())
            .bind(user_agent.trim())
            .bind(session_lookup_key(token))
            .execute(&self.pool)
            .await
            .into_diagnostic()
            .wrap_err("更新 dashboard_sessions.last_seen_at 失敗")?;
        Ok(())
    }

    /// LOGIN_DEVICES_V1：列出某帳號目前仍有效（access 或 refresh 未過期）的 session，
    /// 供「登入裝置管理」頁顯示。呼叫端負責把 token 轉成不可逆的識別碼再回傳前端。
    pub async fn list_dashboard_sessions_by_account(
        &self,
        account_id: &str,
        now: i64,
    ) -> Result<Vec<DashboardSessionRow>> {
        let sql = format!(
            "SELECT {SESSION_COLUMNS}
             FROM dashboard_sessions
             WHERE account_id = ? AND (expires_at > ? OR refresh_expires_at > ?)
             ORDER BY last_seen_at DESC, created_at DESC"
        );
        let rows = sqlx::query_as::<_, DashboardSessionRow>(&sql)
            .bind(account_id.trim())
            .bind(now)
            .bind(now)
            .fetch_all(&self.pool)
            .await
            .into_diagnostic()
            .wrap_err("讀取帳號 dashboard_sessions 失敗")?;
        Ok(rows)
    }

    /// 依 Access Token 查詢單一 Dashboard Session
    pub async fn get_dashboard_session(&self, token: &str) -> Result<Option<DashboardSessionRow>> {
        self.get_dashboard_session_hashed_key(&session_lookup_key(token)).await
    }

    // P0: delegated proxy grants store the existing SHA-256 session key, not a raw bearer.
    pub(crate) async fn get_dashboard_session_hashed_key(&self, key: &str) -> Result<Option<DashboardSessionRow>> {
        let sql = format!("SELECT {SESSION_COLUMNS} FROM dashboard_sessions WHERE token = ?");
        let row = sqlx::query_as::<_, DashboardSessionRow>(&sql)
            .bind(key)
            .fetch_optional(&self.pool)
            .await
            .into_diagnostic()
            .wrap_err("讀取 dashboard_sessions 失敗")?;
        Ok(row)
    }

    /// 依 Refresh Token 查詢 Dashboard Session（用於輪換）。
    pub async fn get_dashboard_session_by_refresh(
        &self,
        refresh_token: &str,
    ) -> Result<Option<DashboardSessionRow>> {
        let sql =
            format!("SELECT {SESSION_COLUMNS} FROM dashboard_sessions WHERE refresh_token = ?");
        let row = sqlx::query_as::<_, DashboardSessionRow>(&sql)
            .bind(session_lookup_key(refresh_token))
            .fetch_optional(&self.pool)
            .await
            .into_diagnostic()
            .wrap_err("依 refresh token 讀取 dashboard_sessions 失敗")?;
        Ok(row)
    }

    /// 列出所有 access token 尚未過期的 Dashboard Session
    pub async fn list_valid_dashboard_sessions(
        &self,
        now: i64,
    ) -> Result<Vec<DashboardSessionRow>> {
        let sql = format!(
            "SELECT {SESSION_COLUMNS}
             FROM dashboard_sessions WHERE expires_at > ?
             ORDER BY created_at ASC"
        );
        let rows = sqlx::query_as::<_, DashboardSessionRow>(&sql)
            .bind(now)
            .fetch_all(&self.pool)
            .await
            .into_diagnostic()
            .wrap_err("讀取有效 dashboard_sessions 失敗")?;
        Ok(rows)
    }

    /// 刪除指定 Token 的 Dashboard Session
    pub async fn delete_dashboard_session(&self, token: &str) -> Result<bool> {
        let result = sqlx::query("DELETE FROM dashboard_sessions WHERE token = ?")
            .bind(session_lookup_key(token))
            .execute(&self.pool)
            .await
            .into_diagnostic()
            .wrap_err("刪除 dashboard_session 失敗")?;
        Ok(result.rows_affected() > 0)
    }

    /// REVOKE_ORDER_V1：以「DB 列內的散列鍵」確認列是否仍存在。開機水合寫回記憶體前，
    /// 在記憶體寫鎖內再確認一次，避免把「已被撤銷（已刪 DB 列）」的 session 復活。
    pub async fn dashboard_session_key_exists(&self, key: &str) -> Result<bool> {
        let found = sqlx::query_scalar::<_, i64>(
            "SELECT 1 FROM dashboard_sessions WHERE token = ? LIMIT 1",
        )
        .bind(key.trim())
        .fetch_optional(&self.pool)
        .await
        .into_diagnostic()
        .wrap_err("查詢 dashboard_session 是否存在失敗")?;
        Ok(found.is_some())
    }

    /// SESSION_TOKEN_HASH_V1（fix125）：以「DB 列內的散列鍵」刪除——給已經
    /// 拿到 `row.token`（散列值而非明文）的呼叫端用（rotate 延遲刪除／
    /// 登入裝置撤銷），在這裡不再二次散列。
    pub async fn delete_dashboard_session_hashed_key(&self, key: &str) -> Result<bool> {
        let result = sqlx::query("DELETE FROM dashboard_sessions WHERE token = ?")
            .bind(key.trim())
            .execute(&self.pool)
            .await
            .into_diagnostic()
            .wrap_err("刪除 dashboard_session（by key）失敗")?;
        Ok(result.rows_affected() > 0)
    }

    /// 刪除指定帳號的所有 Dashboard Session
    pub async fn delete_dashboard_sessions_by_account(&self, account_id: &str) -> Result<u64> {
        let result = sqlx::query("DELETE FROM dashboard_sessions WHERE account_id = ?")
            .bind(account_id.trim())
            .execute(&self.pool)
            .await
            .into_diagnostic()
            .wrap_err("依帳號刪除 dashboard_sessions 失敗")?;
        Ok(result.rows_affected())
    }

    /// 清理所有已過期的 Dashboard Session（access 與 refresh 皆過期才刪）。
    pub async fn delete_expired_dashboard_sessions(&self, now: i64) -> Result<u64> {
        let result = sqlx::query(
            "DELETE FROM dashboard_sessions WHERE expires_at <= ? AND refresh_expires_at <= ?",
        )
        .bind(now)
        .bind(now)
        .execute(&self.pool)
        .await
        .into_diagnostic()
        .wrap_err("清理過期 dashboard_sessions 失敗")?;
        Ok(result.rows_affected())
    }

    // ── LOGIN_LOCATION_ALERT_V1：登入 IP 記憶 ────────────────────────────────

    /// 此帳號是否曾從這個 IP 成功登入過。
    pub async fn is_known_login_ip(&self, account_id: &str, ip: &str) -> Result<bool> {
        let row = sqlx::query_as::<_, (i64,)>(
            "SELECT COUNT(1) FROM login_known_ips WHERE account_id = ? AND ip = ?",
        )
        .bind(account_id.trim())
        .bind(ip.trim())
        .fetch_one(&self.pool)
        .await
        .into_diagnostic()
        .wrap_err("查詢 login_known_ips 失敗")?;
        Ok(row.0 > 0)
    }

    /// 此帳號已記錄的登入 IP 數量（0 = 從未成功登入過，第一次不算異常）。
    pub async fn count_known_login_ips(&self, account_id: &str) -> Result<i64> {
        let row = sqlx::query_as::<_, (i64,)>(
            "SELECT COUNT(1) FROM login_known_ips WHERE account_id = ?",
        )
        .bind(account_id.trim())
        .fetch_one(&self.pool)
        .await
        .into_diagnostic()
        .wrap_err("統計 login_known_ips 失敗")?;
        Ok(row.0)
    }

    /// 記錄一次成功登入的 IP（新 IP 建檔；舊 IP 更新 last_seen 與次數）。
    pub async fn remember_login_ip(&self, account_id: &str, ip: &str, now: i64) -> Result<()> {
        let ip = ip.trim();
        if ip.is_empty() {
            return Ok(());
        }
        sqlx::query(
            "INSERT INTO login_known_ips (account_id, ip, first_seen_at, last_seen_at, login_count)
             VALUES (?, ?, ?, ?, 1)
             ON CONFLICT(account_id, ip) DO UPDATE SET
               last_seen_at = excluded.last_seen_at,
               login_count = login_known_ips.login_count + 1",
        )
        .bind(account_id.trim())
        .bind(ip)
        .bind(now)
        .bind(now)
        .execute(&self.pool)
        .await
        .into_diagnostic()
        .wrap_err("寫入 login_known_ips 失敗")?;
        Ok(())
    }

    /// Logout: atomically return every deleted access hash so the caller can
    /// evict the corresponding in-memory sessions as well. Never return a
    /// plaintext credential or use this helper with an unvalidated token.
    pub async fn delete_dashboard_sessions_by_refresh_returning_keys(
        &self,
        refresh_token: &str,
    ) -> Result<Vec<String>> {
        let keys = sqlx::query_scalar::<_, String>(
            "DELETE FROM dashboard_sessions WHERE refresh_token = ? RETURNING token",
        )
        .bind(session_lookup_key(refresh_token))
        .fetch_all(&self.pool)
        .await
        .into_diagnostic()
        .wrap_err("依 refresh token 撤銷 dashboard_sessions 失敗")?;
        Ok(keys)
    }

    /// 依 Refresh Token 刪除該 Session（refresh 輪換時撤銷舊 token）。
    pub async fn delete_dashboard_session_by_refresh(&self, refresh_token: &str) -> Result<u64> {
        let result = sqlx::query("DELETE FROM dashboard_sessions WHERE refresh_token = ?")
            .bind(session_lookup_key(refresh_token))
            .execute(&self.pool)
            .await
            .into_diagnostic()
            .wrap_err("依 refresh token 刪除 dashboard_sessions 失敗")?;
        Ok(result.rows_affected())
    }

    // ── REFRESH_REUSE_DETECT_V1（fix126）：refresh token 輪換石碑 ─────────────

    /// REFRESH_REUSE_DETECT_V1（fix126）：每完成一次 refresh 輪換，就為被廢棄的
    /// 舊 refresh 立碑（鍵＝`session_lookup_key`）。日後同一把舊值再被使用（已超出
    /// 寬限窗）＝極可能遭竊，mod.rs 的 `detect_refresh_reuse` 會走帳號家族撤銷。
    /// 順帶清掉超過保留期的舊碑（refresh TTL 7 天；碑多留 1 天後修剪）。
    pub async fn record_refresh_tombstone(
        &self,
        refresh_token: &str,
        account_id: &str,
        rotated_at: i64,
    ) -> Result<()> {
        const TOMBSTONE_RETENTION_SECS: i64 = 8 * 24 * 60 * 60;
        sqlx::query("DELETE FROM refresh_token_tombstones WHERE rotated_at < ?")
            .bind(rotated_at - TOMBSTONE_RETENTION_SECS)
            .execute(&self.pool)
            .await
            .into_diagnostic()
            .wrap_err("清理過期 refresh 石碑失敗")?;
        sqlx::query(
            "INSERT OR IGNORE INTO refresh_token_tombstones (lookup_key, account_id, rotated_at)
             VALUES (?, ?, ?)",
        )
        .bind(session_lookup_key(refresh_token))
        .bind(account_id.trim())
        .bind(rotated_at)
        .execute(&self.pool)
        .await
        .into_diagnostic()
        .wrap_err("寫入 refresh 石碑失敗")?;
        Ok(())
    }

    /// REFRESH_REUSE_DETECT_V1（fix126）：查這把 refresh 曾否被輪換；
    /// 命中回傳 (account_id, rotated_at)。登出／改密碼等「非輪換」刪除不立碑，
    /// 因此不會誤檢。
    pub async fn lookup_refresh_tombstone(
        &self,
        refresh_token: &str,
    ) -> Result<Option<(String, i64)>> {
        let row: Option<(String, i64)> = sqlx::query_as(
            "SELECT account_id, rotated_at FROM refresh_token_tombstones WHERE lookup_key = ?",
        )
        .bind(session_lookup_key(refresh_token))
        .fetch_optional(&self.pool)
        .await
        .into_diagnostic()
        .wrap_err("查詢 refresh 石碑失敗")?;
        Ok(row)
    }
}


#[cfg(test)]
mod session_rotation_transaction_tests {
    use super::*;

    fn row(token: &str, refresh: &str) -> DashboardSessionInsert {
        DashboardSessionInsert {
            token: token.into(), refresh_token: refresh.into(), account_id: "test-account".into(),
            expires_at: 2000, refresh_expires_at: 2000, ..Default::default()
        }
    }

    #[tokio::test]
    async fn rotation_consumes_refresh_once_and_records_tombstone() {
        let dir = tempfile::tempdir().unwrap();
        let db = AccountsDb::open(dir.path().join("sessions.db")).await.unwrap();
        let other = AccountsDb::open(dir.path().join("sessions.db")).await.unwrap();
        db.insert_dashboard_session_full(&row("old-access", "old-refresh")).await.unwrap();
        let row_a = row("new-a", "refresh-a");
        let row_b = row("new-b", "refresh-b");
        let (a, b) = tokio::join!(
            db.rotate_dashboard_session_atomic("old-refresh", &row_a, 1000),
            other.rotate_dashboard_session_atomic("old-refresh", &row_b, 1000),
        );
        assert_eq!(usize::from(a.unwrap()) + usize::from(b.unwrap()), 1);
        assert!(db.get_dashboard_session_by_refresh("old-refresh").await.unwrap().is_none());
        assert!(db.lookup_refresh_tombstone("old-refresh").await.unwrap().is_some());
        let present = usize::from(db.get_dashboard_session_by_refresh("refresh-a").await.unwrap().is_some())
            + usize::from(db.get_dashboard_session_by_refresh("refresh-b").await.unwrap().is_some());
        assert_eq!(present, 1);
    }

    #[tokio::test]
    async fn insert_failure_rolls_back_consumption_and_tombstone() {
        let dir = tempfile::tempdir().unwrap();
        let db = AccountsDb::open(dir.path().join("sessions.db")).await.unwrap();
        db.insert_dashboard_session_full(&row("old-access", "old-refresh")).await.unwrap();
        db.insert_dashboard_session_full(&row("occupied", "other-refresh")).await.unwrap();
        assert!(db.rotate_dashboard_session_atomic("old-refresh", &row("occupied", "new-refresh"), 1000).await.is_err());
        assert!(db.get_dashboard_session_by_refresh("old-refresh").await.unwrap().is_some());
        assert!(db.lookup_refresh_tombstone("old-refresh").await.unwrap().is_none());
        assert!(db.get_dashboard_session_by_refresh("new-refresh").await.unwrap().is_none());
    }
}
