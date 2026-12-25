/* 御神籤帖 — 画面まわり */
(function () {
  'use strict';

  var $ = function (s, r) { return (r || document).querySelector(s); };
  var $$ = function (s, r) { return Array.prototype.slice.call((r || document).querySelectorAll(s)); };

  var RANK = { '大吉': 7, '中吉': 6, '小吉': 5, '吉': 4, '末吉': 3, '凶': 2, '大凶': 1 };
  var KYO = ['凶', '大凶'];
  var LABELS = window.OCR ? window.OCR.labels : [];

  var state = { records: [], photo: null, orig: null, deg: 0, job: 0, pending: null, saving: false, auto: {}, day: '', urls: { form: [], list: [], sheet: [] } };

  /* ───────── 共通 ───────── */

  function esc(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }

  var toastTimer = null;
  function toast(msg, bad) {
    var el = $('#toast');
    el.textContent = msg;
    el.className = 'toast' + (bad ? ' bad' : '');
    el.hidden = false;
    clearTimeout(toastTimer);
    toastTimer = setTimeout(function () { el.hidden = true; }, bad ? 4200 : 2600);
  }

  function badgeCls(f) {
    if (!f) return 'mut';
    if (f === '大吉') return 'gold';
    if (KYO.indexOf(f) >= 0) return 'ai';
    if (RANK[f]) return 'shu';
    return 'mut';
  }

  function fmtDate(d) {
    if (!d) return '';
    var p = String(d).split('-');
    if (p.length !== 3) return d;
    return p[0] + '年' + Number(p[1]) + '月' + Number(p[2]) + '日';
  }

  function today() {
    var d = new Date();
    var m = ('0' + (d.getMonth() + 1)).slice(-2);
    var day = ('0' + d.getDate()).slice(-2);
    return d.getFullYear() + '-' + m + '-' + day;
  }

  /** 写真のURLは置き場所（form / list / sheet）ごとに持ち、描き直すたびにその分だけ解放する */
  function releaseUrls(bucket) {
    state.urls[bucket].forEach(function (u) { URL.revokeObjectURL(u); });
    state.urls[bucket] = [];
  }
  function objUrl(blob, bucket) {
    var u = URL.createObjectURL(blob);
    state.urls[bucket].push(u);
    return u;
  }

  /* ───────── 見た目（夜の帖） ───────── */

  function applyTheme(v) {
    if (v === 'dark') document.documentElement.setAttribute('data-theme', 'dark');
    else document.documentElement.removeAttribute('data-theme');
    var meta = document.querySelector('meta[name="theme-color"]');
    if (meta) meta.setAttribute('content', v === 'dark' ? '#3A1820' : '#B3424A');
  }
  /** 保存した設定が無ければ、端末のダークモード設定に合わせる */
  function currentTheme() {
    var v = null;
    try { v = localStorage.getItem('gsc.theme'); } catch (e) {}
    if (v === 'dark' || v === 'light') return v;
    return (window.matchMedia && matchMedia('(prefers-color-scheme: dark)').matches) ? 'dark' : 'light';
  }
  function initTheme() {
    applyTheme(currentTheme());
    if (window.matchMedia) {
      var mq = matchMedia('(prefers-color-scheme: dark)');
      var follow = function () {
        var saved = null;
        try { saved = localStorage.getItem('gsc.theme'); } catch (e) {}
        if (saved) return;
        applyTheme(currentTheme());
        if ($('#tab-stats').classList.contains('is-on')) renderStats();
      };
      if (mq.addEventListener) mq.addEventListener('change', follow);
      else if (mq.addListener) mq.addListener(follow);
    }
  }
  function toggleTheme() {
    var next = currentTheme() === 'dark' ? 'light' : 'dark';
    localStorage.setItem('gsc.theme', next);
    applyTheme(next);
    toast(next === 'dark' ? '夜の帖にしました' : '昼の帖にしました');
    if ($('#tab-stats').classList.contains('is-on')) renderStats();
  }

  /* ───────── 写真 ───────── */

  var PHOTO = { max: 2048, q: 0.9 };     // 帖に残す写真（拡大しても字が読める大きさ）
  var THUMB = { max: 360, q: 0.82 };     // 一覧用の小さな写真

  /** 写真を長辺 max に収め、deg だけ回してJPEGにする */
  function drawPhoto(blob, opt, deg) {
    return new Promise(function (res, rej) {
      var url = URL.createObjectURL(blob);
      var img = new Image();
      img.onload = function () {
        var w = img.naturalWidth, h = img.naturalHeight;
        var sc = Math.min(1, opt.max / Math.max(w, h));
        var dw = Math.max(1, Math.round(w * sc)), dh = Math.max(1, Math.round(h * sc));
        var side = ((deg || 0) / 90) % 2 !== 0;
        var cv = document.createElement('canvas');
        cv.width = side ? dh : dw; cv.height = side ? dw : dh;
        var c = cv.getContext('2d');
        c.imageSmoothingEnabled = true;
        c.imageSmoothingQuality = 'high';
        c.translate(cv.width / 2, cv.height / 2);
        c.rotate((deg || 0) * Math.PI / 180);
        c.drawImage(img, -dw / 2, -dh / 2, dw, dh);
        URL.revokeObjectURL(url);
        cv.toBlob(function (b) {
          cv.width = cv.height = 0;       // iPhoneで画像用メモリをすぐ返す
          if (b) res(b); else rej(new Error('写真を変換できませんでした'));
        }, 'image/jpeg', opt.q);
      };
      img.onerror = function () {
        URL.revokeObjectURL(url);
        rej(new Error('写真を読み込めませんでした'));
      };
      img.src = url;
    });
  }

  /** 一覧用の小さな写真。作れなくても保存は続ける */
  function makeThumb(blob) {
    return blob ? drawPhoto(blob, THUMB).catch(function () { return null; }) : Promise.resolve(null);
  }

  /** 小さな写真をまだ持たない記録（以前のもの）に、手の空いた時に付ける */
  function backfillThumbs() {
    var todo = state.records.filter(function (r) { return r.photo && !r.thumb; });
    return todo.reduce(function (chain, r) {
      return chain.then(function () {
        return makeThumb(r.photo);
      }).then(function (t) {
        if (!t) return;
        return DB.patch(r.id, function (cur) {
          if (!cur.photo || cur.thumb || cur.savedAt !== r.savedAt) return null;
          cur.thumb = t; return cur;
        }).then(function (ok) { if (ok) r.thumb = t; });
      }).then(function () {
        return new Promise(function (res) { setTimeout(res, 16); });
      });
    }, Promise.resolve()).catch(function () { /* 次に開いた時にやり直す */ });
  }

  function setPhoto(blob) {
    state.photo = blob;
    if (!blob) { state.orig = null; state.deg = 0; }
    var pv = $('#preview');
    pv.innerHTML = '';
    releaseUrls('form');
    if (blob) {
      var img = document.createElement('img');
      img.src = objUrl(blob, 'form');
      img.alt = 'おみくじの写真';
      img.addEventListener('click', function () { openViewer(img.src); });
      pv.appendChild(img);
      pv.classList.add('has');
      $('#rot-btns').hidden = false;
      syncOcrButton();
    } else {
      pv.classList.remove('has');
      $('#rot-btns').hidden = true;
      syncOcrButton();
    }
  }


  /** 写真を90度ずつ回す。毎回もとの写真から描くので、何度回しても画質が落ちない */
  function rotatePhoto(deg) {
    if (!state.orig) return;
    state.deg = (state.deg + deg + 360) % 360;
    usePhoto();
  }

  /** もとの写真から、帖に残す写真を作って表示する（後から選んだものを優先） */
  function usePhoto() {
    var job = ++state.job;
    var p = state.pending = drawPhoto(state.orig, PHOTO, state.deg).then(function (b) {
      if (job === state.job) { setPhoto(b); draft.photo = true; touched(); }
    }).catch(function (err) {
      if (job !== state.job) return null;
      state.orig = state.photo; state.deg = 0;   // 前の写真があれば、それに戻る
      toast(err.message, true);
      return err;
    }).then(function (err) {
      if (state.pending === p) state.pending = null;
      return err;
    });
    return p;
  }
  /** 写真の準備が終わるのを待つ（待つ間に選び直されたら、それも待つ） */
  function photoReady() {
    var p = state.pending;
    if (!p) return Promise.resolve();
    return p.then(function (err) {
      if (err) throw err;
      return photoReady();
    });
  }

  function onPick(e) {
    var f = e.target.files && e.target.files[0];
    e.target.value = '';
    if (!f) return;
    if (f.type && !/^image\//.test(f.type)) { toast('画像ファイルを選んでください', true); return; }
    state.orig = f; state.deg = 0;
    usePhoto();
  }

  /* ───────── 記録フォーム ───────── */

  function buildSections() {
    var box = $('#sections');
    box.innerHTML = LABELS.map(function (L) {
      return '<label class="fld"><span>' + esc(L.label) + '</span>' +
        '<input type="text" id="s-' + L.key + '" placeholder="空欄のままでも保存できます"></label>';
    }).join('');
  }

  function fillShrineOptions() {
    return DB.shrines().then(function (list) {
      $('#shrine-list').innerHTML = list.map(function (s) {
        return '<option value="' + esc(s) + '"></option>';
      }).join('');
    });
  }

  function readForm() {
    var fortune = $('#f-fortune').value;
    if (fortune === '__custom') fortune = $('#f-fortune-custom').value.trim();
    var sections = {};
    LABELS.forEach(function (L) {
      var v = $('#s-' + L.key).value.trim();
      if (v) sections[L.key] = v;
    });
    var keepBtn = $('#f-keep .is-on');
    return {
      id: $('#f-id').value,
      date: $('#f-date').value || today(),
      shrine: $('#f-shrine').value.trim(),
      no: $('#f-no').value.trim(),
      fortune: fortune,
      summary: $('#f-summary').value.trim(),
      sections: sections,
      memo: $('#f-memo').value.trim(),
      keep: keepBtn ? keepBtn.dataset.v : '持ち帰った',
      photo: state.photo || null
    };
  }

  function resetForm() {
    dropDraft();
    $('#form').reset();
    $('#f-id').value = '';
    $('#f-date').value = today();
    $('#fld-custom').hidden = true;
    LABELS.forEach(function (L) { $('#s-' + L.key).value = ''; });
    $$('#f-keep .seg-b').forEach(function (b, i) { b.classList.toggle('is-on', i === 0); });
    state.job++; state.auto = {};
    setPhoto(null);
    setEditing(false);
    $('#ocr-bar').hidden = true;
  }

  /* 書きかけ：iPhoneはカメラや別のアプリに移った間にアプリを閉じることがあるため、
     入力の途中を端末に置き、次に開いた時に戻す。納めるか消すと片づける */
  var draft = { on: false, photo: true, timer: null };   // photo … 写真も置き直す必要があるか

  function touched() {
    draft.on = true;
    clearTimeout(draft.timer);
    draft.timer = setTimeout(keepDraft, 200);
  }
  function keepDraft() {
    clearTimeout(draft.timer); draft.timer = null;
    if (!draft.on) return;
    var f = readForm(), p = draft.photo ? f.photo : undefined;
    delete f.photo;
    draft.photo = false;
    DB.draft.save(f, p).catch(function () { draft.photo = true; /* 置けなくても入力は続けられる */ });
  }
  function dropDraft() {
    clearTimeout(draft.timer);
    draft = { on: false, photo: true, timer: null };
    DB.draft.clear().catch(function () {});
  }
  function restoreDraft() {
    return DB.draft.get().then(function (d) {
      if (!d || draft.on || state.pending || $('#f-id').value) return;
      var f = d.form;
      var any = f.shrine || f.no || f.fortune || f.summary || f.memo || d.photo || Object.keys(f.sections || {}).length;
      if (!any) return;
      // 書き直していた記録がもう無ければ、新しい記録として続ける
      if (f.id && !state.records.some(function (r) { return r.id === Number(f.id); })) f.id = '';
      putForm(Object.assign({}, f, { photo: d.photo }));
      draft.on = true; draft.photo = false;
      toast('書きかけの続きを戻しました');
    }).catch(function () {});
  }

  /** 書き直し中かどうかをボタンの文言で示す */
  function setEditing(on) {
    var b = $('#form button[type="submit"]');
    if (b) b.textContent = on ? '書き改める' : '帖に納める';
    var r = $('#btn-reset');
    if (r) r.textContent = on ? '書き直しをやめる' : '入力を消す';
  }

  function fillForm(r) {
    if (draft.on && !confirm('書きかけの入力があります。消して、この記録を書き直しますか？')) return;
    dropDraft();
    putForm(r);
    show('record');
  }

  function putForm(r) {
    $('#f-id').value = r.id || '';
    $('#f-date').value = r.date || today();
    $('#f-shrine').value = r.shrine || '';
    $('#f-no').value = r.no || '';
    var known = ['大吉', '中吉', '小吉', '吉', '末吉', '凶', '大凶'];
    if (r.fortune && known.indexOf(r.fortune) < 0) {
      $('#f-fortune').value = '__custom';
      $('#fld-custom').hidden = false;
      $('#f-fortune-custom').value = r.fortune;
    } else {
      $('#f-fortune').value = r.fortune || '';
      $('#fld-custom').hidden = true;
      $('#f-fortune-custom').value = '';
    }
    $('#f-summary').value = r.summary || '';
    LABELS.forEach(function (L) {
      $('#s-' + L.key).value = (r.sections && r.sections[L.key]) || '';
    });
    $('#f-memo').value = r.memo || '';
    $$('#f-keep .seg-b').forEach(function (b) {
      b.classList.toggle('is-on', b.dataset.v === (r.keep || '持ち帰った'));
    });
    state.job++; state.auto = {};
    setPhoto(r.photo || null);
    state.orig = r.photo || null; state.deg = 0;
    $('#ocr-bar').hidden = true;
    setEditing(!!r.id);
  }

  function submitForm(e) {
    e.preventDefault();
    if (state.saving) return;               // 続けて押しても二重に納めない
    state.saving = true;
    var rec;
    photoReady().then(function () {
      rec = readForm();
      if (!rec.shrine && !rec.fortune && !rec.summary) {
        throw new Error('神社名か運勢か総評のどれかは入れてください');
      }
      return makeThumb(rec.photo);
    }).then(function (t) {
      rec.thumb = t;
      return DB.save(rec);
    }).then(function () {
      keepStorage();
      toast(rec.id ? '書き改めました' : '帖に納めました');
      resetForm();
      if (!rec.id) clearFilters();          // 納めたばかりの一枚が、絞り込みで隠れないように
      return reload();
    }).then(function () {
      show('list');
    }).catch(function (err) {
      toast(err && err.name === 'QuotaExceededError'
        ? '端末の空きが足りず保存できませんでした' : ((err && err.message) || '保存できませんでした'), true);
    }).then(function () { state.saving = false; });
  }

  /* ───────── 読み取り ───────── */

  function runOcr() {
    if (state.pending) { photoReady().then(runOcr, function () {}); return; }
    if (!state.photo) { toast('先に写真を選んでください', true); return; }
    if (!OCR.online()) {
      toast('電波のある場所で読み取れます', true);
      syncOcrButton();
      return;
    }
    if (!OCR.hasKey()) {
      toast('先に設定でGemini APIキーを入れてください', true);
      show('settings');
      setTimeout(function () { var k = $('#f-key'); if (k) k.focus(); }, 200);
      return;
    }

    var bar = $('#ocr-bar'), fill = $('#ocr-fill'), msg = $('#ocr-msg');
    bar.hidden = false; fill.style.width = '0%'; msg.textContent = '準備しています…';
    $('#btn-ocr').disabled = true;

    var job = state.job;                    // 途中で別の記録に移ったら、結果を書き込まない
    OCR.run(state.photo, function (pct, label) {
      if (job !== state.job) return;
      fill.style.width = pct + '%';
      msg.textContent = label + '（' + pct + '％）';
    }).then(function (p) {
      if (job !== state.job) return;
      var filled = [], kept = [];
      // 空の欄と、前の読み取りで入ったままの欄だけに書く。自分で入れた内容は変えない
      function put(sel, v, label) {
        var el = $(sel);
        if (!v) return;
        if (el.value && el.value !== state.auto[sel]) { if (el.value !== v) kept.push(label); return; }
        el.value = state.auto[sel] = v;
        filled.push(label);
      }
      put('#f-shrine', p.shrine, '神社名');
      put('#f-no', p.no, '番号');
      put('#f-fortune', p.fortune, '運勢');
      put('#f-summary', p.summary, '総評');
      LABELS.forEach(function (L) { put('#s-' + L.key, p.sections[L.key], L.label); });
      if (filled.length) touched();
      fill.style.width = '100%';
      var needF = !p.fortune && !$('#f-fortune').value;
      if (needF) {
        var sel = $('#f-fortune');
        if (sel) { sel.style.outline = '2px solid var(--kin)'; setTimeout(function () { sel.style.outline = ''; }, 6000); }
      }
      msg.textContent = filled.length
        ? '読み取りました：' + filled.join('・') +
          (needF ? '　※運勢は読めませんでした。選んでください' : '') + '　内容を確かめてください' +
          (kept.length ? '　（入力済みの' + kept.join('・') + 'は変えていません）' : '')
        : kept.length ? '入力済みの欄は変えていません：' + kept.join('・')
        : '項目を読み取れませんでした。向きを直すか、明るい場所で撮り直してお試しください';
      renderModels();
      toast(filled.length ? '読み取りました。内容を確かめてください'
        : kept.length ? '入力済みの内容をそのまま残しました' : '項目を読み取れませんでした', !filled.length && !kept.length);
    }).catch(function (err) {
      if (job !== state.job) return;
      bar.hidden = true;
      toast(err.message || '読み取れませんでした', true);
      if (err && err.needKey) {
        show('settings');
        setTimeout(function () { var k = $('#f-key'); if (k) k.focus(); }, 200);
      }
    }).then(function () {
      syncOcrButton();
    });
  }

  /** 電波とAPIキーの状態に応じて読み取りボタンを整える */
  function syncOcrButton() {
    var b = $('#btn-ocr');
    if (!b) return;
    if (!OCR.online()) {
      b.disabled = true;
      b.textContent = '電波のある場所で読み取れます';
      return;
    }
    b.textContent = '写真から文字を読み取る';
    b.disabled = !state.photo;
  }

  /* ───────── APIキー ───────── */

  function renderKeyState() {
    var el = $('#key-state');
    if (!el) return;
    if (OCR.hasKey()) {
      var k = OCR.getKey();
      el.innerHTML = '<span style="color:var(--kin-t)">保存済み（…' +
        esc(k.slice(-4)) + '）　読み取りが使えます</span>';
    } else {
      el.textContent = 'まだ入っていません。キーを入れると写真の読み取りが使えます。';
    }
  }


  function renderModels() {
    var sel = $('#f-model');
    if (!sel) return;
    var list = OCR.cachedList();
    var cur = OCR.getModel();
    sel.innerHTML = '<option value="">自動で選ぶ</option>' + list.map(function (m) {
      return '<option value="' + esc(m.name) + '">' + esc(m.name) + '</option>';
    }).join('');
    if (cur && list.some(function (m) { return m.name === cur; })) sel.value = cur;
    var st = $('#model-state');
    if (st) {
      st.textContent = cur ? ('いま使うモデル：' + cur)
        : (list.length ? (list.length + '件見つかりました。自動で選びます')
                       : 'まだ調べていません。キーを入れて「使えるモデルを調べる」を押してください');
    }
  }

  function fetchModels() {
    if (!OCR.hasKey()) { toast('先にAPIキーを保存してください', true); return; }
    var b = $('#btn-models');
    b.disabled = true; b.textContent = '調べています…';
    OCR.listModels().then(function (list) {
      renderModels();
      toast(list.length + '件のモデルが使えます');
    }).catch(function (e) {
      toast(e.message || 'モデルを調べられませんでした', true);
    }).then(function () {
      b.disabled = false; b.textContent = '使えるモデルを調べる';
    });
  }

  function saveKey() {
    var v = $('#f-key').value.trim();
    if (!v) { toast('キーを入れてください', true); return; }
    OCR.setKey(v);
    $('#f-key').value = '';
    renderKeyState();
    syncOcrButton();
    toast('APIキーを保存しました');
    fetchModels();
  }

  function clearKey() {
    if (!confirm('保存したAPIキーを消します。よろしいですか？')) return;
    OCR.setKey('');
    OCR.setModel('');
    try { localStorage.removeItem('gsc.geminiModels'); } catch (e) {}
    $('#f-key').value = '';
    renderKeyState();
    renderModels();
    syncOcrButton();
    toast('APIキーを消しました');
  }

  /* ───────── みくじ帖 ───────── */

  function fillFilters() {
    var shrines = {}, fortunes = {}, months = {};
    state.records.forEach(function (r) {
      if (r.shrine) shrines[r.shrine] = 1;
      if (r.fortune) fortunes[r.fortune] = 1;
      if (r.date) months[String(r.date).slice(0, 7)] = 1;
    });
    function opts(sel, keys, fmt) {
      var cur = sel.value;
      sel.innerHTML = '<option value="">すべて</option>' + keys.map(function (k) {
        return '<option value="' + esc(k) + '">' + esc(fmt ? fmt(k) : k) + '</option>';
      }).join('');
      if (keys.indexOf(cur) >= 0) sel.value = cur;
    }
    opts($('#q-shrine'), Object.keys(shrines).sort());
    opts($('#q-fortune'), Object.keys(fortunes).sort(function (a, b) {
      return (RANK[b] || 0) - (RANK[a] || 0);
    }));
    opts($('#q-month'), Object.keys(months).sort().reverse(), function (m) {
      var p = m.split('-'); return p[0] + '年' + Number(p[1]) + '月';
    });
  }

  /** 探す時の表記ゆれをそろえる（全角半角・大文字小文字・ひらがなカタカナ） */
  function plain(v) {
    return String(v == null ? '' : v).normalize('NFKC').toLowerCase().replace(/[ァ-ヶ]/g, function (c) {
      return String.fromCharCode(c.charCodeAt(0) - 96);
    });
  }
  function words() { return plain($('#q-word').value).split(/\s+/).filter(Boolean); }
  /** 探す対象の欄を [見出し, 中身] で並べる */
  function fieldsOf(r) {
    return [['総評', r.summary]].concat(LABELS.map(function (L) {
      return [L.label, r.sections && r.sections[L.key]];
    }), [['メモ', r.memo], ['神社', r.shrine], ['番号', r.no], ['運勢', r.fortune]])
      .filter(function (f) { return f[1]; });
  }
  /** 言葉が見つかった欄を返す（総評より後ろの欄で見つかった時だけ、見出しも付ける） */
  function hitText(r, ws) {
    var hit = ws.length && fieldsOf(r).filter(function (f) {
      return ws.some(function (w) { return plain(f[1]).indexOf(w) >= 0; });
    })[0];
    return hit && ['総評', '神社', '番号', '運勢'].indexOf(hit[0]) < 0 ? hit[0] + '：' + hit[1] : (r.summary || '');
  }
  function clearFilters() {
    ['#q-word', '#q-shrine', '#q-fortune', '#q-month'].forEach(function (s) { $(s).value = ''; });
    renderList();
  }

  function filtered() {
    var ws = words();
    var s = $('#q-shrine').value, f = $('#q-fortune').value,
      m = $('#q-month').value, sort = $('#q-sort').value;
    var rows = state.records.filter(function (r) {
      if (s && r.shrine !== s) return false;
      if (f && r.fortune !== f) return false;
      if (m && String(r.date || '').slice(0, 7) !== m) return false;
      if (!ws.length) return true;
      var all = plain(fieldsOf(r).map(function (f) { return f[1]; }).join('\n'));
      return ws.every(function (w) { return all.indexOf(w) >= 0; });
    });
    rows.sort(function (a, b) {
      var d = String(a.date || '').localeCompare(String(b.date || ''));
      if (d === 0) d = (a.id || 0) - (b.id || 0);
      return sort === 'asc' ? d : -d;
    });
    return rows;
  }

  var PAGE = 30, listWatch = null;          // 一覧は30件ずつ描き足す
  function renderList() {
    if (listWatch) { listWatch.disconnect(); listWatch = null; }
    var rows = filtered();
    $('#list-count').textContent = state.records.length
      ? rows.length + '件' + (rows.length !== state.records.length ? '（全' + state.records.length + '件中）' : '')
      : '';
    $('#q-clear').hidden = !($('#q-word').value || $('#q-shrine').value || $('#q-fortune').value || $('#q-month').value);
    var ws = words();
    var box = $('#list');
    releaseUrls('list');
    if (!rows.length) {
      box.innerHTML = '<p class="empty">' + (state.records.length
        ? '条件に合うおみくじはありません。<br>絞り込みを変えてみてください。'
        : 'まだ記録がありません。<br>「記録」から最初の一枚を納めましょう。') + '</p>';
      return;
    }
    box.innerHTML = '';
    var at = 0;
    function more() {
      var frag = document.createDocumentFragment();
      rows.slice(at, at + PAGE).forEach(function (r) { frag.appendChild(rowOf(r, ws)); });
      at += PAGE;
      box.appendChild(frag);
      if (at >= rows.length) return;
      if (!window.IntersectionObserver) { more(); return; }
      listWatch = new IntersectionObserver(function (es) {
        if (!es[0].isIntersecting) return;
        listWatch.disconnect(); more();
      }, { rootMargin: '1200px 0px' });
      listWatch.observe(box.lastElementChild);
    }
    more();
  }

  function rowOf(r, ws) {
      var tx = hitText(r, ws);
      var b = document.createElement('button');
      b.className = 'mk';
      b.type = 'button';
      var th = r.photo
        ? '<img src="' + objUrl(r.thumb || r.photo, 'list') + '" alt="" loading="lazy" decoding="async">'
        : '<span>写真なし</span>';
      b.innerHTML =
        '<span class="mk-th">' + th + '</span>' +
        '<span class="mk-b">' +
          '<span class="mk-d">' + esc(fmtDate(r.date)) + '</span>' +
          '<span class="mk-s">' + esc(r.shrine || '（神社名なし）') + '</span>' +
          (r.fortune ? '<span class="badge ' + badgeCls(r.fortune) + '">' + esc(r.fortune) + '</span>' : '') +
          (tx ? '<span class="mk-x">' + esc(String(tx).replace(/\n/g, ' ')) + '</span>' : '') +
        '</span>';
      b.addEventListener('click', function () { openDetail(r.id); });
      return b;
  }

  function openDetail(id) {
    DB.get(id).then(function (r) {
      if (!r) { toast('記録が見つかりません', true); return; }
      var rows = '';
      function row(k, v) {
        if (!v) return '';
        return '<div class="dt-row"><dt>' + esc(k) + '</dt><dd>' + esc(v) + '</dd></div>';
      }
      rows += row('参拝日', fmtDate(r.date));
      rows += row('神社', r.shrine);
      rows += row('番号', r.no);
      rows += row('総評', r.summary);
      LABELS.forEach(function (L) {
        rows += row(L.label, r.sections && r.sections[L.key]);
      });
      rows += row('メモ', r.memo);
      rows += row('行方', r.keep);
      releaseUrls('sheet');

      $('#sheet-body').innerHTML =
        (r.photo ? '<button type="button" class="dt-zoom" id="dt-zoom" aria-label="写真を大きく見る">' +
          '<img class="dt-img" src="' + objUrl(r.photo, 'sheet') + '" alt="おみくじの写真"><span>大きく見る</span></button>' : '') +
        (r.fortune ? '<p style="text-align:center;margin:0 0 16px"><span class="badge big ' +
          badgeCls(r.fortune) + '">' + esc(r.fortune) + '</span></p>' : '') +
        '<dl style="margin:0">' + rows + '</dl>' +
        '<div class="dt-btns">' +
          '<button class="btn btn-line" id="dt-edit">書き直す</button>' +
          '<button class="btn btn-danger" id="dt-del">この記録を消す</button>' +
        '</div>';
      $('#sheet').hidden = false;
      if ($('#dt-zoom')) $('#dt-zoom').addEventListener('click', function () {
        openViewer($('#dt-zoom img').src);
      });
      $('#dt-edit').addEventListener('click', function () {
        closeSheet(); fillForm(r);
      });
      $('#dt-del').addEventListener('click', function () {
        if (!confirm('この記録を消します。よろしいですか？')) return;
        DB.remove(r.id).then(function () {
          if (Number($('#f-id').value) === r.id) resetForm();   // 消した記録の書き直しは続けない
          closeSheet(); toast('記録を消しました'); return reload();
        }).catch(function () { toast('削除できませんでした', true); });
      });
      $('#sheet-close').focus();
    }).catch(function () { toast('記録を開けませんでした', true); });
  }

  function closeSheet() {
    $('#sheet').hidden = true;
    $('#sheet-body').innerHTML = '';
    releaseUrls('sheet');
  }

  /* ───────── 写真を大きく見る（二本指・二度押し・ホイールで拡大） ───────── */

  var vw = { el: null, img: null, s: 1, x: 0, y: 0, pts: {}, tap: 0, moved: false, back: null };

  function viewerApply() {
    var W = vw.el.clientWidth, H = vw.el.clientHeight;
    var mx = Math.max(0, (vw.img.offsetWidth * vw.s - W) / 2);
    var my = Math.max(0, (vw.img.offsetHeight * vw.s - H) / 2);
    vw.x = Math.max(-mx, Math.min(mx, vw.x));
    vw.y = Math.max(-my, Math.min(my, vw.y));
    vw.img.style.transform = 'translate(' + vw.x + 'px,' + vw.y + 'px) scale(' + vw.s + ')';
  }
  /** 画面上の点 (px, py) を動かさずに倍率を変える */
  function viewerZoom(px, py, s) {
    s = Math.max(1, Math.min(6, s));
    var dx = px - vw.el.clientWidth / 2, dy = py - vw.el.clientHeight / 2;
    vw.x = dx - (dx - vw.x) * s / vw.s;
    vw.y = dy - (dy - vw.y) * s / vw.s;
    vw.s = s;
    viewerApply();
  }
  function viewerPts() { return Object.keys(vw.pts).map(function (k) { return vw.pts[k]; }); }

  function buildViewer() {
    var el = document.createElement('div');
    el.id = 'viewer'; el.className = 'viewer'; el.hidden = true;
    el.setAttribute('role', 'dialog'); el.setAttribute('aria-modal', 'true');
    el.setAttribute('aria-label', '写真の拡大表示');
    el.innerHTML = '<img alt="おみくじの写真" draggable="false">' +
      '<button type="button" class="sheet-x" aria-label="閉じる">×</button>' +
      '<p class="viewer-tip">二本指か二度押しで拡大</p>';
    document.body.appendChild(el);
    vw.el = el; vw.img = $('img', el);
    $('button', el).addEventListener('click', closeViewer);
    el.addEventListener('pointerdown', function (e) {
      if (e.target.closest('button')) return;
      try { el.setPointerCapture(e.pointerId); } catch (x) {}
      if (!viewerPts().length) vw.moved = false; else vw.moved = true;
      vw.pts[e.pointerId] = { x: e.clientX, y: e.clientY };
      vw.img.classList.remove('ease');
    });
    el.addEventListener('pointermove', function (e) {
      var p = vw.pts[e.pointerId];
      if (!p) return;
      var a = viewerPts();
      if (a.length === 2) {
        var o = a[0] === p ? a[1] : a[0];
        var d0 = Math.hypot(p.x - o.x, p.y - o.y) || 1;
        var d1 = Math.hypot(e.clientX - o.x, e.clientY - o.y);
        vw.x += (e.clientX - p.x) / 2; vw.y += (e.clientY - p.y) / 2;
        viewerZoom((e.clientX + o.x) / 2, (e.clientY + o.y) / 2, vw.s * d1 / d0);
      } else if (a.length === 1) {
        if (Math.hypot(e.clientX - p.x, e.clientY - p.y) > 4) vw.moved = true;
        vw.x += e.clientX - p.x; vw.y += e.clientY - p.y;
        viewerApply();
      }
      p.x = e.clientX; p.y = e.clientY;
    });
    var up = function (e) {
      if (!vw.pts[e.pointerId]) return;
      delete vw.pts[e.pointerId];
      if (e.type === 'pointercancel' || vw.moved || viewerPts().length) return;
      var now = e.timeStamp;               // 押した時刻。端末が忙しく処理が遅れても判定がずれない
      if (now - vw.tap < 320) {
        vw.tap = -1e4;
        vw.img.classList.add('ease');
        viewerZoom(e.clientX, e.clientY, vw.s > 1.05 ? 1 : 2.5);
      } else vw.tap = now;
    };
    el.addEventListener('pointerup', up);
    el.addEventListener('pointercancel', up);
    el.addEventListener('wheel', function (e) {
      e.preventDefault();
      vw.img.classList.remove('ease');
      viewerZoom(e.clientX, e.clientY, vw.s * Math.exp(-e.deltaY / 300));
    }, { passive: false });
  }

  function openViewer(src) {
    if (!vw.el) buildViewer();
    vw.back = document.activeElement;
    vw.s = 1; vw.x = 0; vw.y = 0; vw.pts = {}; vw.tap = -1e4;
    vw.img.style.transform = '';
    vw.img.src = src;
    vw.el.hidden = false;
    $('button', vw.el).focus({ preventScroll: true });
  }
  function closeViewer() {
    vw.el.hidden = true;
    vw.img.removeAttribute('src');
    if (vw.back && vw.back.focus) vw.back.focus({ preventScroll: true });
  }

  /* ───────── 指針 ───────── */

  var STOP = ('こと もの これ それ あれ ため よう そう ところ とき 場合 事 物 今 人 方 気 心 少し 大変 大切 注意 用心 慎 吉凶 御籤 神様 神社 参拝')
    .split(/\s+/);

  function keywords(rows, limit) {
    var cnt = {};
    rows.forEach(function (r) {
      var txt = [r.summary || ''];
      if (r.sections) Object.keys(r.sections).forEach(function (k) { txt.push(r.sections[k]); });
      var s = txt.join(' ');
      var words = (s.match(/[一-龥々]{2,4}|[ァ-ヶー]{3,6}/g) || []);
      words.forEach(function (w) {
        if (STOP.indexOf(w) >= 0) return;
        cnt[w] = (cnt[w] || 0) + 1;
      });
    });
    var min = rows.length >= 8 ? 2 : 1;
    return Object.keys(cnt)
      .filter(function (k) { return cnt[k] >= min; })
      .sort(function (a, b) { return cnt[b] - cnt[a]; })
      .slice(0, limit || 6)
      .map(function (k) { return { word: k, n: cnt[k] }; });
  }

  function trend(rows) {
    // rows は新しい順。逆にすれば、同じ日に引いた分も引いた順に並ぶ
    var ranked = rows.slice().reverse().filter(function (r) { return RANK[r.fortune]; });
    if (ranked.length < 4) return { kind: 'few', n: ranked.length };
    var last = ranked.slice(-3), prev = ranked.slice(-6, -3);
    if (!prev.length) return { kind: 'few', n: ranked.length };
    var avg = function (a) {
      return a.reduce(function (s, r) { return s + RANK[r.fortune]; }, 0) / a.length;
    };
    var d = avg(last) - avg(prev);
    return {
      kind: d >= 0.7 ? 'up' : (d <= -0.7 ? 'down' : 'flat'),
      diff: Math.round(d * 10) / 10,
      recent: Math.round(avg(last) * 10) / 10
    };
  }

  function kyoRun(rows) {
    var sorted = rows.slice().sort(function (a, b) {
      return String(b.date).localeCompare(String(a.date));
    });
    var n = 0;
    for (var i = 0; i < sorted.length; i++) {
      if (KYO.indexOf(sorted[i].fortune) >= 0) n++; else break;
    }
    return n;
  }

  var STEPS = {
    wish: '願いごとをひとつだけ紙に書き出して、目に入る場所に置いてみましょう。',
    health: '今日は早めに休む時間をつくり、体をいたわりましょう。',
    love: '気にかけている人へ、短くていいので連絡を取ってみましょう。',
    marriage: '身近な人との縁を大切に、感謝をひとこと伝えてみましょう。',
    work: '手をつけられずにいた仕事を、ひとつだけ片づけましょう。',
    study: '机に向かう時間を15分だけ確保してみましょう。',
    money: '今月の出入りを見返して、ひとつ無駄を減らしてみましょう。',
    travel: '行ってみたい場所を調べて、日付を仮でも決めてみましょう。',
    wait: '待つより先に、こちらから一歩たずねてみましょう。',
    lost: '探しものは、最後に触れた場所をもう一度だけ見てみましょう。'
  };

  function renderGuide() {
    var box = $('#guide');
    var rows = state.records;
    if (!rows.length) {
      box.innerHTML = '<p class="empty">まだ御神託がありません。<br>おみくじを記録すると、ここに指針が現れます。</p>';
      return;
    }
    var latest = rows[0];
    var html = '';

    /* 今の御神託 */
    html += '<div class="oracle">' +
      '<div class="oracle-lb">い ま の 御 神 託</div>' +
      (latest.fortune ? '<span class="badge big ' + badgeCls(latest.fortune) + '">' +
        esc(latest.fortune) + '</span>' : '<span class="badge big mut">記録済</span>') +
      '<div class="oracle-dt">' + esc(fmtDate(latest.date)) +
        (latest.shrine ? '　' + esc(latest.shrine) : '') + '</div>' +
      (latest.summary ? '<p class="oracle-tx">' + esc(latest.summary) + '</p>' : '') +
      '</div>';

    /* 運勢の流れ */
    var t = trend(rows);
    var tText;
    if (t.kind === 'up') tText = '運勢は上向きに転じています。いま動くと流れに乗りやすい時期です。積み上げてきたことを、そのまま前へ進めてください。';
    else if (t.kind === 'down') tText = '運勢はやや下り坂です。新しく広げるより、いま手元にあるものを守り整える時期と読みます。無理をしないことが最良の一手です。';
    else if (t.kind === 'flat') tText = '運勢は安定しています。大きな波がないぶん、地道な積み重ねがそのまま実りにつながります。';
    else tText = 'まだ記録が少なく、流れは読み切れません。数回重ねると、あなたの運勢の傾きが見えてきます。';
    html += '<div class="gd"><h3 class="gd-h">運勢の流れ</h3><p class="gd-b">' + tText + '</p></div>';

    /* 凶が続くとき */
    var kr = kyoRun(rows);
    if (kr >= 2) {
      html += '<div class="gd"><h3 class="gd-h">凶が続いています</h3><p class="gd-b">' +
        '凶が' + kr + '回続いています。おみくじの凶は「戒め」であって、結果を決めるものではありません。' +
        'いまは焦らず基盤を固める時期です。手を広げず、日々の勤めと体調を整えることが、次の吉につながります。' +
        '</p></div>';
    }

    /* 今月のテーマ */
    var kw = keywords(rows, 6);
    if (kw.length) {
      html += '<div class="gd"><h3 class="gd-h">くり返し現れる言葉</h3>' +
        '<p class="gd-b" style="margin-bottom:10px">おみくじが繰り返し告げている言葉です。いまのあなたの主題と読めます。押すと、その言葉のある記録が並びます。</p>' +
        '<div class="chips">' + kw.map(function (k) {
          return '<button type="button" class="chip" data-w="' + esc(k.word) + '">' + esc(k.word) + '<b>' + k.n + '</b></button>';
        }).join('') + '</div></div>';
    }

    /* 今日の一歩 */
    var step = null;
    if (latest.sections) {
      var keys = Object.keys(latest.sections);
      if (keys.length) {
        var pick = keys[new Date().getDate() % keys.length];
        var L = LABELS.filter(function (x) { return x.key === pick; })[0];
        if (STEPS[pick]) {
          step = { label: L ? L.label : '', text: STEPS[pick], quote: latest.sections[pick] };
        }
      }
    }
    if (!step) {
      step = { label: '', text: KYO.indexOf(latest.fortune) >= 0
        ? '今日は新しいことを始めず、身のまわりをひとつ整えることに使いましょう。'
        : '今日のうちに、小さくてよいので前に進む用事をひとつ済ませましょう。', quote: '' };
    }
    html += '<div class="gd gd-step"><h3 class="gd-h">今日の一歩' +
      (step.label ? '（' + esc(step.label) + '）' : '') + '</h3>' +
      '<p class="gd-b">' + esc(step.text) + '</p>' +
      (step.quote ? '<p class="note">みくじの言葉：' + esc(step.quote) + '</p>' : '') +
      '</div>';

    box.innerHTML = html;
  }

  /* ───────── 統計（Canvasで自前描画） ───────── */

  function cssVar(n) {
    return getComputedStyle(document.documentElement).getPropertyValue(n).trim() || '#999';
  }

  function prep(cv, h) {
    var dpr = window.devicePixelRatio || 1;
    var w = cv.clientWidth || (cv.parentNode.clientWidth - 36);
    if (w < 120) w = 120;
    cv.width = w * dpr; cv.height = h * dpr;
    cv.style.height = h + 'px';
    var c = cv.getContext('2d');
    c.setTransform(dpr, 0, 0, dpr, 0, 0);
    c.clearRect(0, 0, w, h);
    return { c: c, w: w, h: h };
  }

  function colorOf(f) {
    if (f === '大吉') return cssVar('--kin');
    if (KYO.indexOf(f) >= 0) return cssVar('--ai');
    if (RANK[f]) return cssVar('--shu');
    return cssVar('--mut');
  }
  /** 同じ色の系統の中で見分けられるよう、運勢ごとに濃さを決める（凡例と円で共通） */
  var SHADE = { '大吉': 1, '中吉': 1, '小吉': 0.8, '吉': 0.62, '末吉': 0.46, '凶': 1, '大凶': 0.66 };
  function alphaOf(f) { return SHADE[f] || 0.55; }

  function drawPie(cv, data) {
    var g = prep(cv, 190), c = g.c;
    var total = data.reduce(function (s, d) { return s + d.n; }, 0);
    if (!total) return;
    // 中を抜いた輪（硝子の地が透けるよう、中心は塗らない）
    var cx = g.w / 2, cy = 95, r = 74, r0 = 46, a = -Math.PI / 2;
    var gap = data.length > 1 ? 0.035 : 0;
    data.forEach(function (d) {
      var sweep = d.n / total * Math.PI * 2;
      var s0 = a + gap / 2, s1 = a + sweep - gap / 2;
      if (s1 > s0) {
        c.beginPath();
        c.arc(cx, cy, r, s0, s1);
        c.arc(cx, cy, r0, s1, s0, true);
        c.closePath();
        c.fillStyle = colorOf(d.key);
        c.globalAlpha = alphaOf(d.key);
        c.fill();
        c.globalAlpha = 1;
      }
      a += sweep;
    });
    // 光の縁
    var hl = c.createLinearGradient(cx - r, cy - r, cx + r, cy + r);
    hl.addColorStop(0, 'rgba(255,255,255,.35)');
    hl.addColorStop(0.5, 'rgba(255,255,255,0)');
    c.beginPath(); c.arc(cx, cy, r, 0, Math.PI * 2); c.arc(cx, cy, r0, 0, Math.PI * 2, true);
    c.fillStyle = hl; c.fill();
    c.fillStyle = cssVar('--sumi');
    c.font = '600 17px "Hiragino Mincho ProN", serif';
    c.textAlign = 'center';
    c.fillText(String(total), cx, cy + 1);
    c.font = '10px "Hiragino Mincho ProN", serif';
    c.fillStyle = cssVar('--mut');
    c.fillText('件', cx, cy + 15);
  }

  function drawLine(cv, pts) {
    var g = prep(cv, 190), c = g.c;
    var padL = 30, padR = 12, padT = 14, padB = 30;
    var W = g.w - padL - padR, H = g.h - padT - padB;
    c.strokeStyle = cssVar('--line');
    c.lineWidth = 1;
    [1, 4, 7].forEach(function (v) {
      var y = padT + H - (v - 1) / 6 * H;
      c.beginPath(); c.moveTo(padL, y); c.lineTo(padL + W, y); c.stroke();
      c.fillStyle = cssVar('--mut');
      c.font = '10px "Hiragino Mincho ProN", serif';
      c.textAlign = 'right';
      c.fillText(v === 7 ? '大吉' : (v === 4 ? '吉' : '大凶'), padL - 6, y + 3);
    });
    if (pts.length < 2) {
      c.fillStyle = cssVar('--mut');
      c.textAlign = 'center';
      c.fillText('2か月以上の記録で推移が出ます', padL + W / 2, padT + H / 2);
      return;
    }
    var stepX = W / (pts.length - 1);
    // 線の下にうすい光
    var fillG = c.createLinearGradient(0, padT, 0, padT + H);
    fillG.addColorStop(0, cssVar('--shu'));
    fillG.addColorStop(1, 'rgba(0,0,0,0)');
    c.beginPath();
    pts.forEach(function (p, i) {
      var x = padL + stepX * i, y = padT + H - (p.v - 1) / 6 * H;
      i ? c.lineTo(x, y) : c.moveTo(x, y);
    });
    c.lineTo(padL + W, padT + H); c.lineTo(padL, padT + H); c.closePath();
    c.globalAlpha = 0.18; c.fillStyle = fillG; c.fill(); c.globalAlpha = 1;
    c.beginPath();
    pts.forEach(function (p, i) {
      var x = padL + stepX * i, y = padT + H - (p.v - 1) / 6 * H;
      i ? c.lineTo(x, y) : c.moveTo(x, y);
    });
    c.strokeStyle = cssVar('--shu');
    c.lineWidth = 2.2;
    c.lineJoin = 'round';
    c.shadowColor = cssVar('--shu'); c.shadowBlur = 8;
    c.stroke();
    c.shadowBlur = 0;
    pts.forEach(function (p, i) {
      var x = padL + stepX * i, y = padT + H - (p.v - 1) / 6 * H;
      c.beginPath(); c.arc(x, y, 4, 0, Math.PI * 2);
      c.fillStyle = cssVar('--shu'); c.fill();
      c.lineWidth = 1.5; c.strokeStyle = 'rgba(255,255,255,.85)'; c.stroke();
      if (i === 0 || i === pts.length - 1 || pts.length <= 6) {
        c.fillStyle = cssVar('--mut');
        c.font = '9.5px "Hiragino Mincho ProN", serif';
        c.textAlign = 'center';
        c.fillText(p.label, x, g.h - 10);
      }
    });
  }

  function drawBar(cv, data) {
    var rows = data.slice(0, 6);
    var h = Math.max(120, rows.length * 30 + 20);
    var g = prep(cv, h), c = g.c;
    var max = Math.max.apply(null, rows.map(function (d) { return d.n; }));
    var labelW = Math.min(110, g.w * 0.38);
    rows.forEach(function (d, i) {
      var y = 12 + i * 30;
      c.fillStyle = cssVar('--sumi');
      c.font = '12px "Hiragino Mincho ProN", serif';
      c.textAlign = 'left';
      var name = d.key.length > 7 ? d.key.slice(0, 7) + '…' : d.key;
      c.fillText(name, 0, y + 13);
      var bw = (g.w - labelW - 26) * (d.n / max);
      var bg = c.createLinearGradient(labelW, 0, labelW + Math.max(2, bw), 0);
      bg.addColorStop(0, cssVar('--kin'));
      bg.addColorStop(1, cssVar('--shu'));
      c.fillStyle = bg;
      c.beginPath();
      if (c.roundRect) c.roundRect(labelW, y + 3, Math.max(4, bw), 13, 6.5);
      else c.rect(labelW, y + 3, Math.max(2, bw), 13);
      c.fill();
      c.fillStyle = cssVar('--mut');
      c.font = '11px "Hiragino Mincho ProN", serif';
      c.fillText(String(d.n), labelW + Math.max(2, bw) + 6, y + 14);
    });
  }

  function renderStats() {
    var box = $('#stats');
    var rows = state.records;
    if (!rows.length) {
      box.innerHTML = '<p class="empty">記録が集まると、ここに運勢の姿が現れます。</p>';
      return;
    }
    var fc = {}, sc = {}, mm = {};
    rows.forEach(function (r) {
      if (r.fortune) fc[r.fortune] = (fc[r.fortune] || 0) + 1;
      if (r.shrine) sc[r.shrine] = (sc[r.shrine] || 0) + 1;
      if (r.date && RANK[r.fortune]) {
        var k = String(r.date).slice(0, 7);
        (mm[k] = mm[k] || []).push(RANK[r.fortune]);
      }
    });
    var fData = Object.keys(fc).sort(function (a, b) {
      return (RANK[b] || 0) - (RANK[a] || 0);
    }).map(function (k) { return { key: k, n: fc[k] }; });
    var sData = Object.keys(sc).sort(function (a, b) { return sc[b] - sc[a]; })
      .map(function (k) { return { key: k, n: sc[k] }; });
    var mKeys = Object.keys(mm).sort();
    var manyYears = mKeys.length && mKeys[0].slice(0, 4) !== mKeys[mKeys.length - 1].slice(0, 4);
    var mData = mKeys.map(function (k) {
      var a = mm[k];
      var p = k.split('-');
      return {
        label: (manyYears ? p[0].slice(2) + '/' : '') + Number(p[1]) + '月',
        v: a.reduce(function (s, v) { return s + v; }, 0) / a.length
      };
    });

    box.innerHTML =
      '<div class="chart"><h3>運勢の分布</h3><canvas id="cv-pie"></canvas>' +
        '<div class="legend">' + fData.map(function (d) {
          return '<span><i style="background:' + colorOf(d.key) + ';opacity:' + alphaOf(d.key) + '"></i>' +
            esc(d.key) + ' ' + d.n + '</span>';
        }).join('') + '</div></div>' +
      '<div class="chart"><h3>月ごとの運勢の推移</h3><canvas id="cv-line"></canvas></div>' +
      '<div class="chart"><h3>神社ごとの参拝回数</h3><canvas id="cv-bar"></canvas></div>';

    drawPie($('#cv-pie'), fData);
    drawLine($('#cv-line'), mData);
    drawBar($('#cv-bar'), sData);
  }

  /* ───────── 控え（書き出し・読み込み） ───────── */

  function blobToDataUrl(b) {
    return new Promise(function (res, rej) {
      var fr = new FileReader();
      fr.onload = function () { res(fr.result); };
      fr.onerror = function () { rej(new Error('写真を書き出せませんでした')); };
      fr.readAsDataURL(b);
    });
  }

  /** 全記録を1つのファイルにする。写真が多くても長い文字列を作らないよう、1件1行の部品にしてつなぐ */
  function buildBackup() {
    return DB.all().then(function (rows) {
      var parts = [JSON.stringify({
        app: '御神籤帖', version: 1, exportedAt: new Date().toISOString(), count: rows.length
      }).slice(0, -1) + ',"records":[\n'];
      return rows.reduce(function (chain, r, i) {
        return chain.then(function () {
          return r.photo ? blobToDataUrl(r.photo) : null;
        }).then(function (d) {
          var o = Object.assign({}, r);
          delete o.photo; delete o.thumb;
          if (d) o.photoData = d;
          parts.push(new Blob([(i ? ',\n' : '') + JSON.stringify(o)]));
        });
      }, Promise.resolve()).then(function () {
        parts.push('\n]}');
        return { n: rows.length, file: new File(parts, 'goshinsencho-' + today() + '.json', { type: 'application/json' }) };
      });
    });
  }

  function canShareFile(f) {
    try { return matchMedia('(pointer: coarse)').matches && !!navigator.canShare && navigator.canShare({ files: [f] }); }
    catch (e) { return false; }
  }

  var ready = null;       // 作り終えて、保存の一押しを待っているファイル
  function exportDone(n) {
    ready = null;
    try { localStorage.setItem('gsc.lastExport', today()); } catch (e) {}
    renderStorage(); exportLabels();
    toast(n + '件を書き出しました');
  }
  function exportLabels() {
    ['#btn-export', '#btn-move-file'].forEach(function (id) {
      var b = $(id);
      if (!b.dataset.label) b.dataset.label = b.textContent;
      b.textContent = ready ? '準備できました。もう一度押して保存' : b.dataset.label;
    });
  }
  function deliver(x) {
    if (!canShareFile(x.file)) {
      var a = document.createElement('a');
      a.href = URL.createObjectURL(x.file);
      a.download = x.file.name;
      document.body.appendChild(a); a.click();
      setTimeout(function () { URL.revokeObjectURL(a.href); a.remove(); }, 60000);
      exportDone(x.n);
      return Promise.resolve();
    }
    return navigator.share({ files: [x.file] }).then(function () { exportDone(x.n); }, function (e) {
      if (e && e.name === 'AbortError') { ready = null; exportLabels(); toast('保存を取りやめました', true); return; }
      // 作るのに時間がかかると、iPhoneは共有画面を開くのにもう一押しを求める
      ready = x; exportLabels();
      toast('ファイルの準備ができました。もう一度押して保存してください');
    });
  }
  function exportAll() {
    if (ready) { deliver(ready); return; }
    var bs = [$('#btn-export'), $('#btn-move-file')];
    exportLabels();
    bs.forEach(function (b) { b.disabled = true; });
    buildBackup().then(function (x) {
      if (!x.n) { toast('書き出す記録がありません', true); return null; }
      return deliver(x);
    }).catch(function (err) { toast((err && err.message) || '書き出せませんでした', true); })
      .then(function () { bs.forEach(function (b) { b.disabled = false; }); });
  }

  /* ───────── 保存場所の見張り ───────── */

  /** ブラウザの自動整理で記録が消されないよう、端末に頼む */
  function keepStorage() {
    if (!navigator.storage || !navigator.storage.persist) return Promise.resolve(false);
    return navigator.storage.persist().catch(function () { return false; });
  }
  function renderStorage() {
    var el = $('#store-state');
    if (!el) return;
    var n = 0, bytes = 0, last = '';
    state.records.forEach(function (r) { if (r.photo) { n++; bytes += r.photo.size || 0; } });
    try { last = localStorage.getItem('gsc.lastExport') || ''; } catch (e) {}
    var base = '記録 ' + state.records.length + '件／写真 ' + n + '枚（約' + (bytes / 1048576).toFixed(1) + 'MB）／最後の控え：' +
      (last ? fmtDate(last) : 'まだ取っていません');
    el.textContent = base;
    if (navigator.storage && navigator.storage.persisted) {
      navigator.storage.persisted().then(function (ok) {
        if (ok) el.textContent = base + '／自動整理から保護されています';
      }).catch(function () {});
    }
  }

  /** 同じおみくじかどうかを見分ける鍵（日付・神社・番号・運勢・総評） */
  function recKey(r) {
    return [r.date, r.shrine, r.no, r.fortune, r.summary].map(function (v) {
      return String(v == null ? '' : v).replace(/\s+/g, ' ').trim();
    }).join('\u0001');
  }

  /** 控えの記録を1件ずつ fn に渡す。1件1行の控えは少しずつ読み、端末の記憶を使いすぎない */
  function eachRecord(file, fn) {
    return file.slice(0, 1024).text().then(function (head) {
      if (!/^\{[^\n]*"records":\[\n/.test(head)) return whole();
      return stream();
    });
    function whole() {                       // 以前の形の控え
      return file.text().then(function (txt) {
        var data;
        try { data = JSON.parse(txt); }
        catch (e) { throw new Error('ファイルを読めませんでした。御神籤帖で書き出したJSONを選んでください'); }
        if (!data || !Array.isArray(data.records)) throw new Error('この形式のファイルは読み込めません');
        return data.records.reduce(function (c, r) { return c.then(function () { return fn(r); }); }, Promise.resolve());
      });
    }
    function stream() {
      var STEP = 4 * 1024 * 1024, dec = new TextDecoder(), at = 0, rest = '', first = true, closed = false;
      function line(t) {
        if (first) { first = false; return null; }
        if (t === ']}') { closed = true; return null; }
        if (!t) return null;
        var r;
        try { r = JSON.parse(t.replace(/,$/, '')); }
        catch (e) { throw new Error('ファイルが途中で壊れています。書き出しからやり直してください'); }
        return fn(r);
      }
      function next() {
        if (at >= file.size) {
          return Promise.resolve(line(rest)).then(function () {
            if (!closed) throw new Error('ファイルが途中で切れています。書き出しからやり直してください');
          });
        }
        return file.slice(at, at + STEP).arrayBuffer().then(function (buf) {
          at += STEP;
          var ls = (rest + dec.decode(buf, { stream: at < file.size })).split('\n');
          rest = ls.pop();
          return ls.reduce(function (c, t) { return c.then(function () { return line(t); }); }, Promise.resolve());
        }).then(next);
      }
      return next();
    }
  }

  function dataUrlToBlob(d) {
    return /^data:image\//.test(d || '') ? fetch(d).then(function (res) { return res.blob(); }).catch(function () { return null; }) : Promise.resolve(null);
  }

  function importAll(file) {
    if (!file) return Promise.resolve();
    var added = 0, skipped = 0, filled = 0, have = {};
    toast('読み込んでいます…');
    return DB.all().then(function (rows) {
      // 帖にある分だけを「同じ記録」とみなす（控えの中に同じ内容が2件あれば、2件とも戻す）
      rows.forEach(function (r) { (have[recKey(r)] = have[recKey(r)] || []).push({ id: r.id, photo: !!r.photo }); });
      return eachRecord(file, function (r) {
        if (!r || typeof r !== 'object') { skipped++; return null; }
        var same = (have[recKey(r)] || []).shift();
        if (same && (same.photo || !r.photoData)) { skipped++; return null; }
        return dataUrlToBlob(r.photoData).then(function (blob) {
          return makeThumb(blob).then(function (t) {
            if (same) {                       // 記録はあるが写真が無い：写真だけ補う
              if (!blob) { skipped++; return null; }
              return DB.patch(same.id, function (cur) { cur.photo = blob; cur.thumb = t; return cur; })
                .then(function () { filled++; });
            }
            var o = Object.assign({}, r);
            delete o.id; delete o.photo; delete o.thumb; delete o.photoData;
            if (blob) o.photo = blob;
            if (t) o.thumb = t;
            return DB.save(o).then(function () { added++; });
          });
        });
      });
    }).then(function () {
      keepStorage();
      toast(added + '件を読み込みました' + (filled ? '（写真' + filled + '枚を補いました）' : '') +
        (skipped ? '（同じ記録' + skipped + '件は省きました）' : ''));
    }, function (err) {
      toast((added ? added + '件まで読み込みましたが、' : '') + ((err && err.message) || '読み込めませんでした'), true);
    }).then(reload);
  }

  /* ───────── 引き継ぎ（ホーム画面への入れ直し） ─────────
     APIキーと設定は引き継ぎコード（move.js）、記録と写真は控えのファイルで運ぶ。
     コードには件数も入れ、新しいアプリで全部そろったかを確かめてから、古いアプリを消してもらう。 */

  var MOVE_IN = 'gsc.moveIn';
  var Move = window.createMove ? window.createMove({
    appName: '御神籤帖', codePrefix: 'GOSHINSEN-MOVE1:', keyPrefixes: ['gsc.'],
    notify: function (m) { toast(m, /ません/.test(m)); }
  }) : null;

  function countPhotos() { return state.records.filter(function (r) { return r.photo; }).length; }

  function moveCopy() {
    if (!Move) return;
    var old = localStorage.getItem(MOVE_IN);
    localStorage.setItem(MOVE_IN, JSON.stringify({ n: state.records.length, p: countPhotos(), key: OCR.hasKey() }));
    try { Move.copy(); }                     // コードはこの場で作られるので、件数の印はすぐ戻してよい
    finally { if (old === null) localStorage.removeItem(MOVE_IN); else localStorage.setItem(MOVE_IN, old); }
  }

  /** iPhoneのSafariで開いているか（ホーム画面のアプリとは保存場所が別） */
  function inSafariTab() { return /iPhone|iPad|iPod/.test(navigator.userAgent) && navigator.standalone === false; }

  function renderMove() {
    var el = $('#movebar');
    if (!el) return;
    var want = null, off = false;
    try { want = JSON.parse(localStorage.getItem(MOVE_IN) || 'null'); off = !!sessionStorage.getItem('gsc.moveOff'); } catch (e) {}
    var n = state.records.length, p = countPhotos();
    var fresh = !n && !OCR.hasKey();
    var head = function (t) { return '<h3 class="ttl">' + t + '</h3>'; };
    var fileBtn = '<label class="btn btn-fill"><input type="file" data-move="file" accept="application/json,.json" hidden>控えのファイルを選ぶ</label>';
    var html = '';
    if (want) {
      var ok = n >= want.n && p >= want.p && (!want.key || OCR.hasKey());
      var num = '記録 ' + n + '／' + want.n + '件、写真 ' + p + '／' + want.p + '枚、APIキー ' +
        (OCR.hasKey() ? 'あり' : (want.key ? '未着' : 'なし（前のアプリにも未登録）'));
      html = ok
        ? head('引き継ぎが終わりました') + '<p class="note">' + num + '。すべてそろいました。みくじ帖で中身を見てから、古いアプリを消してください。</p>' +
          '<div class="shot-btns"><button type="button" class="btn btn-fill" data-move="done">確かめました</button></div>'
        : head('引き継ぎの続き：記録と写真') + '<p class="note">いま ' + num + '。<b>古いアプリはまだ消さないでください。</b>前のアプリで保存した控えのファイルを選んでください。</p>' +
          '<div class="shot-btns">' + fileBtn + '</div>';
    } else if (fresh && !off) {
      html = inSafariTab()
        ? head('ホーム画面に追加してお使いください') + '<p class="note">Safariとホーム画面のアプリは、記録の保存場所が別です。共有ボタン →「ホーム画面に追加」で作った新しいアプリを開き、そちらで引き継いでください。</p>' +
          '<div class="shot-btns"><button type="button" class="btn btn-line" data-move="close">閉じる</button></div>'
        : head('前のアプリから引き継ぎますか？') + '<p class="note">前の御神籤帖の「設定 → アプリの入れ直し」で控えを保存し、引き継ぎコードをコピーしてから押してください。</p>' +
          '<div class="shot-btns"><button type="button" class="btn btn-fill" data-move="paste">貼り付けて引き継ぐ</button>' +
          '<button type="button" class="btn btn-line" data-move="close">はじめて使う</button></div>' +
          '<div class="fld move-ta"><textarea id="move-ta" rows="3" placeholder="自動で読めない時は、ここに長押しで貼り付けてから、もう一度押してください" style="display:none"></textarea></div>';
    }
    // 貼り付け欄に入力中の内容を、同じ画面の描き直しで消さない
    if (el.dataset.html === html) return;
    el.dataset.html = html;
    el.innerHTML = html ? '<div class="card">' + html + '</div>' : '';
  }

  function onMoveClick(e) {
    var b = e.target.closest('[data-move]');
    var k = b && b.dataset.move;
    if (k === 'paste' && Move) Move.paste('move-ta');
    if (k === 'close') { try { sessionStorage.setItem('gsc.moveOff', '1'); } catch (x) {} renderMove(); }
    if (k === 'done') { localStorage.removeItem(MOVE_IN); renderMove(); show('list'); }
  }

  function clearAll() {
    if (!confirm('すべての記録と写真を消します。よろしいですか？')) return;
    if (!confirm('元に戻せません。本当に消してよろしいですか？')) return;
    DB.clear().then(function () {
      resetForm();
      toast('すべて消しました');
      return reload();
    }).catch(function () { toast('削除できませんでした', true); });
  }

  /* ───────── 初回の案内 ───────── */

  var TOUR = [
    { n: '其の一', t: 'おみくじを写す', x: 'おみくじを撮るか、アルバムから選びます。記録と写真はこの端末に保存されます。写真を外へ送るのは、次の「読み取る」を押した時だけです。' },
    { n: '其の二', t: '文字を読み取る', x: '「写真から文字を読み取る」を押すと、写真をGoogleのGeminiへ送り、運勢や項目を下書きします。読み違いがあるので、目で確かめて直してください。' },
    { n: '其の三', t: '指針を受け取る', x: '記録が重なると、「指針」に運勢の流れとくり返し現れる言葉、そして今日の一歩が現れます。' }
  ];
  var tourAt = 0;

  function showTour(i) {
    tourAt = i;
    var s = TOUR[i];
    $('#tour-body').innerHTML =
      '<div class="tour-n">' + esc(s.n) + '</div>' +
      '<h3 class="tour-t">' + esc(s.t) + '</h3>' +
      '<p class="tour-x">' + esc(s.x) + '</p>' +
      (i === 0 && !state.records.length ? '<button type="button" class="tour-move" id="tour-move">前のアプリから引き継ぐ</button>' : '');
    if ($('#tour-move')) $('#tour-move').addEventListener('click', function () { endTour(); show('record'); });
    $('#tour-dots').innerHTML = TOUR.map(function (_, k) {
      return '<i class="' + (k === i ? 'is-on' : '') + '"></i>';
    }).join('');
    $('#tour-next').textContent = (i === TOUR.length - 1) ? 'はじめる' : '次へ';
    $('#tour').hidden = false;
  }
  function endTour() {
    $('#tour').hidden = true;
    localStorage.setItem('gsc.tour', '1');
  }

  /* ───────── タブ ───────── */

  function show(name) {
    newDay();
    $$('.tab').forEach(function (t) { t.classList.toggle('is-on', t.id === 'tab-' + name); });
    $$('.tb').forEach(function (b) { b.classList.toggle('is-on', b.dataset.tab === name); });
    if (name === 'guide') renderGuide();
    if (name === 'stats') renderStats();
    if (name === 'list') { fillFilters(); renderList(); }
    if (name === 'settings') renderStorage();
    window.scrollTo(0, 0);
  }

  /** 開いたまま日をまたいだら、手を付けていない参拝日と「今日の一歩」を今日に合わせる */
  function newDay() {
    var d = today();
    if (d === state.day) return;
    if ($('#f-date').value === state.day && !$('#f-id').value) $('#f-date').value = d;
    state.day = d;
    if ($('#tab-guide').classList.contains('is-on')) renderGuide();
  }

  function reload() {
    return DB.all().then(function (rows) {
      state.records = rows;
      ready = null; exportLabels();         // 作り置きの控えは、記録が変わったら使わない
      renderStorage();
      renderMove();
      fillFilters();
      if ($('#tab-list').classList.contains('is-on')) renderList();
      return fillShrineOptions();
    });
  }

  /* ───────── 起動 ───────── */

  function init() {
    initTheme();
    buildSections();
    $('#f-date').value = state.day = today();
    document.addEventListener('visibilitychange', function () { if (document.hidden) keepDraft(); else newDay(); });

    $('#pick-camera').addEventListener('change', onPick);
    $('#pick-album').addEventListener('change', onPick);
    $('#btn-ocr').addEventListener('click', runOcr);
    $('#rot-l').addEventListener('click', function () { rotatePhoto(-90); });
    $('#rot-r').addEventListener('click', function () { rotatePhoto(90); });
    $('#form').addEventListener('submit', submitForm);
    $('#form').addEventListener('input', touched);
    window.addEventListener('pagehide', keepDraft);
    $('#btn-reset').addEventListener('click', function () {
      if (draft.on && !confirm('入力した内容と写真を消します。よろしいですか？')) return;
      resetForm(); toast('入力を消しました');
    });
    $('#f-fortune').addEventListener('change', function () {
      $('#fld-custom').hidden = this.value !== '__custom';
    });
    $$('#f-keep .seg-b').forEach(function (b) {
      b.addEventListener('click', function () {
        $$('#f-keep .seg-b').forEach(function (x) { x.classList.remove('is-on'); });
        b.classList.add('is-on');
        touched();
      });
    });

    ['#q-shrine', '#q-fortune', '#q-month', '#q-sort'].forEach(function (s) {
      $(s).addEventListener('change', renderList);
    });

    var typing = null;
    $('#q-word').addEventListener('input', function () { clearTimeout(typing); typing = setTimeout(renderList, 120); });
    $('#q-clear').addEventListener('click', clearFilters);
    $('#guide').addEventListener('click', function (e) {
      var c = e.target.closest('.chip');
      if (!c) return;
      clearFilters();
      $('#q-word').value = c.dataset.w;
      show('list');
    });

    $('#nav').addEventListener('click', function (e) {
      var b = e.target.closest('.tb');
      if (b) show(b.dataset.tab);
    });

    $('#sheet-close').addEventListener('click', closeSheet);
    document.addEventListener('keydown', function (e) {
      if (e.key !== 'Escape') return;
      if (vw.el && !vw.el.hidden) closeViewer();
      else if (!$('#sheet').hidden) closeSheet();
      else if (!$('#tour').hidden) endTour();
    });
    $('#sheet').addEventListener('click', function (e) {
      if (e.target === this) closeSheet();
    });

    $('#btn-key-save').addEventListener('click', saveKey);
    $('#btn-models').addEventListener('click', fetchModels);
    $('#f-model').addEventListener('change', function () {
      OCR.setModel(this.value);
      renderModels();
      toast(this.value ? ('モデルを ' + this.value + ' にしました') : 'モデルを自動で選びます');
    });
    $('#btn-key-clear').addEventListener('click', clearKey);
    renderKeyState();
    renderModels();
    syncOcrButton();
    $('#btn-theme').addEventListener('click', toggleTheme);
    $('#btn-export').addEventListener('click', exportAll);
    $('#btn-move-file').addEventListener('click', exportAll);
    $('#btn-move-copy').addEventListener('click', moveCopy);
    $('#movebar').addEventListener('click', onMoveClick);
    $('#movebar').addEventListener('change', function (e) {
      if (e.target.dataset.move !== 'file') return;
      var f = e.target.files && e.target.files[0];
      e.target.value = '';
      importAll(f);
    });
    $('#btn-import').addEventListener('change', function (e) {
      var f = e.target.files && e.target.files[0];
      e.target.value = '';
      importAll(f);
    });
    $('#btn-clear').addEventListener('click', clearAll);
    $('#btn-guide-again').addEventListener('click', function () { showTour(0); });

    $('#tour-skip').addEventListener('click', endTour);
    $('#tour-next').addEventListener('click', function () {
      if (tourAt >= TOUR.length - 1) endTour(); else showTour(tourAt + 1);
    });

    window.addEventListener('resize', function () {
      if ($('#tab-stats').classList.contains('is-on')) renderStats();
    });
    window.addEventListener('offline', function () {
      syncOcrButton();
      toast('オフラインになりました。読み取りは使えませんが、記録はできます');
    });
    window.addEventListener('online', function () { syncOcrButton(); });

    reload().then(restoreDraft).then(function () {
      if (!localStorage.getItem('gsc.tour')) showTour(0);
      setTimeout(backfillThumbs, 1200);
    }).catch(function (err) {
      toast(err.message || '記録を読み込めませんでした', true);
    });

    if ('serviceWorker' in navigator) {
      window.addEventListener('load', function () {
        navigator.serviceWorker.register('sw.js').catch(function () {});
      });
    }
  }

  document.addEventListener('DOMContentLoaded', init);
})();
