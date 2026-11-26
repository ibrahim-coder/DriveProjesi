(() => {
  'use strict';
  let mode = 'login';
  const $ = s => document.querySelector(s);
  const err = $('#err');

  fetch('/api/auth/me', { credentials: 'same-origin' })
    .then(r => { if (r.ok) location.replace('/'); })
    .catch(() => {});

  $('#tabs').addEventListener('click', e => {
    const b = e.target.closest('[data-mode]');
    if (!b) return;
    mode = b.dataset.mode;
    document.querySelectorAll('#tabs .nav-link').forEach(x => x.classList.toggle('active', x === b));
    $('#submit').textContent = mode === 'login' ? 'Giriş yap' : 'Hesap oluştur';
    $('#passHint').classList.toggle('d-none', mode === 'login');
    $('#p').autocomplete = mode === 'login' ? 'current-password' : 'new-password';
    err.classList.add('d-none');
  });

  $('#authForm').addEventListener('submit', async e => {
    e.preventDefault();
    err.classList.add('d-none');
    const btn = $('#submit');
    btn.disabled = true;
    try {
      const r = await fetch('/api/auth/' + mode, {
        method: 'POST',
        credentials: 'same-origin',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ username: $('#u').value, password: $('#p').value })
      });
      let d = null;
      try { d = await r.json(); } catch (_) {}
      if (!r.ok) throw new Error((d && d.error) || 'İşlem başarısız oldu.');
      location.replace('/');
    } catch (ex) {
      err.textContent = ex.message;
      err.classList.remove('d-none');
      btn.disabled = false;
    }
  });
})();
