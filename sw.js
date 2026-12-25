/* 御神籤帖 — Service Worker
   ・扱うのは同じサイトの画面ファイルだけ（Gemini APIなど外部への通信は素通し。
     APIキー入りのURLや古いモデル一覧を控えないため）
   ・画面（HTML）は通信優先：更新がすぐ届き、圏外や電波が弱い時（3秒）は控えを出す
   ・CSS/JS/画像は控えを即返し、裏で新しいものに入れ替える */
var CACHE = 'goshinsencho-v7';
/* CSSとJSは番号つきで呼ぶ。新しい画面が古い部品と組み合わさらないようにするため。
   直した時は CACHE と、ここと index.html の ?v= を同じ番号に上げる */
var CORE = [
  './', './index.html', './style.css?v=7',
  './app.js?v=7', './db.js?v=7', './ocr.js?v=7', './move.js?v=7'
];
var EXTRA = ['./manifest.json', './icons/favicon-32.png?v=2', './icons/icon-192.png?v=2'];

self.addEventListener('install', function (e) {
  e.waitUntil(
    caches.open(CACHE).then(function (c) {
      var add = function (u) { return c.add(new Request(u, { cache: 'reload' })); };
      // 画面に要る物が1つでも欠けたら入れ替えず、前の控えを使い続ける（次に開いた時にやり直す）
      return Promise.all(CORE.map(add).concat(EXTRA.map(function (u) { return add(u).catch(function () {}); })));
    }).then(function () { return self.skipWaiting(); })
  );
});

self.addEventListener('activate', function (e) {
  e.waitUntil(
    caches.keys().then(function (keys) {
      return Promise.all(keys.map(function (k) {
        return k === CACHE ? null : caches.delete(k);
      }));
    }).then(function () { return self.clients.claim(); })
  );
});

function keep(req, res) {
  if (res && res.status === 200 && res.type === 'basic') {
    var copy = res.clone();
    caches.open(CACHE).then(function (c) { return c.put(req, copy); }).catch(function () {});
  }
  return res;
}

self.addEventListener('fetch', function (e) {
  var req = e.request;
  if (req.method !== 'GET') return;
  var url = new URL(req.url);
  if (url.origin !== self.location.origin) return;   // 外部（Gemini API等）は触らない

  if (req.mode === 'navigate') {
    var saved = function () {
      return caches.match(req).then(function (hit) { return hit || caches.match('./index.html'); });
    };
    var net = fetch(req).then(function (res) { return keep(req, res); });
    e.waitUntil(net.catch(function () {}));
    e.respondWith(new Promise(function (done) {
      var timer = setTimeout(function () {
        saved().then(function (hit) { if (hit) done(hit); });
      }, 3000);
      net.then(function (res) { clearTimeout(timer); done(res); }, function () {
        clearTimeout(timer);
        saved().then(function (hit) {
          done(hit || new Response('', { status: 503, statusText: 'offline' }));
        });
      });
    }));
    return;
  }

  e.respondWith(
    caches.match(req).then(function (hit) {
      var net = fetch(req).then(function (res) { return keep(req, res); });
      if (hit) {
        e.waitUntil(net.catch(function () {}));
        return hit;
      }
      return net.catch(function () {
        return new Response('', { status: 503, statusText: 'offline' });
      });
    })
  );
});
