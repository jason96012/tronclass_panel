/* Same-origin material viewer, shared by authenticated and signed-share pages. */
(function () {
  'use strict';
  const images = new Set('jpg jpeg png gif bmp webp avif ico svg'.split(' '));
  const video = new Set('mp4 webm mov m4v'.split(' '));
  const audio = new Set('mp3 wav ogg m4a flac'.split(' '));
  const office = new Set('doc docx ppt pptx xls xlsx odt odp ods rtf'.split(' '));
  const text = new Set('txt text md markdown log json xml yaml yml ini conf cfg toml sql sh rs js ts jsx tsx css py java c h cpp hpp go php html htm srt vtt csv tsv'.split(' '));
  const MAX_OFFICE = 64 * 1024 * 1024;
  const MAX_TEXT = 2 * 1024 * 1024;
  function element(tag, cls, content) {
    const el = document.createElement(tag);
    if (cls) el.className = cls;
    if (content != null) el.textContent = content;
    return el;
  }
  function button(label, title, action) {
    const el = element('button', 'mv-button', label);
    el.type = 'button'; el.title = title; el.setAttribute('aria-label', title);
    el.addEventListener('click', action); return el;
  }
  function open(host, options) {
    const target = new URL(options.url, location.origin);
    if (target.origin !== location.origin) throw new Error('預覽必須使用同源檔案');
    const ext = String(options.ext || '').toLowerCase();
    const url = target.pathname + target.search;
    const root = element('section', 'mv-root');
    const toolbar = element('div', 'mv-toolbar');
    toolbar.setAttribute('role', 'group'); toolbar.setAttribute('aria-label', '預覽工具列');
    const scroller = element('div', 'mv-scroll'); scroller.tabIndex = 0;
    scroller.setAttribute('aria-label', '教材內容');
    const area = element('div', 'mv-area');
    scroller.append(area); root.append(toolbar, scroller); host.replaceChildren(root);
    const abort = new AbortController();
    let stopped = false, loading = null, renderTask = null, resize = null, resizeTimer = null, media = null;
    let current = 1, count = 0, zoom = 1, rotation = 0, redraw = null, navigate = null, epoch = 0;

    const nav = element('div', 'mv-group');
    const prev = button('‹', '上一頁', () => page(current - 1));
    const field = element('input', 'mv-page'); field.type = 'number'; field.min = '1';
    field.setAttribute('aria-label', '頁碼'); field.inputMode = 'numeric';
    const total = element('span', 'mv-total');
    const next = button('›', '下一頁', () => page(current + 1));
    field.addEventListener('change', () => page(Number(field.value)));
    field.addEventListener('keydown', e => { if (e.key === 'Enter') { e.preventDefault(); page(Number(field.value)); } });
    nav.append(prev, field, total, next); nav.hidden = true;
    const zoomGroup = element('div', 'mv-group');
    const minus = button('−', '縮小', () => scale(-0.25));
    const fit = button('適合頁面', '重設縮放並適合視窗', () => { zoom = 1; rotation = 0; apply(); });
    const plus = button('+', '放大', () => scale(0.25));
    const zoomText = element('span', 'mv-total', '100%');
    const rotate = button('↻', '向右旋轉 90 度', () => { rotation = (rotation + 90) % 360; apply(); });
    rotate.hidden = true; zoomGroup.append(minus, zoomText, plus, fit, rotate); zoomGroup.hidden = true;
    const note = element('span', 'mv-note'); note.setAttribute('role', 'status');
    toolbar.append(nav, zoomGroup, note);
    function status(msg) { if (!stopped) note.textContent = msg || ''; }
    function message(msg, error) {
      if (stopped) return;
      area.replaceChildren(element('div', 'mv-message' + (error ? ' mv-error' : ''), msg));
      status(error ? '無法預覽' : '');
    }
    function page(n) {
      if (!count || stopped) return;
      current = Math.min(count, Math.max(1, Number.isFinite(n) ? Math.trunc(n) : current));
      field.value = String(current); prev.disabled = current === 1; next.disabled = current === count;
      scroller.scrollTop = 0; scroller.scrollLeft = 0;
      if (navigate) navigate();
    }
    function pagination(n, fn) {
      count = n; navigate = fn; nav.hidden = false; field.max = String(n);
      total.textContent = '/ ' + n; page(1);
    }
    function scale(delta) { zoom = Math.max(0.5, Math.min(3, zoom + delta)); apply(); }
    function apply() {
      zoomText.textContent = Math.round(zoom * 100) + '%';
      minus.disabled = zoom <= 0.5; plus.disabled = zoom >= 3;
      if (redraw) redraw();
    }
    function sizing(fn, canRotate) {
      redraw = fn; zoomGroup.hidden = false; rotate.hidden = !canRotate;
      apply();
      if (window.ResizeObserver) {
        resize = new ResizeObserver(() => { clearTimeout(resizeTimer); resizeTimer = setTimeout(() => { if (!stopped) fn(); }, 120); });
        resize.observe(scroller);
      }
    }
    scroller.addEventListener('keydown', e => {
      if (count && ['ArrowLeft','ArrowRight','PageUp','PageDown'].includes(e.key)) {
        e.preventDefault(); page(current + (e.key === 'ArrowRight' || e.key === 'PageDown' ? 1 : -1));
      }
    });
    async function read(limit) {
      const res = await fetch(url, { credentials: 'same-origin', cache: 'no-store', signal: abort.signal });
      if (!res.ok) throw new Error(res.status === 403 ? '沒有權限或連結已失效' : '無法讀取檔案（HTTP ' + res.status + '）');
      const length = Number(res.headers.get('content-length')) || 0;
      if (length > limit) { if (res.body) await res.body.cancel(); throw new Error('檔案太大，請下載原檔查看'); }
      if (!res.body) {
        const b = new Uint8Array(await res.arrayBuffer());
        if (b.length > limit) throw new Error('檔案太大，請下載原檔查看');
        return b;
      }
      const reader = res.body.getReader(); let size = 0; const chunks = [];
      try {
        while (true) {
          const { value, done } = await reader.read();
          if (done) break;
          size += value.length;
          if (size > limit) { await reader.cancel(); throw new Error('檔案太大，請下載原檔查看'); }
          chunks.push(value); status(length ? '載入 ' + Math.round(size / length * 100) + '%' : '載入 ' + (size / 1048576).toFixed(1) + ' MB');
        }
      } finally { reader.releaseLock(); }
      const bytes = new Uint8Array(size); let offset = 0;
      for (const chunk of chunks) { bytes.set(chunk, offset); offset += chunk.length; }
      return bytes;
    }
    async function pdf(bytes) {
      message('正在載入 PDF…');
      await options.ensurePdf();
      if (stopped) return;
      const lib = window.pdfjsLib;
      if (!lib) throw new Error('PDF 引擎未載入');
      lib.GlobalWorkerOptions.workerSrc = options.worker;
      // Preserve security setting; URL-based ordinary PDFs support range requests.
      loading = lib.getDocument({ ...(bytes ? {data: bytes} : {url, withCredentials: true}), isEvalSupported: false, useWasm: false });
      const doc = await loading.promise;
      if (stopped) return;
      async function draw() {
        const own = ++epoch;
        if (renderTask) { try { renderTask.cancel(); } catch (_) {} renderTask = null; }
        status('正在顯示第 ' + current + ' 頁');
        try {
          const p = await doc.getPage(current); if (stopped || own !== epoch) return;
          const rot = (p.rotate + rotation) % 360;
          const base = p.getViewport({ scale: 1, rotation: rot });
          const width = Math.max(100, scroller.clientWidth - 28);
          const height = Math.max(100, scroller.clientHeight - 28);
          const factor = Math.min(width / base.width, height / base.height, 2) * zoom;
          const vp = p.getViewport({ scale: factor, rotation: rot });
          const ratio = Math.min(window.devicePixelRatio || 1, 2, Math.sqrt(12000000 / (vp.width * vp.height)));
          const canvas = element('canvas', 'mv-pdf-page');
          canvas.width = Math.max(1, Math.ceil(vp.width * ratio)); canvas.height = Math.max(1, Math.ceil(vp.height * ratio));
          canvas.style.width = Math.ceil(vp.width) + 'px'; canvas.style.height = Math.ceil(vp.height) + 'px';
          canvas.setAttribute('aria-label', 'PDF 第 ' + current + ' 頁');
          const task = p.render({ canvas, canvasContext: canvas.getContext('2d'), viewport: vp, transform: [ratio, 0, 0, ratio, 0, 0] });
          renderTask = task; await task.promise;
          if (stopped || own !== epoch) return;
          area.replaceChildren(canvas); renderTask = null; status('');
        } catch (e) { if (!stopped && own === epoch && e.name !== 'RenderingCancelledException') message('本頁無法顯示，請切換頁碼或下載原檔。', true); }
      }
      pagination(doc.numPages, draw); sizing(draw, true);
    }
    function photo() {
      message('載入照片…');
      const img = element('img', 'mv-photo'); img.alt = options.name || '教材圖片';
      img.onload = () => {
        if (stopped) return;
        const box = element('div', 'mv-photo-box'); box.append(img); area.replaceChildren(box);
        function draw() {
          const swap = rotation % 180 !== 0;
          const w = img.naturalWidth, h = img.naturalHeight;
          const rw = swap ? h : w, rh = swap ? w : h;
          const factor = Math.min((scroller.clientWidth - 28) / rw, (scroller.clientHeight - 28) / rh, 1) * zoom;
          box.style.width = Math.max(1, rw * factor) + 'px'; box.style.height = Math.max(1, rh * factor) + 'px';
          img.style.width = Math.max(1, w * factor) + 'px'; img.style.height = Math.max(1, h * factor) + 'px';
          img.style.transform = 'translate(-50%, -50%) rotate(' + rotation + 'deg)';
        }
        status(wSize(img)); sizing(draw, true);
      };
      img.onerror = () => message('圖片無法載入，請下載原檔。', true); img.src = url;
    }
    function wSize(img) { return img.naturalWidth + ' × ' + img.naturalHeight; }
    function av() {
      media = element(video.has(ext) ? 'video' : 'audio', 'mv-media');
      media.controls = true; media.preload = 'metadata'; media.playsInline = true;
      media.onerror = () => message('瀏覽器不支援此影音編碼，請下載原檔。', true);
      media.src = url; area.replaceChildren(media);
    }
    async function officeFile() {
      message('載入 Office 文件…');
      if (options.size > MAX_OFFICE) throw new Error('Office 原檔超過 64 MB，請下載查看');
      const bytes = await read(MAX_OFFICE);
      if (stopped) return;
      if (bytes[0] === 37 && bytes[1] === 80 && bytes[2] === 68 && bytes[3] === 70) return pdf(bytes);
      await options.ensureOffice(); if (stopped) return;
      const lib = window.TronOfficeView;
      if (!lib) throw new Error('Office 引擎未載入');
      const actual = lib.sniff(bytes);
      if (actual === 'ole2') { message('舊版 Word／PowerPoint／Excel 二進位格式無法在瀏覽器可靠排版。請下載原檔，或轉存為 DOCX／PPTX／XLSX。', true); return; }
      status('正在解析文件…');
      const oldToNew = {doc:'docx', ppt:'pptx', xls:'xlsx'};
      const result = await lib.preview(bytes, actual === 'rtf' ? 'rtf' : (actual === 'zip' || actual === 'zip-bom') && oldToNew[ext] ? oldToNew[ext] : ext);
      if (stopped) return;
      const paper = element('div', 'mv-office');
      lib.mount(paper, result); area.replaceChildren(paper);
      if (paper.querySelector('.tron-office-error')) { status('無法預覽'); return; }
      const slides = Array.from(paper.querySelectorAll('.tron-slide'));
      if (slides.length) {
        paper.classList.add('mv-deck');
        const deck = paper.querySelector('.tron-slides');
        function draw() {
          slides.forEach((s, i) => { s.hidden = i !== current - 1; });
          const slide = slides[current - 1];
          const ratio = parseFloat(slide.style.aspectRatio) || (16 / 9);
          const width = Math.max(120, Math.min(scroller.clientWidth - 28, (scroller.clientHeight - 28) * ratio));
          if (deck) deck.style.width = Math.round(width * zoom) + 'px';
        }
        pagination(slides.length, draw); sizing(draw, false);
        status('簡報版面近似呈現');
      } else {
        function draw() { paper.style.zoom = String(zoom); }
        sizing(draw, false); status(ext === 'docx' || ext === 'odt' ? '閱讀版・非原始分頁' : '');
      }
    }
    async function textFile() {
      message('載入文字…');
      const bytes = await read(MAX_TEXT); if (stopped) return;
      let enc = 'utf-8';
      if (bytes[0] === 255 && bytes[1] === 254) enc = 'utf-16le';
      if (bytes[0] === 254 && bytes[1] === 255) enc = 'utf-16be';
      const str = new TextDecoder(enc).decode(bytes);
      if (ext === 'csv' || ext === 'tsv') {
        const sep = ext === 'csv' ? ',' : '\t';
        const table = element('table', 'mv-data-table');
        const body = element('tbody'); table.append(body);
        let row = [], cell = '', quoted = false, rows = 0, truncated = false;
        const emit = () => {
          if (rows >= 300) { truncated = true; return; }
          const tr = element('tr');
          row.slice(0, 80).forEach(value => tr.append(element(rows === 0 ? 'th' : 'td', '', value)));
          if (row.length > 80) truncated = true;
          body.append(tr); rows++;
        };
        for (let i=0;i<str.length;i++) {
          if (rows >= 300) { truncated=true; break; }
          const ch=str[i];
          if (ch === '"') {
            if (quoted && str[i+1] === '"') { cell+='"'; i++; }
            else if (quoted || !cell) quoted=!quoted;
            else cell+=ch;
          } else if (!quoted && ch === sep) { row.push(cell); cell=''; }
          else if (!quoted && (ch === '\n' || ch === '\r')) {
            if (ch === '\r' && str[i+1] === '\n') i++;
            row.push(cell); emit(); row=[]; cell='';
          } else cell+=ch;
        }
        if (cell || row.length) { row.push(cell); emit(); }
        area.replaceChildren(table);
        sizing(() => { table.style.fontSize = (13 * zoom) + 'px'; }, false);
        status(truncated ? '僅預覽前 300 列及 80 欄，完整資料請下載' : '');
      } else {
        const pre = element('pre', 'mv-text', str); area.replaceChildren(pre);
        sizing(() => { pre.style.fontSize = (14 * zoom) + 'px'; }, false); status('');
      }
    }
    message('載入中…');
    Promise.resolve().then(() => {
      if (stopped) return;
      if (ext === 'pdf') return pdf();
      if (images.has(ext)) return photo();
      if (video.has(ext) || audio.has(ext)) return av();
      if (office.has(ext)) return officeFile();
      if (text.has(ext)) return textFile();
      message('此檔案格式暫不支援線上預覽，請下載原檔。', true);
    }).catch(e => { if (!stopped) message((e && e.message || '無法載入預覽') + '，請使用下載功能。', true); });
    return function close() {
      if (stopped) return;
      stopped = true; epoch++; abort.abort(); clearTimeout(resizeTimer);
      if (resize) resize.disconnect();
      if (renderTask) { try { renderTask.cancel(); } catch (_) {} }
      if (loading) Promise.resolve(loading.destroy()).catch(() => {});
      if (media) { media.pause(); media.removeAttribute('src'); media.load(); }
      root.remove();
    };
  }
  window.TronMaterialPreview = { open };
})();
