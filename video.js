/* Every video link the owner can paste, and how the page plays it.
   Shared by index.html (playing) and admin.html (labels, thumbnails), so both agree.
   VIDEO.parse(link) returns null for an empty value, otherwise:
     kind   short id of the source ("youtube", "drive", "file", "link", ...)
     name   Arabic label for the dashboard
     embed  player address for an <iframe> (autoplays when opened)
     bg     (not set today) a muted background loop for the hero; only YouTube and files play there
     file   a direct video file the <video> tag can play
     link   anything else: opens in a new tab
     thumb / big   a cover picture when the source offers one
     yt     the YouTube id (the hero uses YouTube's player messages)
     short  true for short links (vm.tiktok.com, fb.watch...) the server can expand */
window.VIDEO = (function () {
  const ytId = u => { const m = String(u || '').match(/(?:youtu\.be\/|[?&]v=|\/embed\/|\/shorts\/|\/live\/|\/v\/)([\w-]{11})(?![\w-])/); return m ? m[1] : ''; };
  const FILE_RE = /\.(mp4|webm|mov|m4v|ogv|ogg)(\?|#|$)/i;

  function parse(raw) {
    const v = String(raw || '').trim();
    if (!v) return null;
    let m;

    const y = /youtube\.com|youtu\.be|youtube-nocookie\.com/.test(v) ? ytId(v) : '';
    if (y) return { kind: 'youtube', name: 'فيديو يوتيوب', yt: y,
      thumb: 'https://i.ytimg.com/vi/' + y + '/hqdefault.jpg', big: 'https://i.ytimg.com/vi/' + y + '/maxresdefault.jpg',
      embed: 'https://www.youtube-nocookie.com/embed/' + y + '?rel=0&playsinline=1&modestbranding=1&autoplay=1' };

    /* Google Drive: the file must be shared as "Anyone with the link" */
    m = v.match(/drive\.google\.com\/(?:file\/d\/|open\?(?:.*&)?id=|uc\?(?:.*&)?id=)([\w-]{20,})/) || v.match(/docs\.google\.com\/[^?]*\/d\/([\w-]{20,})/);
    if (m) return { kind: 'drive', name: 'فيديو Google Drive',
      embed: 'https://drive.google.com/file/d/' + m[1] + '/preview',
      thumb: 'https://drive.google.com/thumbnail?id=' + m[1] + '&sz=w1000' };

    m = v.match(/vimeo\.com\/(?:.*\/)?(?:video\/)?(\d{5,})(?:\/([\da-f]{6,}))?/);
    if (m) { const h = m[2] ? 'h=' + m[2] + '&' : '';
      return { kind: 'vimeo', name: 'فيديو Vimeo', embed: 'https://player.vimeo.com/video/' + m[1] + '?' + h + 'autoplay=1' }; }

    m = v.match(/instagram\.com\/(?:[\w.]+\/)?(?:reels?|p|tv)\/([\w-]+)/);
    if (m) return { kind: 'instagram', name: 'ريل إنستجرام', embed: 'https://www.instagram.com/reel/' + m[1] + '/embed/' };

    m = v.match(/tiktok\.com\/(?:@[\w.-]+\/video|embed(?:\/v2)?|v)\/(\d{8,})/);
    if (m) return { kind: 'tiktok', name: 'فيديو تيك توك', embed: 'https://www.tiktok.com/embed/v2/' + m[1] };
    if (/(?:vm|vt)\.tiktok\.com\/|tiktok\.com\/t\//.test(v)) return { kind: 'link', name: 'لينك تيك توك مختصر', link: v, short: true };

    if (/fb\.watch\/|facebook\.com\/share\//.test(v)) return { kind: 'facebook', name: 'فيديو فيسبوك (لينك مشاركة)', short: true,
      embed: 'https://www.facebook.com/plugins/video.php?href=' + encodeURIComponent(v) + '&show_text=false&autoplay=1' };
    if (/facebook\.com\/.+/.test(v)) return { kind: 'facebook', name: 'فيديو فيسبوك',
      embed: 'https://www.facebook.com/plugins/video.php?href=' + encodeURIComponent(v) + '&show_text=false&autoplay=1' };

    m = v.match(/streamable\.com\/(?:e\/|o\/)?([\w]{4,})/);
    if (m) return { kind: 'streamable', name: 'فيديو Streamable', embed: 'https://streamable.com/e/' + m[1] + '?autoplay=1' };

    m = v.match(/(?:dailymotion\.com\/(?:embed\/)?video\/|dai\.ly\/)([a-z0-9]+)/i);
    if (m) return { kind: 'dailymotion', name: 'فيديو Dailymotion', embed: 'https://www.dailymotion.com/embed/video/' + m[1] + '?autoplay=1',
      thumb: 'https://www.dailymotion.com/thumbnail/video/' + m[1] };

    m = v.match(/loom\.com\/(?:share|embed)\/([\da-f]{16,})/);
    if (m) return { kind: 'loom', name: 'فيديو Loom', embed: 'https://www.loom.com/embed/' + m[1] + '?autoplay=1' };

    /* Dropbox: ask for the file itself instead of Dropbox's page */
    if (/dropbox\.com\//.test(v) && FILE_RE.test(v.split('?')[0])) {
      const u = new URL(v); u.searchParams.delete('dl'); u.searchParams.set('raw', '1');
      return { kind: 'file', name: 'ملف فيديو من Dropbox', file: u.toString() };
    }

    if (FILE_RE.test(v) || /^(?:video|media\/video)\//.test(v) || /\/storage\/v1\/object\//.test(v)) return { kind: 'file', name: 'ملف فيديو', file: v };
    if (/^https?:\/\//.test(v)) return { kind: 'link', name: 'لينك', link: v };
    return { kind: 'file', name: 'ملف فيديو', file: v };
  }
  return { parse, ytId };
})();
