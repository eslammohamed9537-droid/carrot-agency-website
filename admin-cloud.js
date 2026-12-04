/* =====================================================================
   Online mode for the dashboard (the NestJS backend in server/). Loaded by admin.html.
   Active when config.js has an api address: the server sends { api: "/api" }
   by itself. Otherwise admin.html keeps saving into the local folder.
   - login with a session cookie, joining from an invite link, password links
   - content load/save with conflict check, versions
   - uploads to the server's media folder, media library with delete
   - bookings inbox with live updates (Server-Sent Events)
   - team: invitations and per-person permissions (enforced by the server)
   ===================================================================== */
const BK = window.CARROT_BACKEND || {};
const CLOUD = !!BK.api;
let me = null, remoteAt = null, bookings = [], bookingFilter = 'new', bookingSearch = '', bookingStream = null;

const STATUS = [
  ['new', 'جديد', '#fc7d01'], ['contacted', 'اتكلمنا معاه', '#3fa9f5'], ['confirmed', 'مؤكد', '#6fd08f'],
  ['done', 'خلص', '#9aa59f'], ['cancelled', 'ملغي', '#ff6b5b']
];
const statusName = s => (STATUS.find(x => x[0] === s) || [s, s])[1];

/* one helper for every call; the login cookie goes along by itself (same site) */
async function api(method, path, body) {
  const opt = { method, credentials: 'same-origin', headers: {} };
  if (body instanceof FormData) opt.body = body;
  else if (body !== undefined) { opt.headers['Content-Type'] = 'application/json'; opt.body = JSON.stringify(body); }
  const r = await fetch(BK.api + path, opt);
  const text = await r.text(); let data = null; try { data = text ? JSON.parse(text) : null; } catch (e) { data = text; }
  if (!r.ok) { const err = new Error((data && data.message) || ('HTTP ' + r.status)); err.status = r.status; throw err; }
  return data;
}
const ERRORS = {
  invalid_credentials: 'الإيميل أو الباسورد غلط.', not_admin: 'الحساب ده مالوش صلاحية على الداشبورد.',
  weak_password: 'الباسورد لازم يكون 8 حروف على الأقل.', wrong_password: 'الباسورد الحالي غلط.',
  invite_invalid: 'لينك الدعوة ده انتهى أو اتستخدم قبل كده. اطلب لينك جديد من صاحب الموقع.',
  reset_invalid: 'لينك الباسورد ده انتهى أو اتستخدم قبل كده. اطلب لينك جديد من صاحب الموقع.',
  already_member: 'الإيميل ده عضو بالفعل. عدّل صلاحياته من القايمة.', last_owner: 'لازم يفضل صاحب موقع واحد على الأقل.',
  bad_email: 'اكتب إيميل صحيح.', bad_file_type: 'نوع الملف ده مش مسموح.', not_signed_in: 'انتهى الدخول. ادخل تاني.'
};
const fail = (e, fallback) => {
  const m = (e && e.message) || '';
  if (e && e.status === 429) return 'محاولات كتير ورا بعض. استنى شوية وجرّب تاني.';
  if (e && e.status === 413) return 'الملف أكبر من المسموح على السيرفر.';
  if (/fetch|network|Load failed/i.test(m)) return 'مفيش اتصال بالسيرفر. اتأكد من النت.';
  return ERRORS[m] || permError(m) || fallback || m;
};
const link = (key, token) => location.origin + location.pathname + '?' + key + '=' + encodeURIComponent(token);

/* ---------- login screens ---------- */
function gate(html) {
  let g = document.getElementById('gate');
  if (!g) { g = document.createElement('div'); g.id = 'gate'; document.body.appendChild(g); }
  g.innerHTML = `<div class="gbox"><img src="img/logo-mark.png" alt="" height="56"><h1>لوحة تحكم Carrot</h1>${html}</div>`;
  const first = g.querySelector('input'); if (first) setTimeout(() => first.focus(), 30);
  return g;
}
function closeGate() { const g = document.getElementById('gate'); if (g) g.remove(); }

function loginForm(note) {
  const g = gate(`<form id="loginF" class="gform">
     ${note ? `<p class="gnote">${note}</p>` : ''}
     <label>الإيميل<input name="email" type="email" required autocomplete="username" dir="ltr"></label>
     <label>الباسورد<input name="password" type="password" required autocomplete="current-password" dir="ltr"></label>
     <button class="b main" type="submit">دخول</button>
     <button class="b linkish" type="button" id="forgotBtn">نسيت الباسورد</button>
     <p class="gmsg" role="status"></p></form>`);
  const f = g.querySelector('form'), msg = g.querySelector('.gmsg');
  f.onsubmit = async e => {
    e.preventDefault(); msg.textContent = 'بيدخل...';
    try { await api('POST', '/auth/login', { email: f.email.value.trim(), password: f.password.value }); afterLogin(); }
    catch (err) { msg.textContent = fail(err, 'الدخول منفعش.'); }
  };
  g.querySelector('#forgotBtn').onclick = () => {
    msg.textContent = 'اطلب من صاحب الموقع يبعتلك "لينك باسورد جديد" من صفحة الفريق. لو إنت صاحب الموقع، شوف خطوة "نسيت الباسورد" في docs/backend-setup.md.';
  };
}
/* admin.html?invite=<token>: set a password and join the team */
async function joinForm(token) {
  gate('<p class="gnote">بيحمّل...</p>');
  let info;
  try { info = await api('GET', '/auth/invite/' + encodeURIComponent(token)); }
  catch (e) { const g = gate(`<p class="gnote">${esc(fail(e, 'اللينك ده مش شغال.'))}</p><button class="b" id="toLogin">صفحة الدخول</button>`); g.querySelector('#toLogin').onclick = () => { history.replaceState(null, '', location.pathname); loginForm(); }; return; }
  const g = gate(`<form class="gform"><p class="gnote">أهلاً! اتبعتتلك دعوة ${info.role === 'owner' ? '<b>كصاحب للموقع</b>' : 'للفريق'} على <b dir="ltr">${esc(info.email)}</b>.<br>${info.exists ? 'عندك حساب بالإيميل ده، فالباسورد اللي هتكتبه هنا هيبقى الجديد.' : 'اختار باسورد عشان تدخل بيه بعد كده.'}</p>
     <input type="email" name="u" autocomplete="username" value="${esc(info.email)}" hidden>
     <label>باسورد (8 حروف على الأقل)<input name="p1" type="password" minlength="8" required autocomplete="new-password" dir="ltr"></label>
     <label>الباسورد تاني<input name="p2" type="password" minlength="8" required autocomplete="new-password" dir="ltr"></label>
     <button class="b main" type="submit">ادخل</button><p class="gmsg" role="status"></p></form>`);
  const f = g.querySelector('form'), msg = g.querySelector('.gmsg');
  f.onsubmit = async e => {
    e.preventDefault();
    if (f.p1.value !== f.p2.value) { msg.textContent = 'الباسوردين مش زي بعض.'; return; }
    msg.textContent = 'لحظة...';
    try { await api('POST', '/auth/join', { token, password: f.p1.value }); history.replaceState(null, '', location.pathname); toast('أهلاً بيك في الفريق ✓'); afterLogin(); }
    catch (err) { msg.textContent = fail(err, 'منفعش.'); }
  };
}
/* admin.html?reset=<token>: a new password */
async function resetForm(token) {
  gate('<p class="gnote">بيحمّل...</p>');
  let info;
  try { info = await api('GET', '/auth/reset/' + encodeURIComponent(token)); }
  catch (e) { const g = gate(`<p class="gnote">${esc(fail(e, 'اللينك ده مش شغال.'))}</p><button class="b" id="toLogin">صفحة الدخول</button>`); g.querySelector('#toLogin').onclick = () => { history.replaceState(null, '', location.pathname); loginForm(); }; return; }
  const g = gate(`<form class="gform"><p class="gnote">باسورد جديد لـ <b dir="ltr">${esc(info.email)}</b></p>
     <input type="email" name="u" autocomplete="username" value="${esc(info.email)}" hidden>
     <label>الباسورد الجديد (8 حروف على الأقل)<input name="p1" type="password" minlength="8" required autocomplete="new-password" dir="ltr"></label>
     <label>تاني للتأكيد<input name="p2" type="password" minlength="8" required autocomplete="new-password" dir="ltr"></label>
     <button class="b main" type="submit">احفظ الباسورد</button><p class="gmsg" role="status"></p></form>`);
  const f = g.querySelector('form'), msg = g.querySelector('.gmsg');
  f.onsubmit = async e => {
    e.preventDefault();
    if (f.p1.value !== f.p2.value) { msg.textContent = 'الباسوردين مش زي بعض.'; return; }
    try { await api('POST', '/auth/reset', { token, password: f.p1.value }); history.replaceState(null, '', location.pathname); toast('اتغيّر الباسورد ✓'); afterLogin(); }
    catch (err) { msg.textContent = fail(err, 'منفعش.'); }
  };
}
function passwordModal() {
  const m = modal('تغيير الباسورد'); const b = document.createElement('div'); b.className = 'body';
  b.innerHTML = `<form class="gform"><input type="email" name="u" autocomplete="username" value="${esc(me.email)}" hidden>
    <label>الباسورد الحالي<input name="cur" type="password" required autocomplete="current-password" dir="ltr"></label>
    <label>الباسورد الجديد (8 حروف على الأقل)<input name="p1" type="password" minlength="8" required autocomplete="new-password" dir="ltr"></label>
    <label>تاني للتأكيد<input name="p2" type="password" minlength="8" required autocomplete="new-password" dir="ltr"></label>
    <button class="b main" type="submit">احفظ</button><p class="gmsg" role="status"></p>
    <p class="hint" style="margin:0">أي جهاز تاني داخل بحسابك هيخرج.</p></form>`;
  m.box.appendChild(b);
  const f = b.querySelector('form'), msg = b.querySelector('.gmsg');
  f.onsubmit = async e => {
    e.preventDefault();
    if (f.p1.value !== f.p2.value) { msg.textContent = 'الباسوردين مش زي بعض.'; return; }
    try { await api('POST', '/auth/password', { current: f.cur.value, next: f.p1.value }); m.close(); toast('اتغيّر الباسورد ✓'); }
    catch (err) { msg.textContent = fail(err, 'منفعش.'); }
  };
}

/* ---------- start ---------- */
async function cloudStart(onReady) {
  cloudStart.ready = onReady;
  const q = new URLSearchParams(location.search);
  if (q.get('invite')) return joinForm(q.get('invite'));
  if (q.get('reset')) return resetForm(q.get('reset'));
  gate('<p class="gnote">بيحمّل...</p>');
  afterLogin(true);
}

async function afterLogin(quiet) {
  if (afterLogin.busy) return; afterLogin.busy = true;
  try {
    try { me = await api('GET', '/auth/me'); }
    catch (e) {
      if (e.status === 401) { loginForm(); return; }
      if (e.status === 403) { notAdmin(); return; }
      throw e;
    }
    me.perms = me.perms || {};
    await loadRemote();
    closeGate();
    cloudStart.ready();
    cloudChrome();
    if (can('bookings')) startBookings();
  } catch (e) { gate(`<p class="gnote">${esc(fail(e, 'حصلت مشكلة.'))}</p><button class="b" onclick="location.reload()">جرّب تاني</button>`); }
  finally { afterLogin.busy = false; }
}
function notAdmin() {
  const g = gate(`<p class="gnote">الحساب ده مالوش صلاحية على الداشبورد دلوقتي. لو محتاج تدخل، اطلب من صاحب الموقع دعوة جديدة.</p><button class="b" id="outBtn">خروج</button>`);
  g.querySelector('#outBtn').onclick = async () => { await api('POST', '/auth/logout').catch(() => {}); loginForm(); };
}

/* ---------- content ---------- */
async function loadRemote() {
  const data = await api('GET', '/content');
  if (data && data.content && data.content.site) {
    C = data.content; saved = JSON.stringify(C); remoteAt = data.updated_at;
    loadRemote.info = data;
  } else {
    /* nothing published yet: start from content.js and let the owner publish it */
    C = clone(window.CONTENT); saved = ''; remoteAt = null; loadRemote.first = true;
  }
  lastSnap = JSON.stringify(C);
}
async function cloudSave() {
  const problems = check();
  if (problems.length && !confirm('فيه حاجات ممكن تكون غلط:\n\n• ' + problems.join('\n• ') + '\n\nتحفظ برضه؟')) return;
  $('saveBtn').disabled = true; $('statusText').textContent = 'بيتحفظ...';
  try {
    const now = await api('GET', '/content');
    const has = now && now.content;
    if (!has && me.role !== 'owner') { toast('صاحب الموقع لازم ينشر المحتوى أول مرة.', true); updateStatus(); return; }
    if (has && remoteAt && now.updated_at !== remoteAt && me.role === 'owner' &&
        !confirm(`${now.updated_by_email || 'حد تاني'} حفظ تعديلات على الموقع بعد ما إنت فتحت الداشبورد (${new Date(now.updated_at).toLocaleString('ar-EG')}).\n\nلو حفظت دلوقتي، تعديلاته هتتشال (بس هتفضل في "النسخ القديمة"). تحفظ برضه؟`)) { updateStatus(); return; }
    /* members only send the parts they may change, on top of the latest version */
    const next = has ? mergeAllowed(now.content) : C;
    const data = await api('PUT', '/content', { content: next });
    if (next !== C) { C = next; lastSnap = JSON.stringify(C); drawSide(); drawEdit(); pushPreview(); }
    remoteAt = data.updated_at; saved = JSON.stringify(C); loadRemote.first = false;
    try { localStorage.removeItem(DRAFT); } catch (e) {}
    updateStatus(); toast('اتحفظ ونزل على الموقع ✓');
  } catch (e) { updateStatus(); toast(permError(e && e.message) || ('الحفظ منفعش: ' + fail(e, '')), true); }
}
function mergeAllowed(remote) {
  if (me.role === 'owner') return C;
  const out = clone(remote); out.sections = out.sections || {};
  if (can('design')) out.theme = clone(C.theme);
  if (can('site')) { out.site = clone(C.site); out.ui = clone(C.ui || {}); }
  /* the extra code fields are the owner's only */
  if (out.site && remote.site) { out.site.headCode = remote.site.headCode; out.site.bodyCode = remote.site.bodyCode; }
  if (can('structure')) {
    out.order = clone(C.order);
    Object.keys(out.sections).forEach(id => { if (!C.sections[id]) delete out.sections[id]; });
    Object.keys(C.sections).forEach(id => { if (!out.sections[id]) out.sections[id] = clone(C.sections[id]); else out.sections[id].visible = C.sections[id].visible; });
  }
  Object.keys(C.sections).forEach(id => { if (out.sections[id] && can('section', id)) out.sections[id] = Object.assign(clone(C.sections[id]), { visible: out.sections[id].visible }); });
  return out;
}

/* ---------- media ---------- */
/* uploads with a live percentage, so big files show they are moving (fetch cannot report upload progress) */
function sendWithProgress(path, form) {
  return new Promise((res, rej) => {
    const x = new XMLHttpRequest(); x.open('POST', BK.api + path); x.withCredentials = true;
    let last = -1;
    x.upload.onprogress = e => { if (!e.lengthComputable) return; const p = Math.floor(e.loaded / e.total * 100); if (p !== last) { last = p; toast('بيترفع... ' + p + '% (' + mb(e.loaded) + ' من ' + mb(e.total) + ')'); } };
    x.onload = () => { let d = null; try { d = JSON.parse(x.responseText); } catch (e) {}
      if (x.status >= 200 && x.status < 300) res(d); else { const err = new Error((d && d.message) || ('HTTP ' + x.status)); err.status = x.status; rej(err); } };
    x.onerror = () => rej(new Error('network')); x.send(form);
  });
}
const mb = n => n >= 1048576 ? (n / 1048576).toFixed(n >= 10485760 ? 0 : 1) + ' ميجا' : Math.max(1, Math.round(n / 1024)) + ' KB';
async function cloudUpload(kind, onPick) {
  if (!can('media')) { toast('مش عندك صلاحية ترفع ملفات. تقدر تختار من الموجود.', true); return; }
  const fi = $('fileIn'); fi.value = ''; fi.accept = kind === 'img' ? IMG_ACCEPT : 'video/*,.mkv,.avi,.mov,.m4v,.3gp';
  fi.onchange = async () => {
    let file = fi.files[0]; if (!file) return;
    /* any size; pictures keep their format and quality (only HEIC/TIFF are converted, see prepareImage) */
    if (kind === 'img') { try { file = await prepareImage(file); } catch (e) { toast(e.message, true); return; } }
    const form = new FormData(); form.append('file', file, file.name);
    try { const r = await sendWithProgress('/media?kind=' + kind, form); toast('اترفع ✓ ' + mb(file.size)); onPick(r.url); }
    catch (e) { toast('الرفع منفعش: ' + fail(e, ''), true); }
  };
  fi.click();
}
async function cloudFiles() {
  try { return (await api('GET', '/media')).map(f => ({ url: f.url, path: f.path })); } catch (e) { return []; }
}
async function cloudDeleteFile(path, url) {
  if (!can('media')) { toast('مش عندك صلاحية تمسح ملفات.', true); return false; }
  const used = JSON.stringify(C).includes(url);
  if (!confirm((used ? 'الملف ده مستخدم في الموقع دلوقتي، ولو مسحته هيختفي من مكانه.\n\n' : '') + 'تمسح الملف ده نهائياً من السيرفر؟ مش هينفع يرجع.')) return false;
  try { await api('DELETE', '/media?path=' + encodeURIComponent(path)); toast('اتمسح'); return true; }
  catch (e) { toast('المسح منفعش: ' + fail(e, ''), true); return false; }
}

/* ---------- versions ---------- */
async function cloudBackups() {
  if (!can('versions')) { toast('مش عندك صلاحية النسخ القديمة.', true); return; }
  const m = modal('النسخ القديمة'); const list = document.createElement('div'); list.className = 'bklist'; m.box.appendChild(list);
  list.innerHTML = '<div class="empty">بيحمّل...</div>';
  let data;
  try { data = await api('GET', '/versions'); } catch (e) { list.innerHTML = `<div class="empty">${esc(fail(e, 'منفعش'))}</div>`; return; }
  if (!data.length) { list.innerHTML = '<div class="empty">لسه مفيش نسخ قديمة. كل مرة تحفظ، النسخة اللي قبلها بتتحفظ هنا.</div>'; return; }
  list.innerHTML = '<p style="margin:0 0 6px;color:var(--muted);font-size:13.5px">آخر 100 نسخة. لما ترجّع نسخة بتظهر في المعاينة، ومبتنزلش على الموقع غير لما تدوس حفظ.</p>';
  data.forEach(v => {
    const row = document.createElement('div'); row.className = 'row';
    row.innerHTML = `<b style="font-weight:500">${esc(new Date(v.saved_at).toLocaleString('ar-EG'))}</b><span>${esc(v.saved_by_email || '')}</span>`;
    const b = document.createElement('button'); b.className = 'b sm'; b.textContent = 'رجّعها';
    b.onclick = async () => {
      try { const full = await api('GET', '/versions/' + v.id); loadContent(full.content); m.close(); toast('اترجعت النسخة. دوس حفظ لو عاجباك.'); }
      catch (x) { toast(fail(x, 'منفعش'), true); }
    };
    row.appendChild(b); list.appendChild(row);
  });
}

/* ---------- top bar in online mode ---------- */
function cloudChrome() {
  $('connectBtn').hidden = true;
  const who = document.createElement('span'); who.className = 'who';
  who.innerHTML = `<span dir="ltr">${esc(me.email)}</span><span class="role" title="${esc(permSummary(me.role, me.perms))}">${me.role === 'owner' ? 'صاحب الموقع' : 'عضو'}</span>`;
  const pw = document.createElement('button'); pw.className = 'b sm'; pw.textContent = 'الباسورد'; pw.onclick = passwordModal;
  const out = document.createElement('button'); out.className = 'b sm'; out.textContent = 'خروج';
  out.onclick = async () => { if (dirty() && !confirm('فيه تعديلات مش محفوظة. تخرج برضه؟')) return; await api('POST', '/auth/logout').catch(() => {}); location.reload(); };
  who.append(pw, out); $('status').after(who);
  if (loadRemote.first) toast('الموقع لسه مفيهوش محتوى أونلاين. دوس "حفظ ونشر" عشان ترفع المحتوى الحالي.');
  else if (loadRemote.info) $('statusText').title = 'آخر حفظ: ' + new Date(loadRemote.info.updated_at).toLocaleString('ar-EG') + (loadRemote.info.updated_by_email ? ' · ' + loadRemote.info.updated_by_email : '');
}

/* ---------- bookings ---------- */
async function startBookings() {
  try { bookings = await api('GET', '/bookings'); } catch (e) {}
  badge();
  /* live updates; the browser reconnects by itself if the connection drops */
  if (bookingStream) bookingStream.close();
  bookingStream = new EventSource(BK.api + '/bookings/stream', { withCredentials: true });
  bookingStream.onmessage = ev => {
    let p; try { p = JSON.parse(ev.data); } catch (e) { return; }
    if (p.type === 'insert') { if (!bookings.some(b => b.id === p.row.id)) { bookings.unshift(p.row); toast((isAgency(p.row) ? '🔔 طلب إيجنسي جديد من ' : '🔔 طلب حجز جديد من ') + p.row.name); ping(p.row); } }
    else if (p.type === 'update') { const i = bookings.findIndex(b => b.id === p.row.id); if (i >= 0) bookings[i] = p.row; }
    else if (p.type === 'delete') bookings = bookings.filter(b => b.id !== p.id);
    badge(); if (current === 'bookings' && !document.activeElement.closest?.('.bk')) drawBookings();
  };
}
function ping(b) {
  try { if (Notification.permission === 'granted' && document.hidden) new Notification('طلب حجز جديد', { body: b.name + ' · ' + (b.service || ''), icon: 'img/icon-192.png' }); } catch (e) {}
}
function badge() {
  const n = bookings.filter(b => b.status === 'new').length;
  document.querySelectorAll('.bk-badge').forEach(x => { x.textContent = n; x.hidden = !n; });
  document.title = (n ? `(${n}) ` : '') + 'لوحة التحكم · Carrot Production';
}
/* requests from the agencies page carry this service name (submit() in agencies.html) */
const isAgency = b => /^عضوية إيجنسي/.test(b.service || '');
/* Postgres does not keep the order of the answers: show them in the form's order */
const agOrder = () => ['الإيجنسي', ...((C.site.agencies || {}).steps || (window.AGENCIES_DEFAULT || {}).steps || []).flatMap(s => (s.fields || []).filter(f => f.key !== 'agency').map(f => (L(f.label) || '').trim().slice(0, 95))), 'قائمة الانتظار'];
const extraOf = b => { const o = isAgency(b) ? agOrder() : [], at = k => { const i = o.indexOf(k); return i < 0 ? 99 : i; }; return Object.entries(b.extra || {}).sort((x, y) => at(x[0]) - at(y[0])); };
let bookingKind = 'all';
const ofKind = b => bookingKind === 'all' || isAgency(b) === (bookingKind === 'agency');
function drawBookings() {
  const e = $('edit'); e.innerHTML = '';
  const h = document.createElement('h2'); h.textContent = 'الحجوزات'; e.appendChild(h);
  if (CLOUD && !can('bookings')) { e.insertAdjacentHTML('beforeend', '<div class="banner">مش عندك صلاحية تشوف الحجوزات.</div>'); return; }
  if (!CLOUD) { const p = document.createElement('div'); p.className = 'banner'; p.textContent = 'الحجوزات بتشتغل لما الموقع يكون على السيرفر (الباك إند). لحد كده فورم الحجز في الموقع بيبعت الطلب على واتساب.'; e.appendChild(p); return; }
  const p = document.createElement('p'); p.className = 'hint'; p.textContent = 'الطلبات اللي جاية من فورم الحجز في الموقع ومن صفحة الإيجنسيز. بتظهر هنا لحظة ما تتبعت.'; e.appendChild(p);
  const tools = document.createElement('div'); tools.className = 'bk-tools';
  const kinds = document.createElement('div'); kinds.className = 'choice';
  [['all', 'كل الطلبات'], ['booking', 'حجوزات'], ['agency', 'إيجنسيز']].forEach(([k, n]) => {
    const b = document.createElement('button'); b.type = 'button'; b.textContent = `${n} (${bookings.filter(x => k === 'all' || isAgency(x) === (k === 'agency')).length})`; b.setAttribute('aria-pressed', String(bookingKind === k));
    b.onclick = () => { bookingKind = k; drawBookings(); }; kinds.appendChild(b);
  });
  const seg = document.createElement('div'); seg.className = 'choice';
  [['all', 'الكل'], ...STATUS.map(s => [s[0], s[1]])].forEach(([k, n]) => {
    const c = bookings.filter(b => ofKind(b) && (k === 'all' || b.status === k)).length;
    const b = document.createElement('button'); b.type = 'button'; b.textContent = `${n} (${c})`; b.setAttribute('aria-pressed', String(bookingFilter === k));
    b.onclick = () => { bookingFilter = k; drawBookings(); }; seg.appendChild(b);
  });
  const q = document.createElement('input'); q.type = 'search'; q.placeholder = 'دوّر بالاسم أو الرقم'; q.value = bookingSearch;
  q.oninput = () => { bookingSearch = q.value; clearTimeout(q.t); q.t = setTimeout(() => { drawBookings(); const n = $('edit').querySelector('input[type=search]'); n.focus(); n.setSelectionRange(n.value.length, n.value.length); }, 250); };
  const csv = document.createElement('button'); csv.className = 'b sm'; csv.textContent = 'تنزيل Excel (CSV)'; csv.onclick = exportCsv;
  const nt = document.createElement('button'); nt.className = 'b sm'; nt.textContent = 'إشعارات المتصفح';
  nt.hidden = !('Notification' in window) || Notification.permission === 'granted';
  nt.onclick = async () => { const r = await Notification.requestPermission(); if (r === 'granted') { nt.hidden = true; toast('هيوصلك إشعار مع كل طلب جديد طول ما الداشبورد مفتوحة.'); } };
  tools.append(kinds, seg, q, csv, nt); e.appendChild(tools);

  const s = bookingSearch.trim().toLowerCase();
  const list = bookings.filter(b => ofKind(b) && (bookingFilter === 'all' || b.status === bookingFilter) && (!s || (b.name + ' ' + b.phone + ' ' + (b.extra?.['الإيجنسي'] || '')).toLowerCase().includes(s)));
  if (!list.length) { const em = document.createElement('div'); em.className = 'empty'; em.textContent = bookings.length ? 'مفيش طلبات هنا.' : 'لسه مفيش طلبات حجز.'; e.appendChild(em); return; }
  list.forEach(b => e.appendChild(bookingCard(b)));
}
function bookingCard(b) {
  const d = document.createElement('article'); d.className = 'bk st-' + b.status;
  const phone = String(b.phone || ''), waNum = phone.replace(/\D/g, '').replace(/^0/, '20');
  const st = STATUS.find(x => x[0] === b.status) || STATUS[0];
  d.innerHTML = `<header><b>${esc(b.name)}${isAgency(b) && b.extra?.['الإيجنسي'] ? ' · ' + esc(b.extra['الإيجنسي']) : ''}</b><span class="pill" style="--c:${st[2]}">${esc(st[1])}</span><time>${esc(new Date(b.created_at).toLocaleString('ar-EG'))}</time></header>
    <div class="bk-grid">
      <span><small>الموبايل</small><a href="tel:${esc(phone)}" dir="ltr">${esc(phone)}</a></span>
      ${b.service ? `<span><small>الخدمة</small>${esc(b.service)}</span>` : ''}
      ${b.location ? `<span><small>اللوكيشن</small>${esc(b.location)}</span>` : ''}
      ${b.preferred_date || b.preferred_time ? `<span><small>الميعاد</small>${esc([b.preferred_date, b.preferred_time].filter(Boolean).join(' · '))}</span>` : ''}
    </div>
    ${b.message ? `<p class="bk-msg">${esc(b.message)}</p>` : ''}
    ${b.extra && Object.keys(b.extra).length ? `<div class="bk-grid">${extraOf(b).map(([k, v]) => `<span><small>${esc(k)}</small>${/^https?:\/\//i.test(v) ? `<a href="${esc(v)}" target="_blank" rel="noopener noreferrer" dir="ltr">${esc(v)}</a>` : esc(v)}</span>`).join('')}</div>` : ''}
    <div class="bk-row"><a class="b sm" target="_blank" rel="noopener" href="https://wa.me/${esc(waNum)}?text=${encodeURIComponent('أهلاً ' + b.name + '، معاك Carrot Production بخصوص ' + (isAgency(b) ? 'طلب عضوية الاستوديو' : 'طلب الحجز بتاعك'))}">كلّمه على واتساب</a>
      ${can('bookings', 'manage') ? `<select aria-label="الحالة">${STATUS.map(s => `<option value="${s[0]}"${s[0] === b.status ? ' selected' : ''}>${s[1]}</option>`).join('')}</select>` : ''}
      ${can('bookings_delete') ? '<button class="b sm danger" type="button">امسح</button>' : ''}</div>
    ${can('bookings', 'manage') ? `<textarea placeholder="ملاحظات داخلية (العميل مش بيشوفها)" rows="2">${esc(b.notes || '')}</textarea>` : b.notes ? `<p class="bk-msg">📝 ${esc(b.notes)}</p>` : ''}
    ${b.handled_by_email ? `<small class="bk-by">آخر تعديل: ${esc(b.handled_by_email)}</small>` : ''}`;
  const patch = async v => {
    try { Object.assign(b, await api('PATCH', '/bookings/' + b.id, v)); badge(); toast('اتحفظ'); }
    catch (e) { toast('منفعش: ' + fail(e, ''), true); }
  };
  const sel = d.querySelector('select'); if (sel) sel.onchange = async ev => { await patch({ status: ev.target.value }); drawBookings(); };
  const ta = d.querySelector('textarea'); if (ta) ta.onchange = () => patch({ notes: ta.value.slice(0, 2000) });
  const del = d.querySelector('.danger'); if (del) del.onclick = async () => {
    if (!confirm('تمسح طلب ' + b.name + ' نهائياً؟ مش هينفع يرجع.')) return;
    try { await api('DELETE', '/bookings/' + b.id); bookings = bookings.filter(x => x.id !== b.id); badge(); drawBookings(); }
    catch (e) { toast('منفعش: ' + fail(e, ''), true); }
  };
  return d;
}
function exportCsv() {
  const cols = [['created_at', 'التاريخ'], ['name', 'الاسم'], ['phone', 'الموبايل'], ['service', 'الخدمة'], ['location', 'اللوكيشن'], ['preferred_date', 'اليوم'], ['preferred_time', 'الوقت'], ['message', 'الرسالة'], ['extra', 'أسئلة زيادة'], ['status', 'الحالة'], ['notes', 'ملاحظات']];
  const q = v => '"' + String(v == null ? '' : v).replace(/"/g, '""') + '"';
  const rows = [cols.map(c => q(c[1])).join(',')].concat(bookings.map(b => cols.map(([k]) => q(k === 'extra' ? extraOf(b).map(([a, v]) => a + ': ' + v).join(' | ') : k === 'status' ? statusName(b[k]) : k === 'created_at' ? new Date(b[k]).toLocaleString('ar-EG') : b[k])).join(',')));
  const a = document.createElement('a'); a.href = URL.createObjectURL(new Blob(['﻿' + rows.join('\n')], { type: 'text/csv;charset=utf-8' }));
  a.download = 'carrot-bookings-' + new Date().toISOString().slice(0, 10) + '.csv'; a.click(); setTimeout(() => URL.revokeObjectURL(a.href), 2000);
}

/* ---------- permissions ---------- */
/* mirrors the server rules in server/src/auth/perms.ts; the server is what actually enforces them */
function can(p, arg) {
  if (!CLOUD) return p !== 'team';
  if (!me) return false;
  if (me.role === 'owner') return true;
  const P = me.perms || {};
  if (p === 'section') { const s = P.sections || []; return s.includes('*') || s.includes(arg); }
  if (p === 'anySection') return (P.sections || []).length > 0;
  if (p === 'bookings') return arg === 'manage' ? P.bookings === 'manage' : (P.bookings === 'view' || P.bookings === 'manage');
  if (p === 'team') return false;
  return P[p] === true;
}
const PERM_DEFS = [
  ['design', 'التصميم والألوان', 'الألوان والخطوط وشكل الموقع'],
  ['site', 'بيانات عامة', 'رقم الواتساب والعنوان واللينكات وجوجل والتتبع'],
  ['structure', 'ترتيب الأقسام', 'يضيف ويمسح ويرتّب ويخفي أقسام'],
  ['media', 'الصور والفيديوهات', 'يرفع ويمسح ملفات'],
  ['versions', 'النسخ القديمة', 'يشوف النسخ القديمة ويرجّعها']
];
const ROLE_PRESETS = {
  manager: { n: 'مدير', d: 'كل حاجة ماعدا الفريق', perms: { design: true, site: true, structure: true, media: true, versions: true, sections: ['*'], bookings: 'manage', bookings_delete: true } },
  content: { n: 'محرر محتوى', d: 'كلام وصور كل الأقسام', perms: { sections: ['*'], media: true, versions: true, bookings: 'none' } },
  designer: { n: 'مصمم', d: 'التصميم والصور', perms: { design: true, media: true, sections: [], bookings: 'none' } },
  desk: { n: 'مسؤول حجوزات', d: 'يدير طلبات الحجز', perms: { sections: [], bookings: 'manage' } },
  viewer: { n: 'متابع حجوزات', d: 'يشوف الطلبات بس', perms: { sections: [], bookings: 'view' } }
};
const NO_PERM = { design: 'التصميم', site: 'البيانات العامة', structure: 'ترتيب الأقسام وإضافتها وإخفاؤها', media: 'الصور والفيديوهات', versions: 'النسخ القديمة', owner: 'الفريق', bookings_view: 'الحجوزات', bookings_manage: 'تغيير حالة الحجوزات', bookings_delete: 'مسح الحجوزات', first_publish: 'النشر أول مرة (صاحب الموقع بس)', owner_code: 'الأكواد الإضافية (صاحب الموقع بس)' };
function permError(msg) {
  const m = /no_perm:(\w+)(?::(.+))?/.exec(msg || ''); if (!m) return null;
  if (m[1] === 'section') return 'مش عندك صلاحية تعدّل قسم "' + (C.sections[m[2]] ? nameOf(m[2]) : m[2]) + '".';
  return 'مش عندك صلاحية تعدّل ' + (NO_PERM[m[1]] || m[1]) + '.';
}
function permSummary(role, P) {
  if (role === 'owner') return 'صاحب الموقع: كل الصلاحيات';
  P = P || {}; const out = [];
  const sec = P.sections || [];
  if (sec.includes('*')) out.push('كل الأقسام'); else if (sec.length) out.push(sec.length + (sec.length === 1 ? ' قسم' : ' أقسام'));
  PERM_DEFS.forEach(([k, n]) => { if (P[k]) out.push(n); });
  if (P.bookings === 'manage') out.push('يدير الحجوزات' + (P.bookings_delete ? ' ويمسحها' : '')); else if (P.bookings === 'view') out.push('يشوف الحجوزات');
  return out.length ? out.join(' · ') : 'مالوش صلاحيات لسه';
}
/* the form that picks permissions; edits `state` in place */
function permEditor(state) {
  state.perms = state.perms || {}; const P = state.perms; if (!Array.isArray(P.sections)) P.sections = [];
  const w = document.createElement('div'); w.className = 'perm-ed';
  const draw = () => {
    w.innerHTML = '';
    const roleRow = document.createElement('div'); roleRow.className = 'choice';
    [['member', 'عضو بصلاحيات محددة'], ['owner', 'صاحب الموقع (كل حاجة + الفريق)']].forEach(([v, t]) => {
      const b = document.createElement('button'); b.type = 'button'; b.textContent = t; b.setAttribute('aria-pressed', String(state.role === v));
      b.onclick = () => { state.role = v; draw(); }; roleRow.appendChild(b);
    });
    w.append(lab('النوع'), roleRow);
    if (state.role === 'owner') { w.insertAdjacentHTML('beforeend', '<p class="hint" style="margin-top:8px">صاحب الموقع بيقدر يعمل كل حاجة، ومنها إضافة وشيل ناس. اديها لحد واثق فيه بس.</p>'); return; }
    const pr = document.createElement('div'); pr.className = 'presets'; pr.style.marginTop = '12px';
    Object.values(ROLE_PRESETS).forEach(x => { const b = document.createElement('button'); b.type = 'button'; b.innerHTML = `<b style="display:block">${esc(x.n)}</b><small style="color:var(--muted)">${esc(x.d)}</small>`;
      b.onclick = () => { Object.keys(P).forEach(k => delete P[k]); Object.assign(P, JSON.parse(JSON.stringify(x.perms))); draw(); }; pr.appendChild(b); });
    w.append(lab('شكل جاهز', 'وبعدها عدّل اللي تحبه'), pr);
    const box = document.createElement('div'); box.className = 'group';
    box.innerHTML = '<div class="gh">الأقسام اللي يعدّل كلامها وصورها</div>';
    const mode = P.sections.includes('*') ? 'all' : P.sections.length ? 'some' : 'none';
    const mr = document.createElement('div'); mr.className = 'choice';
    [['all', 'كل الأقسام'], ['some', 'أقسام معينة'], ['none', 'ولا قسم']].forEach(([v, t]) => {
      const b = document.createElement('button'); b.type = 'button'; b.textContent = t; b.setAttribute('aria-pressed', String(mode === v));
      b.onclick = () => { P.sections = v === 'all' ? ['*'] : v === 'some' ? (C.order.slice(0, 1)) : []; draw(); }; mr.appendChild(b);
    });
    box.appendChild(mr);
    if (mode === 'some') {
      const g = document.createElement('div'); g.className = 'checks';
      C.order.filter(id => C.sections[id]).forEach(id => {
        const l = document.createElement('label'); l.className = 'chk'; const i = document.createElement('input'); i.type = 'checkbox'; i.checked = P.sections.includes(id);
        i.onchange = () => { P.sections = i.checked ? [...new Set([...P.sections, id])] : P.sections.filter(x => x !== id); };
        l.append(i, document.createTextNode(nameOf(id))); g.appendChild(l);
      });
      box.appendChild(g);
    }
    w.appendChild(box);
    const box2 = document.createElement('div'); box2.className = 'group'; box2.innerHTML = '<div class="gh">صلاحيات تانية</div>';
    PERM_DEFS.forEach(([k, n, d]) => {
      const l = document.createElement('label'); l.className = 'chk'; l.style.marginBottom = '8px'; const i = document.createElement('input'); i.type = 'checkbox'; i.checked = P[k] === true;
      i.onchange = () => { if (i.checked) P[k] = true; else delete P[k]; };
      l.append(i, document.createTextNode(n)); l.insertAdjacentHTML('beforeend', `<span class="sub">${esc(d)}</span>`); box2.appendChild(l);
    });
    w.appendChild(box2);
    const box3 = document.createElement('div'); box3.className = 'group'; box3.innerHTML = '<div class="gh">الحجوزات</div>';
    const br = document.createElement('div'); br.className = 'choice';
    [['none', 'مايشوفهاش'], ['view', 'يشوفها بس'], ['manage', 'يشوفها ويغيّر حالتها']].forEach(([v, t]) => {
      const b = document.createElement('button'); b.type = 'button'; b.textContent = t; b.setAttribute('aria-pressed', String((P.bookings || 'none') === v));
      b.onclick = () => { P.bookings = v; if (v !== 'manage') delete P.bookings_delete; draw(); }; br.appendChild(b);
    });
    box3.appendChild(br);
    if (P.bookings === 'manage') { const l = document.createElement('label'); l.className = 'chk'; l.style.marginTop = '10px'; const i = document.createElement('input'); i.type = 'checkbox'; i.checked = P.bookings_delete === true;
      i.onchange = () => { if (i.checked) P.bookings_delete = true; else delete P.bookings_delete; }; l.append(i, document.createTextNode('يقدر يمسح طلبات')); box3.appendChild(l); }
    w.appendChild(box3);
  };
  const lab = (t, s) => { const d = document.createElement('div'); d.className = 'lab'; d.style.cssText = 'font-weight:500;font-size:13.5px;margin:4px 0 6px'; d.innerHTML = esc(t) + (s ? `<span class="sub">${esc(s)}</span>` : ''); return d; };
  draw(); return w;
}
/* a one-time link to send by WhatsApp (invites and password links) */
function shareLink(title, text, url, waText) {
  const m = modal(title); const b = document.createElement('div'); b.className = 'body';
  b.innerHTML = `<p>${text}</p>
    <input type="text" readonly dir="ltr" value="${esc(url)}" style="margin:6px 0 12px">
    <div style="display:flex;gap:8px;flex-wrap:wrap"><button class="b main" type="button" id="cpInv">انسخ اللينك</button>
    <a class="b" target="_blank" rel="noopener" style="text-decoration:none" href="https://wa.me/?text=${encodeURIComponent(waText + '\n' + url)}">ابعته على واتساب</a></div>
    <p class="hint" style="margin:12px 0 0">اللينك ده بيشتغل مرة واحدة بس، فابعته للشخص نفسه ومتنشروش.</p>`;
  m.box.appendChild(b);
  b.querySelector('#cpInv').onclick = async () => { try { await navigator.clipboard.writeText(url); toast('اتنسخ'); } catch (e) { b.querySelector('input').select(); } };
}
const shareInvite = (email, token) => shareLink('ابعت الدعوة',
  `الدعوة اتعملت لـ <b dir="ltr">${esc(email)}</b>. ابعتله اللينك ده (شغال 7 أيام)، وهو يفتحه ويختار باسورد، ويدخل على طول بالصلاحيات اللي اخترتها.`,
  link('invite', token), 'دعوة للوحة تحكم Carrot Production (' + email + '): افتح اللينك واختار باسورد:');

/* ---------- team ---------- */
async function drawTeam() {
  const e = $('edit'); e.innerHTML = '<h2>الفريق</h2>';
  if (!CLOUD) { e.insertAdjacentHTML('beforeend', '<div class="banner">الفريق بيشتغل لما الموقع يكون على السيرفر (الباك إند).</div>'); return; }
  if (me.role !== 'owner') { e.insertAdjacentHTML('beforeend', '<div class="banner">صاحب الموقع بس اللي يقدر يدير الفريق.</div>'); return; }
  e.insertAdjacentHTML('beforeend', '<p class="hint">ضيف أي حد بإيميله، واختار بالظبط هو يقدر يعمل إيه. الصلاحيات بيطبقها السيرفر نفسه، فمحدش يقدر يتخطاها.</p>');
  let admins, invites;
  try { ({ admins, invites } = await api('GET', '/team')); } catch (err) { e.insertAdjacentHTML('beforeend', `<div class="empty">${esc(fail(err, 'منفعش'))}</div>`); return; }

  const add = document.createElement('button'); add.className = 'b main'; add.textContent = '+ دعوة شخص جديد'; add.onclick = () => inviteModal(); e.appendChild(add);

  const h1 = document.createElement('h3'); h1.className = 'team-h'; h1.textContent = 'الأعضاء (' + admins.length + ')'; e.appendChild(h1);
  admins.forEach(a => {
    const r = document.createElement('div'); r.className = 'member';
    r.innerHTML = `<span class="av">${esc((a.email[0] || '?').toUpperCase())}</span><div class="mi"><b dir="ltr">${esc(a.email)}${a.user_id === me.id ? ' <small>(إنت)</small>' : ''}</b><span>${esc(permSummary(a.role, a.perms))}</span></div>`;
    if (a.user_id !== me.id) {
      const ed = document.createElement('button'); ed.className = 'b sm'; ed.textContent = 'الصلاحيات'; ed.onclick = () => editMember(a);
      const pw = document.createElement('button'); pw.className = 'b sm'; pw.textContent = 'لينك باسورد جديد';
      pw.onclick = async () => {
        try { const r2 = await api('POST', '/team/admins/' + a.user_id + '/reset');
          shareLink('لينك باسورد جديد', `ابعت اللينك ده لـ <b dir="ltr">${esc(a.email)}</b> (شغال 24 ساعة). يفتحه ويختار باسورد جديد.`, link('reset', r2.token), 'لينك تغيير باسورد لوحة تحكم Carrot Production:'); }
        catch (err) { toast(fail(err, 'منفعش'), true); }
      };
      const del = document.createElement('button'); del.className = 'b sm danger'; del.textContent = 'شيله';
      del.onclick = async () => { if (!confirm('تشيل ' + a.email + ' من الداشبورد؟ هيخرج فوراً، ومش هيقدر يدخل تاني غير لو دعيته من جديد.')) return;
        try { await api('DELETE', '/team/admins/' + a.user_id); toast('اتشال'); drawTeam(); } catch (err) { toast(fail(err, 'منفعش'), true); } };
      r.append(ed, pw, del);
    }
    e.appendChild(r);
  });

  const h2 = document.createElement('h3'); h2.className = 'team-h'; h2.textContent = 'دعوات مستنية (' + invites.length + ')'; e.appendChild(h2);
  if (!invites.length) e.insertAdjacentHTML('beforeend', '<p class="hint">مفيش دعوات مستنية.</p>');
  invites.forEach(v => {
    const old = new Date(v.expires_at) < new Date();
    const r = document.createElement('div'); r.className = 'member pending';
    r.innerHTML = `<span class="av">✉</span><div class="mi"><b dir="ltr">${esc(v.email)}</b><span>${esc(permSummary(v.role, v.perms))} · ${old ? 'اللينك انتهى، اعمل لينك جديد' : 'لسه مدخلش'}</span></div>`;
    const sh = document.createElement('button'); sh.className = 'b sm'; sh.textContent = 'لينك جديد';
    sh.onclick = async () => { try { const x = await api('POST', '/team/invites/' + encodeURIComponent(v.email) + '/link'); shareInvite(v.email, x.token); } catch (err) { toast(fail(err, 'منفعش'), true); } };
    const ed = document.createElement('button'); ed.className = 'b sm'; ed.textContent = 'الصلاحيات'; ed.onclick = () => inviteModal(v);
    const del = document.createElement('button'); del.className = 'b sm danger'; del.textContent = 'إلغاء';
    del.onclick = async () => { try { await api('DELETE', '/team/invites/' + encodeURIComponent(v.email)); drawTeam(); } catch (err) { toast(fail(err, 'منفعش'), true); } };
    r.append(sh, ed, del); e.appendChild(r);
  });
}
function inviteModal(existing) {
  const state = existing ? { email: existing.email, role: existing.role, perms: JSON.parse(JSON.stringify(existing.perms || {})) } : { email: '', role: 'member', perms: JSON.parse(JSON.stringify(ROLE_PRESETS.content.perms)) };
  const m = modal(existing ? 'صلاحيات الدعوة' : 'دعوة شخص جديد'); const b = document.createElement('div'); b.className = 'body';
  const f = document.createElement('div'); f.className = 'f';
  f.innerHTML = '<label>الإيميل</label>'; const inp = document.createElement('input'); inp.type = 'email'; inp.dir = 'ltr'; inp.placeholder = 'name@example.com'; inp.value = state.email; inp.disabled = !!existing; f.appendChild(inp);
  b.append(f, permEditor(state)); m.box.appendChild(b);
  const ft = document.createElement('footer'); const go = document.createElement('button'); go.className = 'b main'; go.textContent = existing ? 'احفظ' : 'اعمل الدعوة';
  go.onclick = async () => {
    const email = inp.value.trim().toLowerCase();
    if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) { toast('اكتب إيميل صحيح.', true); return; }
    if (state.role === 'owner' && !confirm('صاحب الموقع بيقدر يعمل كل حاجة، ومنها شيلك إنت كمان. متأكد؟')) return;
    const body = { email, role: state.role, perms: state.role === 'owner' ? {} : state.perms };
    try {
      if (existing) { await api('PATCH', '/team/invites/' + encodeURIComponent(email), body); m.close(); drawTeam(); toast('اتحفظ'); }
      else { const r = await api('POST', '/team/invites', body); m.close(); drawTeam(); shareInvite(email, r.token); }
    } catch (err) { toast(fail(err, 'منفعش'), true); }
  };
  ft.appendChild(go); m.box.appendChild(ft);
}
function editMember(a) {
  const state = { role: a.role, perms: JSON.parse(JSON.stringify(a.perms || {})) };
  const m = modal('صلاحيات ' + a.email); const b = document.createElement('div'); b.className = 'body'; b.appendChild(permEditor(state)); m.box.appendChild(b);
  const ft = document.createElement('footer'); const go = document.createElement('button'); go.className = 'b main'; go.textContent = 'احفظ';
  go.onclick = async () => {
    if (state.role === 'owner' && a.role !== 'owner' && !confirm('هتخليه صاحب موقع، يعني يقدر يعمل كل حاجة. متأكد؟')) return;
    try { await api('PATCH', '/team/admins/' + a.user_id, { role: state.role, perms: state.role === 'owner' ? {} : state.perms }); m.close(); toast('اتحفظ، وبيتطبق عليه من أول طلب جاي.'); drawTeam(); }
    catch (err) { toast(fail(err, 'منفعش'), true); }
  };
  ft.appendChild(go); m.box.appendChild(ft);
}
