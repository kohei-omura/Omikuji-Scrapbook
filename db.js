/* 御神籤帖 — IndexedDB
   記録（写真Blobを含む）はこの端末の中だけに保存されます。 */
(function (global) {
  'use strict';

  var STORE = 'omikuji';

  /** 1つの保存場所。つながりが切れていたら、1回だけつなぎ直してやり直す */
  function place(name, store, build) {
    var db = null;

    function open() {
      if (db) return Promise.resolve(db);
      return new Promise(function (res, rej) {
        var rq = indexedDB.open(name, 1);
        rq.onupgradeneeded = function (e) {
          if (!e.target.result.objectStoreNames.contains(store)) build(e.target.result);
        };
        rq.onsuccess = function () {
          var d = db = rq.result;
          d.onclose = function () { if (db === d) db = null; };
          d.onversionchange = function () { d.close(); if (db === d) db = null; };
          res(d);
        };
        rq.onerror = function () { rej(rq.error || new Error('データベースを開けません')); };
      });
    }

    /** fn(store, done) を1つの取引で行う。取引が最後まで済んでから done の値を返す
        （途中の「成功」で終わりにすると、空き不足などで書き込みが取り消された時に気づけない） */
    function once(mode, fn) {
      return open().then(function (d) {
        return new Promise(function (res, rej) {
          var out, t = d.transaction(store, mode);
          t.oncomplete = function () { res(out); };
          t.onabort = function () { rej(t.error || new Error('保存に失敗しました')); };
          fn(t.objectStore(store), function (v) { out = v; });
        });
      });
    }

    return function (mode, fn) {
      return once(mode, fn).catch(function (e) {
        // iPhoneは裏に回ったアプリの接続を切ることがある。取り消された取引なので、やり直しても二重にならない
        if (!e || (e.name !== 'InvalidStateError' && e.name !== 'UnknownError')) throw e;
        try { if (db) db.close(); } catch (x) {}
        db = null;
        return once(mode, fn);
      });
    };
  }

  var book = place('goshinsencho', STORE, function (db) {
    var st = db.createObjectStore(STORE, { keyPath: 'id', autoIncrement: true });
    st.createIndex('date', 'date', { unique: false });
    st.createIndex('shrine', 'shrine', { unique: false });
    st.createIndex('fortune', 'fortune', { unique: false });
  });
  var desk = place('goshinsencho-draft', 'draft', function (db) { db.createObjectStore('draft'); });

  /** 要求1つだけの取引 */
  function ask(where, mode, make) {
    return where(mode, function (st, done) {
      var rq = make(st);
      rq.onsuccess = function () { done(rq.result); };
    });
  }

  var DB = {
    /** 全件取得（新しい日付順） */
    all: function () {
      return ask(book, 'readonly', function (st) { return st.getAll(); }).then(function (rows) {
        rows.sort(function (a, b) {
          var d = String(b.date || '').localeCompare(String(a.date || ''));
          return d !== 0 ? d : (b.id - a.id);
        });
        return rows;
      });
    },
    get: function (id) {
      return ask(book, 'readonly', function (st) { return st.get(Number(id)); });
    },
    /** id があれば更新、無ければ追加 */
    save: function (rec) {
      var r = Object.assign({}, rec);
      if (r.id === '' || r.id === null || r.id === undefined) delete r.id;
      else r.id = Number(r.id);
      r.savedAt = Date.now();
      return ask(book, 'readwrite', function (st) { return st.put(r); });
    },
    /** 1件の一部だけを書き換える（読みと書きを同じ取引で行い、途中の書き直しを消さない） */
    patch: function (id, change) {
      return book('readwrite', function (st, done) {
        done(false);
        var rq = st.get(Number(id));
        rq.onsuccess = function () {
          var next = rq.result && change(rq.result);
          if (next) { st.put(next); done(true); }
        };
      });
    },
    remove: function (id) {
      return ask(book, 'readwrite', function (st) { return st.delete(Number(id)); });
    },
    clear: function () {
      return ask(book, 'readwrite', function (st) { return st.clear(); });
    },
    /** 書きかけ（1つだけ）。記録とは別の場所に置き、一覧や控えには混ざらない */
    draft: {
      /** photo を省くと、前に置いた写真をそのまま残す */
      save: function (form, photo) {
        return desk('readwrite', function (st) {
          st.put(form, 'form');
          if (photo !== undefined) st.put(photo, 'photo');
        });
      },
      get: function () {
        return desk('readonly', function (st, done) {
          var f = st.get('form'), p = st.get('photo');
          p.onsuccess = function () { done(f.result ? { form: f.result, photo: p.result || null } : null); };
        });
      },
      clear: function () { return ask(desk, 'readwrite', function (st) { return st.clear(); }); }
    },
    /** 神社名の候補（登場回数の多い順） */
    shrines: function () {
      return DB.all().then(function (rows) {
        var m = {};
        rows.forEach(function (r) { if (r.shrine) m[r.shrine] = (m[r.shrine] || 0) + 1; });
        return Object.keys(m).sort(function (a, b) { return m[b] - m[a]; });
      });
    }
  };

  global.DB = DB;
})(window);
