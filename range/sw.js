/* Range Manager: opens without signal once installed. Online it always loads the newest version; the saved copy is only for no signal. */
const CACHE = "range-manager-v6";
const CORE = ["index.html", "manifest.json", "rangepdf.js", "lib/pdf.min.mjs", "lib/pdf.worker.min.mjs", "lib/pdf-lib.min.js", "icon-192.png", "icon-512.png", "apple-touch-icon.png"];
self.addEventListener("install", e => { e.waitUntil(caches.open(CACHE).then(c => c.addAll(CORE.map(f => new Request(f, {cache: "reload"})))).then(() => self.skipWaiting())); });
self.addEventListener("activate", e => { e.waitUntil(caches.keys().then(ks => Promise.all(ks.filter(k => k.startsWith("range-manager-") && k !== CACHE).map(k => caches.delete(k)))).then(() => self.clients.claim())); });
const base = () => new URL("./", self.registration.scope);
function fresh(url, key){   // network first (no browser cache), keep a copy, fall back to the copy
  return fetch(url, {cache: "no-store", credentials: "same-origin"}).then(res => { if (res.ok) { const c = res.clone(); caches.open(CACHE).then(x => x.put(key, c)); } return res; })
    .catch(() => caches.match(key).then(hit => hit || Response.error()));
}
self.addEventListener("fetch", e => {
  const r = e.request, u = new URL(r.url);
  if (r.method !== "GET" || u.origin !== location.origin || !u.pathname.startsWith(base().pathname)) return;
  const rel = u.pathname.slice(base().pathname.length);
  if (r.mode === "navigate" || rel === "" || rel === "index.html") { e.respondWith(fresh(new URL("index.html", base()).href, new URL("index.html", base()).href)); return; }
  if (rel.startsWith("lib/")) {   // big libraries: saved copy first (they change only with a new CACHE name)
    e.respondWith(caches.match(u.href, {ignoreSearch: true}).then(hit => hit || fetch(r).then(res => { if (res.ok) { const c = res.clone(); caches.open(CACHE).then(x => x.put(u.href, c)); } return res; })));
    return;
  }
  e.respondWith(fresh(u.href, u.href));
});
