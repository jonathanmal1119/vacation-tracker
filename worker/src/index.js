// Vacation map API: a Cloudflare Worker in front of one R2 bucket.
//
//   GET    /trips             the trip list (trips.json); anyone can read
//   PUT    /trips             replace it (passcode); send X-Version to avoid overwriting the other person's save
//   GET    /photos/<key>      display/ and thumbs/ are public; originals/ need the passcode.
//                              Honors Range requests so videos can stream and seek.
//   PUT    /photos/<key>      upload (passcode)
//   DELETE /photos/<key>      remove (passcode)
//   GET    /auth              200 if the passcode is right
//
// Settings: EDIT_PASSCODE (a secret), ALLOWED_ORIGINS (comma-separated site URLs), BUCKET (the R2 binding).

const KEY_RE = /^(originals|display|thumbs)\/[A-Za-z0-9_-]{1,64}\/[A-Za-z0-9_-]{1,64}\.[a-z0-9]{1,5}$/;
const MAX_UPLOAD = 100 * 1024 * 1024; // the most a Worker accepts in one request on the free plan

export default {
  async fetch(req, env) {
    const url = new URL(req.url);
    const origin = req.headers.get('Origin') || '';
    const allowed = (env.ALLOWED_ORIGINS || '').split(',').map(s => s.trim()).filter(Boolean);
    const cors = {
      'Access-Control-Allow-Origin': allowed.includes(origin) ? origin : (allowed[0] || '*'),
      'Access-Control-Allow-Methods': 'GET,PUT,DELETE,OPTIONS',
      'Access-Control-Allow-Headers': 'Authorization,Content-Type,X-Version,Range',
      'Access-Control-Expose-Headers': 'X-Version,Content-Range,Accept-Ranges,Content-Length',
      'Access-Control-Max-Age': '86400',
      Vary: 'Origin',
    };
    const send = (body, status = 200, headers = {}) => new Response(body, { status, headers: { ...cors, ...headers } });
    if (req.method === 'OPTIONS') return send(null, 204);

    try {
      const authed = await checkPasscode(req, env);
      const path = url.pathname;

      if (path === '/auth') return authed ? send('ok') : send('Wrong passcode', 401);

      if (path === '/trips') {
        if (req.method === 'GET') {
          const obj = await env.BUCKET.get('trips.json');
          if (!obj) return send('[]', 404, { 'Content-Type': 'application/json' });
          return send(obj.body, 200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store', 'X-Version': obj.etag });
        }
        if (req.method === 'PUT') {
          if (!authed) return send('Sign in first', 401);
          const text = await req.text();
          let ok = false;
          try { ok = Array.isArray(JSON.parse(text)); } catch (e) {}
          if (!ok) return send('That trip list is not valid', 400);
          const version = req.headers.get('X-Version');
          const put = await env.BUCKET.put('trips.json', text, {
            httpMetadata: { contentType: 'application/json' },
            ...(version ? { onlyIf: { etagMatches: version } } : {}),
          });
          if (!put) return send('Someone else just saved. Reload and try again.', 412);
          return send('ok', 200, { 'X-Version': put.etag });
        }
      }

      if (path.startsWith('/photos/')) {
        const key = decodeURIComponent(path.slice('/photos/'.length));
        if (!KEY_RE.test(key)) return send('Bad photo name', 400);
        const isOriginal = key.startsWith('originals/');

        if (req.method === 'GET') {
          if (isOriginal && !authed) return send('Sign in first', 401);
          // Browsers fetch videos in pieces (Range: bytes=start-end); Safari won't play them otherwise.
          const m = (req.headers.get('Range') || '').match(/^bytes=(\d*)-(\d*)$/);
          let range;
          if (m && (m[1] || m[2])) range = m[1] ? { offset: +m[1], ...(m[2] ? { length: +m[2] - +m[1] + 1 } : {}) } : { suffix: +m[2] };
          const obj = await env.BUCKET.get(key, range ? { range } : {});
          if (!obj) return send('Not found', 404);
          const h = new Headers(cors);
          obj.writeHttpMetadata(h);
          h.set('ETag', obj.httpEtag);
          h.set('Accept-Ranges', 'bytes');
          h.set('Cache-Control', isOriginal ? 'private, no-store' : 'public, max-age=31536000, immutable');
          if (range && obj.range) {
            const start = obj.range.offset ?? (obj.size - obj.range.suffix), len = obj.range.length ?? (obj.size - start);
            h.set('Content-Range', `bytes ${start}-${start + len - 1}/${obj.size}`);
            h.set('Content-Length', String(len));
            return new Response(obj.body, { status: 206, headers: h });
          }
          h.set('Content-Length', String(obj.size));
          return new Response(obj.body, { headers: h });
        }
        if (!authed) return send('Sign in first', 401);
        if (req.method === 'PUT') {
          if (+(req.headers.get('Content-Length') || 0) > MAX_UPLOAD) return send('That file is over 100 MB', 413);
          await env.BUCKET.put(key, req.body, { httpMetadata: { contentType: req.headers.get('Content-Type') || 'application/octet-stream' } });
          return send('ok');
        }
        if (req.method === 'DELETE') { await env.BUCKET.delete(key); return send('ok'); }
      }

      return send('Not found', 404);
    } catch (err) {
      return send('Server error: ' + err.message, 500);
    }
  },
};

// Compare hashes so the check takes the same time whatever was typed.
async function checkPasscode(req, env) {
  const h = req.headers.get('Authorization') || '';
  const given = h.startsWith('Bearer ') ? h.slice(7) : '';
  if (!given || !env.EDIT_PASSCODE) return false;
  const enc = new TextEncoder();
  const [a, b] = await Promise.all([
    crypto.subtle.digest('SHA-256', enc.encode(given)),
    crypto.subtle.digest('SHA-256', enc.encode(env.EDIT_PASSCODE)),
  ]);
  return crypto.subtle.timingSafeEqual(a, b);
}
