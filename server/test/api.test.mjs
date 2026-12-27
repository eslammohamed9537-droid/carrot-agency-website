// End-to-end test of the API against a running server and an EMPTY database.
//   API=http://localhost:3100 DATABASE_URL=... node --test test/
// It uses the console tool to make the first owner, then walks through the team,
// permissions, content, versions, bookings, live updates and media.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { createHmac } from 'node:crypto';

const API = process.env.API || 'http://localhost:3100';
const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');

/* a tiny client that keeps its own login cookie */
function client() {
  let cookie = '';
  const call = async (method, p, body, extra = {}) => {
    const headers = { ...(cookie ? { cookie } : {}), ...(extra.headers || {}) };
    let payload = body;
    if (body !== undefined && !(body instanceof FormData)) { headers['content-type'] = 'application/json'; payload = JSON.stringify(body); }
    const r = await fetch(API + p, { method, headers, body: payload });
    const sc = r.headers.getSetCookie().find(c => c.startsWith('carrot_session=')); if (sc) cookie = sc.split(';')[0];
    const text = await r.text(); let data = text; try { data = JSON.parse(text); } catch {}
    return { status: r.status, data };
  };
  return { call, get cookie() { return cookie; }, set cookie(v) { cookie = v; } };
}
const tokenOf = link => new URL(link).searchParams.get('invite') || new URL(link).searchParams.get('reset');
const base = { site: { brand: 'C', title: { ar: 'عنوان', en: 'Title' } }, theme: { carrot: '#f00' }, order: ['services', 'faq'], sections: { services: { visible: true, title: { ar: 'S' } }, faq: { visible: true, title: { ar: 'F' } } } };
const clone = o => JSON.parse(JSON.stringify(o));

const owner = client(), writer = client(), desk = client(), anon = client();
let writerId, deskId;

test('first owner comes from the console invite', async () => {
  const out = execFileSync('node', ['dist/cli.js', 'invite-owner', 'Owner@Test.local', API], { cwd: root, env: process.env }).toString();
  const link = out.match(/https?:\/\/\S+/)[0];
  assert.match(link, /admin\.html\?invite=/);
  const info = await anon.call('GET', '/api/auth/invite/' + tokenOf(link));
  assert.equal(info.data.email, 'owner@test.local');
  assert.equal((await owner.call('POST', '/api/auth/join', { token: tokenOf(link), password: 'short' })).status, 400, 'weak password refused');
  assert.equal((await owner.call('POST', '/api/auth/join', { token: tokenOf(link), password: 'owner-pass-123' })).status, 200);
  const me = await owner.call('GET', '/api/auth/me');
  assert.equal(me.data.role, 'owner');
  assert.equal((await anon.call('POST', '/api/auth/join', { token: tokenOf(link), password: 'again-pass-123' })).status, 404, 'invite link works once');
});

test('login: wrong password, unknown email, right password', async () => {
  const c = client();
  assert.equal((await c.call('POST', '/api/auth/login', { email: 'owner@test.local', password: 'nope-nope-nope' })).status, 401);
  assert.equal((await c.call('POST', '/api/auth/login', { email: 'ghost@test.local', password: 'nope-nope-nope' })).status, 401);
  assert.equal((await c.call('POST', '/api/auth/login', { email: 'OWNER@test.local', password: 'owner-pass-123' })).status, 200);
  assert.equal((await c.call('GET', '/api/auth/me')).status, 200);
  await c.call('POST', '/api/auth/logout'); c.cookie = '';
  assert.equal((await c.call('GET', '/api/auth/me')).status, 401);
  const forged = client(); forged.cookie = 'carrot_session=' + Buffer.from('{"uid":"x","v":0,"exp":9999999999999}').toString('base64url') + '.fake';
  assert.equal((await forged.call('GET', '/api/team')).status, 401, 'forged cookie refused');
});

test('signed-out visitors get nothing private', async () => {
  for (const p of ['/api/content', '/api/team', '/api/bookings', '/api/versions', '/api/media'])
    assert.equal((await anon.call('GET', p)).status, 401, p);
});

test('only the owner can publish the first time', async () => {
  assert.equal((await owner.call('PUT', '/api/content', { content: { nope: 1 } })).status, 400, 'bad shape refused');
  const r = await owner.call('PUT', '/api/content', { content: base });
  assert.equal(r.status, 200);
  const js = await (await fetch(API + '/content.js')).text();
  assert.match(js, /^window\.CONTENT = \{"site"/);
  const html = await (await fetch(API + '/')).text();
  assert.match(html, /<title>عنوان<\/title>/, 'SEO title comes from the content');
});

test('owner invites a writer and a bookings desk', async () => {
  const w = await owner.call('POST', '/api/team/invites', { email: 'writer@test.local', perms: { sections: ['services'], media: true, design: 'yes', evil: true } });
  const d = await owner.call('POST', '/api/team/invites', { email: 'desk@test.local', perms: { bookings: 'view' } });
  assert.equal(w.status, 201); assert.equal(d.status, 201);
  const team = await owner.call('GET', '/api/team');
  const inv = team.data.invites.find(i => i.email === 'writer@test.local');
  assert.deepEqual(inv.perms, { sections: ['services'], media: true, bookings: 'none' }, 'unknown or wrong-typed permissions dropped');
  assert.equal((await writer.call('POST', '/api/auth/join', { token: w.data.token, password: 'writer-pass-1' })).status, 200);
  assert.equal((await desk.call('POST', '/api/auth/join', { token: d.data.token, password: 'desk-pass-123' })).status, 200);
  writerId = (await writer.call('GET', '/api/auth/me')).data.id; deskId = (await desk.call('GET', '/api/auth/me')).data.id;
  assert.equal((await writer.call('GET', '/api/team')).status, 403, 'members cannot see the team');
  assert.equal((await writer.call('POST', '/api/team/invites', { email: 'evil@test.local', role: 'owner' })).status, 403, 'members cannot invite');
});

test('writer edits only what they may', async () => {
  const now = async () => (await writer.call('GET', '/api/content')).data.content;
  const put = c => writer.call('PUT', '/api/content', { content: c });
  let c = await now(); c.sections.services.title = { ar: 'S2' };
  assert.equal((await put(c)).status, 200, 'allowed section');
  c = await now(); c.sections.faq.title = { ar: 'F2' };
  assert.deepEqual([(await put(c)).data.message], ['no_perm:section:faq']);
  c = await now(); c.theme.carrot = '#0f0';
  assert.equal((await put(c)).data.message, 'no_perm:design');
  c = await now(); c.site.brand = 'X';
  assert.equal((await put(c)).data.message, 'no_perm:site');
  c = await now(); c.order = ['faq', 'services'];
  assert.equal((await put(c)).data.message, 'no_perm:structure');
  c = await now(); c.sections.services.visible = false;
  assert.equal((await put(c)).data.message, 'no_perm:structure', 'hiding is structure');
  c = await now(); c.sections['block-1'] = { type: 'block' };
  assert.equal((await put(c)).data.message, 'no_perm:structure', 'adding is structure');
  c = await now(); c = { ...c, extra: 1 };
  assert.equal((await put(c)).data.message, 'no_perm:structure', 'new top-level keys are structure');
  assert.equal((await writer.call('GET', '/api/versions')).status, 403);
  assert.equal((await desk.call('PUT', '/api/content', { content: await now() })).status, 200, 'saving unchanged content is fine');
  c = await now(); c.sections.services.title = { ar: 'S3' };
  assert.equal((await desk.call('PUT', '/api/content', { content: c })).status, 403, 'desk cannot edit content');
});

test('interface words count as site data; extra code is owner-only', async () => {
  const now = async c => (await c.call('GET', '/api/content')).data.content;
  let c = await now(writer); c.ui = { f_name: { ar: 'اسمك', en: '' } };
  assert.equal((await writer.call('PUT', '/api/content', { content: c })).data.message, 'no_perm:site', 'writer has no site permission');
  c = await now(owner); c.ui = { f_name: { ar: 'اسمك', en: '' } }; c.site.headCode = '<script>1</script>';
  assert.equal((await owner.call('PUT', '/api/content', { content: c })).status, 200, 'owner sets words and code');
  assert.equal((await owner.call('PUT', '/api/content', { content: { ...c, ui: 'bad' } })).status, 400);
  const m = await owner.call('POST', '/api/team/invites', { email: 'site@test.local', perms: { site: true } });
  const siteUser = client(); await siteUser.call('POST', '/api/auth/join', { token: m.data.token, password: 'site-pass-123' });
  c = await now(siteUser); c.ui.f_name.ar = 'الاسم بالكامل';
  assert.equal((await siteUser.call('PUT', '/api/content', { content: c })).status, 200, 'site permission edits the words');
  c = await now(siteUser); c.site.bodyCode = '<script>evil()</script>';
  assert.equal((await siteUser.call('PUT', '/api/content', { content: c })).data.message, 'no_perm:owner_code', 'but not the code');
  /* the agencies page has its own permission */
  c = await now(siteUser); c.site.agencies = { ...(c.site.agencies || {}), title: { ar: 'إيجنسيز' } };
  assert.equal((await siteUser.call('PUT', '/api/content', { content: c })).data.message, 'no_perm:agencies', 'site permission does not cover the agencies page');
  const ag = await owner.call('POST', '/api/team/invites', { email: 'ag@test.local', perms: { agencies: true } });
  assert.equal((await owner.call('GET', '/api/team')).data.invites.find(i => i.email === 'ag@test.local').perms.agencies, true, 'agencies kept as a permission');
  const agUser = client(); await agUser.call('POST', '/api/auth/join', { token: ag.data.token, password: 'ag-pass-1234' });
  c = await now(agUser); c.site.agencies = { ...(c.site.agencies || {}), title: { ar: 'إيجنسيز' } };
  assert.equal((await agUser.call('PUT', '/api/content', { content: c })).status, 200, 'agencies permission edits the page');
  c = await now(agUser); c.site.brand = 'Y';
  assert.equal((await agUser.call('PUT', '/api/content', { content: c })).data.message, 'no_perm:site', 'but not the rest of the site data');
});

test('versions keep the previous content', async () => {
  const list = await owner.call('GET', '/api/versions');
  assert.ok(list.data.length >= 2);
  const v = await owner.call('GET', '/api/versions/' + list.data[list.data.length - 1].id);
  assert.deepEqual(v.data.content.sections.services.title, { ar: 'S' });
});

test('booking form: validation, honeypot, per-phone limit', async () => {
  assert.equal((await anon.call('POST', '/api/bookings', { name: 'A', phone: '1' })).status, 400);
  assert.equal((await anon.call('POST', '/api/bookings', { name: 'Bot', phone: '01000000000', website: 'x' })).status, 201);
  for (let i = 0; i < 3; i++) assert.equal((await anon.call('POST', '/api/bookings', { name: 'Mona', phone: '01011112222', service: 'Reels', preferred_date: '2026-12-01', extra: i ? undefined : { 'عدد الأشخاص': '3', ['x'.repeat(300)]: 'y'.repeat(3000), bad: { nested: 1 } } })).status, 201);
  assert.equal((await anon.call('POST', '/api/bookings', { name: 'Hany', phone: '01033334444', came_from: { channel: 'فيسبوك', utm_campaign: 'dec', evil: 'x', ref: 5 } })).status, 201);
  assert.equal((await anon.call('POST', '/api/bookings', { name: 'Mona', phone: '01011112222' })).status, 429, '4th from the same phone in an hour');
});

test('security: page code only from owners, no script links, small public bodies, real push services only', async () => {
  const b = await owner.call('POST', '/api/team/invites', { email: 'builder@test.local', perms: { structure: true, site: true, sections: ['*'] } });
  const builder = client();
  assert.equal((await builder.call('POST', '/api/auth/join', { token: b.data.token, password: 'builder-pass-1' })).status, 200);
  const now = async () => (await owner.call('GET', '/api/content')).data.content;
  const put = (who, c) => who.call('PUT', '/api/content', { content: c });
  /* a member who may add and edit sections still cannot put code into the page */
  let c = await now(); c.sections['html-1'] = { type: 'html', visible: true, title: { ar: 'H' }, code: { ar: '<img src=x onerror=alert(1)>' } }; c.order.push('html-1');
  assert.equal((await put(builder, c)).data.message, 'no_perm:owner_code', 'new html section with code');
  c.sections['html-1'].code = { ar: '' };
  assert.equal((await put(builder, c)).status, 200, 'an empty html section is fine');
  c = await now(); c.sections['html-1'].code = { ar: '<b>x</b>' };
  assert.equal((await put(builder, c)).data.message, 'no_perm:owner_code', 'editing html code');
  assert.equal((await put(owner, c)).status, 200, 'the owner can');
  c = await now(); c.sections['html-1'].title = { ar: 'H2' };
  assert.equal((await put(builder, c)).status, 200, 'the title of that section is still editable');
  c = await now(); c.sections.faq.type = 'html'; c.sections.faq.code = { ar: '<svg onload=alert(1)>' };
  assert.equal((await put(builder, c)).data.message, 'no_perm:owner_code', 'turning a section into html');
  /* links that run code when clicked */
  for (const bad of ['javascript:alert(1)', ' JaVa\tScRiPt:fetch(1)', 'data:text/html,<script>1</script>']) {
    c = await now(); c.site.footerLinks = [{ label: { ar: 'x' }, link: bad }];
    assert.equal((await put(builder, c)).data.message, 'script_link', bad);
    assert.equal((await put(owner, c)).data.message, 'script_link', 'owners too: ' + bad);
  }
  c = await now(); c.site.footerLinks = [{ label: { ar: 'x' }, link: 'https://example.com/javascript:ok' }];
  assert.equal((await put(builder, c)).status, 200, 'a normal link');
  /* big bodies only from signed-in people */
  const big = JSON.stringify({ name: 'Big Body', phone: '01000000000', message: 'x'.repeat(2_000_000) });
  assert.equal((await fetch(API + '/api/bookings', { method: 'POST', headers: { 'content-type': 'application/json' }, body: big })).status, 413, 'public 2 MB body refused');
  assert.equal((await fetch(API + '/api/media/part?id=' + 'ef'.repeat(12) + '&at=0', { method: 'POST', body: Buffer.alloc(1000) })).status, 401, 'pieces need a session before they are read');
  /* notifications go to browser push services only */
  const keys = { p256dh: 'BOr' + 'a'.repeat(80), auth: 'abcdefghijklmnop' };
  assert.equal((await owner.call('POST', '/api/push/subscribe', { endpoint: 'https://evil.example/hook', keys })).status, 400);
  assert.equal((await owner.call('POST', '/api/push/subscribe', { endpoint: 'https://fcm.googleapis.com.evil.example/x', keys })).status, 400);
  /* someone removed stops getting live requests */
  const bid = (await builder.call('GET', '/api/auth/me')).data.id;
  assert.equal((await owner.call('PATCH', '/api/team/admins/' + bid, { perms: { bookings: 'view' } })).status, 200);
  const ctl = new AbortController(), r = await fetch(API + '/api/bookings/stream', { headers: { cookie: builder.cookie }, signal: ctl.signal });
  assert.equal(r.status, 200);
  assert.equal((await owner.call('DELETE', '/api/team/admins/' + bid)).status, 204);
  const reader = r.body.getReader(), t0 = Date.now(); let done = false;
  while (!done && Date.now() - t0 < 5000) done = (await reader.read()).done;
  ctl.abort();
  assert.equal(done, true, 'the stream closed after the removal');
  c = await now(); delete c.sections['html-1']; c.order = c.order.filter(x => x !== 'html-1'); c.site.footerLinks = [];
  assert.equal((await put(owner, c)).status, 200);
});

test('bookings: view, manage, delete, live stream', async () => {
  const list = await desk.call('GET', '/api/bookings');
  assert.equal(list.data.length, 4, 'honeypot booking was not stored');
  assert.deepEqual(list.data.find(b => b.name === 'Hany').came_from, { channel: 'فيسبوك', utm_campaign: 'dec' }, 'only known source keys, text only');
  const withExtra = list.data.find(b => b.extra);
  assert.equal(withExtra.extra['عدد الأشخاص'], '3', 'extra answers kept');
  assert.ok(Object.keys(withExtra.extra).every(k => k.length <= 100) && Object.values(withExtra.extra).every(v => typeof v === 'string' && v.length <= 1000), 'extra answers trimmed, objects dropped');
  assert.equal((await writer.call('GET', '/api/bookings')).status, 403);
  assert.equal((await desk.call('PATCH', '/api/bookings/' + list.data[0].id, { status: 'done' })).status, 403, 'view cannot change');

  /* open the live stream as the desk, then change a booking as the owner */
  const ctl = new AbortController();
  const r = await fetch(API + '/api/bookings/stream', { headers: { cookie: desk.cookie }, signal: ctl.signal });
  assert.equal(r.status, 200);
  const reader = r.body.getReader(); let got = '';
  const upd = await owner.call('PATCH', '/api/bookings/' + list.data[0].id, { status: 'confirmed', note: 'call at 5' });
  assert.deepEqual(upd.data.log.map(e => e.t), ['status', 'note']);
  assert.equal(upd.data.handled_by_email, 'owner@test.local');
  while (!/confirmed/.test(got)) got += new TextDecoder().decode((await reader.read()).value);
  ctl.abort();
  assert.match(got, /"type":"update"/);

  assert.equal((await owner.call('PATCH', '/api/team/admins/' + deskId, { perms: { bookings: 'manage', bookings_delete: true } })).status, 200);
  assert.equal((await desk.call('PATCH', '/api/bookings/' + list.data[1].id, { status: 'bogus' })).status, 400);
  assert.equal((await desk.call('DELETE', '/api/bookings/' + list.data[1].id)).status, 204, 'desk deletes after the upgrade');
});

test('bookings: follow-up, responsible person, history, manual requests', async () => {
  assert.equal((await anon.call('POST', '/api/bookings/manual', { name: 'Ali', phone: '01055556666' })).status, 401);
  assert.equal((await writer.call('POST', '/api/bookings/manual', { name: 'Ali', phone: '01055556666' })).status, 403);
  assert.equal((await desk.call('POST', '/api/bookings/manual', { name: 'A', phone: '1' })).status, 400);
  const at = new Date(Date.now() + 864e5).toISOString();
  const b = (await desk.call('POST', '/api/bookings/manual', { name: 'Ali', phone: '01055556666', note: 'called us', follow_up_at: at })).data;
  assert.equal(b.source, 'manual'); assert.equal(b.follow_up_at, at); assert.deepEqual(b.log.map(e => e.t), ['created', 'note']);
  const people = (await desk.call('GET', '/api/bookings/people')).data;
  assert.ok(people.includes('owner@test.local') && !people.includes('writer@test.local'));
  const P = (c, body) => c.call('PATCH', '/api/bookings/' + b.id, body);
  assert.equal((await P(desk, { assignee_email: 'nobody@test.local' })).status, 400);
  assert.equal((await P(desk, { follow_up_at: 'soon' })).status, 400);
  assert.equal((await P(desk, { phone: 'x' })).status, 400);
  let r = (await P(owner, { assignee_email: 'owner@test.local', status: 'no_answer', name: 'Aly', note: 'try again' })).data;
  assert.deepEqual(r.log.slice(2).map(e => e.t), ['edit', 'status', 'assign', 'note']); assert.equal(r.name, 'Aly');
  /* notes written at the same moment are all kept */
  await Promise.all([1, 2, 3, 4].map(i => P(i % 2 ? owner : desk, { note: 'n' + i })));
  r = (await owner.call('GET', '/api/bookings')).data.find(x => x.id === b.id);
  assert.equal(r.log.filter(e => /^n\d$/.test(e.text)).length, 4);
  const ownersNote = r.log.find(e => e.text === 'try again').id, deskNote = r.log.find(e => e.text === 'called us').id;
  assert.equal((await desk.call('DELETE', `/api/bookings/${b.id}/notes/${ownersNote}`)).status, 403, 'not your note');
  assert.equal((await owner.call('DELETE', `/api/bookings/${b.id}/notes/${deskNote}`)).status, 200);
  r = (await P(desk, { status: 'done' })).data;
  assert.equal(r.follow_up_at, null, 'a finished request needs no follow-up');
  /* why it was lost, and where the client came from */
  r = (await P(desk, { status: 'cancelled', lost_reason: 'السعر' })).data;
  assert.equal(r.lost_reason, 'السعر'); assert.equal(r.log.at(-1).t, 'lost');
  assert.equal((await P(desk, { lost_reason: 'x'.repeat(300) })).status, 400);
  r = (await P(desk, { channel: 'مكالمة' })).data;
  assert.equal(r.came_from.channel, 'مكالمة'); assert.equal(r.log.at(-1).t, 'from');
  r = (await P(desk, { channel: null })).data; assert.equal(r.came_from, null);
  /* agreed price and deposit */
  r = (await P(desk, { price: '2,500', deposit: 1000 })).data;
  assert.equal(r.price, 2500); assert.equal(r.deposit, 1000); assert.deepEqual(r.log.slice(-2).map(e => e.t), ['price', 'deposit']);
  assert.equal((await P(desk, { price: -5 })).status, 400); assert.equal((await P(desk, { deposit: 'abc' })).status, 400);
  r = (await P(desk, { price: null })).data; assert.equal(r.price, null); assert.equal(r.deposit, 1000);
  assert.equal((await owner.call('DELETE', '/api/bookings/' + b.id)).status, 204);
});

test('push notifications: key, subscribe, test, unsubscribe', async () => {
  const k = await desk.call('GET', '/api/push/key');
  assert.equal(k.status, 200); assert.ok(/^[A-Za-z0-9_-]{80,}$/.test(k.data.key), 'keys made on start');
  assert.equal((await owner.call('GET', '/api/push/key')).data.key, k.data.key, 'the same keys for everyone');
  assert.equal((await writer.call('GET', '/api/push/key')).status, 403, 'no bookings, no notifications');
  assert.equal((await anon.call('POST', '/api/push/subscribe', {})).status, 401);
  const sub = { endpoint: 'https://127.0.0.1:9/push/abc', keys: { p256dh: 'BNcRdreALRFXTkOOUHK1EtK2wtaz5Ry4YfYCA_0QTpQtUbVlUls0VJXg7A8u-Ts1XbjhazAkj7I99e8QcYP7DkM', auth: 'tBHItJI5svbpez7KI4CCXg' } };
  assert.equal((await desk.call('POST', '/api/push/subscribe', { endpoint: 'http://x', keys: sub.keys })).status, 400);
  assert.equal((await desk.call('POST', '/api/push/subscribe', sub)).status, 200);
  assert.equal((await owner.call('POST', '/api/push/subscribe', sub)).status, 200, 'the same browser, someone else signed in');
  assert.equal((await owner.call('POST', '/api/push/test')).status, 200);
  assert.equal((await desk.call('POST', '/api/push/unsubscribe', sub)).status, 200);
  assert.equal((await owner.call('POST', '/api/push/unsubscribe', sub)).status, 200);
});

test('media: upload, list, refuse wrong types, delete', async () => {
  const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64');
  const form = () => { const f = new FormData(); f.append('file', new Blob([png], { type: 'image/png' }), 'My Photo!.png'); return f; };
  assert.equal((await desk.call('POST', '/api/media?kind=img', form())).status, 403, 'no media permission');
  const up = await writer.call('POST', '/api/media?kind=img', form());
  assert.equal(up.status, 201); assert.match(up.data.url, /^media\/img\/[a-z0-9]+-my-photo\.png$/);
  assert.equal((await fetch(API + '/' + up.data.url)).status, 200, 'served publicly');
  const bad = new FormData(); bad.append('file', new Blob(['<script>'], { type: 'text/html' }), 'x.html');
  assert.equal((await writer.call('POST', '/api/media?kind=img', bad)).status, 400);
  assert.ok((await writer.call('GET', '/api/media')).data.some(f => f.url === up.data.url));
  assert.equal((await writer.call('DELETE', '/api/media?path=' + encodeURIComponent('../../etc/passwd'))).status, 400);
  assert.equal((await writer.call('DELETE', '/api/media?path=' + encodeURIComponent(up.data.path))).status, 204);
});

test('media: big files arrive in pieces, in order, and only as pictures or videos', async () => {
  const id = 'ab'.repeat(12), bytes = Buffer.from('0123456789'.repeat(1000));
  const part = (who, at, buf, pid = id) => fetch(API + `/api/media/part?id=${pid}&at=${at}`, { method: 'POST', headers: { cookie: who.cookie, 'content-type': 'application/octet-stream' }, body: buf });
  assert.equal((await part(desk, 0, bytes.subarray(0, 4000))).status, 403, 'needs the media permission');
  assert.equal((await part(writer, 0, bytes.subarray(0, 4000), '../x')).status, 400, 'bad id');
  assert.equal((await part(writer, 0, bytes.subarray(0, 4000))).status, 200);
  const twice = await part(writer, 0, bytes.subarray(0, 4000));
  assert.equal(twice.status, 409, 'a repeated piece is not added again'); assert.equal((await twice.json()).have, 4000);
  assert.equal((await part(writer, 4000, bytes.subarray(4000))).status, 200);
  assert.equal((await writer.call('POST', '/api/media/part/done', { id, kind: 'video', name: 'Big Reel.mp4', type: 'video/mp4', size: 9999 })).data.message, 'part_size');
  const done = await writer.call('POST', '/api/media/part/done', { id, kind: 'video', name: 'Big Reel.mp4', type: 'video/mp4', size: bytes.length });
  assert.equal(done.status, 200); assert.match(done.data.url, /^media\/video\/[a-z0-9]+-big-reel\.mp4$/);
  const got = await fetch(API + '/' + done.data.url); assert.equal(Buffer.from(await got.arrayBuffer()).equals(bytes), true, 'the pieces joined back exactly');
  const id2 = 'cd'.repeat(12);
  assert.equal((await part(writer, 0, Buffer.from('<script>alert(1)</script>'), id2)).status, 200);
  assert.equal((await writer.call('POST', '/api/media/part/done', { id: id2, kind: 'img', name: 'x.html', type: 'text/html', size: 25 })).data.message, 'bad_file_type');
  await writer.call('DELETE', '/api/media?path=' + encodeURIComponent(done.data.path));
});

test('team: last owner kept, removal ends sessions, reset links, password change', async () => {
  const meId = (await owner.call('GET', '/api/auth/me')).data.id;
  assert.equal((await owner.call('PATCH', '/api/team/admins/' + meId, { role: 'member' })).data.message, 'last_owner');
  assert.equal((await owner.call('DELETE', '/api/team/admins/' + meId)).data.message, 'last_owner');

  const reset = await owner.call('POST', '/api/team/admins/' + writerId + '/reset');
  const fresh = client();
  assert.equal((await fresh.call('POST', '/api/auth/reset', { token: reset.data.token, password: 'writer-new-pass' })).status, 200);
  assert.equal((await writer.call('GET', '/api/auth/me')).status, 401, 'old session ends after a reset');
  assert.equal((await fresh.call('GET', '/api/auth/me')).status, 200);

  assert.equal((await owner.call('DELETE', '/api/team/admins/' + writerId)).status, 204);
  assert.equal((await fresh.call('GET', '/api/content')).status, 401, 'removed member is out at once');
  const again = client();
  assert.equal((await again.call('POST', '/api/auth/login', { email: 'writer@test.local', password: 'writer-new-pass' })).data.message, 'not_admin');

  assert.equal((await desk.call('POST', '/api/auth/password', { current: 'wrong-wrong', next: 'desk-pass-456' })).status, 400);
  assert.equal((await desk.call('POST', '/api/auth/password', { current: 'desk-pass-123', next: 'desk-pass-456' })).status, 200);
  assert.equal((await desk.call('GET', '/api/auth/me')).status, 200, 'still signed in on this device');
});

test('database copies: owners only', async () => {
  const r = await owner.call('GET', '/api/backup');
  assert.equal(r.status, 200); assert.equal(r.data.db[0].name, 'carrot-2026-12-08.sql.gz'); assert.equal(r.data.offsite.ok, true);
  assert.equal((await desk.call('GET', '/api/backup')).status, 403);
  assert.equal((await anon.call('GET', '/api/backup')).status, 401);
  assert.equal((await owner.call('GET', '/api/backup/..%2F.env')).status, 404);
  const f = await owner.call('GET', '/api/backup/carrot-2026-12-08.sql.gz');
  assert.equal(f.status, 200); assert.equal(f.data, 'fake dump');
});

test('sales CRM: owner sets the link, new requests are sent on, failures can be sent again', async () => {
  const http = await import('node:http');
  const got = []; let down = true;
  const crm = http.createServer((req, res) => {
    const ok = req.url.startsWith('/api/leads/good~');
    if (req.method === 'GET') { res.writeHead(ok ? 200 : 404, { 'content-type': 'application/json' }); res.end(JSON.stringify({ ok })); return; }
    let body = ''; req.on('data', c => body += c); req.on('end', () => {
      const lead = JSON.parse(body);
      if (lead.phone === '01099990000' && down) { down = false; res.writeHead(503); res.end('{"ok":false}'); return; }
      got.push(lead); res.writeHead(200, { 'content-type': 'application/json' }); res.end(JSON.stringify({ ok: true, clientId: got.length }));
    });
  });
  await new Promise(r => crm.listen(3199, '127.0.0.1', r));
  const good = 'http://127.0.0.1:3199/api/leads/good~0123456789abcdef', wait = () => new Promise(r => setTimeout(r, 400));
  try {
    assert.equal((await desk.call('GET', '/api/crm')).status, 403, 'owners only');
    assert.equal((await anon.call('GET', '/api/crm')).status, 401);
    assert.equal((await owner.call('PUT', '/api/crm', { url: 'ftp://x', on: true })).data.message, 'bad_crm_url');
    assert.equal((await owner.call('PUT', '/api/crm', { on: true })).data.message, 'bad_crm_url', 'cannot switch on without a link');
    assert.equal((await owner.call('POST', '/api/crm/test', { url: 'http://127.0.0.1:3199/api/leads/bad~0123456789abcdef' })).data.ok, false);
    assert.equal((await owner.call('POST', '/api/crm/test', { url: good })).data.ok, true, 'test does not add a client');
    assert.equal(got.length, 0);

    /* switched off: nothing is sent */
    await owner.call('PUT', '/api/crm', { url: good, on: false });
    const ip = { headers: { 'x-forwarded-for': '10.20.30.40' } };
    await anon.call('POST', '/api/bookings', { name: 'Off Test', phone: '01055550000' }, ip); await wait();
    assert.equal(got.length, 0);

    assert.equal((await owner.call('PUT', '/api/crm', { on: true })).data.on, true);
    assert.equal((await anon.call('POST', '/api/bookings', { name: 'سارة', phone: '01011112222', service: 'بودكاست', location: 'لوكيشن 3', preferred_date: '2026-12-20', message: 'عايزة أصور', extra: { 'الإيميل': 'sara@x.com' }, came_from: { channel: 'facebook', utm_medium: 'paid', utm_campaign: 'dec' } }, ip)).status, 201);
    await wait();
    assert.equal(got.length, 1);
    const l = got[0];
    assert.equal(l.name, 'سارة'); assert.equal(l.phone, '01011112222'); assert.equal(l.service, 'بودكاست'); assert.equal(l.email, 'sara@x.com');
    assert.equal(l.source, 'الموقع · Facebook Ads'); assert.equal(l.campaign, 'dec');
    assert.match(l.notes, /لوكيشن 3/); assert.match(l.notes, /2026-12-20/); assert.match(l.notes, /عايزة أصور/); assert.match(l.notes, /رقم الطلب في الموقع: #\d+/);

    /* agency requests are marked apart */
    await anon.call('POST', '/api/bookings', { name: 'Agency X', phone: '01033334444', service: 'عضوية إيجنسي · Gold', extra: { 'اسم الإيجنسي': 'X Media' } }, ip); await wait();
    const ag = got.at(-1);
    assert.equal(ag.service, 'عضوية إيجنسي'); assert.equal(ag.source, 'صفحة الإيجنسيز');
    assert.match(ag.notes, /طلب عضوية إيجنسي/); assert.match(ag.notes, /الباقة: Gold/); assert.match(ag.notes, /X Media/);

    /* the CRM was down: recorded as failed, then sent again by hand */
    await owner.call('POST', '/api/bookings/manual', { name: 'Walk In', phone: '01099990000' }); await wait();
    let s = (await owner.call('GET', '/api/crm')).data;
    assert.equal(s.sent[0].ok, false); assert.equal(s.sent[0].name, 'Walk In'); assert.equal(s.sent[1].ok, true);
    const again = await owner.call('POST', '/api/crm/send/' + s.sent[0].id);
    assert.equal(again.data.ok, true); assert.match(got.at(-1).notes, /بإيد الفريق/);
    s = (await owner.call('GET', '/api/crm')).data;
    assert.equal(s.sent.filter(x => x.name === 'Walk In').length, 1, 'one line per request');

    /* manual requests can be left out */
    await owner.call('PUT', '/api/crm', { manual: false });
    const n = got.length; await owner.call('POST', '/api/bookings/manual', { name: 'Not Sent', phone: '01088880000' }); await wait();
    assert.equal(got.length, n);
    await owner.call('PUT', '/api/crm', { on: false });
  } finally { crm.close(); }
});

/* last: it uses up this address's login tries */
test('rate limits: a made-up Cloudflare header from outside Cloudflare changes nothing', async () => {
  const { fromCloudflare } = await import('../dist/common/real-ip.js');
  assert.equal(fromCloudflare('104.16.1.1'), true); assert.equal(fromCloudflare('::ffff:172.64.0.9'), true); assert.equal(fromCloudflare('2606:4700::1'), true);
  assert.equal(fromCloudflare('127.0.0.1'), false); assert.equal(fromCloudflare('41.33.1.1'), false); assert.equal(fromCloudflare('nonsense'), false);
  /* the test calls come from 127.0.0.1, so a fake header must not give each call a fresh address */
  let refused = false;
  for (let i = 0; i < 12 && !refused; i++) {
    const r = await fetch(API + '/api/auth/login', { method: 'POST', headers: { 'content-type': 'application/json', 'cf-connecting-ip': '9.9.9.' + i }, body: JSON.stringify({ email: 'nobody@test.local', password: 'x'.repeat(8) }) });
    refused = r.status === 429;
  }
  assert.equal(refused, true, 'still limited');
});

/* the code an authenticator app would show, worked out on its own here */
function appCode(secret, shift = 0) {
  let bits = ''; for (const c of secret) bits += 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567'.indexOf(c).toString(2).padStart(5, '0');
  const key = Buffer.from(bits.match(/.{8}/g).map(x => parseInt(x, 2))), n = Buffer.alloc(8); n.writeBigUInt64BE(BigInt(Math.floor(Date.now() / 30000) + shift));
  const h = createHmac('sha1', key).update(n).digest(), o = h[19] & 15; return String((h.readUInt32BE(o) & 0x7fffffff) % 1e6).padStart(6, '0');
}
/* each visitor gets an address of their own, so the per-address limit does not hide what is tested */
let ipn = 0; const from = () => ({ headers: { 'x-forwarded-for': '203.0.113.' + (++ipn) } });

test('requests: changes only from this site, the dashboard page is locked down', async () => {
  const send = headers => owner.call('POST', '/api/push/unsubscribe', {}, { headers });
  assert.equal((await send({})).status, 200);
  assert.equal((await send({ 'sec-fetch-site': 'same-origin', origin: API })).status, 200);
  for (const h of [{ 'sec-fetch-site': 'same-site' }, { 'sec-fetch-site': 'cross-site' }, { origin: 'https://crm.carrot-production.com' }, { origin: 'null' }])
    assert.equal((await send(h)).data.message, 'cross_site', JSON.stringify(h));
  const csp = (await fetch(API + '/admin.html')).headers.get('content-security-policy');
  assert.match(csp, /connect-src 'self' blob:/); assert.match(csp, /frame-ancestors 'none'/); assert.doesNotMatch(csp.match(/script-src[^;]*/)[0], /https:(\s|$)|\*/);
});

test('two-step login: setup, codes work once, spare codes, links never skip it, owner can turn it off for a member', async () => {
  const inv = await owner.call('POST', '/api/team/invites', { email: 'two@test.local', perms: {} }), two = client(), PW = 'two-step-pass-1';
  assert.equal((await two.call('POST', '/api/auth/join', { token: inv.data.token, password: 'nine-char' }, from())).data.message, 'weak_password');
  await two.call('POST', '/api/auth/join', { token: inv.data.token, password: PW }, from());
  const old = client(); old.cookie = two.cookie;
  assert.equal((await two.call('GET', '/api/auth/me')).data.totp, false);
  assert.equal((await two.call('POST', '/api/auth/2fa/setup', { password: 'wrong-wrong-1' }, from())).status, 400);
  const s = await two.call('POST', '/api/auth/2fa/setup', { password: PW }, from());
  assert.equal(s.status, 200); assert.match(s.data.qr, /^data:image\/png/);
  assert.equal((await two.call('POST', '/api/auth/2fa/on', { code: '000000' }, from())).status, 400);
  const on = await two.call('POST', '/api/auth/2fa/on', { code: appCode(s.data.secret, -1) }, from());
  assert.equal(on.status, 200); assert.equal(on.data.codes.length, 8);
  assert.equal((await two.call('GET', '/api/auth/me')).data.totp, true, 'this device stays signed in');
  assert.equal((await old.call('GET', '/api/auth/me')).status, 401, 'others are signed out');
  const login = (c, code) => c.call('POST', '/api/auth/login', { email: 'two@test.local', password: PW, code }, from());
  const a = client();
  assert.equal((await login(a)).data.message, 'need_code'); assert.equal((await a.call('GET', '/api/auth/me')).status, 401);
  assert.equal((await login(a, '123')).data.message, 'bad_code');
  const code = appCode(s.data.secret);
  assert.equal((await login(a, code)).status, 200); assert.equal((await login(client(), code)).data.message, 'bad_code', 'a code works once');
  assert.equal((await login(client(), on.data.codes[0].toLowerCase())).status, 200, 'spare code'); assert.equal((await login(client(), on.data.codes[0])).status, 401, 'once');
  const id = (await a.call('GET', '/api/auth/me')).data.id, link = await owner.call('POST', `/api/team/admins/${id}/reset`), r = client();
  assert.deepEqual((await r.call('POST', '/api/auth/reset', { token: link.data.token, password: PW }, from())).data, { ok: true, login: true });
  assert.equal((await r.call('GET', '/api/auth/me')).status, 401, 'a password link does not skip the code');
  const team = await owner.call('GET', '/api/team'); assert.equal(team.data.admins.find(x => x.user_id === id).totp, true);
  assert.doesNotMatch(JSON.stringify(team.data), /secret|hash/i);
  const mine = (await owner.call('GET', '/api/auth/me')).data.id;
  assert.equal((await owner.call('POST', `/api/team/admins/${mine}/2fa-off`)).status, 400);
  assert.equal((await owner.call('POST', `/api/team/admins/${id}/2fa-off`)).status, 200);
  assert.equal((await login(client())).status, 200, 'password alone again');
});

test('an account is locked after 10 wrong tries from many addresses, but not for its own browser', async () => {
  const keep = []; const r0 = await fetch(API + '/api/auth/login', { method: 'POST', headers: { 'content-type': 'application/json', ...from().headers }, body: JSON.stringify({ email: 'two@test.local', password: 'two-step-pass-1' }) });
  assert.equal(r0.status, 200); for (const c of r0.headers.getSetCookie()) keep.push(c.split(';')[0]);
  assert.ok(keep.some(c => c.startsWith('carrot_device=')));
  const go = (password, extra = {}) => anon.call('POST', '/api/auth/login', { email: 'two@test.local', password }, { headers: { ...from().headers, ...extra } });
  for (let i = 0; i < 10; i++) assert.equal((await go('wrong-wrong-' + i)).status, 401);
  assert.equal((await go('two-step-pass-1')).data.message, 'account_locked', 'even the right password waits');
  assert.equal((await go('two-step-pass-1', { cookie: keep.join('; ') })).status, 200, 'the known browser still gets in');
  assert.equal((await go('two-step-pass-1', { cookie: 'carrot_device=x.y' })).data.message, 'account_locked', 'a made-up device cookie does not');
});
