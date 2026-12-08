// Where trips and photos live. Two interchangeable stores:
//   cloud: the Cloudflare Worker in worker/ in front of an R2 bucket (shared by both of you)
//   local: IndexedDB in this browser, until the Worker is set up
// Both expose: mode, keepsOriginals, canEdit(), load(), mutate(fn, fallback),
// putPhoto(key, blob), delPhoto(key), url(key), original(key).

const copy = v => JSON.parse(JSON.stringify(v));

export function makeStore(cfg) {
  return cfg.apiBase ? cloudStore(cfg.apiBase.replace(/\/+$/, '')) : localStore();
}

function cloudStore(base) {
  const KEY = 'vt-passcode';
  let pass = '';
  try { pass = localStorage.getItem(KEY) || ''; } catch (e) {}
  const auth = () => pass ? { Authorization: 'Bearer ' + pass } : {};
  const fail = async r => { throw new Error((await r.text().catch(() => '')) || 'HTTP ' + r.status); };

  async function getTrips() {
    const r = await fetch(base + '/trips', { cache: 'no-store' });
    if (r.status === 404) return { list: null, version: '' };
    if (!r.ok) await fail(r);
    return { list: await r.json(), version: r.headers.get('X-Version') || '' };
  }

  return {
    mode: 'cloud', keepsOriginals: true,
    canEdit: () => !!pass,
    async unlock(p) {
      const r = await fetch(base + '/auth', { headers: { Authorization: 'Bearer ' + p } });
      if (!r.ok) return false;
      pass = p; try { localStorage.setItem(KEY, p); } catch (e) {}
      return true;
    },
    lock() { pass = ''; try { localStorage.removeItem(KEY); } catch (e) {} },
    async load() { return (await getTrips()).list; },
    // Read the latest list, change it, write it back; retry if the other person saved in between.
    async mutate(fn, fallback) {
      for (let tries = 0; tries < 3; tries++) {
        const { list, version } = await getTrips();
        const next = list ?? copy(fallback);
        fn(next);
        const r = await fetch(base + '/trips', { method: 'PUT', headers: { ...auth(), 'Content-Type': 'application/json', ...(version ? { 'X-Version': version } : {}) }, body: JSON.stringify(next) });
        if (r.status === 412) continue;
        if (!r.ok) await fail(r);
        return next;
      }
      throw new Error('Someone else kept saving at the same time. Try again.');
    },
    async putPhoto(key, blob) {
      const r = await fetch(base + '/photos/' + key, { method: 'PUT', headers: { ...auth(), 'Content-Type': blob.type || 'application/octet-stream' }, body: blob });
      if (!r.ok) await fail(r);
    },
    async delPhoto(key) { if (key) await fetch(base + '/photos/' + key, { method: 'DELETE', headers: auth() }); },
    url: key => base + '/photos/' + key,
    async original(key) {
      const r = await fetch(base + '/photos/' + key, { headers: auth() });
      if (!r.ok) await fail(r);
      return r.blob();
    },
  };
}

function localStore() {
  const urls = new Map();
  const db = new Promise((res, rej) => {
    const q = indexedDB.open('vacation-map', 1);
    q.onupgradeneeded = () => { q.result.createObjectStore('kv'); q.result.createObjectStore('blobs'); };
    q.onsuccess = () => res(q.result); q.onerror = () => rej(q.error);
  });
  const run = async (store, mode, fn) => {
    const d = await db;
    return new Promise((res, rej) => {
      const tx = d.transaction(store, mode), q = fn(tx.objectStore(store));
      tx.oncomplete = () => res(q && q.result); tx.onerror = () => rej(tx.error);
    });
  };
  const cache = (key, blob) => { if (blob && !urls.has(key)) urls.set(key, URL.createObjectURL(blob)); };

  return {
    mode: 'local', keepsOriginals: false,
    canEdit: () => true,
    async load() {
      const list = await run('kv', 'readonly', s => s.get('trips'));
      if (list) for (const t of list) for (const p of t.photos) for (const k of [p.thumb, p.display, p.poster].filter(Boolean)) cache(k, await run('blobs', 'readonly', s => s.get(k)));
      return list ?? null;
    },
    async mutate(fn, fallback) {
      const next = (await run('kv', 'readonly', s => s.get('trips'))) ?? copy(fallback);
      fn(next);
      await run('kv', 'readwrite', s => s.put(next, 'trips'));
      return next;
    },
    async putPhoto(key, blob) { await run('blobs', 'readwrite', s => s.put(blob, key)); cache(key, blob); },
    async delPhoto(key) { if (!key) return; await run('blobs', 'readwrite', s => s.delete(key)); const u = urls.get(key); if (u) URL.revokeObjectURL(u); urls.delete(key); },
    url: key => urls.get(key) || '',
    async original(key) { return run('blobs', 'readonly', s => s.get(key)); },
  };
}
