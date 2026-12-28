/* SHELL_LEGACY_TT_OFF_V1 —— 同步載入（沒有 defer），在 </head> 前執行。
 *
 * 為什麼需要這一支：
 *   dashboard.html 內嵌了一段 legacy IIFE（`DASHBOARD_TIMETABLE_STANDALONE_REDIRECT_MOBILE_FIX_V1`，
 *   約在第 1001 行）。它會
 *     (1) 在 `location.hash === '#timetable'` 時，80ms 後 `location.href='/admin/timetable'`（整頁）；
 *     (2) 註冊 document bubble click，命中課表分頁就整頁帶走。
 *   Phase 3.4 把課表遷進 shell 之後，導覽的「事件所有權」屬於 navigation.js
 *   （它的 click 監聽是 capture 階段），這段 legacy 行為會讓 deep link 與分頁點擊變成整頁重載。
 *
 * 為什麼不是「在 navigation.js 裡搶先」：
 *   navigation.js 是 defer，會等 HTML 解析完才跑；dashboard 的 inline IIFE 在解析途中就註冊了
 *   80ms 計時器。用「誰先跑到」來決定結果就是時間競賽，測試會時好時壞。
 *   這一支是同步 script（`</head>` 前），一定比 body 內的 inline script 先執行——不是比速度，
 *   是檔案位置保證的順序。
 *
 * 為什麼是外部檔案而不是 inline：
 *   CSP 是 `script-src 'self'`（沒有 'unsafe-inline'），inline script 會被擋掉。
 *
 * 影響範圍：只設定一個 legacy 旗標。課表分頁的點擊與 deep link 改由 navigation.js 的
 * `SHELL_REDIRECT_V1` 處理（in-shell 導覽）；其他分頁完全不受影響。
 */
(function () {
  'use strict';
  if (window.DASHBOARD_TIMETABLE_STANDALONE_REDIRECT_MOBILE_FIX_V1 === true) return;
  window.DASHBOARD_TIMETABLE_STANDALONE_REDIRECT_MOBILE_FIX_V1 = true;
})();
