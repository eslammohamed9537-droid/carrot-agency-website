# Carrot Production website

Landing page for **Carrot Production** (renamed from Carrot Agency on 2026-12-03; the email carrotagency07@gmail.com, the Instagram handle carrot_agency1 and the Google Maps search for "Carrot Agency" keep the old name because those accounts and the map listing still use it): a podcast and production studio in Cairo (El Nozha, Gesr El Suez, opposite the airport) that also does digital marketing. Clients are brands, content creators and companies of every kind. It is **not** a teachers' studio.

Static site, no build step and no dependencies:
- `content.js`: **all** editable content (texts in Arabic and English, prices, rooms, images, videos, links, section order and visibility) as `window.CONTENT = {...}`.
- `ui.js`: every fixed interface word (`UI_WORDS`: group, key, dashboard label, Arabic, English; `{n}` is a number). Loaded by index.html and admin.html; the owner's wording lives in `C.ui` and wins.
- `index.html`: the page. It has no content of its own; the script renders every section from `content.js`.
- `agencies.html`: the studio membership page for marketing agencies (made by the owner on claude.ai), at `/agencies` on the live site. `agencies.js` (`AGENCIES_DEFAULT`, must stay plain JSON, the server parses it) holds its first content. See "Agencies page" below.
- `admin.html`: the dashboard that edits `content.js`.
- `config.js`: `window.CARROT_BACKEND = { api: "" }`. Empty means local mode (everything below about folders). The NestJS server serves its own `/config.js` with `api: "/api"`, so online mode switches on by itself there.
- `admin-cloud.js`: the dashboard's online mode (login, save/upload, versions, bookings, team) over the server's REST API.
- `server/`: the NestJS backend (TypeScript, Prisma, PostgreSQL). See "Online mode" below.
- `docker-compose.yml`, `Caddyfile`, `.env.example`: production on one VPS (Postgres, API, Caddy for HTTPS, daily `pg_dump` into `backups/`).
- `docs/backend-setup.md`: step-by-step server setup for the owner, in Arabic.
- `_headers`: security headers for a static host (Netlify/Cloudflare Pages), only used without the server. `robots.txt` keeps the dashboard and `/api/` out of search.
- `img/` for images, `video/` for videos (created by the dashboard on the first upload).
- `backup/`: `index-before-dashboard.html` (the last hand-written page), `*-before-custom.*` (before the theme and section-type update) and `content-YYYYMMDD-HHMMSS.js` copies the dashboard makes before every save (keeps the latest 30).

`content.js` is loaded with a `<script>` tag (not fetch) so the site also works when `index.html` is opened straight from the folder. The tag is written by `document.write` with `?v=<time>` in both index.html and admin.html, so browsers never show a cached copy after a save.

## Git
- This folder is a git repository (branch `main`, commits as Eslam Mohamed, set for this repo only). `.gitignore` keeps out `.env`, `server/.local/` (local database and session secret), `node_modules`, `dist`, uploads, `backups/`, and the old-copy folders `backup/` and `upload/` (git history replaces them).
- The GitHub repository is private. Push only when the owner asks.

## The dashboard (`admin.html`)
- Two modes, picked by `config.js`. **Local mode** (below) runs on the owner's laptop. Saving and uploads use the File System Access API, so it needs **Chrome or Edge**. The owner connects the site folder once; the handle is remembered in IndexedDB.
- Other browsers can still edit and use "تنزيل content.js" to download the file and replace it by hand.
- Sidebar: "بيانات عامة" (the `site` object) and the sections in `order`, with move up/down and show/hide. "+ إضافة قسم نص وصورة" adds a `block` section (`type:"block"`, id `block-N`) before Contact; only these can be deleted.
- The form is built from `SCHEMA` in admin.html. Field types: `text`/`area` (bilingual `{ar,en}`), `str`, `url`, `num`, `bool`, `select`, `roomSelect`, `img`, `video`, `imgs`, `list` (nested objects), `plist` (list of one field). A new content field needs an entry in `SCHEMA` and a place in the matching renderer in index.html.
- Live preview: an iframe of `index.html?preview`; the dashboard posts `{type:'carrot-content'}` and `{type:'carrot-scroll'}` messages to it.
- Undo (Ctrl+Z), unsaved drafts kept in localStorage, Ctrl+S saves.
- Uploads are copied into `img/` or `video/` with a cleaned-up file name. It warns about videos over 25 MB (and suggests YouTube).
- **Any picture or video, any size, kept as it is** (owner's wish: no limits, PNG stays PNG): `prepareImage()` in admin.html converts only what browsers cannot show, iPhone HEIC/HEIF -> JPEG (heic2any@0.0.4) and TIFF -> PNG (utif@3.1.0), both from jsDelivr and loaded only when needed; every other picture keeps its format, size and quality. No size checks in the dashboard; online uploads go through `sendWithProgress()` (XHR) to show a percentage. The server accepts any image/* or video/* whose extension it knows (`EXT`/`ALLOWED` in media.controller.ts; the saved extension never comes straight from the visitor), has no size limit unless `MAX_UPLOAD_MB` is set, and has no request time limit (Node's 5-minute default is off) so long uploads finish. Uploaded SVG is served with a sandbox CSP. On the page, card/gallery pictures fade in when loaded (`fadeIn()`, class `ld`) and the photo viewer preloads the next and previous photo.
- **Video fields take any video link.** `video.js` (`VIDEO.parse`, loaded by index.html and admin.html, served by the backend and copied in the Dockerfile) knows YouTube (normal, Shorts, live, m.), Google Drive (shared "anyone with the link"; plays via /preview, thumbnail from drive.google.com/thumbnail), Facebook (watch, reel, videos, fb.watch, share links), Instagram, TikTok, Vimeo, Streamable, Dailymotion, Loom, Dropbox (turned into raw=1 files) and direct mp4/webm/mov files. Anything else opens in a new tab. Short links (vm.tiktok.com, fb.watch, facebook.com/share) are expanded by `POST /api/media/resolve` (admin only; follows redirects only on those hosts) when added through the "حط لينك فيديو" window online. The hero background plays only YouTube and files; other links show the shot's photo or the video's thumbnail. YouTube covers come from `i.ytimg.com` when the image field is empty. The "▶ حط لينك يوتيوب" button opens a paste box with a preview. Other links open in a new tab.
  - Hero: a YouTube shot plays muted as the background through the player's postMessage API (no YouTube script); it moves on when YouTube reports "ended", or after 20 s if YouTube never answers.
  - Video section: shows the picture first and loads the player only on click (`button.lite`). The old `url` field still works; the form shows it only when it has a value.
- **Click to edit:** in the preview (`?preview`), clicking a word or picture posts `{type:'carrot-pick', id, text, src, lang}`; the dashboard finds the field with `findPath()` (matches text or image path), opens the list items on the way and focuses the input. Every field wrapper and list item has `data-path` like `prices.tabs[0].cards[1].amount`. The "✋ دوس للتعديل" button turns it off (`carrot-pickmode`); tabs, dots and FAQ questions still work while it is on.
- **Search box** above the sections list finds any text in the site data and sections and jumps to it.
- **Offer bar** ("شريط العروض", its own panel, data in `site.announce`, needs the `site` permission): `show`, `tag` (pill before the text), `text`, `linkText`, `link` (`whatsapp` opens WhatsApp with "I want this offer: <text>", or `#contact`, `#prices`, any link), `until` (YYYY-MM-DD; hidden after that day by the visitor's clock), `untilTime` (HH:MM, default end of day), `timer` (live countdown ticking every second, days hidden when zero, seconds pulse red in the last hour, hides the bar at zero; the label is hidden on phones), `countdown` (text only when `timer` is off: آخر يوم النهارده / بيخلص بكرة / باقي N أيام), `shine` (moving sheen), `bg`, `color`, `dismiss`. The header and hero follow the bar's real height through `--ann-h` (it wraps on phones). Preview clicks and search hits on `site.announce.*` open this panel. Field type `date` was added for it.
- **Offer popup** ("نافذة العرض", its own panel, data in `site.popup`, needs `site`; a ready example from `newPopup()` the first time the panel opens): `show`, `tag`, `title`, `text` (area), `img` + `imgPos` top/side/bg, `alt`, `btnText`, `link` (`whatsapp` = "I want this offer: <title>", `#contact`, `#prices`, `close`, any link), `laterText`, `closeX`, `outside`; `trigger` load/scroll/exit (exit = mouse leaves to the tabs, on phones half the page), `delay` s, `scrollPct`; `freq` always/session/day (`everyHours`)/once, remembered per title+text so a new offer shows again; `device` all/phone/desktop; `until`/`untilTime`/`timer`; `position` center/bottom/corner (corner does not block the page), `size` s/m/l, `anim` zoom/up/fade/shake/none, `overlay`, `bg`, `color`, `btnBg`, `btnColor`. `drawPopup()` in index.html; GA/Pixel events popup_view/popup_click. In the preview it stays open while its panel is selected (`carrot-scroll` id `popup`), and clicks on it open its fields.
- **Agencies page** ("صفحة الإيجنسيز", its own panel, data in `site.agencies` over `AGENCIES_DEFAULT`, needs `site`). Everything on it is editable:
  - The panel has tabs (`{tab,l,b}` entries in `SCHEMA.agencies`, drawn by `drawAgencies()`; `agTab`, `agGo()`, `agTabOf(path)`). Each tab can be reset to the first version.
  - `blocks` = order, visibility (`hidden`), `place` (side = beside the form, half/wide = below) and colours of the parts: photos, intro, cta, seats, offer, tiers, perks, visit, form, faq, contact, and `customN` parts the owner adds (text, picture, video, gallery, numbers, button). Moved by drag, arrows, or the small toolbar on each part in the preview (`carrot-ag` messages). `formPos` side/flip/top/bottom, `phoneForm` last/first.
  - `steps[].fields[]` = the form: label, type (text, area, select, multi, radio, number, date, tel, email, url, tier), options, other, req, half, ph. `key` marks fields the code knows (name, phone, agency, tier, why); name and phone always come back because the server needs them.
  - Seats (`seatsTotal`/`seatsTaken`; full or past `until` = waitlist wording), fixed words `x_*` with {n} places, look (colours, fonts, sizes, corners, background glow, custom CSS) applied in `look()`.
  - Phone, email, address, socials, logo, GA/Pixel come from `C.site` unless overridden (`waNumber`, `phoneText`, `logo`...). `show:false` redirects to the home page and removes the links; `navShow`/`footShow` control the links on the main page.
  - The form posts to `/api/bookings` with service `عضوية إيجنسي · <tier>` (that prefix is how `isAgency()` in admin-cloud.js recognises it; keep both in step) and the rest in `extra` (max 40 answers); in local mode it opens WhatsApp. The bookings screen has a كل الطلبات / حجوزات / إيجنسيز filter.
  - While its panel is open the preview iframe loads `agencies.html?preview` (`setFrame()`). In the page, `data-k` names the field a click opens when the text is computed. Its SEO tags are built by the server (`withSeo(..., page)`).
- **Nothing hardcoded for the owner** (asked for "no limitations"):
  - "كلمات الواجهة" panel (`ui`, needs `site`): every word from ui.js as a lazy bilingual field (stored only once typed), default shown as the placeholder. `u(key, n)` in index.html reads `C.ui` first. Clicking a fixed word in the preview opens it here.
  - Booking form builder: `showX`/`reqX` for service, location, date, time, message; `serviceSource`/`locationSource` `auto` (from prices/rooms) or `custom` lists; `timeOptions`; `extra` questions (text, area, select, number, date; required). Answers go to `bookings.extra` (jsonb, migration 0002, max 40 answers, trimmed) and show on the booking card and in the CSV.
  - `site.email`, `site.socials` (any platform: tiktok, youtube, x, linkedin, snapchat, telegram, threads, behance, whatsapp, website, other) next to the old facebook/instagram fields; `site.favicon`; `site.headCode`/`site.bodyCode` (run with createContextualFragment on the live site only, not in the preview; **owner only**, the server refuses others with `no_perm:owner_code`).
  - `theme.headingFontCustom`/`bodyFontCustom`: any Google font by name. Services and stats items: `emoji` or `iconImg` instead of a ready icon. Hero `interval` (seconds per photo).
  - Services and FAQ are in `MULTI` too, so more of them can be added (`services-N`, `faq-N`).
  - `dirty()` ignores empty fields that opening a panel creates (`canon()`), so a fresh dashboard does not claim unsaved changes.
- Advanced groups (`adv:true`: menu, section look, custom CSS, tracking) start folded.
- Panels: "التصميم والألوان" (`C.theme`: colours, fonts, text sizes, roundness, glass, glow, button shape, header style, motion, custom CSS, six presets), "بيانات عامة" (`C.site`: header button and link, language button, extra menu links, announcement bar, footer links, SEO, domain, share image, Google Analytics and Meta Pixel IDs), then the sections.
- Every section except the hero has a "شكل القسم" group (`style`: background none/colour/image with overlay, padding, width, title alignment, hide title). The hero has its own height and darkness.
- Every list item can be hidden with its eye button (`hidden:true`); the page filters them out with `V()`.
- "+ إضافة قسم" adds any of the repeatable types (`MULTI`): block, stats, gallery, video (YouTube or file), logos, cta, quotes, map, html. Ids are `<type>-N`. These can be duplicated and deleted; the built-in sections cannot.
- Theme values become CSS variables on `<html>` (`--carrot`, `--night`, `--hk`, `--rk`, `--ga`...) in `applyTheme()`; per-section looks are classes added in `styleSection()`.
- On save the dashboard also rewrites the block between `<!--seo` and `<!--/seo-->` in index.html (title, description, Open Graph, JSON-LD), because link previews do not run scripts. With a domain set, the share image and canonical become full URLs.
- "النسخ القديمة" lists `backup/content-*.js` and loads one into the editor (saved only when the owner presses حفظ). "استيراد" opens a content.js from anywhere.
- Sidebar also has "الحجوزات" and "الفريق" (online mode only; local mode shows a note).
- In online mode the "تنزيل content.js" and "وصّل فولدر الموقع" buttons are hidden; the server keeps SEO current by itself.

## Online mode (NestJS backend in `server/`)
The owner chose NestJS + PostgreSQL/Prisma on a VPS with Docker instead of Supabase (old Supabase files are in `backup/supabase-old/`, `backup/*-before-nest.*`).
- **One process serves everything**: `GET /` and `/index.html` (the file with the `<!--seo` block rebuilt from the latest content; without `site.domain` the request's own address is used), `/content.js` (`window.CONTENT = <published content>`, or the folder's content.js before the first publish), `/config.js`, `/img`, `/media` (uploads, from `MEDIA_DIR`), `agencies` (+ `agencies.js`), `admin.html`, `admin-cloud.js`, `robots.txt`. Nothing else in the folder is public. So the page needs no fetch or cache, and SEO needs no manual step.
- **Data** (`server/prisma/schema.prisma`, migration `0001_init` with extra CHECKs): `users` (scrypt password, `token_version`, reset hash), `admins` (`role` owner/member, `perms` json), `invites` (email, role, perms, sha256 of the link token, 7-day expiry), `site_content` (one row), `content_versions` (last 100), `bookings`.
- **Auth**: HMAC-signed cookie `carrot_session` (HttpOnly, SameSite=Strict, Secure unless `COOKIE_SECURE=false`, 7 days). The guard reloads the user and admin row on every request and compares `token_version`, so removal or a password change ends sessions at once. No email service: joining is by one-time link `admin.html?invite=<token>` (from the team panel or `node dist/cli.js invite-owner <email> <url>` for the first owner), password resets by `admin.html?reset=<token>` (team panel, or `cli.js reset-link`). Login is limited to 10 tries per 15 min per IP.
- **Permissions** (`server/src/auth/perms.ts`): `design`, `site`, `structure`, `sections` (`["*"]` or ids), `media`, `versions`, `bookings` (`none`/`view`/`manage`), `bookings_delete`. Owners pass everything and alone use `/api/team`. `deniedArea()` (`content/content-perms.ts`) compares old and new content per area and the save is refused with `no_perm:<area>` or `no_perm:section:<id>`; only an owner publishes the first time; at least one owner is always kept. `cleanPerms()` drops unknown keys.
- **API** (`/api`): `auth/login|logout|me|invite/:t|join|reset/:t|reset|password`, `content` (GET/PUT), `versions[/:id]`, `media` (GET, POST `?kind=img|video` multipart, DELETE `?path=`), `bookings` (public POST with honeypot `website`, 6 per 10 min per IP, 3 per hour per phone, 40 per 10 min overall; GET; PATCH; DELETE; `bookings/stream` Server-Sent Events), `team` (list, invites, relink, admins edit/remove/reset link), `health`.
- **Dashboard** (`admin-cloud.js`): `api()` helper; same screens as before. "حفظ ونشر" re-reads the content, asks owners about a newer save by someone else, and members send `mergeAllowed(remote)`. Uploads are stored as `media/img/<time>-<name>`. Bookings arrive live through `EventSource`. Each user can change their own password from the top bar.
- **Tests**: `server/test/api.test.mjs` (node:test, ~70 checks across login, invites, every permission area, versions, booking limits, the live stream, uploads, last owner, session ending). Run against a fresh database: `API=http://localhost:3100 DATABASE_URL=... npm test` in `server/`. They passed against PGlite served over the Postgres protocol (`@electric-sql/pglite-socket`, needs `pgbouncer=true` in the URL). Docker and the compose file have **not** been run yet (no Docker on the laptop).
- **Laptop run** (no Docker/Postgres): `cd server && npm run local -- <owner email>` (`scripts/local.mjs`): PGlite saved in `server/.local/db` served over the Postgres protocol on 54320 (`pgbouncer=true`, and `connection_limit=1`: with more connections PGlite's socket server fails parallel queries such as the team list), a kept session secret, builds when `src/` changed, migrates, prints the owner invite on the first run, then the API on http://localhost:3000. Setup commands must stay async (spawn, not execFileSync) because the database lives in the same process. `server/.local/` is git-ignored.
- Dev run by hand: `cd server && npm install && npm run build`, then `DATABASE_URL=… SESSION_SECRET=<32+ chars> COOKIE_SECURE=false SITE_DIR=.. MEDIA_DIR=./media node dist/main.js` after `npx prisma migrate deploy`.

## Language and tone
- Default language is Arabic (Egyptian dialect), right to left. The EN button switches the whole page; English text comes from the `en` half of each field and falls back to Arabic when empty.
- Fixed interface words (aria labels, "انسخ الرقم", badges, timer units) are in the `UI` object in index.html, not in content.
- Rooms are "غرف" / "غرفة" in Arabic (the owner asked; not "رومز" / "روم").
- Talk to the owner (Eslam) in Egyptian Arabic.

## Design
- Dark "liquid glass" style: frosted panels (`.glass`) over photos, with blurred orange and green colour blobs behind them.
- Brand colours come from the logo: orange `#fc7d01`, deep orange `#f94e00`, green `#2f8a50`.
- Default fonts: Readex Pro for headings, IBM Plex Sans Arabic for body text (Google Fonts). The theme panel can switch to other Arabic Google Fonts listed in `FONTS` (index.html) and `FONT_OPTS` (admin.html); keep both lists in sync.

## Page sections (default order, all editable in the dashboard)
0. **Offer bar** above the header (`site.announce`, see the dashboard notes), and the **offer popup** (`site.popup`).
1. **Hero** (`hero`): background shots that cycle; a shot with `video` (file or YouTube) plays to its end before the next one.
1b. **Walking mascot** (`mascot` type, `mascot-1` right after the hero): the Carrot rabbit from the owner's character sheets (`backup/mascot-sheet-1.jpg`, `-2.jpg`, cut out with macOS Vision, complete hands and feet). With two pictures (`img` = running, `img/mascot-run.png`; `img2` = shooting, `img/mascot-shoot.png`) it runs in from the left, stops in the middle, switches to the shooting pose and flashes twice from the lens (`flashX/Y`, default 11%/43%), runs out right, turns while off screen and comes back in from the right the same way, then out left (`speed` = the whole round trip, default 24 s; `.two`, keyframes mWalkTwo/mFlipTwo/mShowRun/mShowStop/mFlash2). The shooting picture is drawn `stopScale` % taller (default 140, `--ps`) so the rabbit keeps the running pose's body size; the band grows to fit it. With one picture it walks there and back and flips (`facing`). Also `mode` walk/stand, `height`, `bubble`, `link`, `groundStyle` grass (two SVG layers moving like wind) / line / none. CSS only; still in the middle for reduced motion. The live site needs the section added from its dashboard (live content is in the database).
2. **Services** (`services`): three cards for podcast, production and digital marketing. The wording is general; confirm it with the owner.
3. **Portfolio** (`work`): Reels, Podcast and Videos rails (`reels`, `pods`, `vids`; `vidsTab` falls back to "فيديوهات"). Tabs show when two or more rails have items; the first with items opens. Placeholders marked "مثال" until real videos arrive. An item with `video` plays on the page; with `link` it opens the post.
4. **Locations** (`rooms`): floor plan tab first, then reception and rooms 1–5 (Room 1 opens by default, `openRoom` is an index into `rooms`). Data from the owner's rooms PDF. Each card is the landscape `cover` with the portrait `reel` shot in a corner (section settings `insetShow`, `insetSize` s/m/l, `insetSide` left/right). The card opens a gallery that ends with the reel shot, and the dashboard marks locations that have no reel shot (reception, location 0, location 11 for now).
5. **Client video reviews** (`reviews`): placeholders until the real clips arrive.
6. **Prices** (`prices`): tabs for reels, podcasts, editing, hall rental and the smart board, in EGP from the owner's PDF. Each card has a WhatsApp "book this package" button.
7. **FAQ** (`faq`): answered only from facts already on the page. The owner can add deposit, parking and cancellation answers.
8. **Booking form** (`booking-1`): online it saves to the server, in local mode it opens WhatsApp.
9. **Contact** (`contact`): WhatsApp 01043996734 (`wa.me/201043996734`), address, Google Maps search link, Facebook https://www.facebook.com/share/18qVyWHTVr/, Instagram https://www.instagram.com/carrot_agency1.

A floating WhatsApp button shows after the hero and hides over the contact section.

## Previewing
After editing `config.js`, hard-reload: browsers cache it. The server sends `/config.js` and `/content.js` with no-cache.
Opening `index.html` as a file in the Claude browser pane shows no images. From another folder, run `python3 -m http.server 8123 --directory "<this folder>"` and open http://localhost:8123/ (and /admin.html).

## Live site
- **https://carrot-production.com** (dashboard at /admin.html), since 2026-12-03; before that carrotagency.tech (live from 2026-11-29), which the owner dropped completely (no redirect; `OLD_DOMAIN` in .env would add one). Hostinger VPS KVM 2, Ubuntu, IP 179.67.212.21; the domain's DNS (Hostinger) has an A record `@` -> the IP, and `www` is a CNAME to `@`. The owner account (role owner) was made with the console invite.
- On the server the project is a `git clone` of the public GitHub repo in `/opt/carrot`, run with `docker compose` (`.env` there holds DOMAIN, DB_PASSWORD, SESSION_SECRET; never print it). Code updates are automatic: the `carrot-update` systemd timer (installed by `deploy/install-auto-update.sh`) runs `deploy/auto-update.sh` every 2 minutes, which fast-forwards to `origin/main` and runs `docker compose up -d --build` (a failed build leaves the old version running). So pushing to `main` = deploying to the live site: test locally first, and push only with the owner's go-ahead. Log: `journalctl -u carrot-update`. Content changes need none of this: they are made in the live dashboard.
- The laptop run (`npm run local`) has its own separate database; content saved there is not on the live site.

## Still missing (waiting on the owner)
- A showreel video for the hero, reels and podcast clips for the portfolio, and client review videos.
- Sharper original photos for locations 4, 7, 10, 11, 12 and the reception. These are currently cropped from the low-resolution PDF pages (`l4-p.jpg` and so on).
- An exact Google Maps share link for the studio.


## Image naming
- `lN-p.jpg`: podcast (horizontal) shot of location N.
- `lN-r.jpg`: reels (vertical) shot of location N.
- `rec1.jpg` and `rec2.jpg`: reception.
- Named files such as `boho-sofa.jpg`: sharper studio photos of the same sets.
- `favicon-32.png`, `icon-192.png`, `apple-touch-icon.png`: square icons made from `logo-mark.png` (the logo itself is tall, 160×270).
- `og-image.jpg`: 1200×630 link-preview image (studio photo, logo and tagline). Once there is a domain, `og:image` must be its full URL.
- Files uploaded from the dashboard keep a cleaned-up version of their original name.
