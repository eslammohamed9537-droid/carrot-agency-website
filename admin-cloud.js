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
  ['new', 'جديد', '#fc7d01'], ['contacted', 'اتكلمنا معاه', '#3fa9f5'], ['no_answer', 'مردّش', '#e0b040'], ['waiting', 'مستنيين رده', '#b58cf0'],
  ['confirmed', 'مؤكد', '#6fd08f'],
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
  bad_code: 'الكود غلط أو اتستخدم قبل كده. استنى الكود اللي بعده واكتبه.', account_locked: 'محاولات غلط كتير على الحساب ده. استنى 15 دقيقة وجرّب تاني.',
  cross_site: 'الطلب ده مش جاي من الداشبورد نفسها. افتحها من عنوان الموقع.', '2fa_on': 'التحقق بخطوتين شغال بالفعل.',
  invalid_credentials: 'الإيميل أو الباسورد غلط.', not_admin: 'الحساب ده مالوش صلاحية على الداشبورد.',
  weak_password: 'الباسورد لازم يكون 10 حروف على الأقل.', wrong_password: 'الباسورد الحالي غلط.',
  invite_invalid: 'لينك الدعوة ده انتهى أو اتستخدم قبل كده. اطلب لينك جديد من صاحب الموقع.',
  reset_invalid: 'لينك الباسورد ده انتهى أو اتستخدم قبل كده. اطلب لينك جديد من صاحب الموقع.',
  already_member: 'الإيميل ده عضو بالفعل. عدّل صلاحياته من القايمة.', last_owner: 'لازم يفضل صاحب موقع واحد على الأقل.',
  name_or_phone: 'اكتب الاسم ورقم موبايل صحيح.', not_your_note: 'الملحوظة دي كتبها حد تاني.', bad_assignee: 'الشخص ده مش بيدير الحجوزات.', bad_follow_up: 'الميعاد ده مش مظبوط.',
  bad_crm_url: 'اكتب لينك الـ CRM كامل (بيبدأ بـ https://).', bad_email: 'اكتب إيميل صحيح.', bad_file_type: 'نوع الملف ده مش مسموح.', not_signed_in: 'انتهى الدخول. ادخل تاني.'
};
const fail = (e, fallback) => {
  const m = (e && e.message) || '';
  if (ERRORS[m]) return ERRORS[m];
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
     <label id="codeL" hidden>الكود من تطبيق التحقق<input name="code" inputmode="numeric" autocomplete="one-time-code" maxlength="20" dir="ltr" placeholder="123456"><span class="hint">مش معاك الموبايل؟ اكتب كود من الأكواد الاحتياطية.</span></label>
     <button class="b main" type="submit">دخول</button>
     <button class="b linkish" type="button" id="forgotBtn">نسيت الباسورد</button>
     <p class="gmsg" role="status"></p></form>`);
  const f = g.querySelector('form'), msg = g.querySelector('.gmsg');
  f.onsubmit = async e => {
    e.preventDefault(); msg.textContent = 'بيدخل...';
    try { await api('POST', '/auth/login', { email: f.email.value.trim(), password: f.password.value, code: f.code.value.trim() || undefined }); afterLogin(); }
    catch (err) {
      if (err.message === 'need_code') { g.querySelector('#codeL').hidden = false; f.code.required = true; msg.textContent = ''; f.code.focus(); return; }
      if (err.message === 'bad_code') f.code.select();
      msg.textContent = fail(err, 'الدخول منفعش.'); }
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
     <label>باسورد (10 حروف على الأقل)<input name="p1" type="password" minlength="10" required autocomplete="new-password" dir="ltr"></label>
     <label>الباسورد تاني<input name="p2" type="password" minlength="10" required autocomplete="new-password" dir="ltr"></label>
     <button class="b main" type="submit">ادخل</button><p class="gmsg" role="status"></p></form>`);
  const f = g.querySelector('form'), msg = g.querySelector('.gmsg');
  f.onsubmit = async e => {
    e.preventDefault();
    if (f.p1.value !== f.p2.value) { msg.textContent = 'الباسوردين مش زي بعض.'; return; }
    msg.textContent = 'لحظة...';
    try { const r = await api('POST', '/auth/join', { token, password: f.p1.value }); history.replaceState(null, '', location.pathname); if (r.login) { loginForm('الباسورد اتحفظ. ادخل بيه وبالكود من التطبيق.'); return; } toast('أهلاً بيك في الفريق ✓'); afterLogin(); }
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
     <label>الباسورد الجديد (10 حروف على الأقل)<input name="p1" type="password" minlength="10" required autocomplete="new-password" dir="ltr"></label>
     <label>تاني للتأكيد<input name="p2" type="password" minlength="10" required autocomplete="new-password" dir="ltr"></label>
     <button class="b main" type="submit">احفظ الباسورد</button><p class="gmsg" role="status"></p></form>`);
  const f = g.querySelector('form'), msg = g.querySelector('.gmsg');
  f.onsubmit = async e => {
    e.preventDefault();
    if (f.p1.value !== f.p2.value) { msg.textContent = 'الباسوردين مش زي بعض.'; return; }
    try { const r = await api('POST', '/auth/reset', { token, password: f.p1.value }); history.replaceState(null, '', location.pathname); if (r.login) { loginForm('الباسورد اتغيّر. ادخل بيه وبالكود من التطبيق.'); return; } toast('اتغيّر الباسورد ✓'); afterLogin(); }
    catch (err) { msg.textContent = fail(err, 'منفعش.'); }
  };
}
/* two-step login: on with an authenticator app (the first code proves it works), spare codes shown once, off with password + code */
function twoStepModal() {
  const m = modal('🔐 التحقق بخطوتين'), b = document.createElement('div'); b.className = 'body'; m.box.appendChild(b);
  const form = (html, send) => {
    b.innerHTML = `<form class="gform"><input type="email" name="u" autocomplete="username" value="${esc(me.email)}" hidden>${html}<p class="gmsg" role="status"></p></form>`;
    const f = b.querySelector('form'), msg = b.querySelector('.gmsg'); f.querySelector('input:not([hidden])').focus();
    f.onsubmit = async e => { e.preventDefault(); const go = f.querySelector('[type=submit]'); go.disabled = true; msg.textContent = 'لحظة...'; try { await send(f); } catch (err) { go.disabled = false; msg.textContent = fail(err, 'منفعش.'); } };
  };
  const PW = '<label>الباسورد بتاعك<input name="pw" type="password" required autocomplete="current-password" dir="ltr"></label>';
  const CODE = '<input name="code" required inputmode="numeric" autocomplete="one-time-code" maxlength="20" dir="ltr" placeholder="123456">';
  if (me.totp) return form(`<p class="gnote">✅ شغال على حسابك. عشان تقفله اكتب الباسورد وكود من التطبيق.</p>${PW}<label>الكود${CODE}</label><button class="b danger" type="submit">اقفل التحقق بخطوتين</button>`,
    async f => { await api('POST', '/auth/2fa/off', { password: f.pw.value, code: f.code.value }); me.totp = false; twoStepMark(); m.close(); toast('التحقق بخطوتين اتقفل'); });
  form(`<p class="gnote">بعد الباسورد هيتطلب منك كود من موبايلك. يعني لو حد عرف الباسورد برضه مش هيعرف يدخل.<br>نزّل على الموبايل تطبيق <b dir="ltr">Google Authenticator</b> الأول.</p>${PW}<button class="b main" type="submit">ابدأ</button>`, async f => {
    const s = await api('POST', '/auth/2fa/setup', { password: f.pw.value });
    form(`<p class="gnote">1. افتح التطبيق ودوس + وصوّر المربع ده.<br>لو إنت على نفس الموبايل: <a href="${esc(s.uri)}">افتحه في التطبيق</a>، أو اكتب المفتاح بإيدك.</p>
      <img src="${esc(s.qr)}" alt="كود QR للتطبيق" width="240" height="240" style="display:block;margin:0 auto;border-radius:12px"><code dir="ltr" style="display:block;text-align:center;word-break:break-all;user-select:all">${esc(s.secret)}</code>
      <label>2. اكتب الكود اللي ظهر في التطبيق${CODE}</label><button class="b main" type="submit">فعّل</button>`, async f2 => {
      const r = await api('POST', '/auth/2fa/on', { code: f2.code.value }); me.totp = true; twoStepMark();
      b.innerHTML = `<div class="gform"><p class="gnote">✅ اتفعّل. دي <b>أكواد احتياطية</b> لو الموبايل ضاع، كل كود بيشتغل مرة واحدة. احفظها في مكان أمان، مش هتظهر تاني.</p><pre dir="ltr" style="text-align:center;font-size:16px;line-height:1.9;margin:0;user-select:all">${r.codes.map(esc).join('\n')}</pre><button class="b" type="button" data-copy>انسخ الأكواد</button><button class="b main" type="button" data-ok>حفظتها</button></div>`;
      b.querySelector('[data-copy]').onclick = () => navigator.clipboard.writeText(r.codes.join('\n')).then(() => toast('اتنسخت ✓'), () => toast('انسخها بإيدك', true));
      b.querySelector('[data-ok]').onclick = () => m.close();
    });
  });
}
function twoStepMark() { const x = $('twoStep'); if (!x) return; x.textContent = me.totp ? '🔐 محمي' : '🔓 فعّل الحماية'; x.title = me.totp ? 'التحقق بخطوتين شغال' : 'التحقق بخطوتين مقفول: دوس عشان تفعّله'; }

function passwordModal() {
  const m = modal('تغيير الباسورد'); const b = document.createElement('div'); b.className = 'body';
  b.innerHTML = `<form class="gform"><input type="email" name="u" autocomplete="username" value="${esc(me.email)}" hidden>
    <label>الباسورد الحالي<input name="cur" type="password" required autocomplete="current-password" dir="ltr"></label>
    <label>الباسورد الجديد (10 حروف على الأقل)<input name="p1" type="password" minlength="10" required autocomplete="new-password" dir="ltr"></label>
    <label>تاني للتأكيد<input name="p2" type="password" minlength="10" required autocomplete="new-password" dir="ltr"></label>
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
  /* the agencies page has its own permission */
  out.site = out.site || {};
  if (can('agencies')) { if (C.site.agencies) out.site.agencies = clone(C.site.agencies); else delete out.site.agencies; }
  else { if (remote.site && remote.site.agencies) out.site.agencies = clone(remote.site.agencies); else delete out.site.agencies; }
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
/* files over 90 MB go up in 50 MB pieces: Cloudflare (free) refuses any single request over 100 MB.
   A failed piece is tried again (the server says how much it already has), up to 5 times. */
const BIG = 90 * 1048576, PIECE = 50 * 1048576;
async function sendInParts(kind, file) {
  const id = [...crypto.getRandomValues(new Uint8Array(16))].map(b => b.toString(16).padStart(2, '0')).join('');
  let at = 0, tries = 0;
  while (at < file.size) {
    const piece = file.slice(at, at + PIECE);
    try {
      const d = await new Promise((res, rej) => {
        const x = new XMLHttpRequest(); x.open('POST', BK.api + '/media/part?id=' + id + '&at=' + at); x.withCredentials = true;
        x.setRequestHeader('Content-Type', 'application/octet-stream');
        x.upload.onprogress = e => { const p = Math.floor((at + e.loaded) / file.size * 100); toast('بيترفع... ' + p + '% (' + mb(at + e.loaded) + ' من ' + mb(file.size) + ')'); };
        x.onload = () => { let d = null; try { d = JSON.parse(x.responseText); } catch (e) {}
          if (x.status >= 200 && x.status < 300) res(d); else { const err = new Error((d && d.message) || ('HTTP ' + x.status)); err.status = x.status; err.have = d && d.have; rej(err); } };
        x.onerror = () => rej(new Error('network')); x.send(piece);
      });
      at = d.have; tries = 0;
    } catch (e) {
      if (e.status === 409 && typeof e.have === 'number') { at = e.have; continue; }
      if (e.status && e.status < 500 && e.status !== 429 || ++tries > 5) throw e;
      await new Promise(r => setTimeout(r, 2000 * tries)); /* the retry is answered with 409 + how much arrived if the piece did get through */
    }
  }
  return api('POST', '/media/part/done', { id, kind, name: file.name, type: file.type, size: file.size });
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
    try { const r = file.size > BIG ? await sendInParts(kind, file) : await sendWithProgress('/media?kind=' + kind, form); toast('اترفع ✓ ' + mb(file.size)); onPick(r.url); }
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
  const ts = document.createElement('button'); ts.className = 'b sm'; ts.id = 'twoStep'; ts.onclick = twoStepModal;
  who.append(ts, pw, out); $('status').after(who); twoStepMark();
  if (loadRemote.first) toast('الموقع لسه مفيهوش محتوى أونلاين. دوس "حفظ ونشر" عشان ترفع المحتوى الحالي.');
  else if (loadRemote.info) $('statusText').title = 'آخر حفظ: ' + new Date(loadRemote.info.updated_at).toLocaleString('ar-EG') + (loadRemote.info.updated_by_email ? ' · ' + loadRemote.info.updated_by_email : '');
}

/* ---------- bookings ----------
   A list on one side, the open request on the other: status, next follow-up, responsible person,
   notes and the full history. Every change is one PATCH; the server writes the history. */
let bookingOpen = null, bookingWho = '', people = [];
const noteDraft = {}, reminded = new Set();
/* ---------- notifications on this phone or computer, even with the dashboard closed ----------
   Web Push: sw.js shows what the server sends (new requests, due follow-ups). iPhone needs the
   dashboard added to the home screen first (iOS 16.4+). */
let pushState = 'off'; /* on, off, blocked, unsupported, ios-install */
const isIOS = /iP(hone|ad|od)/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
const standalone = () => matchMedia('(display-mode: standalone)').matches || navigator.standalone === true;
const pushOk = () => 'serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window && isSecureContext;
const b64key = k => { const r = atob((k + '='.repeat((4 - k.length % 4) % 4)).replace(/-/g, '+').replace(/_/g, '/')); return Uint8Array.from(r, c => c.charCodeAt(0)); };
async function pushCheck() {
  if (!pushOk()) return pushState = isIOS && !standalone() ? 'ios-install' : 'unsupported';
  if (Notification.permission === 'denied') return pushState = 'blocked';
  try {
    const reg = await navigator.serviceWorker.getRegistration('/'), sub = reg && await reg.pushManager.getSubscription();
    /* sent again so the device follows whoever is signed in on it */
    if (sub && Notification.permission === 'granted') { api('POST', '/push/subscribe', sub.toJSON()).catch(() => {}); return pushState = 'on'; }
  } catch (e) {}
  return pushState = 'off';
}
async function pushOn() {
  if (isIOS && !standalone()) return pushHelp('ios');
  if (!pushOk()) { toast('المتصفح ده مش بيدعم الإشعارات. جرّب Chrome.', true); return; }
  const perm = await Notification.requestPermission();
  if (perm !== 'granted') { if (perm === 'denied') { pushState = 'blocked'; drawBookings(); pushHelp('blocked'); } else toast('لازم توافق على الإشعارات عشان تشتغل.', true); return; }
  try {
    const reg = await navigator.serviceWorker.register('/sw.js', { scope: '/' }); await navigator.serviceWorker.ready;
    const { key } = await api('GET', '/push/key');
    const sub = (await reg.pushManager.getSubscription()) || await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: b64key(key) });
    await api('POST', '/push/subscribe', sub.toJSON());
    pushState = 'on'; drawBookings();
    const r = await api('POST', '/push/test'); toast(r.sent ? 'تمام! بعتنالك إشعار تجربة.' : 'الإشعارات اتفعلت.');
  } catch (e) { toast('منفعش: ' + fail(e, e.message || ''), true); }
}
async function pushOff() {
  try { const reg = await navigator.serviceWorker.getRegistration('/'), sub = reg && await reg.pushManager.getSubscription(); if (sub) { await api('POST', '/push/unsubscribe', { endpoint: sub.endpoint }).catch(() => {}); await sub.unsubscribe(); } } catch (e) {}
  pushState = 'off'; drawBookings(); toast('الإشعارات اتقفلت على الجهاز ده');
}
function pushHelp(kind) {
  const m = modal(kind === 'ios' ? 'الإشعارات على الآيفون' : kind === 'on' ? 'الإشعارات على الجهاز ده' : 'الإشعارات مقفولة'), d = h('div', 'push-help');
  if (kind === 'ios') d.innerHTML = `<p>الآيفون بيبعت إشعارات للداشبورد بس لما تكون متثبتة على الشاشة الرئيسية زي التطبيق:</p><ol><li>افتح <b dir="ltr">carrot-production.com/admin.html</b> من <b>Safari</b>.</li><li>دوس زرار المشاركة (المربع اللي طالع منه سهم لفوق).</li><li>اختار <b>Add to Home Screen</b> (إضافة إلى الشاشة الرئيسية)، وبعدين <b>Add</b>.</li><li>افتح الداشبورد من الأيقونة الجديدة، وادخل بحسابك، وادخل على الحجوزات ودوس <b>🔔 فعّل الإشعارات</b>.</li></ol><small>محتاج iOS 16.4 أو أحدث.</small>`;
  else if (kind === 'blocked') d.innerHTML = `<p>المتصفح ده قافل الإشعارات للموقع. افتحها كده، وبعدين دوس الزرار تاني:</p><ol><li><b>كروم على الكمبيوتر أو أندرويد:</b> دوس على القفل 🔒 جنب العنوان ← Notifications ← Allow.</li><li><b>آيفون:</b> الإعدادات ← الإشعارات ← Carrot ← اسمح بالإشعارات.</li></ol>`;
  else {
    d.innerHTML = '<p>هيوصلك إشعار على الجهاز ده مع كل طلب حجز جديد، ولما ييجي ميعاد متابعة (لو الطلب ليه مسؤول، الإشعار بيروحله هو بس). حتى لو الداشبورد مقفولة.</p>';
    const row = h('div', 'bk-row'); row.append(btn('ابعت إشعار تجربة', async () => { try { const r = await api('POST', '/push/test'); toast(r.sent ? 'اتبعت' : 'موصلش، جرّب تقفلها وتفتحها تاني', !r.sent); } catch (e) { toast('منفعش: ' + fail(e, ''), true); } }, 'b'), btn('اقفلها على الجهاز ده', () => { m.close(); pushOff(); }, 'b danger'));
    d.append(row);
  }
  m.box.append(d);
}
function pushButton() {
  if (pushState === 'unsupported') return null;
  if (pushState === 'on') { const w = h('span', 'bk-push on'); w.append(btn('🔔 الإشعارات شغالة', () => pushHelp('on'))); return w; }
  return btn(pushState === 'blocked' ? '🔕 الإشعارات مقفولة' : '🔔 فعّل الإشعارات', pushState === 'blocked' ? () => pushHelp('blocked') : pushOn, 'b sm main');
}
/* a tapped notification opens its request: admin.html#booking-12 (or a message from sw.js when the dashboard is already open) */
function openFromLink(link) {
  const m = /#booking-(\d+)$/.exec(link || ''), all = /#bookings$/.test(link || '');
  if (!m && !all) return;
  if (location.hash) history.replaceState(null, '', location.pathname + location.search);
  if (!can('bookings')) return;
  current = 'bookings'; bookingOpen = m ? +m[1] : null; if (m) bookingView = bookingView || 'list';
  drawSide(); drawEdit();
}
if ('serviceWorker' in navigator) navigator.serviceWorker.addEventListener('message', e => { if (e.data && e.data.type === 'carrot-open') openFromLink(e.data.url); });

async function startBookings() {
  try { [bookings, people] = await Promise.all([api('GET', '/bookings'), api('GET', '/bookings/people')]); } catch (e) {}
  if (!bookings.some(b => b.status === 'new') && bookings.length) bookingFilter = bookings.some(isDue) ? 'due' : 'all';
  badge(); remind(true);
  pushCheck().then(() => { if (current === 'bookings') drawBookings(); });
  openFromLink(location.hash);
  if (!startBookings.t) startBookings.t = setInterval(() => { remind(); badge(); }, 30_000);
  /* live updates; the browser reconnects by itself if the connection drops */
  if (bookingStream) bookingStream.close();
  bookingStream = new EventSource(BK.api + '/bookings/stream', { withCredentials: true });
  bookingStream.onmessage = ev => {
    let p; try { p = JSON.parse(ev.data); } catch (e) { return; }
    if (p.type === 'insert') { if (!bookings.some(b => b.id === p.row.id)) { bookings.unshift(p.row); if (p.row.source !== 'manual') { toast((isAgency(p.row) ? '🔔 طلب إيجنسي جديد من ' : '🔔 طلب حجز جديد من ') + p.row.name); ping(isAgency(p.row) ? 'طلب إيجنسي جديد' : 'طلب حجز جديد', p.row.name + ' · ' + (p.row.service || '')); } } }
    else if (p.type === 'update') putBooking(p.row);
    else if (p.type === 'delete') { bookings = bookings.filter(b => b.id !== p.id); if (bookingOpen === p.id) bookingOpen = null; }
    badge(); if (current === 'bookings' && !document.querySelector('.bk-form')) drawBookings();
  };
  /* after a dropped connection, catch up on what was missed */
  let dropped = false;
  bookingStream.onerror = () => { dropped = true; };
  bookingStream.onopen = async () => { if (!dropped) return; dropped = false; try { bookings = await api('GET', '/bookings'); badge(); if (current === 'bookings' && !document.querySelector('.bk-form')) drawBookings(); } catch (e) {} };
}
function putBooking(row) { const i = bookings.findIndex(b => b.id === row.id); if (i >= 0) bookings[i] = row; else bookings.unshift(row); }
function ping(title, body) {
  /* with phone notifications on, the server already sends this one */
  if (pushState === 'on') return;
  try { if (Notification.permission === 'granted' && document.hidden) new Notification(title, { body, icon: 'img/icon-192.png' }); } catch (e) {}
}
/* follow-ups: due = its time has come; today = later today */
const endOfDay = () => { const d = new Date(); d.setHours(23, 59, 59, 999); return d; };
const isDue = b => !!b.follow_up_at && new Date(b.follow_up_at) <= new Date();
const isToday = b => !!b.follow_up_at && !isDue(b) && new Date(b.follow_up_at) <= endOfDay();
function remind(first) {
  const due = bookings.filter(b => isDue(b) && !reminded.has(b.id + b.follow_up_at));
  due.forEach(b => reminded.add(b.id + b.follow_up_at));
  if (!due.length) return;
  const t = due.length === 1 ? '⏰ ميعاد متابعة ' + due[0].name : `⏰ عندك ${due.length} متابعات مستنياك`;
  toast(t); if (!first) ping(t, due.length === 1 ? due[0].phone : ''); if (!first && current === 'bookings' && !document.querySelector('.bk-form')) drawBookings();
}
function badge() {
  const n = bookings.filter(b => b.status === 'new' || isDue(b)).length;
  document.querySelectorAll('.bk-badge').forEach(x => { x.textContent = n; x.hidden = !n; x.title = 'جديد أو ميعاد متابعته جه'; });
  document.title = (n ? `(${n}) ` : '') + 'لوحة التحكم · Carrot Production';
}
/* requests from the agencies page carry this service name (submit() in agencies.html) */
const isAgency = b => /^عضوية إيجنسي/.test(b.service || '');
/* Postgres does not keep the order of the answers: show them in the form's order */
const agOrder = () => ['الإيجنسي', ...((C.site.agencies || {}).steps || (window.AGENCIES_DEFAULT || {}).steps || []).flatMap(s => (s.fields || []).filter(f => f.key !== 'agency').map(f => (L(f.label) || '').trim().slice(0, 95))), 'قائمة الانتظار'];
const extraOf = b => { const o = isAgency(b) ? agOrder() : [], at = k => { const i = o.indexOf(k); return i < 0 ? 99 : i; }; return Object.entries(b.extra || {}).sort((x, y) => at(x[0]) - at(y[0])); };
let bookingKind = 'all';
const ofKind = b => (!bookingFrom || chOf(b) === bookingFrom) && (bookingKind === 'all' || isAgency(b) === (bookingKind === 'agency')) && (!bookingWho || (bookingWho === '-' ? !b.assignee_email : b.assignee_email === bookingWho));
const inFilter = (b, f) => f === 'all' || (f === 'due' ? isDue(b) || isToday(b) : f === 'next' ? !!b.follow_up_at && !isDue(b) && !isToday(b) : b.status === f);
const digits = p => String(p || '').replace(/\D/g, '').slice(-10);
const waOf = p => { const d = String(p || '').replace(/\D/g, ''); return d.startsWith('00') ? d.slice(2) : d.replace(/^0/, '20'); };
const who = e => !e ? '' : e === me.email ? 'إنت' : e.split('@')[0];
const dt = (v, o) => new Date(v).toLocaleString('ar-EG', o || { weekday: 'short', day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' });
/* "من 5 دقايق", "بعد يومين" */
function ago(v) {
  const s = (new Date(v) - Date.now()) / 1000, a = Math.abs(s), f = new Intl.RelativeTimeFormat('ar-EG', { numeric: 'auto' });
  return a < 60 ? 'دلوقتي' : a < 3600 ? f.format(Math.round(s / 60), 'minute') : a < 86400 ? f.format(Math.round(s / 3600), 'hour') : f.format(Math.round(s / 86400), 'day');
}
const followPill = b => !b.follow_up_at ? '' : `<span class="bk-fu${isDue(b) ? ' due' : isToday(b) ? ' today' : ''}">⏰ ${isDue(b) ? 'متأخرة · ' : ''}${esc(ago(b.follow_up_at))}</span>`;
const lastNote = b => (b.log || []).filter(x => x.t === 'note').slice(-1)[0];
const h = (tag, cls, txt) => { const e = document.createElement(tag); if (cls) e.className = cls; if (txt != null) e.textContent = txt; return e; };
const btn = (txt, fn, cls = 'b sm') => { const b = h('button', cls, txt); b.type = 'button'; b.onclick = fn; return b; };

/* money: the agreed price and the deposit, in pounds */
const egp = n => n == null ? '' : Number(n).toLocaleString('ar-EG') + ' ج';
const restOf = b => b.price == null ? null : Math.max(0, b.price - (b.deposit || 0));
const ymd = d => { const p = n => String(n).padStart(2, '0'); return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`; };
const isYmd = v => /^\d{4}-\d\d-\d\d$/.test(v || '');

/* one change to one request */
async function patchBooking(b, v, msg) {
  try { putBooking(await api('PATCH', '/bookings/' + b.id, v)); badge(); if (msg) toast(msg); drawBookings(); return true; }
  catch (e) { toast('منفعش: ' + fail(e, ''), true); return false; }
}

/* ---------- where clients come from, why requests are lost, and the columns view ----------
   came_from is written by the page (cameFrom() in index.html / agencies.html) or set by the team. */
const CHANNELS = { facebook: 'فيسبوك', instagram: 'إنستجرام', tiktok: 'تيك توك', google: 'جوجل', youtube: 'يوتيوب', whatsapp: 'واتساب', snapchat: 'سناب شات', x: 'X (تويتر)', linkedin: 'لينكد إن', bing: 'Bing',
  direct: 'فتح الموقع على طول', call: 'مكالمة تليفون', friend: 'معرفة / ترشيح', walkin: 'جه الاستوديو', manual: 'اتضاف بإيدكم', unknown: 'مش معروف (طلب قديم)' };
const TEAM_CHANNELS = ['call', 'whatsapp', 'instagram', 'facebook', 'tiktok', 'google', 'friend', 'walkin'];
const chOf = b => (b.came_from && b.came_from.channel) || (b.source === 'manual' ? 'manual' : 'unknown');
const chName = c => CHANNELS[c] || c;
const isAd = b => { const f = b.came_from || {}; return /cpc|ppc|paid|\bads?\b|sponsor/i.test(f.utm_medium || '') || f.click === 'gclid' || f.click === 'ttclid'; };
const fromText = b => { const f = b.came_from || {}; return [chName(chOf(b)), isAd(b) ? 'إعلان' : '', f.utm_campaign ? 'حملة: ' + f.utm_campaign : '', f.utm_content || ''].filter(Boolean).join(' · '); };
const LOST = ['السعر', 'الميعاد مش مناسب', 'اختار مكان تاني', 'مبقاش يرد', 'أجّل التصوير', 'كان بيسأل بس'];
let bookingFrom = '', boardDraggedAt = 0, boardDrag = null;
let bookingView = (() => { try { return localStorage.getItem('carrot_bk_view') || 'list'; } catch (e) { return 'list'; } })();

/* asks why a request was lost: a reason, '' for none, or false when the change is called off */
function askLost(b) {
  return new Promise(res => {
    const m = modal('ليه طلب ' + b.name + ' اتلغى؟'); let done = false;
    const end = v => { if (done) return; done = true; removeEventListener('keydown', esc_); m.close(); res(v); };
    const esc_ = e => { if (e.key === 'Escape') end(false); };
    addEventListener('keydown', esc_); m.head.querySelector('button').onclick = () => end(false); m.box.parentNode.onclick = e => { if (e.target === m.box.parentNode) end(false); };
    const body = h('div', 'body bk-lost'), chips = h('div', 'bk-chips'), other = h('input'); let pick = '';
    body.append(h('p', 'bk-none', 'اختار السبب، وبعد كام أسبوع هتعرف من التقرير إنتو بتخسروا العملاء ليه.'));
    LOST.forEach(t => { const c = btn(t, () => { pick = t; other.value = ''; [...chips.children].forEach(x => x.setAttribute('aria-pressed', String(x === c))); }, 'bk-chip'); c.style.setProperty('--c', '#ff6b5b'); c.setAttribute('aria-pressed', 'false'); chips.append(c); });
    other.placeholder = 'أو اكتب سبب تاني'; other.maxLength = 200; other.oninput = () => { pick = ''; [...chips.children].forEach(x => x.setAttribute('aria-pressed', 'false')); };
    const row = h('div', 'bk-row');
    row.append(btn('سجّل الإلغاء', () => { const v = other.value.trim() || pick; if (!v) { toast('اختار سبب، أو دوس «من غير سبب»', true); return; } end(v); }, 'b main'), btn('من غير سبب', () => end('')));
    body.append(chips, other, row); m.box.append(body);
  });
}
/* every status change goes through here, so a cancel always asks why */
async function setStatus(b, s) {
  if (s === b.status) return;
  const v = { status: s };
  if (s === 'cancelled') { const r = await askLost(b); if (r === false) { drawBookings(); return; } if (r) v.lost_reason = r; }
  else if (b.lost_reason) v.lost_reason = null;
  return patchBooking(b, v, s === 'cancelled' ? 'اتسجل الإلغاء' + (v.lost_reason ? ': ' + v.lost_reason : '') : 'بقى: ' + statusName(s));
}

/* columns: one per status. Drag a card to another column (hold it a moment on a phone) */
function drawBoard(list, manage) {
  const board = h('div', 'bk-board');
  STATUS.forEach(([k, t, c]) => {
    const items = list.filter(b => b.status === k), col = h('section', 'bk-col'); col.dataset.s = k; col.style.setProperty('--c', c);
    col.innerHTML = `<header><b>${esc(t)}</b><span>${items.length}</span></header>`;
    const drop = h('div', 'bk-drop');
    items.slice(0, 100).forEach(b => drop.append(boardTile(b)));
    if (items.length > 100) drop.append(h('div', 'bk-empty', `و${items.length - 100} تانيين. دوّر بالاسم عشان توصلهم.`));
    if (!items.length) drop.append(h('div', 'bk-empty', manage ? 'اسحب طلب هنا' : 'مفيش'));
    col.append(drop); board.append(col);
  });
  if (manage) board.dataset.drag = '1';
  board.addEventListener('contextmenu', e => { if (e.target.closest('.bk-tile')) e.preventDefault(); });
  return board;
}
function boardTile(b) {
  const r = h('div', 'bk-tile'); r.tabIndex = 0; r.dataset.id = b.id; r.setAttribute('role', 'button');
  r.innerHTML = `<b>${esc(b.name)}${isAgency(b) && b.extra?.['الإيجنسي'] ? ' · ' + esc(b.extra['الإيجنسي']) : ''}</b><small>${esc([b.service, b.location].filter(Boolean).join(' · ') || b.phone)}</small>
    <span class="l3">${followPill(b)}${b.preferred_date ? `<em>📅 ${esc([b.preferred_date, b.preferred_time].filter(Boolean).join(' '))}</em>` : ''}${b.assignee_email ? `<em>👤 ${esc(who(b.assignee_email))}</em>` : ''}${b.price != null ? `<em>💰 ${esc(egp(b.price))}</em>` : ''}</span>
    ${b.status === 'cancelled' && b.lost_reason ? `<span class="lost">✕ ${esc(b.lost_reason)}</span>` : ''}<span class="l5"><em>${esc(chName(chOf(b)))}${isAd(b) ? ' · إعلان' : ''}</em><time>${esc(ago(b.created_at))}</time></span>`;
  const open = () => { bookingOpen = b.id; drawBookings(); $('edit').scrollTop = 0; };
  r.onclick = () => { if (Date.now() - boardDraggedAt > 400) open(); };
  r.onkeydown = ev => { if (ev.key === 'Enter' || ev.key === ' ') { ev.preventDefault(); open(); } };
  return r;
}
/* one set of listeners for every board drawn: the mouse moves after a few pixels, a finger after holding 0.35 s */
(() => {
  let d = null;
  const start = () => {
    const r = d.t.getBoundingClientRect(); d.on = true; d.dx = d.x - r.left; d.dy = d.y - r.top;
    d.g = d.t.cloneNode(true); d.g.classList.add('bk-ghost'); d.g.style.width = r.width + 'px'; document.body.append(d.g);
    d.t.classList.add('bk-lifted'); d.board.classList.add('dragging'); try { navigator.vibrate && navigator.vibrate(12); } catch (e) {}
    move(d.x, d.y);
  };
  const move = (x, y) => {
    d.x = x; d.y = y; if (!d.on) return;
    d.g.style.transform = `translate(${x - d.dx}px,${y - d.dy}px) rotate(-2deg)`;
    const el = document.elementFromPoint(x, y), c = el && el.closest('.bk-col');
    if (c !== d.over) { if (d.over) d.over.classList.remove('over'); d.over = c; if (c) c.classList.add('over'); }
    const br = d.board.getBoundingClientRect(); d.edge = x < br.left + 46 ? -1 : x > br.right - 46 ? 1 : 0;
    if (d.edge && !d.raf) { const dd = d, step = () => { if (d !== dd || !dd.edge) { dd.raf = 0; return; } dd.board.scrollLeft += dd.edge * 12; dd.raf = requestAnimationFrame(step); }; d.raf = requestAnimationFrame(step); }
  };
  const end = drop => {
    if (!d) return; const x = d; d = null; clearTimeout(x.timer); boardDrag = null;
    if (!x.on) return;
    boardDraggedAt = Date.now(); x.g.remove(); x.t.classList.remove('bk-lifted'); x.board.classList.remove('dragging'); if (x.over) x.over.classList.remove('over');
    const s = drop && x.over && x.over.dataset.s, b = bookings.find(z => z.id === +x.t.dataset.id);
    if (s && b && s !== b.status) { x.over.querySelector('.bk-drop').prepend(x.t); setStatus(b, s); }
  };
  const tileAt = ev => { const t = ev.target.closest && ev.target.closest('.bk-tile'), board = t && t.closest('.bk-board'); return board && board.dataset.drag ? [t, board] : null; };
  addEventListener('pointerdown', ev => { if (ev.pointerType !== 'mouse' || ev.button) return; const f = tileAt(ev); if (f) { d = { t: f[0], board: f[1], x: ev.clientX, y: ev.clientY, x0: ev.clientX, y0: ev.clientY }; boardDrag = d; } });
  addEventListener('pointermove', ev => { if (!d || ev.pointerType !== 'mouse') return; if (!d.on && Math.hypot(ev.clientX - d.x0, ev.clientY - d.y0) > 6) { d.x = ev.clientX; d.y = ev.clientY; start(); } if (d.on) { ev.preventDefault(); move(ev.clientX, ev.clientY); } });
  addEventListener('pointerup', ev => { if (ev.pointerType === 'mouse') end(true); });
  addEventListener('touchstart', ev => {
    if (ev.touches.length !== 1) { end(false); return; } const f = tileAt(ev); if (!f) return; const p = ev.touches[0];
    d = { t: f[0], board: f[1], x: p.clientX, y: p.clientY, x0: p.clientX, y0: p.clientY, touch: true }; boardDrag = d; d.timer = setTimeout(() => { if (d && !d.on) start(); }, 350);
  }, { passive: true });
  addEventListener('touchmove', ev => { if (!d || !d.touch) return; const p = ev.touches[0]; if (!d.on) { if (Math.hypot(p.clientX - d.x0, p.clientY - d.y0) > 10) end(false); return; } ev.preventDefault(); move(p.clientX, p.clientY); }, { passive: false });
  addEventListener('touchend', () => { if (d && d.touch) end(true); });
  addEventListener('touchcancel', () => { if (d && d.touch) end(false); });
  addEventListener('keydown', e => { if (e.key === 'Escape' && d) end(false); });
})();

/* calendar: requests on the day they want to shoot (preferred_date), a month at a time */
let calMonth = null, calCancelled = false;
function drawCalendar(list, manage) {
  const now = new Date(), m = calMonth || new Date(now.getFullYear(), now.getMonth(), 1), wrap = h('div', 'bk-cal');
  const go = d => { calMonth = d; drawBookings(); };
  const head = h('div', 'cal-head');
  head.append(btn('‹', () => go(new Date(m.getFullYear(), m.getMonth() - 1, 1)), 'b sm'), h('b', '', m.toLocaleDateString('ar-EG', { month: 'long', year: 'numeric' })), btn('›', () => go(new Date(m.getFullYear(), m.getMonth() + 1, 1)), 'b sm'), btn('الشهر ده', () => go(null), 'b sm'));
  const cc = h('label', 'chk'), ci = h('input'); ci.type = 'checkbox'; ci.checked = calCancelled; ci.onchange = () => { calCancelled = ci.checked; drawBookings(); }; cc.append(ci, document.createTextNode(' ورّي الملغيين')); head.append(cc);
  wrap.append(head);
  const key = ymd(m).slice(0, 7), inMonth = list.filter(b => isYmd(b.preferred_date) && b.preferred_date.startsWith(key) && (calCancelled || b.status !== 'cancelled'));
  const won = inMonth.filter(b => ['confirmed', 'done'].includes(b.status)), sum = k => won.reduce((t, b) => t + (b[k] || 0), 0);
  const sumRest = won.reduce((t, b) => t + (restOf(b) || 0), 0);
  wrap.append(h('p', 'cal-sum', `${inMonth.length} طلب في الشهر ده · ${won.length} مؤكد أو خلص` + (sum('price') ? ` · المتفق عليه ${egp(sum('price'))} · العربون ${egp(sum('deposit'))} · الباقي ${egp(sumRest)}` : '')));
  const grid = h('div', 'cal-grid');
  ['السبت', 'الحد', 'الاتنين', 'التلات', 'الأربع', 'الخميس', 'الجمعة'].forEach(d => grid.append(h('div', 'cal-dn', d)));
  const first = (m.getDay() + 1) % 7, days = new Date(m.getFullYear(), m.getMonth() + 1, 0).getDate(), today = ymd(now);
  for (let i = 0; i < first; i++) grid.append(h('div', 'cal-day off'));
  for (let d = 1; d <= days; d++) {
    const ds = ymd(new Date(m.getFullYear(), m.getMonth(), d)), cell = h('div', 'cal-day' + (ds === today ? ' today' : '') + (ds < today ? ' past' : ''));
    const items = inMonth.filter(b => b.preferred_date === ds).sort((a, b) => String(a.preferred_time || '').localeCompare(String(b.preferred_time || '')));
    const top = h('div', 'cal-n'); top.append(h('span', '', String(d)));
    if (manage && ds >= today) { const add = btn('+', () => bookingForm(null, { preferred_date: ds }), 'cal-add'); add.setAttribute('aria-label', 'ضيف عميل يوم ' + d); top.append(add); }
    cell.append(top);
    items.forEach(b => {
      const st = STATUS.find(x => x[0] === b.status) || STATUS[0], t = btn('', () => { bookingOpen = b.id; drawBookings(); $('edit').scrollTop = 0; }, 'cal-item');
      t.style.setProperty('--c', st[2]); t.title = `${b.name} · ${st[1]}`;
      t.innerHTML = `${b.preferred_time ? `<i>${esc(b.preferred_time)}</i>` : ''}<b>${esc(b.name)}</b><small>${esc([b.location, st[1]].filter(Boolean).join(' · '))}</small>`;
      cell.append(t);
    });
    grid.append(cell);
  }
  wrap.append(grid);
  const noDay = list.filter(b => !isYmd(b.preferred_date) && !['cancelled', 'done'].includes(b.status));
  if (noDay.length) {
    const d = h('details', 'cal-noday'); d.innerHTML = `<summary>${noDay.length} طلب لسه من غير يوم تصوير</summary>`;
    noDay.slice(0, 60).forEach(b => d.append(btn(`${b.name} · ${statusName(b.status)}${b.preferred_date ? ' · ' + b.preferred_date : ''}`, () => { bookingOpen = b.id; drawBookings(); }, 'bk-other')));
    wrap.append(d);
  }
  return wrap;
}

/* where clients came from and why requests were lost, for a chosen period */
function bookingReport() {
  const m = modal('العملاء جايين منين، وليه بيتلغوا'), body = h('div', 'body bk-rep'); m.box.append(body);
  let days = 30;
  const draw = () => {
    const since = days ? Date.now() - days * 864e5 : 0, all = bookings.filter(b => +new Date(b.created_at) >= since);
    const won = b => ['confirmed', 'done'].includes(b.status), lost = b => b.status === 'cancelled';
    const group = key => { const g = new Map(); all.forEach(b => { const k = key(b); if (!k) return; const r = g.get(k) || { n: 0, w: 0, l: 0 }; r.n++; if (won(b)) r.w++; if (lost(b)) r.l++; g.set(k, r); }); return [...g].sort((a, b) => b[1].n - a[1].n); };
    const table = (title, rows) => rows.length ? `<h4>${title}</h4><div class="tw"><table><thead><tr><th></th><th>طلبات</th><th>اتأكدوا</th><th>اتلغوا</th><th>نسبة التأكيد</th></tr></thead><tbody>${rows.map(([k, r]) => `<tr><td>${esc(k)}</td><td>${r.n}</td><td>${r.w}</td><td>${r.l}</td><td>${Math.round(r.w * 100 / r.n)}%</td></tr>`).join('')}</tbody></table></div>` : '';
    const reasons = new Map(); all.filter(lost).forEach(b => { const k = b.lost_reason || 'من غير سبب'; reasons.set(k, (reasons.get(k) || 0) + 1); });
    const rs = [...reasons].sort((a, b) => b[1] - a[1]), top = rs.length ? rs[0][1] : 1;
    body.innerHTML = `<div class="bk-chips" id="repDays"></div><p class="bk-none">${all.length} طلب في الفترة دي: ${all.filter(won).length} اتأكدوا، ${all.filter(lost).length} اتلغوا.</p>`
      + (all.some(b => b.price != null) ? `<p class="bk-none">💰 المتفق عليه في المؤكدين: <b>${egp(all.filter(won).reduce((t, b) => t + (b.price || 0), 0))}</b> · العربون اللي اتدفع: <b>${egp(all.filter(won).reduce((t, b) => t + (b.deposit || 0), 0))}</b></p>` : '')
      + table('جايين منين', group(b => chName(chOf(b)) + (isAd(b) ? ' · إعلان' : '')))
      + table('الحملات (من لينكات الإعلانات)', group(b => b.came_from && b.came_from.utm_campaign))
      + `<h4>أسباب الإلغاء</h4>` + (rs.length ? `<div class="bars">${rs.map(([k, n]) => `<div><span>${esc(k)}</span><i><u style="width:${Math.max(4, n * 100 / top)}%"></u></i><b>${n}</b></div>`).join('')}</div>` : '<p class="bk-none">مفيش طلبات اتلغت في الفترة دي.</p>')
      + `<details class="tip"><summary>إزاي أعرف أنهي إعلان جاب الحجز؟</summary><p>الموقع بيعرف لوحده لو العميل جه من فيسبوك أو إنستجرام أو تيك توك أو جوجل. عشان يعرف كمان إن ده <b>إعلان</b> واسم الحملة، حط الكلام ده في خانة <b>URL parameters</b> في إعلانات ميتا:</p><code dir="ltr">utm_source=facebook&amp;utm_medium=paid&amp;utm_campaign={{campaign.name}}</code><p>ولأي لينك تاني (بايو، إنفلونسر) زوّد في آخره مثلاً <code dir="ltr">?utm_source=instagram&amp;utm_campaign=bio</code>.</p></details>`;
    const row = body.querySelector('#repDays');
    [[7, 'آخر 7 أيام'], [30, 'آخر 30 يوم'], [90, 'آخر 3 شهور'], [0, 'من الأول']].forEach(([v, t]) => { const c = btn(t, () => { days = v; draw(); }, 'bk-chip'); c.style.setProperty('--c', 'var(--carrot)'); c.setAttribute('aria-pressed', String(days === v)); row.append(c); });
  };
  draw();
}

function drawBookings() {
  /* a live update in the middle of a drag waits for the drop */
  if (boardDrag) { clearTimeout(drawBookings.w); drawBookings.w = setTimeout(drawBookings, 700); return; }
  const e = $('edit');
  /* a redraw (a live update, a click) keeps the scroll and whatever is being typed */
  const oldList = e.querySelector('.bk-list'), listY = oldList ? oldList.scrollTop : 0, oldBoard = e.querySelector('.bk-board'), boardX = oldBoard ? oldBoard.scrollLeft : 0, y = e.scrollTop, act = document.activeElement, keepId = act && e.contains(act) ? act.id : '', sel = keepId && 'selectionStart' in act && act.type !== 'datetime-local' ? [act.selectionStart, act.selectionEnd] : null;
  e.innerHTML = '';
  if (CLOUD && !can('bookings')) { e.append(h('h2', '', 'الحجوزات'), h('div', 'banner', 'مش عندك صلاحية تشوف الحجوزات.')); return; }
  if (!CLOUD) { e.append(h('h2', '', 'الحجوزات'), h('div', 'banner', 'الحجوزات بتشتغل لما الموقع يكون على السيرفر (الباك إند). لحد كده فورم الحجز في الموقع بيبعت الطلب على واتساب.')); return; }
  const manage = can('bookings', 'manage');

  const top = h('div', 'bk-top'); top.append(h('h2', '', 'الحجوزات والعملاء'));
  if (manage) top.append(btn('+ ضيف عميل', () => bookingForm(), 'b main'));
  const vw = h('div', 'bk-view'); vw.setAttribute('role', 'group'); vw.setAttribute('aria-label', 'طريقة العرض');
  [['list', '☰ قايمة'], ['board', '▥ أعمدة'], ['cal', '📅 كالندر']].forEach(([k, t]) => { const c = btn(t, () => { bookingView = k; bookingOpen = null; try { localStorage.setItem('carrot_bk_view', k); } catch (x) {} drawBookings(); }, 'b sm'); c.setAttribute('aria-pressed', String(bookingView === k)); vw.append(c); });
  top.append(vw, btn('📊 تقرير', bookingReport));
  top.append(btn('تنزيل Excel (CSV)', exportCsv));
  const pb = pushButton(); if (pb) top.append(pb);
  e.append(top);

  const base = bookings.filter(ofKind), count = f => base.filter(b => inFilter(b, f)).length;
  const cards = h('div', 'bk-cards'); cards.setAttribute('role', 'group');
  [['new', 'طلبات جديدة', 'محدش كلمهم لسه'], ['due', 'متابعة النهارده', base.filter(isDue).length ? base.filter(isDue).length + ' ميعادها عدّى' : 'مفيش حاجة متأخرة'], ['next', 'متابعات جاية', 'من بكرة وبعده'], ['confirmed', 'مؤكدين', 'حجوزات ماشية']].forEach(([k, t, s]) => {
    const c = btn('', () => { bookingFilter = k; drawBookings(); }, 'bk-card' + (k === 'due' && base.some(isDue) ? ' hot' : '')); c.setAttribute('aria-pressed', String(bookingFilter === k));
    c.innerHTML = `<b>${count(k)}</b><span>${t}</span><small>${esc(s)}</small>`; cards.append(c);
  });
  if (bookingView === 'list') e.append(cards);

  const tools = h('div', 'bk-tools');
  const pick = (id, label, opts, val, fn) => { const s = h('select'); s.id = id; s.setAttribute('aria-label', label); opts.forEach(([v, t]) => s.add(new Option(t, v))); s.value = val; s.onchange = () => { fn(s.value); drawBookings(); }; tools.append(s); };
  const q = h('input'); q.type = 'search'; q.id = 'bkQ'; q.placeholder = 'دوّر بالاسم أو الرقم أو في الملحوظات'; q.value = bookingSearch;
  q.oninput = () => { bookingSearch = q.value; clearTimeout(drawBookings.t); drawBookings.t = setTimeout(drawBookings, 220); };
  tools.append(q);
  if (bookingView === 'list') pick('bkS', 'الحالة', [['all', `كل الحالات (${base.length})`], ['due', `متابعة النهارده (${count('due')})`], ['next', `متابعات جاية (${count('next')})`], ...STATUS.map(s => [s[0], `${s[1]} (${count(s[0])})`])], bookingFilter, v => { bookingFilter = v; });
  pick('bkK', 'النوع', [['all', 'حجوزات وإيجنسيز'], ['booking', 'حجوزات بس'], ['agency', 'إيجنسيز بس']], bookingKind, v => { bookingKind = v; });
  const chans = [...new Set(bookings.map(chOf))];
  if (chans.length > 1 || bookingFrom) pick('bkF', 'جه منين', [['', 'من كل مكان'], ...chans.map(c => [c, `${chName(c)} (${bookings.filter(b => chOf(b) === c).length})`])], bookingFrom, v => { bookingFrom = v; });
  if (people.length > 1) pick('bkW', 'المسؤول', [['', 'كل المسؤولين'], ['-', 'من غير مسؤول'], ...people.map(p => [p, p === me.email ? 'بتوعي أنا' : who(p)])], bookingWho, v => { bookingWho = v; });
  e.append(tools);

  const s = bookingSearch.trim().toLowerCase(), sd = /^[\d+ ()-]{4,}$/.test(s) ? s.replace(/\D/g, '').replace(/^(00)?20(?=1)/, '').replace(/^0/, '') : '';
  const hay = b => [b.name, b.phone, b.service, b.location, b.message, ...Object.values(b.extra || {}), ...(b.log || []).filter(x => x.t === 'note').map(x => x.text)].join(' ').toLowerCase();
  /* a search looks through every status */
  let list = base.filter(b => s ? hay(b).includes(s) || (sd && digits(b.phone).includes(sd)) : inFilter(b, bookingFilter));
  if (!s && ['due', 'next'].includes(bookingFilter)) list = list.sort((a, b) => new Date(a.follow_up_at) - new Date(b.follow_up_at));
  const open = bookings.find(b => b.id === bookingOpen) || null;
  if (bookingView === 'cal') {
    if (open) { const solo = h('div', 'bk-solo'); solo.append(bookingCard(open)); e.append(solo); }
    else e.append(drawCalendar(base.filter(b => !s || hay(b).includes(s) || (sd && digits(b.phone).includes(sd))), manage));
    e.scrollTop = y;
    const f = keepId && $(keepId); if (f) { f.focus({ preventScroll: true }); if (sel) try { f.setSelectionRange(...sel); } catch (x) {} }
    return;
  }
  if (bookingView === 'board') {
    /* the columns are the statuses, so only the follow-up filters and the search narrow them */
    if (open) { const solo = h('div', 'bk-solo'); solo.append(bookingCard(open)); e.append(solo); }
    else { const bl = base.filter(b => s ? hay(b).includes(s) || (sd && digits(b.phone).includes(sd)) : ['due', 'next'].includes(bookingFilter) ? inFilter(b, bookingFilter) : true), board = drawBoard(bl, manage); e.append(board); board.scrollLeft = boardX; }
    e.scrollTop = y;
    const f = keepId && $(keepId); if (f) { f.focus({ preventScroll: true }); if (sel) try { f.setSelectionRange(...sel); } catch (x) {} }
    return;
  }

  const wrap = h('div', 'bk-wrap' + (open ? ' has-open' : '')), col = h('div', 'bk-list'); wrap.append(col);
  if (!list.length) col.append(h('div', 'empty', s ? 'مفيش حد بالكلام ده.' : bookings.length ? 'مفيش طلبات هنا.' : 'لسه مفيش طلبات حجز.'));
  list.slice(0, 300).forEach(b => {
    const st = STATUS.find(x => x[0] === b.status) || STATUS[0], n = lastNote(b), r = btn('', () => { bookingOpen = b.id; drawBookings(); if (matchMedia('(max-width:1000px)').matches) $('edit').scrollTop = 0; }, 'bk-item');
    r.style.setProperty('--c', st[2]); r.setAttribute('aria-current', String(b.id === bookingOpen));
    r.innerHTML = `<span class="l1"><b>${esc(b.name)}${isAgency(b) && b.extra?.['الإيجنسي'] ? ' · ' + esc(b.extra['الإيجنسي']) : ''}</b><time>${esc(ago(b.created_at))}</time></span>
      <span class="l2">${esc([b.service, b.location].filter(Boolean).join(' · ') || b.phone)}</span>
      <span class="l3"><i class="pill" style="--c:${st[2]}">${esc(st[1])}</i>${followPill(b)}${b.assignee_email ? `<em>👤 ${esc(who(b.assignee_email))}</em>` : ''}${b.price != null ? `<em>💰 ${esc(egp(b.price))}</em>` : ''}</span>
      ${n ? `<span class="l4">📝 ${esc(n.text)}</span>` : ''}`;
    col.append(r);
  });
  if (list.length > 300) col.append(h('div', 'empty', `ظاهر أول 300 من ${list.length}. دوّر بالاسم أو الرقم عشان توصل للباقي.`));
  const side = h('div', 'bk-side'); side.append(open ? bookingCard(open) : h('div', 'empty', 'دوس على أي عميل عشان تشوف تفاصيله وتتابعه.')); wrap.append(side);
  e.append(wrap);
  col.scrollTop = listY; e.scrollTop = y;
  const f = keepId && $(keepId); if (f) { f.focus({ preventScroll: true }); if (sel) try { f.setSelectionRange(...sel); } catch (x) {} }
}

const localInput = d => { const p = n => String(n).padStart(2, '0'); return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}T${p(d.getHours())}:${p(d.getMinutes())}`; };
const inDays = (n, hour) => { const d = new Date(); d.setDate(d.getDate() + n); d.setHours(hour, 0, 0, 0); return d; };
/* the first WhatsApp words depend on where the request stands */
const waText = b => { const a = 'أهلاً ' + b.name.split(' ')[0] + '، معاك ' + (C.site.brand || 'Carrot Production') + ' ', t = isAgency(b) ? 'طلب عضوية الاستوديو' : 'طلب الحجز بتاعك';
  return a + ({ no_answer: 'حاولنا نكلمك بخصوص ' + t + '، تحب نكلمك إمتى؟', waiting: 'بنتابع معاك بخصوص ' + t + '، وصلت لقرار؟', confirmed: 'بنأكد معاك الحجز' + (b.preferred_date ? ' يوم ' + [b.preferred_date, b.preferred_time].filter(Boolean).join(' ') : '') + '، مستنيينك', done: 'شكراً إنك صوّرت معانا، رأيك يهمنا' }[b.status] || 'بخصوص ' + t); };
/* ready WhatsApp replies for the booking card. The owner can replace them in بيانات عامة (site.waReplies).
   {name} {date} {time} {when} {service} {location} {brand} {address} {maps} {phone} {price} {deposit} {rest} are filled from the request. */
const WA_REPLIES = [
  { title: 'أول رد', status: 'new', text: 'أهلاً {name} 👋\nمعاك {brand}، وصلنا طلبك ({service}).\nتحب نتكلم إمتى عشان نظبط التفاصيل؟' },
  { title: 'تأكيد الميعاد', status: 'confirmed', text: 'أهلاً {name}، حجزك اتأكد ✅\n📅 {when}\n📍 {location}\nالعنوان: {address}\n{maps}\nمستنيينك!' },
  { title: 'العنوان واللوكيشن', text: 'أهلاً {name}، ده عنوان الاستوديو:\n📍 {address}\n{maps}' },
  { title: 'تذكير قبلها بيوم', text: 'أهلاً {name} 👋\nبنفكّرك إن ميعادك بكرة {when} في {brand}.\n📍 {address}\n{maps}\nلو في أي تغيير قولنا.' },
  { title: 'مردّش', status: 'no_answer', text: 'أهلاً {name}، معاك {brand}. حاولنا نكلمك بخصوص طلبك ({service}) ومعرفناش نوصلك. تحب نكلمك إمتى؟' },
  { title: 'متابعة', status: 'waiting', text: 'أهلاً {name}، بنطمّن عليك بخصوص طلبك ({service}). وصلت لقرار؟ لو عندك أي سؤال إحنا موجودين.' },
  { title: 'شكراً بعد التصوير', status: 'done', text: 'شكراً يا {name} إنك صوّرت معانا في {brand} 🧡\nرأيك يهمنا جداً، ولو حابب تحجز تاني إحنا موجودين.' },
];
const waReplies = () => { const own = (C.site.waReplies || []).filter(r => !r.hidden && L(r.text).trim()); return own.length ? own.map(r => ({ title: L(r.title) || 'رسالة', status: r.status || '', text: L(r.text) })) : WA_REPLIES; };
function fillReply(t, b) {
  const site = C.site || {}, first = String(b.name || '').trim().split(/\s+/)[0] || '';
  const v = { name: first, fullname: b.name || '', date: b.preferred_date || '', time: b.preferred_time || '', when: [b.preferred_date, b.preferred_time].filter(Boolean).join(' · '), service: b.service || '', location: b.location || '',
    brand: site.brand || 'Carrot Production', address: L(site.address), maps: site.mapsUrl || '', phone: site.phone || '',
    price: egp(b.price), deposit: egp(b.deposit), rest: egp(restOf(b)) };
  /* a line whose every {word} is empty (no date yet, no maps link) is left out */
  return String(t).split('\n').filter(l => { const ks = [...l.matchAll(/\{(\w+)\}/g)].map(m => m[1]).filter(k => k in v); return !ks.length || ks.some(k => String(v[k]).trim()); })
    .map(l => l.replace(/\{(\w+)\}/g, (m, k) => k in v ? v[k] : m).replace(/ ?\(\s*\)/g, '')).join('\n').trim();
}
const QUICK = [['كلمته ومردّش', 'no_answer'], ['اتكلمنا واتفقنا', 'contacted'], ['هيفكر ويرد', 'waiting'], ['عايز يأجّل', null], ['السعر عالي عليه', null]];
const FIELD_AR = { name: 'الاسم', phone: 'الموبايل', service: 'الخدمة', location: 'اللوكيشن', preferred_date: 'اليوم', preferred_time: 'الوقت', message: 'الرسالة' };
function logLine(x) {
  if (x.t === 'status') return `غيّر الحالة من «${statusName(x.from)}» لـ «${statusName(x.to)}»`;
  if (x.t === 'follow') return x.to ? 'حدد متابعة ' + dt(x.to) : 'قفل المتابعة';
  if (x.t === 'assign') return x.to ? 'المسؤول بقى ' + who(x.to) : 'شال المسؤول';
  if (x.t === 'edit') return 'عدّل ' + String(x.text || '').split(',').map(k => FIELD_AR[k] || k).join('، ');
  if (x.t === 'lost') return x.to ? 'سبب الإلغاء: ' + x.to : 'شال سبب الإلغاء';
  if (x.t === 'price') return x.to != null ? 'السعر المتفق عليه: ' + egp(+x.to) + (x.from != null ? ' (كان ' + egp(+x.from) + ')' : '') : 'شال السعر';
  if (x.t === 'deposit') return x.to != null ? 'العربون: ' + egp(+x.to) + (x.from != null ? ' (كان ' + egp(+x.from) + ')' : '') : 'شال العربون';
  if (x.t === 'from') return x.to ? 'جه منين: ' + chName(x.to) : 'شال «جه منين»';
  return x.t === 'created' ? 'ضاف العميل' : '';
}

function bookingCard(b) {
  const d = h('article', 'bk'), manage = can('bookings', 'manage'), phone = String(b.phone || ''), agency = isAgency(b);
  const head = h('header'); head.append(btn('‹ رجوع للقايمة', () => { bookingOpen = null; drawBookings(); }, 'b sm bk-back'));
  head.insertAdjacentHTML('beforeend', `<div><h3>${esc(b.name)}${agency && b.extra?.['الإيجنسي'] ? ' · ' + esc(b.extra['الإيجنسي']) : ''}</h3><small>${b.source === 'manual' ? 'اتضاف بإيدكم' : agency ? 'من صفحة الإيجنسيز' : 'من فورم الموقع'} · ${esc(dt(b.created_at))}</small></div>`);
  d.append(head);
  const acts = h('div', 'bk-row');
  acts.innerHTML = `<a class="b main" target="_blank" rel="noopener" href="https://wa.me/${esc(waOf(phone))}?text=${encodeURIComponent(waText(b))}">واتساب</a><a class="b" href="tel:${esc(phone.replace(/[^\d+]/g, ''))}">اتصل <span dir="ltr">${esc(phone)}</span></a>`;
  acts.append(btn('انسخ الرقم', async () => { try { await navigator.clipboard.writeText(phone); toast('الرقم اتنسخ'); } catch (e) { toast(phone); } }));
  d.append(acts);

  /* ready WhatsApp replies: pick one, change it if needed, send */
  const sw = h('section', 'bk-sec bk-wa'); sw.append(h('h4', '', 'رسايل واتساب جاهزة'));
  const list = waReplies(), pick = h('div', 'bk-chips'), box = h('textarea'); box.id = 'bkWa'; box.rows = 7; box.dir = 'auto';
  const send = h('a', 'b main'); send.target = '_blank'; send.rel = 'noopener'; send.textContent = 'ابعتها على واتساب';
  const upd = () => { send.href = `https://wa.me/${waOf(phone)}?text=${encodeURIComponent(box.value)}`; };
  let chosen = Math.max(0, list.findIndex(r => r.status === b.status));
  const choose = i => { chosen = i; box.value = fillReply(list[i].text, b); upd(); [...pick.children].forEach((c, j) => c.setAttribute('aria-pressed', String(j === i))); };
  list.forEach((r, i) => { const c = btn(r.title, () => choose(i), 'bk-chip'); c.style.setProperty('--c', 'var(--leaf-hi)'); pick.append(c); });
  box.oninput = upd;
  send.addEventListener('click', () => { if (manage) patchBooking(b, { note: '📲 بعت على واتساب: ' + list[chosen].title }, 'اتسجلت في الملحوظات').catch(() => {}); });
  const row2 = h('div', 'bk-row'); row2.append(send, btn('انسخ الرسالة', async () => { try { await navigator.clipboard.writeText(box.value); toast('الرسالة اتنسخت'); } catch (e) { box.select(); } }));
  sw.append(pick, box, row2); d.append(sw); choose(chosen);

  /* status */
  const sec = t => { const x = h('section', 'bk-sec'); x.append(h('h4', '', t)); d.append(x); return x; };
  const s1 = sec('الحالة'), chips = h('div', 'bk-chips');
  STATUS.forEach(s => { const c = btn(s[1], () => setStatus(b, s[0]), 'bk-chip'); c.style.setProperty('--c', s[2]); c.setAttribute('aria-pressed', String(b.status === s[0])); c.disabled = !manage; chips.append(c); });
  s1.append(chips);
  if (b.status === 'cancelled') {
    const lr = h('p', 'bk-lostline'); lr.innerHTML = `سبب الإلغاء: <b>${esc(b.lost_reason || 'مش متسجل')}</b>`;
    if (manage) lr.append(btn(b.lost_reason ? 'غيّر' : 'سجّل السبب', async () => { const r = await askLost(b); if (r !== false) patchBooking(b, { lost_reason: r || null }, 'اتحفظ'); }));
    s1.append(lr);
  }

  /* money: agreed price and deposit */
  const sm = sec('الفلوس');
  if (manage) {
    const row = h('div', 'bk-money'), mk = (id, l, v) => { const lb = h('label'); lb.append(h('span', '', l)); const i = h('input'); i.id = id; i.type = 'text'; i.inputMode = 'numeric'; i.dir = 'ltr'; i.placeholder = '0'; i.value = v == null ? '' : v; lb.append(i); row.append(lb); return i; };
    const pr = mk('bkPrice', 'السعر المتفق عليه (ج)', b.price), dp = mk('bkDeposit', 'العربون اللي اتدفع (ج)', b.deposit), rest = h('p', 'bk-rest');
    const num = v => { v = String(v).replace(/[٠-٩]/g, c => c.charCodeAt(0) - 1632).replace(/[,\s]/g, ''); return v === '' ? null : /^\d+$/.test(v) ? +v : NaN; };
    const show = () => { const p = num(pr.value), d = num(dp.value); rest.textContent = Number.isNaN(p) || Number.isNaN(d) ? 'اكتب أرقام بس' : p == null ? '' : 'الباقي: ' + egp(Math.max(0, p - (d || 0))) + (d && d > p ? ' (العربون أكبر من السعر!)' : ''); };
    pr.oninput = dp.oninput = show; show();
    const save = btn('احفظ', () => { const p = num(pr.value), d = num(dp.value); if (Number.isNaN(p) || Number.isNaN(d)) { toast('اكتب أرقام بس', true); return; } const v = {}; if (p !== (b.price ?? null)) v.price = p; if (d !== (b.deposit ?? null)) v.deposit = d; if (!Object.keys(v).length) { toast('مفيش تغيير'); return; } patchBooking(b, v, 'اتحفظ'); }, 'b sm main');
    [pr, dp].forEach(i => i.onkeydown = ev => { if (ev.key === 'Enter') { ev.preventDefault(); save.click(); } });
    row.append(save); sm.append(row, rest);
  } else sm.append(h('p', 'bk-none', b.price == null ? 'لسه مفيش سعر متسجل.' : `السعر ${egp(b.price)} · العربون ${egp(b.deposit || 0)} · الباقي ${egp(restOf(b))}`));

  /* next follow-up */
  const s2 = sec('المتابعة الجاية');
  if (b.follow_up_at) s2.insertAdjacentHTML('beforeend', `<p class="bk-next${isDue(b) ? ' due' : ''}">⏰ <b>${esc(dt(b.follow_up_at))}</b> <span>${esc(ago(b.follow_up_at))}</span></p>`);
  else if (!manage) s2.append(h('p', 'bk-none', 'مفيش ميعاد متابعة.'));
  if (manage) {
    const row = h('div', 'bk-row'), set = t => patchBooking(b, { follow_up_at: t ? t.toISOString() : null }, t ? 'هنفكّرك ' + dt(t) : 'المتابعة اتقفلت');
    if (b.follow_up_at) row.append(btn('✓ تمت المتابعة', () => set(null), 'b sm ok'));
    const in2 = new Date(Date.now() + 2 * 36e5); in2.setSeconds(0, 0);
    [['بعد ساعتين', in2], ['بكرة', inDays(1, 14)], ['بعد 3 أيام', inDays(3, 14)], ['بعد أسبوع', inDays(7, 14)]].forEach(([t, v]) => row.append(btn(t, () => set(v))));
    const i = h('input'); i.type = 'datetime-local'; i.id = 'bkFollow'; i.setAttribute('aria-label', 'ميعاد تاني'); if (b.follow_up_at) i.value = localInput(new Date(b.follow_up_at));
    const ok = btn('حدد', () => { if (i.value) set(new Date(i.value)); else i.focus(); }); row.append(i, ok); s2.append(row);
  }

  /* notes and history */
  const s3 = sec('الملحوظات');
  if (manage) {
    const ta = h('textarea'); ta.id = 'bkNote'; ta.rows = 2; ta.maxLength = 2000; ta.placeholder = 'اكتب اللي حصل مع العميل (هو مش بيشوفها)'; ta.value = noteDraft[b.id] || ''; ta.oninput = () => { noteDraft[b.id] = ta.value; };
    const save = async () => { const t = ta.value.trim(); if (!t) { ta.focus(); return; } delete noteDraft[b.id]; ta.value = ''; if (!await patchBooking(b, { note: t }, 'الملحوظة اتحفظت')) { noteDraft[b.id] = t; const x = $('bkNote'); if (x) x.value = t; } };
    ta.onkeydown = ev => { if (ev.key === 'Enter' && (ev.metaKey || ev.ctrlKey)) { ev.preventDefault(); save(); } };
    const row = h('div', 'bk-row'); row.append(btn('احفظ الملحوظة', save, 'b sm main'));
    QUICK.forEach(([t, st]) => row.append(btn(t, () => patchBooking(b, { note: t, ...(st && st !== b.status ? { status: st } : {}) }, 'اتسجلت'), 'b sm quick')));
    s3.append(ta, row);
  }
  const tl = h('ul', 'bk-log');
  [...(b.log || [])].reverse().forEach(x => {
    const li = h('li', x.t === 'note' ? 'note' : ''); li.innerHTML = `${x.t === 'note' ? `<p>${esc(x.text)}</p>` : `<span>${esc(logLine(x))}</span>`}<small>${esc([who(x.by), dt(x.at)].filter(Boolean).join(' · '))}</small>`;
    if (x.t === 'note' && manage && (me.role === 'owner' || x.by === me.email)) { const del = btn('✕', async () => { if (!confirm('تمسح الملحوظة دي؟')) return; try { putBooking(await api('DELETE', `/bookings/${b.id}/notes/${x.id}`)); drawBookings(); } catch (e) { toast('منفعش: ' + fail(e, ''), true); } }, 'x'); del.setAttribute('aria-label', 'امسح الملحوظة'); li.append(del); }
    tl.append(li);
  });
  if (!(b.log || []).length) tl.append(h('li', 'none', 'لسه مفيش ملحوظات.'));
  s3.append(tl);

  /* what the client asked for */
  const s4 = sec('تفاصيل الطلب');
  const url = v => /^https?:\/\//i.test(v) ? `<a href="${esc(v)}" target="_blank" rel="noopener noreferrer" dir="ltr">${esc(v)}</a>` : esc(v);
  const cf = b.came_from || {}, info = [['الخدمة', b.service], ['اللوكيشن', b.location], ['الميعاد المطلوب', [b.preferred_date, b.preferred_time].filter(Boolean).join(' · ')], ...extraOf(b), ['جه منين', fromText(b)], ['دخل من موقع', cf.ref && cf.ref !== cf.channel ? cf.ref : ''], ['أول صفحة فتحها', cf.page && cf.page !== '/' ? cf.page : '']].filter(x => x[1]);
  s4.insertAdjacentHTML('beforeend', (info.length ? `<div class="bk-grid">${info.map(([k, v]) => `<span><small>${esc(k)}</small><i>${url(String(v))}</i></span>`).join('')}</div>` : '') + (b.message ? `<p class="bk-msg">${esc(b.message)}</p>` : '') + (!info.length && !b.message ? '<p class="bk-none">مفيش تفاصيل.</p>' : ''));
  const foot = h('div', 'bk-row');
  if (manage) {
    foot.append(btn('عدّل البيانات', () => bookingForm(b)));
    const w = h('select'); w.id = 'bkWho'; w.setAttribute('aria-label', 'المسؤول'); w.add(new Option('من غير مسؤول', '')); [...new Set([...people, b.assignee_email].filter(Boolean))].forEach(p => w.add(new Option('المسؤول: ' + who(p), p))); w.value = b.assignee_email || ''; w.onchange = () => patchBooking(b, { assignee_email: w.value || null }, 'اتحفظ'); foot.append(w);
    /* the team can say where a client came from when the page could not tell (a call, a friend...) */
    const fr = h('select'); fr.id = 'bkFrom'; fr.setAttribute('aria-label', 'جه منين'); const cur = b.came_from && b.came_from.channel;
    fr.add(new Option('جه منين: ' + (cur ? chName(cur) : 'مش محدد'), cur || '')); [...new Set(TEAM_CHANNELS.concat(Object.keys(CHANNELS).filter(k => !['manual', 'unknown', 'direct'].includes(k))))].filter(k => k !== cur).forEach(k => fr.add(new Option(chName(k), k)));
    if (cur) fr.add(new Option('امسح', '-'));
    fr.onchange = () => patchBooking(b, { channel: fr.value === '-' ? null : fr.value || null }, 'اتحفظ'); foot.append(fr);
  } else if (b.assignee_email) foot.append(h('small', '', 'المسؤول: ' + who(b.assignee_email)));
  if (can('bookings_delete')) foot.append(btn('امسح الطلب', async () => {
    if (!confirm('تمسح طلب ' + b.name + ' وكل ملحوظاته نهائياً؟ مش هينفع يرجع.')) return;
    try { await api('DELETE', '/bookings/' + b.id); bookings = bookings.filter(x => x.id !== b.id); bookingOpen = null; badge(); drawBookings(); } catch (e) { toast('منفعش: ' + fail(e, ''), true); }
  }, 'b sm danger'));
  s4.append(foot);

  /* the same client's other requests */
  const others = bookings.filter(x => x.id !== b.id && digits(x.phone).length >= 7 && digits(x.phone) === digits(b.phone));
  if (others.length) { const s5 = sec('طلبات تانية لنفس العميل'); others.forEach(x => s5.append(btn(`${dt(x.created_at, { day: 'numeric', month: 'short', year: 'numeric' })} · ${x.service || 'من غير خدمة'} · ${statusName(x.status)}`, () => { bookingOpen = x.id; drawBookings(); }, 'bk-other'))); }
  return d;
}

/* add a client by hand, or correct a request */
function bookingForm(b, preset) {
  const m = modal(b ? 'تعديل بيانات ' + b.name : 'عميل جديد'), f = h('form', 'body bk-form'), v = b || preset || {}, services = [...new Set(bookings.map(x => x.service).filter(Boolean))].slice(0, 40), locs = (C.sections.rooms?.rooms || []).flatMap(r => (r.locs || []).map(l => L(l.name))).filter(Boolean);
  const one = (k, l, o = {}) => `<label>${l}${o.req ? ' *' : ''}<input name="${k}" value="${esc(v[k] || '')}" maxlength="${o.max || 200}"${o.req ? ' required' : ''}${o.type ? ` type="${o.type}"` : ''}${o.dir ? ` dir="${o.dir}"` : ''}${o.list ? ` list="${o.list}"` : ''}></label>`;
  f.innerHTML = `<div class="two">${one('name', 'الاسم', { req: 1, max: 80 })}${one('phone', 'الموبايل', { req: 1, max: 20, type: 'tel', dir: 'ltr' })}</div>
    <div class="two">${one('service', 'الخدمة', { list: 'bkSv' })}${one('location', 'اللوكيشن', { list: 'bkLc' })}</div>
    <div class="two">${one('preferred_date', 'يوم التصوير', { max: 20, type: !v.preferred_date || /^\d{4}-\d\d-\d\d$/.test(v.preferred_date) ? 'date' : 'text' })}${one('preferred_time', 'الوقت', { max: 40 })}</div>
    <label>${b ? 'رسالة العميل' : 'العميل عايز إيه'}<textarea name="message" rows="2" maxlength="1000">${esc(v.message || '')}</textarea></label>
    ${b ? '' : `<label>جه منين<select name="channel"><option value="">مش محدد</option>${TEAM_CHANNELS.map(k => `<option value="${k}">${esc(chName(k))}</option>`).join('')}</select></label>`}
    ${b ? '' : '<label>ملحوظة<textarea name="note" rows="2" maxlength="2000"></textarea></label><label>نتابعه إمتى<input type="datetime-local" name="follow_up_at"></label>'}
    <datalist id="bkSv">${services.map(s => `<option value="${esc(s)}">`).join('')}</datalist><datalist id="bkLc">${locs.map(s => `<option value="${esc(s)}">`).join('')}</datalist>
    <p class="gnote" hidden></p><button class="b main" type="submit">${b ? 'احفظ' : 'ضيف العميل'}</button>`;
  f.onsubmit = async ev => {
    ev.preventDefault(); const d = Object.fromEntries(new FormData(f)), err = f.querySelector('.gnote'), go = f.querySelector('[type=submit]');
    d.phone = d.phone.replace(/[٠-٩]/g, c => c.charCodeAt(0) - 1632).trim(); if (d.follow_up_at) d.follow_up_at = new Date(d.follow_up_at).toISOString(); if (d.channel) d.came_from = { channel: d.channel }; delete d.channel;
    if (d.name.trim().length < 2 || !/^[0-9+() -]{7,20}$/.test(d.phone)) { err.textContent = 'اكتب الاسم ورقم موبايل صحيح.'; err.hidden = false; return; }
    go.disabled = true;
    try { const row = await api(b ? 'PATCH' : 'POST', b ? '/bookings/' + b.id : '/bookings/manual', d); putBooking(row); bookingOpen = row.id; if (!b) { bookingSearch = ''; bookingKind = 'all'; bookingWho = ''; bookingFilter = 'all'; } m.close(); badge(); drawBookings(); toast(b ? 'اتحفظ' : 'العميل اتضاف'); }
    catch (e) { go.disabled = false; err.textContent = 'منفعش: ' + fail(e, ''); err.hidden = false; }
  };
  m.box.append(f); f.querySelector('input').focus();
}

function exportCsv() {
  const notes = b => (b.log || []).filter(x => x.t === 'note').map(x => dt(x.at, { day: 'numeric', month: 'numeric' }) + ' ' + who(x.by) + ': ' + x.text).join(' | ');
  const cols = [['التاريخ', b => new Date(b.created_at).toLocaleString('ar-EG')], ['الاسم', b => b.name], ['الموبايل', b => b.phone], ['الخدمة', b => b.service], ['اللوكيشن', b => b.location], ['اليوم', b => b.preferred_date], ['الوقت', b => b.preferred_time], ['الرسالة', b => b.message], ['أسئلة زيادة', b => extraOf(b).map(([a, v]) => a + ': ' + v).join(' | ')], ['الحالة', b => statusName(b.status)], ['سبب الإلغاء', b => b.lost_reason], ['السعر المتفق عليه', b => b.price], ['العربون', b => b.deposit], ['الباقي', restOf], ['جه منين', fromText], ['المتابعة الجاية', b => b.follow_up_at ? new Date(b.follow_up_at).toLocaleString('ar-EG') : ''], ['المسؤول', b => b.assignee_email], ['الملحوظات', notes]];
  /* a cell that starts like a formula is kept as plain text when Excel opens it */
  const q = v => { v = String(v == null ? '' : v); if (/^[=@\t\r]|^[+-](?![\d ()+-]*$)/.test(v)) v = "'" + v; return '"' + v.replace(/"/g, '""') + '"'; };
  const rows = [cols.map(c => q(c[0])).join(',')].concat(bookings.map(b => cols.map(c => q(c[1](b))).join(',')));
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
  ['site', 'بيانات عامة', 'رقم الواتساب والعنوان واللينكات وجوجل والتتبع، وشريط ونافذة العروض'],
  ['agencies', 'صفحة الإيجنسيز', 'كلام وصور وفورم وأسعار صفحة الإيجنسيز، وإظهارها أو إخفاؤها'],
  ['structure', 'ترتيب الأقسام', 'يضيف ويمسح ويرتّب ويخفي أقسام'],
  ['media', 'الصور والفيديوهات', 'يرفع ويمسح ملفات'],
  ['versions', 'النسخ القديمة', 'يشوف النسخ القديمة ويرجّعها']
];
const ROLE_PRESETS = {
  manager: { n: 'مدير', d: 'كل حاجة ماعدا الفريق', perms: { design: true, site: true, agencies: true, structure: true, media: true, versions: true, sections: ['*'], bookings: 'manage', bookings_delete: true } },
  content: { n: 'محرر محتوى', d: 'كلام وصور كل الأقسام', perms: { sections: ['*'], media: true, versions: true, bookings: 'none' } },
  designer: { n: 'مصمم', d: 'التصميم والصور', perms: { design: true, media: true, sections: [], bookings: 'none' } },
  desk: { n: 'مسؤول حجوزات', d: 'يدير طلبات الحجز', perms: { sections: [], bookings: 'manage' } },
  viewer: { n: 'متابع حجوزات', d: 'يشوف الطلبات بس', perms: { sections: [], bookings: 'view' } }
};
const NO_PERM = { design: 'التصميم', site: 'البيانات العامة', agencies: 'صفحة الإيجنسيز', structure: 'ترتيب الأقسام وإضافتها وإخفاؤها', media: 'الصور والفيديوهات', versions: 'النسخ القديمة', owner: 'الفريق', bookings_view: 'الحجوزات', bookings_manage: 'تغيير حالة الحجوزات', bookings_delete: 'مسح الحجوزات', first_publish: 'النشر أول مرة (صاحب الموقع بس)', owner_code: 'الأكواد الإضافية (صاحب الموقع بس)' };
function permError(msg) {
  if (msg === 'script_link') return 'فيه لينك بيبدأ بـ javascript: (أو زيه) ومينفعش يتحفظ لأنه ممكن يشغّل كود. غيّره للينك عادي يبدأ بـ https://';
  if (msg === 'no_perm:owner_code') return 'الكود (كود الهيد/البودي وقسم HTML) بيعدّله صاحب الموقع بس.';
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
    r.innerHTML = `<span class="av">${esc((a.email[0] || '?').toUpperCase())}</span><div class="mi"><b dir="ltr">${esc(a.email)}${a.user_id === me.id ? ' <small>(إنت)</small>' : ''}</b><span>${esc(permSummary(a.role, a.perms))} · ${a.totp ? '🔐 بخطوتين' : '🔓 باسورد بس'}</span></div>`;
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
      if (a.totp) { const t2 = document.createElement('button'); t2.className = 'b sm'; t2.textContent = 'ضاع موبايله';
        t2.onclick = async () => { if (!confirm('تقفل التحقق بخطوتين عند ' + a.email + '؟ هيخرج من كل الأجهزة، ويدخل بالباسورد بس لحد ما يفعّله تاني.')) return;
          try { await api('POST', '/team/admins/' + a.user_id + '/2fa-off'); toast('اتقفل عنده'); drawTeam(); } catch (err) { toast(fail(err, 'منفعش'), true); } };
        del.before(t2); }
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
  crmBox(e);
  backupBox(e);
}

/* the owner's sales CRM ("نظام المبيعات"): every new request is sent on to its leads link (server/src/crm/crm.ts) */
async function crmBox(e) {
  const box = h('section', 'group crm-box'); box.innerHTML = '<div class="gh">ربط نظام المبيعات (CRM)</div>'; e.appendChild(box);
  let s; try { s = await api('GET', '/crm'); } catch (err) { box.append(h('p', 'hint', fail(err, 'منفعش'))); return; }
  box.insertAdjacentHTML('beforeend', `<p class="hint">كل عميل يبعت فورم الحجز أو فورم الإيجنسيز بيروح لوحده للـ CRM، والطلب بيفضل هنا كمان. هات اللينك من الـ CRM: <b>الإعدادات ← استقبال العملاء</b>، فعّل الاستقبال وانسخ اللينك وحطه هنا. اللينك فيه مفتاح سري، فبيتحفظ على السيرفر بس ومحدش من الزوار يشوفه.</p>`);
  const f = h('div', 'f'); f.innerHTML = '<label>لينك استقبال العملاء في الـ CRM</label>';
  const url = document.createElement('input'); url.type = 'url'; url.dir = 'ltr'; url.placeholder = 'https://crm.carrot-production.com/api/leads/...'; url.value = s.url || ''; f.append(url);
  const chk = (label, val) => { const l = h('label', 'chk'); const c = document.createElement('input'); c.type = 'checkbox'; c.checked = val; l.append(c, ' ' + label); return [l, c]; };
  const [l1, on] = chk('ابعت كل طلب جديد للـ CRM', !!s.on), [l2, man] = chk('وكمان العملاء اللي الفريق بيضيفهم بإيده هنا', s.manual !== false);
  const row = h('div', 'bk-row');
  const save = h('button', 'b main', 'احفظ'), test = h('button', 'b', 'جرّب اللينك');
  save.onclick = async () => {
    try { s = await api('PUT', '/crm', { url: url.value.trim(), on: on.checked, manual: man.checked }); toast(s.on ? 'اتحفظ. الطلبات الجديدة هتروح للـ CRM.' : 'اتحفظ. الإرسال للـ CRM واقف.'); }
    catch (err) { toast(fail(err, 'منفعش'), true); }
  };
  test.onclick = async () => {
    if (!url.value.trim()) { toast('حط اللينك الأول.', true); return; }
    test.disabled = true;
    try { const r = await api('POST', '/crm/test', { url: url.value.trim() }); toast(r.ok ? '✅ اللينك شغال، والـ CRM جاهز يستقبل.' : '⚠️ ' + r.error, !r.ok); }
    catch (err) { toast(fail(err, 'منفعش'), true); }
    test.disabled = false;
  };
  row.append(save, test); box.append(f, l1, l2, row);
  const sent = s.sent || [];
  if (!sent.length) { box.append(h('p', 'hint', s.on ? 'لسه مفيش طلبات اتبعتت للـ CRM.' : '')); return; }
  box.append(h('p', 'hint', 'آخر الطلبات اللي اتبعتت:'));
  sent.slice(0, 10).forEach(x => {
    const r = h('div', 'crm-sent ' + (x.ok ? 'ok' : 'bad'));
    r.append(h('span', '', (x.ok ? '✅ ' : '⚠️ ') + x.name + ' · ' + ago(x.at) + (x.ok ? (x.existing ? ' · كان موجود في الـ CRM، اتسجل إنه رجع سأل' : '') : ' · ' + (x.error || 'موصلش') + (x.tries > 1 ? ' (اتجرب ' + x.tries + ' مرات)' : ''))));
    const again = h('button', 'b sm', 'جرّب تاني');
    again.onclick = async () => { again.disabled = true; try { const y = await api('POST', '/crm/send/' + x.id); toast(y.ok ? '✅ وصل الـ CRM' : '⚠️ ' + y.error, !y.ok); drawTeam(); } catch (err) { toast(fail(err, 'منفعش'), true); again.disabled = false; } };
    if (!x.ok) r.append(again);
    box.append(r);
  });
}

/* the daily database copies on the server, and whether the off-server copy is working (owners only) */
async function backupBox(e) {
  const box = h('section', 'group bk-backup'); box.innerHTML = '<div class="gh">النسخ الاحتياطي</div>'; e.appendChild(box);
  let r; try { r = await api('GET', '/backup'); } catch (err) { box.append(h('p', 'hint', fail(err, 'منفعش نجيب النسخ'))); return; }
  const o = r.offsite || {}, ago_ = o.at ? ago(o.at) : '';
  const st = h('p', 'bk-offsite ' + (o.ok ? 'ok' : o.failed ? 'bad' : 'off'));
  st.textContent = o.ok ? `✅ نسخة بره السيرفر شغالة: آخر نسخة اتبعتت ${ago_}${o.remote ? ' (' + o.remote + ')' : ''}.`
    : o.failed ? `⚠️ آخر محاولة نسخ بره السيرفر فشلت ${ago_}. اتأكد إن ربط Google Drive لسه شغال (الخطوات في docs/backend-setup.md).`
    : 'ℹ️ النسخة بره السيرفر (Google Drive) لسه متفعلتش. لحد ما تتفعل، نزّل نسخة من هنا كل أسبوع واحفظها عندك.';
  box.append(st);
  if (o.ok && o.at && Date.now() - new Date(o.at) > 2 * 864e5) { st.className = 'bk-offsite bad'; st.textContent = `⚠️ آخر نسخة بره السيرفر من ${ago_}، المفروض كل يوم.`; }
  if (!r.db.length) { box.append(h('p', 'hint', 'لسه مفيش نسخ من قاعدة البيانات على السيرفر.')); return; }
  box.append(h('p', 'hint', `السيرفر بيعمل نسخة من قاعدة البيانات (الحجوزات، كلام الموقع، الفريق) كل يوم، وبيحتفظ بآخر 14. الصور والفيديوهات مش جوه الملف ده.`));
  const list = h('div', 'bk-row');
  r.db.slice(0, 5).forEach((f, i) => { const a = h('a', 'b sm' + (i ? '' : ' main'), (i ? '' : '⬇️ ') + new Date(f.at).toLocaleDateString('ar-EG', { weekday: 'short', day: 'numeric', month: 'short' }) + ' · ' + (f.size / 1048576).toFixed(1) + ' MB'); a.href = '/api/backup/' + encodeURIComponent(f.name); a.download = f.name; list.append(a); });
  box.append(list);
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
