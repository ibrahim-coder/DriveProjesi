(() => {
  'use strict';
  const $ = (s, r = document) => r.querySelector(s);
  const esc = s => String(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const enc = encodeURIComponent;
  const store = {
    get: k => { try { return localStorage.getItem(k); } catch (_) { return null; } },
    set: (k, v) => { try { localStorage.setItem(k, v); } catch (_) {} }
  };

  const state = {
    path: '', items: [], selected: new Set(),
    view: store.get('view') || 'grid', sortKey: store.get('sortKey') || 'name', query: ''
  };

  /* ---------- yardımcılar ---------- */
  async function api(url, body) {
    const opt = { credentials: 'same-origin' };
    if (body !== undefined) {
      opt.method = 'POST';
      opt.headers = { 'Content-Type': 'application/json' };
      opt.body = JSON.stringify(body);
    }
    const r = await fetch(url, opt);
    if (r.status === 401) { location.href = '/login.html'; throw new Error('Oturum süresi doldu.'); }
    let d = null;
    try { d = await r.json(); } catch (_) {}
    if (!r.ok) throw new Error((d && d.error) || 'İşlem başarısız oldu (' + r.status + ').');
    return d;
  }

  function toast(msg, type = 'dark') {
    const el = document.createElement('div');
    el.className = 'toast align-items-center border-0 text-bg-' + type;
    el.innerHTML = '<div class="d-flex"><div class="toast-body">' + esc(msg) + '</div><button class="btn-close btn-close-white me-2 m-auto" data-bs-dismiss="toast"></button></div>';
    $('#toasts').appendChild(el);
    const t = new bootstrap.Toast(el, { delay: 3800 });
    el.addEventListener('hidden.bs.toast', () => el.remove());
    t.show();
  }

  function fmtSize(b) {
    if (b == null) return '';
    const u = ['B', 'KB', 'MB', 'GB', 'TB'];
    let i = 0;
    while (b >= 1024 && i < u.length - 1) { b /= 1024; i++; }
    return (i === 0 ? b : b.toFixed(b >= 100 ? 0 : 1)).toString().replace('.', ',') + ' ' + u[i];
  }
  const fmtDate = d => new Date(d).toLocaleString('tr-TR', { dateStyle: 'medium', timeStyle: 'short' });
  const extOf = n => (n.includes('.') ? n.split('.').pop().toLowerCase() : '');
  const parentOf = p => (p.includes('/') ? p.slice(0, p.lastIndexOf('/')) : '');

  const EXT = {
    image: 'jpg jpeg png gif webp bmp avif ico svg',
    video: 'mp4 webm mov m4v ogv mkv',
    audio: 'mp3 wav ogg m4a flac aac',
    pdf: 'pdf',
    zip: 'zip rar 7z tar gz',
    doc: 'doc docx odt rtf',
    sheet: 'xls xlsx ods csv',
    slide: 'ppt pptx odp',
    code: 'js ts json html css cs py java c cpp xml yml yaml sh sql md',
    text: 'txt log ini cfg'
  };
  const KIND_OF = {};
  Object.entries(EXT).forEach(([k, v]) => v.split(' ').forEach(e => KIND_OF[e] = k));
  const ICONS = {
    folder: ['bi-folder-fill', '#e0a526'], image: ['bi-file-earmark-image-fill', '#2f9e6b'],
    video: ['bi-file-earmark-play-fill', '#c2477b'], audio: ['bi-file-earmark-music-fill', '#8a5cc4'],
    pdf: ['bi-file-earmark-pdf-fill', '#d6453d'], zip: ['bi-file-earmark-zip-fill', '#8c7a5b'],
    doc: ['bi-file-earmark-word-fill', '#2f6fc0'], sheet: ['bi-file-earmark-excel-fill', '#1f8a54'],
    slide: ['bi-file-earmark-ppt-fill', '#d9772b'], code: ['bi-file-earmark-code-fill', '#4a7f9e'],
    text: ['bi-file-earmark-text-fill', '#6b7b88'], file: ['bi-file-earmark-fill', '#7d8a96']
  };
  const kind = it => (it.isDir ? 'folder' : (KIND_OF[extOf(it.name)] || 'file'));
  const PREVIEW_URL = p => '/api/preview?path=' + enc(p);

  /* ---------- modallar ---------- */
  const modal = id => bootstrap.Modal.getOrCreateInstance($(id));

  function ask({ title, value = '', ok = 'Tamam', isDir = false }) {
    return new Promise(res => {
      const el = $('#inputModal'), input = $('#inputValue');
      $('#inputTitle').textContent = title;
      $('#inputOk').textContent = ok;
      input.value = value;
      let done = false;
      const finish = v => { if (!done) { done = true; res(v); } };
      $('#inputForm').onsubmit = e => { e.preventDefault(); const v = input.value.trim(); if (v) { finish(v); modal('#inputModal').hide(); } };
      el.addEventListener('hidden.bs.modal', () => finish(null), { once: true });
      el.addEventListener('shown.bs.modal', () => {
        input.focus();
        const dot = value.lastIndexOf('.');
        input.setSelectionRange(0, (!isDir && dot > 0) ? dot : value.length);
      }, { once: true });
      modal('#inputModal').show();
    });
  }

  function confirmBox({ title, text, ok = 'Sil' }) {
    return new Promise(res => {
      $('#confirmTitle').textContent = title;
      $('#confirmText').textContent = text;
      $('#confirmOk').textContent = ok;
      let done = false;
      const finish = v => { if (!done) { done = true; res(v); } };
      $('#confirmOk').onclick = () => { finish(true); modal('#confirmModal').hide(); };
      $('#confirmModal').addEventListener('hidden.bs.modal', () => finish(false), { once: true });
      modal('#confirmModal').show();
    });
  }

  /* ---------- gezinme ---------- */
  const pathFromHash = () => location.hash.replace(/^#\/?/, '').split('/').filter(Boolean)
    .map(s => { try { return decodeURIComponent(s); } catch (_) { return s; } }).join('/');
  const hashFromPath = p => '#/' + p.split('/').filter(Boolean).map(enc).join('/');
  function go(p) {
    const h = hashFromPath(p);
    if (location.hash === h) load(); else location.hash = h;
  }
  window.addEventListener('hashchange', () => { state.query = ''; $('#search').value = ''; load(); });

  async function load() {
    state.selected.clear();
    state.path = pathFromHash();
    $('#loading').classList.remove('d-none');
    try {
      const d = state.query
        ? await api('/api/search?q=' + enc(state.query))
        : await api('/api/files?path=' + enc(state.path));
      state.items = d.items;
    } catch (e) {
      toast(e.message, 'danger');
      if (!state.query && state.path) { go(''); return; }
      state.items = [];
    }
    $('#loading').classList.add('d-none');
    render();
  }
  const refresh = () => load();

  /* ---------- çizim ---------- */
  function sortItems() {
    const k = state.sortKey;
    state.items.sort((a, b) => (b.isDir - a.isDir) || (
      k === 'date' ? new Date(b.modified) - new Date(a.modified)
        : k === 'size' ? b.size - a.size
          : a.name.localeCompare(b.name, 'tr', { numeric: true, sensitivity: 'base' })));
  }

  function renderCrumbs() {
    if (state.query) { $('#crumbs').innerHTML = '<span class="crumb-static px-2">“' + esc(state.query) + '” için sonuçlar</span>'; return; }
    let acc = '', h = '<a class="crumb" href="#/">Dosyalarım</a>';
    state.path.split('/').filter(Boolean).forEach(p => {
      acc = acc ? acc + '/' + p : p;
      h += '<i class="bi bi-chevron-right sep"></i><a class="crumb" href="' + esc(hashFromPath(acc)) + '">' + esc(p) + '</a>';
    });
    $('#crumbs').innerHTML = h;
  }

  function itemHtml(it, i) {
    const k = kind(it), [ic, col] = ICONS[k];
    const thumb = (k === 'image' && it.size < 15 * 1024 * 1024 && extOf(it.name) !== 'svg')
      ? '<img loading="lazy" alt="" src="' + esc(PREVIEW_URL(it.path)) + '">'
      : '<i class="bi ' + ic + '" style="color:' + col + '"></i>';
    let sub = (it.isDir ? '' : fmtSize(it.size) + ' · ') + fmtDate(it.modified);
    if (state.query) sub = (parentOf(it.path) || 'Dosyalarım') + ' · ' + sub;
    const sel = state.selected.has(it.path);
    return '<div class="item' + (sel ? ' selected' : '') + '" data-i="' + i + '">' +
      '<div class="check"><input type="checkbox" class="form-check-input" tabindex="-1"' + (sel ? ' checked' : '') + ' aria-label="Seç"></div>' +
      '<div class="thumb">' + thumb + '</div>' +
      '<div class="meta"><div class="name" title="' + esc(it.name) + '">' + esc(it.name) + '</div><div class="sub">' + esc(sub) + '</div></div>' +
      '<div class="col-date">' + fmtDate(it.modified) + '</div>' +
      '<div class="col-size">' + (it.isDir ? '—' : fmtSize(it.size)) + '</div>' +
      '<div class="menu dropdown"><button class="btn btn-icon" data-bs-toggle="dropdown" aria-label="İşlemler"><i class="bi bi-three-dots-vertical"></i></button>' +
      '<ul class="dropdown-menu dropdown-menu-end">' +
      '<li><button class="dropdown-item" data-act="open"><i class="bi bi-box-arrow-up-right"></i>' + (it.isDir ? 'Aç' : 'Önizle') + '</button></li>' +
      '<li><button class="dropdown-item" data-act="download"><i class="bi bi-download"></i>' + (it.isDir ? 'Zip olarak indir' : 'İndir') + '</button></li>' +
      '<li><button class="dropdown-item" data-act="share"><i class="bi bi-link-45deg"></i>Paylaş</button></li>' +
      '<li><button class="dropdown-item" data-act="rename"><i class="bi bi-pencil"></i>Yeniden adlandır</button></li>' +
      '<li><button class="dropdown-item" data-act="move"><i class="bi bi-folder-symlink"></i>Taşı</button></li>' +
      '<li><hr class="dropdown-divider"></li>' +
      '<li><button class="dropdown-item text-danger" data-act="delete"><i class="bi bi-trash3"></i>Sil</button></li>' +
      '</ul></div></div>';
  }

  function render() {
    sortItems();
    renderCrumbs();
    const list = $('#list');
    list.className = 'files view-' + state.view;
    $('#viewBtn').innerHTML = '<i class="bi ' + (state.view === 'grid' ? 'bi-list-ul' : 'bi-grid') + '"></i>';
    $('#sort').value = state.sortKey;
    const head = state.view === 'list' && state.items.length
      ? '<div class="list-head"><span></span><span></span><span>Ad</span><span>Değiştirilme</span><span>Boyut</span><span></span></div>' : '';
    list.innerHTML = head + state.items.map(itemHtml).join('');
    $('#empty').classList.toggle('d-none', state.items.length > 0);
    $('#emptyText').textContent = state.query
      ? 'Aramanızla eşleşen bir şey bulunamadı.'
      : 'Bu klasör boş. Dosyaları buraya sürükleyin ya da “Yeni” menüsünden yükleyin.';
    updateSelBar();
  }

  function updateSelBar() {
    const n = state.selected.size;
    $('#selBar').classList.toggle('d-none', n === 0);
    $('#selCount').textContent = n + ' öğe seçildi';
    $('#content').classList.toggle('has-sel', n > 0);
  }

  /* ---------- etkileşim ---------- */
  function toggleSel(it, row) {
    if (state.selected.has(it.path)) state.selected.delete(it.path); else state.selected.add(it.path);
    const on = state.selected.has(it.path);
    row.classList.toggle('selected', on);
    row.querySelector('.form-check-input').checked = on;
    updateSelBar();
  }

  $('#list').addEventListener('click', e => {
    const row = e.target.closest('.item');
    if (!row) return;
    const it = state.items[+row.dataset.i];
    const btn = e.target.closest('[data-act]');
    if (btn) { act(btn.dataset.act, it); return; }
    if (e.target.closest('.menu')) return;
    if (e.target.closest('.check')) { toggleSel(it, row); return; }
    if (state.selected.size > 0 && (e.ctrlKey || e.metaKey)) { toggleSel(it, row); return; }
    open(it);
  });

  function open(it) {
    if (it.isDir) { state.query = ''; $('#search').value = ''; go(it.path); }
    else preview(it);
  }

  async function act(name, it) {
    try {
      if (name === 'open') open(it);
      else if (name === 'download') location.href = '/api/download?path=' + enc(it.path);
      else if (name === 'share') await openShare(it);
      else if (name === 'move') await openMove([it]);
      else if (name === 'rename') {
        const v = await ask({ title: 'Yeniden adlandır', value: it.name, ok: 'Kaydet', isDir: it.isDir });
        if (v && v !== it.name) { await api('/api/rename', { path: it.path, newName: v }); toast('Ad değiştirildi.'); await refresh(); }
      } else if (name === 'delete') await deleteItems([it]);
    } catch (e) { toast(e.message, 'danger'); }
  }

  async function deleteItems(items) {
    const msg = items.length === 1
      ? '“' + items[0].name + '” kalıcı olarak silinecek. Bu işlem geri alınamaz.'
      : items.length + ' öğe kalıcı olarak silinecek. Bu işlem geri alınamaz.';
    if (!(await confirmBox({ title: 'Silinsin mi?', text: msg }))) return;
    const d = await api('/api/delete', { paths: items.map(i => i.path) });
    toast(d.deleted + ' öğe silindi.');
    await refresh();
    updateUsage();
  }

  $('#selClear').onclick = () => { state.selected.clear(); render(); };
  $('#selAll').onclick = () => { state.items.forEach(i => state.selected.add(i.path)); render(); };
  const selectedItems = () => state.items.filter(i => state.selected.has(i.path));
  $('#selDelete').onclick = () => deleteItems(selectedItems()).catch(e => toast(e.message, 'danger'));
  $('#selMove').onclick = () => openMove(selectedItems()).catch(e => toast(e.message, 'danger'));

  /* ---------- taşıma ---------- */
  let moveCtx = { items: [], dest: '' };
  async function loadMove(p) {
    const d = await api('/api/files?path=' + enc(p));
    moveCtx.dest = p;
    const blocked = new Set(moveCtx.items.filter(i => i.isDir).map(i => i.path));
    const dirs = d.items.filter(i => i.isDir && !blocked.has(i.path)).sort((a, b) => a.name.localeCompare(b.name, 'tr'));
    $('#moveHere').textContent = 'Hedef: Dosyalarım' + (p ? ' / ' + p.split('/').join(' / ') : '');
    let h = '';
    if (p) h += '<button class="list-group-item list-group-item-action" data-p="' + esc(parentOf(p)) + '"><i class="bi bi-arrow-up-short me-2"></i>Üst klasör</button>';
    h += dirs.map(f => '<button class="list-group-item list-group-item-action" data-p="' + esc(f.path) + '"><i class="bi bi-folder-fill me-2" style="color:#e0a526"></i>' + esc(f.name) + '</button>').join('');
    if (!dirs.length) h += '<div class="list-group-item text-muted small">Bu klasörde alt klasör yok.</div>';
    $('#moveList').innerHTML = h;
  }
  async function openMove(items) {
    moveCtx = { items, dest: '' };
    await loadMove(state.query ? '' : state.path);
    modal('#moveModal').show();
  }
  $('#moveList').addEventListener('click', e => {
    const b = e.target.closest('[data-p]');
    if (b) loadMove(b.dataset.p).catch(x => toast(x.message, 'danger'));
  });
  $('#moveOk').onclick = async () => {
    try {
      const d = await api('/api/move', { paths: moveCtx.items.map(i => i.path), dest: moveCtx.dest });
      modal('#moveModal').hide();
      toast(d.moved > 0 ? d.moved + ' öğe taşındı.' : 'Öğeler zaten bu klasörde.');
      await refresh();
    } catch (e) { toast(e.message, 'danger'); }
  };

  /* ---------- paylaşım ---------- */
  let shareItem = null;
  async function openShare(it) {
    const d = await api('/api/share', { path: it.path });
    shareItem = it;
    $('#shareUrl').value = location.origin + '/s/' + d.token;
    $('#shareCopy').textContent = 'Kopyala';
    modal('#shareModal').show();
  }
  $('#shareCopy').onclick = async () => {
    const inp = $('#shareUrl');
    try { await navigator.clipboard.writeText(inp.value); }
    catch (_) { inp.select(); document.execCommand('copy'); }
    $('#shareCopy').textContent = 'Kopyalandı';
  };
  $('#shareStop').onclick = async () => {
    try { await api('/api/unshare', { path: shareItem.path }); modal('#shareModal').hide(); toast('Paylaşım kaldırıldı.'); }
    catch (e) { toast(e.message, 'danger'); }
  };

  /* ---------- önizleme ---------- */
  async function preview(it) {
    const k = kind(it), url = PREVIEW_URL(it.path), body = $('#previewBody');
    $('#previewTitle').textContent = it.name;
    $('#previewDl').href = '/api/download?path=' + enc(it.path);
    body.innerHTML = '';
    if (k === 'image') body.innerHTML = '<img alt="' + esc(it.name) + '" src="' + esc(url) + '">';
    else if (k === 'video') body.innerHTML = '<video controls playsinline src="' + esc(url) + '"></video>';
    else if (k === 'audio') body.innerHTML = '<audio controls src="' + esc(url) + '"></audio>';
    else if (k === 'pdf') body.innerHTML = '<iframe title="PDF" src="' + esc(url) + '"></iframe>';
    else if ((k === 'text' || k === 'code') && it.size <= 1024 * 1024) {
      body.innerHTML = '<pre></pre>';
      modal('#previewModal').show();
      try { const r = await fetch(url, { credentials: 'same-origin' }); body.firstChild.textContent = await r.text(); }
      catch (_) { body.firstChild.textContent = 'Dosya okunamadı.'; }
      return;
    } else {
      body.innerHTML = '<div class="preview-none"><i class="bi bi-file-earmark"></i>Bu dosya türü için önizleme yok.<br>Yukarıdaki düğmeyle indirebilirsiniz.</div>';
    }
    modal('#previewModal').show();
  }
  $('#previewModal').addEventListener('hidden.bs.modal', () => { $('#previewBody').innerHTML = ''; });

  /* ---------- yükleme ---------- */
  const queue = [];
  let running = false;

  function addRow(name) {
    const el = document.createElement('div');
    el.className = 'up-row';
    el.innerHTML = '<div class="up-top"><span class="text-truncate">' + esc(name) + '</span><span class="small text-muted st">Sırada</span>' +
      '<button class="btn btn-icon btn-sm cancel" title="İptal"><i class="bi bi-x"></i></button></div><div class="progress"><div class="progress-bar" style="width:0"></div></div>';
    $('#uploadRows').appendChild(el);
    const bar = $('.progress-bar', el), st = $('.st', el), cancel = $('.cancel', el);
    return {
      progress: f => { bar.style.width = Math.round(f * 100) + '%'; st.textContent = '%' + Math.round(f * 100); },
      done: () => { bar.style.width = '100%'; st.textContent = 'Tamamlandı'; st.className = 'small text-success st'; cancel.remove(); },
      fail: m => { st.textContent = m; st.className = 'small text-danger st'; bar.classList.add('bg-danger'); cancel.remove(); },
      onCancel: fn => { cancel.onclick = fn; }
    };
  }

  function enqueue(files, path) {
    if (!files.length) return;
    files.forEach(f => {
      const job = { f, path, row: addRow(f.name), cancelled: false, xhr: null };
      job.row.onCancel(() => { job.cancelled = true; if (job.xhr) job.xhr.abort(); else job.row.fail('İptal edildi'); });
      queue.push(job);
    });
    $('#uploads').classList.remove('d-none');
    if (!running) runQueue();
  }

  function sendFile(job) {
    return new Promise((res, rej) => {
      const x = new XMLHttpRequest(), fd = new FormData();
      job.xhr = x;
      fd.append('file', job.f, job.f.name);
      x.open('POST', '/api/upload?path=' + enc(job.path));
      x.upload.onprogress = e => { if (e.lengthComputable) job.row.progress(e.loaded / e.total); };
      x.onload = () => {
        if (x.status >= 200 && x.status < 300) { job.row.done(); res(); return; }
        if (x.status === 401) { location.href = '/login.html'; return; }
        let m = 'Yükleme başarısız (' + x.status + ')';
        try { m = JSON.parse(x.responseText).error || m; } catch (_) {}
        rej(new Error(m));
      };
      x.onerror = () => rej(new Error('Bağlantı hatası'));
      x.onabort = () => rej(new Error('İptal edildi'));
      x.send(fd);
    });
  }

  async function runQueue() {
    running = true;
    let ok = 0;
    while (queue.length) {
      const job = queue.shift();
      if (job.cancelled) continue;
      try { await sendFile(job); ok++; } catch (e) { job.row.fail(e.message); }
    }
    running = false;
    if (ok) { toast(ok + ' dosya yüklendi.', 'success'); if (!state.query) refresh(); updateUsage(); }
  }

  $('#uploadsClose').onclick = () => {
    if (running) { $('#uploads').classList.add('d-none'); return; }
    $('#uploadRows').innerHTML = '';
    $('#uploads').classList.add('d-none');
  };

  const fileInput = $('#fileInput');
  fileInput.addEventListener('change', () => {
    if (state.query) { toast('Önce aramayı temizleyip bir klasör açın.', 'warning'); fileInput.value = ''; return; }
    enqueue([...fileInput.files], state.path);
    fileInput.value = '';
  });

  document.addEventListener('click', async e => {
    const b = e.target.closest('[data-new]');
    if (!b) return;
    if (b.dataset.new === 'upload') fileInput.click();
    else {
      if (state.query) { toast('Önce aramayı temizleyip bir klasör açın.', 'warning'); return; }
      const name = await ask({ title: 'Yeni klasör', value: 'Adsız klasör', ok: 'Oluştur', isDir: true });
      if (!name) return;
      try { await api('/api/folders', { path: state.path, name }); toast('Klasör oluşturuldu.'); await refresh(); }
      catch (x) { toast(x.message, 'danger'); }
    }
  });

  /* sürükle-bırak */
  let depth = 0;
  const hasFiles = e => [...((e.dataTransfer && e.dataTransfer.types) || [])].includes('Files');
  window.addEventListener('dragenter', e => { if (!hasFiles(e)) return; e.preventDefault(); depth++; $('#drop').classList.add('show'); });
  window.addEventListener('dragover', e => { if (hasFiles(e)) e.preventDefault(); });
  window.addEventListener('dragleave', e => {
    if (!hasFiles(e)) return;
    depth = Math.max(0, depth - 1);
    if (!depth) $('#drop').classList.remove('show');
  });
  window.addEventListener('drop', e => {
    if (!hasFiles(e)) return;
    e.preventDefault();
    depth = 0;
    $('#drop').classList.remove('show');
    if (state.query) { toast('Önce aramayı temizleyip bir klasör açın.', 'warning'); return; }
    const files = [];
    let skipped = false;
    for (const it of e.dataTransfer.items) {
      const en = it.webkitGetAsEntry && it.webkitGetAsEntry();
      if (en && en.isDirectory) { skipped = true; continue; }
      const f = it.getAsFile();
      if (f) files.push(f);
    }
    if (skipped) toast('Klasörler yüklenemez, yalnızca dosyalar eklendi.', 'warning');
    enqueue(files, state.path);
  });

  /* ---------- üst çubuk, tema, kullanıcı ---------- */
  let timer;
  $('#search').addEventListener('input', e => {
    clearTimeout(timer);
    timer = setTimeout(() => { state.query = e.target.value.trim(); load(); }, 300);
  });
  $('#viewBtn').onclick = () => { state.view = state.view === 'grid' ? 'list' : 'grid'; store.set('view', state.view); render(); };
  $('#sort').onchange = e => { state.sortKey = e.target.value; store.set('sortKey', state.sortKey); render(); };

  const themeIcon = () => {
    const dark = document.documentElement.getAttribute('data-bs-theme') === 'dark';
    $('#themeBtn').innerHTML = '<i class="bi ' + (dark ? 'bi-sun' : 'bi-moon-stars') + '"></i>';
  };
  $('#themeBtn').onclick = () => {
    const t = document.documentElement.getAttribute('data-bs-theme') === 'dark' ? 'light' : 'dark';
    document.documentElement.setAttribute('data-bs-theme', t);
    store.set('theme', t);
    themeIcon();
  };
  themeIcon();

  const sidebar = $('#sidebar'), scrim = $('#scrim');
  const setMenu = o => { sidebar.classList.toggle('open', o); scrim.classList.toggle('show', o); };
  $('#menuBtn').onclick = () => setMenu(true);
  scrim.onclick = () => setMenu(false);
  sidebar.addEventListener('click', e => { if (e.target.closest('a.nav-item, a.brand')) setMenu(false); });

  $('#logoutBtn').onclick = async () => {
    try { await api('/api/auth/logout', {}); } catch (_) {}
    location.href = '/login.html';
  };

  async function updateUsage() {
    try {
      const d = await api('/api/auth/me');
      $('#userName').textContent = d.username;
      $('#avatar').textContent = (d.username || '?')[0];
      let pct;
      if (d.quota > 0) {
        pct = Math.min(100, d.used / d.quota * 100);
        $('#usedText').textContent = fmtSize(d.used) + ' / ' + fmtSize(d.quota) + ' kullanılıyor';
      } else {
        pct = d.free != null ? d.used / (d.used + d.free) * 100 : 0;
        $('#usedText').textContent = fmtSize(d.used) + ' kullanılıyor' + (d.free != null ? ' · ' + fmtSize(d.free) + ' boş' : '');
      }
      $('#usedBar').style.width = pct + '%';
      $('#usedPct').textContent = pct >= 1 ? '%' + Math.round(pct) : '';
    } catch (_) {}
  }

  document.addEventListener('keydown', e => {
    if (e.key === 'Escape' && state.selected.size && !document.querySelector('.modal.show')) { state.selected.clear(); render(); }
  });

  /* başlat */
  load();
  updateUsage();
})();
