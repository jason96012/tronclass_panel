/* Shared material preview; keep signed raw URL and authorization unchanged. */
(function () {
  'use strict';
  const ext = document.getElementById('share-ext');
  const raw = document.getElementById('share-raw');
  const stage = document.getElementById('stage');
  if (!stage) return;
  const report = (stg) => {
    fetch('/pub/preview-log', { method:'POST', headers:{'Content-Type':'application/json'},
      body: JSON.stringify({ stage: stg }) }).catch(() => {});
  };
  try {
    const url = new URL(raw && raw.content || '', location.origin);
    if (url.origin !== location.origin || url.pathname !== '/pub/share' || url.searchParams.get('raw') !== '1') throw new Error('預覽位址不合法');
    const close = window.TronMaterialPreview.open(stage, {
      url: url.pathname + url.search, ext: ext && ext.content,
      name: document.title, worker: '/pub/static/js/pdf.worker.min.js?v=5.6.205',
      ensurePdf: () => window.tronPdfReady,
      ensureOffice: () => Promise.resolve()
    });
    // pagehide may be followed by a bfcache restore; reload to reconstruct the viewer.
    window.addEventListener('pagehide', close, {once:true});
    window.addEventListener('pageshow', e => { if (e.persisted) location.reload(); });
    report('load');
  } catch (_) {
    stage.textContent = '無法開啟預覽，請使用下載功能。';
    report('fail');
  }
})();
