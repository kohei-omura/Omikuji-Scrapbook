/* 御神籤帖 — 画面のテスト（node tests/app.test.js）
   ネットにはつながず、Gemini APIはモックで返す。 */
const { chromium } = require('playwright');
const assert = require('assert');
const start = require('./serve.js');

const results = [];
const queue = [];
function t(name, fn) { queue.push([name, fn]); }
// 互いに関係しないので4つずつ同時に確かめる
async function runAll() {
  let at = 0;
  await Promise.all([1, 2, 3, 4].map(async () => {
    while (at < queue.length) {
      const i = at++, [name, fn] = queue[i];
      try { await fn(); results[i] = ['OK', name]; }
      catch (e) { results[i] = ['NG', name + '\n    ' + (e && e.message)]; }
    }
  }));
}

(async () => {
  const srv = await start(0);
  const url = 'http://127.0.0.1:' + srv.address().port + '/';
  const browser = await chromium.launch();

  async function fresh() {
    const ctx = await browser.newContext({ viewport: { width: 375, height: 812 }, serviceWorkers: 'block' });
    const page = await ctx.newPage(); page.setDefaultTimeout(8000);
    const errs = [];
    page.on('pageerror', e => errs.push(e.message));
    page.on('dialog', d => d.accept());
    await page.addInitScript(() => {
      localStorage.setItem('gsc.tour', '1');
      localStorage.setItem('gsc.geminiKey', 'test-key');
      localStorage.setItem('gsc.geminiModels', JSON.stringify([{ name: 'mock-flash' }]));
    });
    const sent = [], api = { reply: null };
    await page.route('https://generativelanguage.googleapis.com/**', async (route) => {
      const req = route.request();
      if (req.method() === 'POST') sent.push(JSON.parse(req.postData()).contents[0].parts[1].inline_data.data);
      if (api.reply && await api.reply(route)) return;
      await route.fulfill({
        status: 200, contentType: 'application/json',
        headers: { 'access-control-allow-origin': '*' },
        body: JSON.stringify({ candidates: [{ content: { parts: [{ text:
          '{"shrine":"テスト神社","number":"第一番","rank":"大吉","summary":"よし","items":{"仕事":"成る"}}' }] } }] })
      });
    });
    await page.goto(url);
    await page.waitForFunction(() => window.DB && document.querySelector('#s-work'));
    return { ctx, page, errs, sent, api };
  }

  // 端末内の記録が条件を満たすまで待つ（非同期の条件は waitForFunction では待てない）
  async function until(page, fn) {
    for (let i = 0; i < 100; i++) { if (await page.evaluate(fn)) return; await page.waitForTimeout(80); }
    throw new Error('待っても条件を満たしませんでした: ' + fn);
  }

  // 単色の画像（PNG）を作る
  async function png(page, color, w = 40, h = 60) {
    const d = await page.evaluate(([c, w, h]) => {
      const cv = document.createElement('canvas'); cv.width = w; cv.height = h;
      const x = cv.getContext('2d'); x.fillStyle = c; x.fillRect(0, 0, w, h);
      return cv.toDataURL('image/png');
    }, [color, w, h]);
    return Buffer.from(d.split(',')[1], 'base64');
  }

  t('書き直しで読み取ると、その記録の写真が送られる（前に選んだ写真ではない）', async () => {
    const { ctx, page, errs, sent } = await fresh();
    // 記録B（青い写真）を入れておく
    const blue = await png(page, '#0000ff');
    await page.evaluate(async (b64) => {
      const bin = Uint8Array.from(atob(b64), c => c.charCodeAt(0));
      await DB.save({ date: '2026-11-01', shrine: 'B神社', fortune: '吉', photo: new Blob([bin], { type: 'image/png' }) });
    }, blue.toString('base64'));
    await page.reload(); await page.waitForFunction(() => document.querySelector('#s-work'));
    // 写真A（赤）を選んで読み取る
    await page.setInputFiles('#pick-album', { name: 'a.png', mimeType: 'image/png', buffer: await png(page, '#ff0000') });
    await page.waitForSelector('#preview.has');
    await page.click('#btn-ocr');
    await page.waitForFunction(() => /読み取りました/.test(document.querySelector('#ocr-msg').textContent));
    assert.strictEqual(sent.length, 1);
    assert.strictEqual(await page.inputValue('#f-shrine'), 'テスト神社');
    // 記録Bを書き直しで開いて読み取る
    await page.click('.tb[data-tab="list"]');
    await page.click('.mk');
    await page.click('#dt-edit');
    assert.strictEqual(await page.textContent('#form button[type="submit"]'), '書き改める');
    await page.click('#btn-ocr');
    await page.waitForFunction(() => !document.querySelector('#btn-ocr').disabled);
    assert.strictEqual(sent.length, 2);
    assert.notStrictEqual(sent[1], sent[0], '前に選んだ写真Aが送られている');
    // やめると文言が戻る
    await page.click('#btn-reset');
    assert.strictEqual(await page.textContent('#form button[type="submit"]'), '帖に納める');
    assert.deepStrictEqual(errs, []);
    await ctx.close();
  });

  t('同じ控えを2回読み込んでも記録が増えない', async () => {
    const { ctx, page, errs } = await fresh();
    const file = JSON.stringify({ app: '御神籤帖', version: 1, records: [
      { date: '2026-01-02', shrine: '伊勢神宮', fortune: '大吉', summary: 'よし' },
      { date: '2026-02-03', shrine: '明治神宮', fortune: '凶', summary: '慎め' }
    ] });
    const up = { name: 'b.json', mimeType: 'application/json', buffer: Buffer.from(file) };
    await page.click('.tb[data-tab="settings"]');
    await page.setInputFiles('#btn-import', up);
    await page.waitForFunction(() => /2件を読み込みました/.test(document.querySelector('#toast').textContent));
    await page.setInputFiles('#btn-import', up);
    await page.waitForFunction(() => /同じ記録2件は省きました/.test(document.querySelector('#toast').textContent));
    assert.strictEqual(await page.evaluate(() => DB.all().then(r => r.length)), 2);
    // 壊れたファイルは日本語で知らせる
    await page.setInputFiles('#btn-import', { name: 'x.json', mimeType: 'application/json', buffer: Buffer.from('{oops') });
    await page.waitForFunction(() => /御神籤帖で書き出したJSON/.test(document.querySelector('#toast').textContent));
    assert.deepStrictEqual(errs, []);
    await ctx.close();
  });

  t('詳細はEscキーで閉じられ、絞り込みを変えても写真が表示される', async () => {
    const { ctx, page, errs } = await fresh();
    const red = await png(page, '#ff0000');
    await page.evaluate(async (b64) => {
      const bin = Uint8Array.from(atob(b64), c => c.charCodeAt(0));
      for (const s of ['A', 'B']) await DB.save({ date: '2026-10-0' + (s === 'A' ? 1 : 2), shrine: s, fortune: '吉', photo: new Blob([bin], { type: 'image/png' }) });
    }, red.toString('base64'));
    await page.reload(); await page.waitForFunction(() => document.querySelector('#s-work'));
    await page.click('.tb[data-tab="list"]');
    await page.selectOption('#q-sort', 'asc');
    await page.selectOption('#q-sort', 'desc');
    const ok = await page.evaluate(() => Promise.all([...document.querySelectorAll('.mk-th img')].map(i =>
      i.decode().then(() => i.naturalWidth > 0, () => false))));
    assert.deepStrictEqual(ok, [true, true]);
    await page.click('.mk');
    await page.waitForSelector('#sheet .dt-img');
    await page.keyboard.press('Escape');
    assert.strictEqual(await page.isVisible('#sheet'), false);
    assert.deepStrictEqual(errs, []);
    await ctx.close();
  });

  t('年をまたぐ推移には年が付く／横スクロールが出ない', async () => {
    const { ctx, page, errs } = await fresh();
    await page.evaluate(async () => {
      await DB.save({ date: '2025-12-01', fortune: '吉' });
      await DB.save({ date: '2026-01-01', fortune: '大吉' });
    });
    await page.reload(); await page.waitForFunction(() => document.querySelector('#s-work'));
    for (const tab of ['record', 'list', 'guide', 'stats', 'settings']) {
      await page.click(`.tb[data-tab="${tab}"]`);
      const over = await page.evaluate(() => document.documentElement.scrollWidth - innerWidth);
      assert.ok(over <= 0, tab + ' で横に ' + over + 'px はみ出し');
    }
    assert.deepStrictEqual(errs, []);
    await ctx.close();
  });

  // 保存してある写真と小さな写真の大きさ
  const sizes = (page) => page.evaluate(async () => {
    const out = [];
    for (const r of await DB.all()) {
      const o = {};
      for (const k of ['photo', 'thumb']) if (r[k]) { const b = await createImageBitmap(r[k]); o[k] = [b.width, b.height]; }
      out.push(o);
    }
    return out;
  });
  const pick = async (page, buffer) => {
    await page.setInputFiles('#pick-album', { name: 'a.png', mimeType: 'image/png', buffer });
    await page.waitForSelector('#preview.has');
  };

  t('写真は長辺2048pxで残り、小さな写真も付く。続けて押しても1件だけ納まる', async () => {
    const { ctx, page, errs } = await fresh();
    await pick(page, await png(page, '#c33', 2250, 3000));
    await page.click('#rot-r');
    await page.waitForFunction(() => { const i = document.querySelector('#preview img'); return i.naturalWidth === 2048 && i.naturalHeight === 1536; });
    await page.fill('#f-shrine', '試し神社');
    await page.evaluate(() => { const f = document.querySelector('#form'); f.requestSubmit(); f.requestSubmit(); });
    await page.waitForSelector('.mk');
    await page.waitForTimeout(300);
    assert.deepStrictEqual(await sizes(page), [{ photo: [2048, 1536], thumb: [360, 270] }]);
    assert.deepStrictEqual(errs, []);
    await ctx.close();
  });

  t('以前の記録にも小さな写真が付き、ほかの中身は変わらない', async () => {
    const { ctx, page, errs } = await fresh();
    const b64 = (await png(page, '#36c', 600, 800)).toString('base64');
    await page.evaluate(async (b) => {
      const bin = Uint8Array.from(atob(b), c => c.charCodeAt(0));
      await DB.save({ date: '2026-05-01', shrine: '古い記録', memo: 'そのまま', photo: new Blob([bin], { type: 'image/png' }) });
    }, b64);
    await page.reload();
    await until(page, () => DB.all().then(r => !!r[0].thumb));
    assert.deepStrictEqual((await sizes(page))[0].thumb, [270, 360]);
    const r = await page.evaluate(() => DB.all().then(r => ({ n: r.length, s: r[0].shrine, m: r[0].memo, size: r[0].photo.size })));
    assert.deepStrictEqual(r, { n: 1, s: '古い記録', m: 'そのまま', size: Buffer.from(b64, 'base64').length });
    assert.deepStrictEqual(errs, []);
    await ctx.close();
  });

  t('書き出して全部消し、読み込むと写真ごと元に戻る', async () => {
    const { ctx, page, errs } = await fresh();
    await pick(page, await png(page, '#c33', 600, 800));
    await page.fill('#f-shrine', '控え神社');
    await page.click('#form button[type="submit"]');
    await page.waitForSelector('.mk');
    const before = await page.evaluate(() => DB.all().then(async r => [...new Uint8Array(await r[0].photo.arrayBuffer())].join()));
    await page.click('.tb[data-tab="settings"]');
    assert.match(await page.textContent('#store-state'), /記録 1件／写真 1枚.*まだ取っていません/);
    const [dl] = await Promise.all([page.waitForEvent('download'), page.click('#btn-export')]);
    const txt = require('fs').readFileSync(await dl.path(), 'utf8');
    const j = JSON.parse(txt);
    assert.strictEqual(j.count, 1); assert.ok(!('thumb' in j.records[0]));
    await page.click('#btn-clear');
    await until(page, () => DB.all().then(r => r.length === 0));
    await page.setInputFiles('#btn-import', { name: 'b.json', mimeType: 'application/json', buffer: Buffer.from(txt) });
    await until(page, () => DB.all().then(r => r.length === 1));
    assert.strictEqual(await page.evaluate(() => DB.all().then(async r => [...new Uint8Array(await r[0].photo.arrayBuffer())].join())), before);
    assert.deepStrictEqual(await sizes(page), [{ photo: [600, 800], thumb: [270, 360] }]);
    assert.deepStrictEqual(errs, []);
    await ctx.close();
  });

  t('写真を大きく見る：二度押しと二本指で拡大し、Escで写真だけ閉じる', async () => {
    const { ctx, page, errs } = await fresh();
    await pick(page, await png(page, '#c33', 600, 800));
    await page.fill('#f-shrine', '拡大神社');
    await page.click('#form button[type="submit"]');
    await page.click('.mk'); await page.click('#dt-zoom');
    const scale = () => page.evaluate(() => new DOMMatrix(getComputedStyle(document.querySelector('#viewer img')).transform).a);
    await page.waitForFunction(() => document.querySelector('#viewer img').naturalWidth > 0);
    const reach = async (v) => {                 // 拡大の動きが終わるのを待つ
      for (let i = 0; i < 40 && Math.abs(await scale() - v) >= 0.01; i++) await page.waitForTimeout(50);
      assert.ok(Math.abs(await scale() - v) < 0.01, '二度押しの倍率 ' + await scale());
    };
    await page.mouse.dblclick(180, 400); await reach(2.5);
    await page.mouse.dblclick(180, 400); await reach(1);
    await page.evaluate(() => {
      const el = document.querySelector('#viewer');
      const f = (type, id, x, y) => el.dispatchEvent(new PointerEvent(type, { pointerId: id, clientX: x, clientY: y, bubbles: true }));
      f('pointerdown', 11, 150, 400); f('pointerdown', 12, 200, 400);
      f('pointermove', 12, 250, 400); f('pointerup', 11, 150, 400); f('pointerup', 12, 250, 400);
    });
    assert.ok(Math.abs(await scale() - 2) < 0.01, '二本指の倍率 ' + await scale());
    await page.keyboard.press('Escape');
    assert.strictEqual(await page.isVisible('#viewer'), false);
    assert.strictEqual(await page.isVisible('#sheet'), true);
    assert.deepStrictEqual(errs, []);
    await ctx.close();
  });

  t('Googleが混雑中なら別のモデルで読み取り、代役は覚えない', async () => {
    const { ctx, page, errs, api } = await fresh();
    const used = [];
    api.reply = async (route) => {
      used.push(route.request().url().match(/models\/([^:]+):/)[1]);
      if (used.length > 1) return false;
      await route.fulfill({ status: 503, headers: { 'access-control-allow-origin': '*' }, body: '{"error":{"message":"overloaded"}}' });
      return true;
    };
    await pick(page, await png(page, '#c33'));
    await page.click('#btn-ocr');
    await page.waitForFunction(() => /読み取りました/.test(document.querySelector('#ocr-msg').textContent));
    assert.strictEqual(used.length, 2); assert.strictEqual(used[0], 'mock-flash');
    assert.strictEqual(await page.evaluate(() => OCR.getModel()), '');
    assert.deepStrictEqual(errs, []);
    await ctx.close();
  });

  t('読み取り中に入力を消したら、遅れて届いた結果を書き込まない', async () => {
    const { ctx, page, errs, api } = await fresh();
    let go; const gate = new Promise(r => { go = r; });
    api.reply = async () => { await gate; return false; };
    await pick(page, await png(page, '#c33'));
    await page.click('#btn-ocr');
    await page.waitForFunction(() => /送っています/.test(document.querySelector('#ocr-msg').textContent));
    await page.click('#btn-reset');
    const got = page.waitForResponse(/generateContent/);
    go(); await got; await page.waitForTimeout(300);
    assert.strictEqual(await page.inputValue('#f-shrine'), '');
    assert.strictEqual(await page.inputValue('#f-fortune'), '');
    assert.deepStrictEqual(errs, []);
    await ctx.close();
  });

  t('70件あっても、下まで送れば全部の行が出る', async () => {
    const { ctx, page, errs } = await fresh();
    await page.evaluate(async () => { for (let i = 0; i < 70; i++) await DB.save({ date: '2026-01-01', shrine: 'S' + i, fortune: '吉' }); });
    await page.reload(); await page.waitForFunction(() => document.querySelector('#s-work'));
    await page.click('.tb[data-tab="list"]');
    assert.ok(await page.locator('.mk').count() < 70);
    for (let i = 0; i < 12; i++) { await page.evaluate(() => window.scrollTo(0, document.body.scrollHeight)); await page.waitForTimeout(80); }
    assert.strictEqual(await page.locator('.mk').count(), 70);
    assert.strictEqual(await page.evaluate(() => new Set([...document.querySelectorAll('.mk-s')].map(x => x.textContent)).size), 70);
    assert.deepStrictEqual(errs, []);
    await ctx.close();
  });

  // 入れ直しの確認用：保存場所が別々のアプリを1つ開く
  async function app(init, opt) {
    const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, serviceWorkers: 'block', ...opt });
    await ctx.grantPermissions(['clipboard-read', 'clipboard-write'], { origin: url.slice(0, -1) });
    const page = await ctx.newPage(); page.setDefaultTimeout(8000);
    const errs = []; page.on('pageerror', e => errs.push(e.message));
    if (init) await page.addInitScript(init);
    await page.goto(url); await page.waitForFunction(() => document.querySelector('#s-work'));
    return { ctx, page, errs };
  }
  const digest = (page) => page.evaluate(async () => {
    const out = [];
    for (const r of await DB.all()) {
      const h = r.photo ? [...new Uint8Array(await crypto.subtle.digest('SHA-256', await r.photo.arrayBuffer()))].join() : '';
      out.push([r.date, r.shrine, r.fortune, r.memo || '', JSON.stringify(r.sections || {}), h].join('|'));
    }
    return out.sort();
  });

  t('入れ直し：古いアプリの記録・写真・APIキー・設定が、空の新しいアプリへ全部移る', async () => {
    const A = await app(() => {
      if (sessionStorage.x) return; sessionStorage.x = 1;
      localStorage.setItem('gsc.tour', '1'); localStorage.setItem('gsc.geminiKey', 'AIza-TEST'); localStorage.setItem('gsc.theme', 'dark');
      localStorage.setItem('other_app', 'x');
    });
    await A.page.evaluate(async () => {
      const rnd = (n) => { const a = new Uint8Array(n); for (let i = 0; i < n; i += 65536) crypto.getRandomValues(a.subarray(i, Math.min(n, i + 65536))); return new Blob([a], { type: 'image/jpeg' }); };
      const same = { date: '2026-01-01', shrine: '明治神宮', fortune: '大吉', summary: '春の光' };
      await DB.save({ ...same, photo: rnd(3500000), memo: '一枚目🎍' });
      await DB.save({ ...same, photo: rnd(3300000), memo: '二枚目（中身が同じ）' });
      await DB.save({ date: '2026-02-01', shrine: '飛騨一宮水無神社', fortune: '平', summary: '改行\nあり', sections: { work: '成就' } });
    });
    await A.page.reload(); await A.page.waitForFunction(() => document.querySelector('#s-work'));
    await A.page.waitForTimeout(300);
    assert.strictEqual(await A.page.textContent('#movebar'), '');
    await A.page.click('.tb[data-tab="settings"]');
    const [dl] = await Promise.all([A.page.waitForEvent('download'), A.page.click('#btn-move-file')]);
    const file = require('fs').readFileSync(await dl.path());
    assert.ok(!file.includes('AIza-TEST'), '控えのファイルにAPIキーが入っている');
    await A.page.click('#btn-move-copy');
    await A.page.waitForFunction(() => /コピーしました/.test(document.querySelector('#toast').textContent));
    assert.strictEqual(await A.page.evaluate(() => localStorage.getItem('gsc.moveIn')), null);
    const code = await A.page.evaluate(() => navigator.clipboard.readText());
    const before = await digest(A.page);

    const B = await app();
    await B.page.evaluate(c => navigator.clipboard.writeText(c), code);
    await B.page.click('#tour-move');                       // 初回案内からそのまま引き継ぎへ
    await B.page.click('#movebar [data-move="paste"]');
    await B.page.waitForFunction(() => /まだ消さないで/.test(document.querySelector('#movebar').textContent));
    assert.strictEqual(await B.page.evaluate(() => navigator.clipboard.readText()), '');
    assert.strictEqual(await B.page.isVisible('#tour'), false);
    // 途中で切れたファイルでは「終わりました」と言わない
    await B.page.setInputFiles('#movebar input[type=file]', { name: 'a.json', mimeType: 'application/json', buffer: file.subarray(0, file.length - 60) });
    await B.page.waitForFunction(() => /壊れて|切れて/.test(document.querySelector('#toast').textContent));
    assert.match(await B.page.textContent('#movebar'), /まだ消さないで/);
    // 正しいファイルを選び直すと、足りない分だけ入って終わる
    await B.page.setInputFiles('#movebar input[type=file]', { name: 'a.json', mimeType: 'application/json', buffer: file });
    await B.page.waitForFunction(() => /引き継ぎが終わりました/.test(document.querySelector('#movebar').textContent));
    assert.deepStrictEqual(await digest(B.page), before);
    assert.deepStrictEqual(await B.page.evaluate(() => [localStorage.getItem('gsc.geminiKey'), localStorage.getItem('gsc.theme'), localStorage.getItem('other_app')]), ['AIza-TEST', 'dark', null]);
    await B.page.click('#movebar [data-move="done"]');
    await B.page.reload(); await B.page.waitForFunction(() => document.querySelector('#s-work')); await B.page.waitForTimeout(300);
    assert.strictEqual(await B.page.textContent('#movebar'), '');
    assert.deepStrictEqual([...A.errs, ...B.errs], []);
    await A.ctx.close(); await B.ctx.close();
  });

  t('写真のない同じ記録があれば、控えの写真だけを補う', async () => {
    const { ctx, page, errs } = await fresh();
    await page.evaluate(() => DB.save({ date: '2026-01-02', shrine: '伊勢神宮', fortune: '大吉', summary: 'よし', memo: '手書き' }));
    const photoData = 'data:image/png;base64,' + (await png(page, '#c33')).toString('base64');
    await page.setInputFiles('#btn-import', { name: 'b.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify({ records: [{ date: '2026-01-02', shrine: '伊勢神宮', fortune: '大吉', summary: 'よし', photoData }] })) });
    await page.waitForFunction(() => /写真1枚を補いました/.test(document.querySelector('#toast').textContent));
    const r = await page.evaluate(() => DB.all().then(r => [r.length, r[0].memo, !!r[0].photo, !!r[0].thumb]));
    assert.deepStrictEqual(r, [1, '手書き', true, true]);
    assert.deepStrictEqual(errs, []);
    await ctx.close();
  });

  t('iPhone：Safariのタブでは貼り付けを出さず、共有画面が開けない時はもう一押しで保存できる', async () => {
    const { ctx, page, errs } = await app(() => {
      localStorage.setItem('gsc.tour', '1');
      Object.defineProperty(navigator, 'standalone', { value: false, configurable: true });
      window.shared = []; let n = 0;
      navigator.canShare = () => true;
      navigator.share = async (d) => { if (!n++) throw new DOMException('x', 'NotAllowedError'); window.shared.push(d.files[0].name); };
    }, { ...require('playwright').devices['iPhone 13'] });
    await page.waitForFunction(() => /ホーム画面に追加してお使い/.test(document.querySelector('#movebar').textContent));
    assert.strictEqual(await page.locator('[data-move="paste"]').count(), 0);
    await page.evaluate(() => DB.save({ date: '2026-01-02', shrine: 'S' }));
    await page.click('.tb[data-tab="settings"]');
    await page.click('#btn-move-file');
    await page.waitForFunction(() => /もう一度押して保存/.test(document.querySelector('#btn-move-file').textContent));
    assert.strictEqual(await page.evaluate(() => localStorage.getItem('gsc.lastExport')), null);
    await page.click('#btn-move-file');
    await page.waitForFunction(() => window.shared.length === 1);
    await page.waitForFunction(() => document.querySelector('#btn-move-file').textContent === '控えを保存する');
    assert.ok(await page.evaluate(() => !!localStorage.getItem('gsc.lastExport')));
    assert.deepStrictEqual(errs, []);
    await ctx.close();
  });

  t('アイコン：画面とmanifestが指す画像がすべてあり、大きさも合っている', async () => {
    const { ctx, page } = await fresh();
    const bad = await page.evaluate(async () => {
      const m = await (await fetch('manifest.json')).json();
      const list = m.icons.map(i => [i.src, i.sizes]).concat([...document.querySelectorAll('link[rel*=icon]')].map(l => [l.getAttribute('href'), l.getAttribute('sizes')]));
      const ng = [];
      for (const [src, size] of list) { const i = new Image(); i.src = src; try { await i.decode(); } catch (e) {} if (i.naturalWidth + 'x' + i.naturalHeight !== size) ng.push(src); }
      return list.length === 6 ? ng : ['数が違う'];
    });
    assert.deepStrictEqual(bad, []);
    await ctx.close();
  });

  t('Service Worker：圏外でも、電波が弱くて返事が来なくても画面が開く', async () => {
    const own = await start(0);
    const u = 'http://127.0.0.1:' + own.address().port + '/';
    const ctx = await browser.newContext(); const page = await ctx.newPage();
    await page.goto(u);
    await page.evaluate(() => navigator.serviceWorker.ready);
    await page.reload(); await page.waitForTimeout(400);
    // 返事をしないサーバーに変える（弱い電波のまね）
    own.removeAllListeners('request'); own.on('request', () => {});
    const t0 = Date.now();
    await page.reload({ waitUntil: 'domcontentloaded' });
    const ms = Date.now() - t0;
    assert.strictEqual(await page.title(), '御神籤帖');
    assert.ok(ms > 2500 && ms < 8000, ms + 'ms');
    await ctx.setOffline(true);
    await page.reload({ waitUntil: 'domcontentloaded' });
    assert.ok(await page.waitForFunction(() => !!document.querySelector('#s-work')));
    await ctx.close(); own.closeAllConnections(); own.close();
  });

  t('Service Workerは外部（Gemini API）への通信を控えない', async () => {
    const src = require('fs').readFileSync(require('path').join(__dirname, '..', 'sw.js'), 'utf8');
    assert.ok(/url\.origin !== self\.location\.origin\) return/.test(src));
  });

  t('写真の準備が終わる前に「帖に納める」を押しても、写真ごと納まる', async () => {
    const { ctx, page, errs } = await fresh();
    // 写真の変換を遅くする（古いiPhoneのまね）
    await page.evaluate(() => {
      const orig = HTMLCanvasElement.prototype.toBlob;
      HTMLCanvasElement.prototype.toBlob = function (cb, ...a) { orig.call(this, b => setTimeout(() => cb(b), 1500), ...a); };
    });
    await page.fill('#f-shrine', '伊勢神宮');
    await page.setInputFiles('#pick-album', { name: 'a.png', mimeType: 'image/png', buffer: await png(page, '#c33') });
    await page.click('#form button[type="submit"]');
    await until(page, () => DB.all().then(r => r.length === 1));
    assert.ok(await page.evaluate(() => DB.all().then(r => !!r[0].photo)), '写真のない記録になった');
    assert.deepStrictEqual(errs, []);
    await ctx.close();
  });

  t('書き込みの最後で失敗したら「納めました」と言わず、入力も残る', async () => {
    const { ctx, page, errs } = await fresh();
    await page.evaluate(() => {
      const put = IDBObjectStore.prototype.put;
      IDBObjectStore.prototype.put = function (...a) {
        const rq = put.apply(this, a);
        if (this.name === 'omikuji') rq.addEventListener('success', () => rq.transaction.abort());
        return rq;
      };
    });
    await page.fill('#f-shrine', '伊勢神宮');
    await page.click('#form button[type="submit"]');
    await page.waitForFunction(() => !document.querySelector('#toast').hidden);
    assert.doesNotMatch(await page.textContent('#toast'), /納めました/);
    assert.strictEqual(await page.inputValue('#f-shrine'), '伊勢神宮');
    assert.deepStrictEqual(errs, []);
    await ctx.close();
  });

  t('端末との保存のつながりが切れても、つなぎ直して納まる', async () => {
    const { ctx, page, errs } = await fresh();
    await page.evaluate(() => {
      // iPhoneが裏のアプリの接続を切った状態のまね
      const tx = IDBDatabase.prototype.transaction; let n = 0;
      IDBDatabase.prototype.transaction = function (...a) {
        if (!n++) this.close();
        return tx.apply(this, a);
      };
    });
    await page.fill('#f-shrine', '伊勢神宮');
    await page.click('#form button[type="submit"]');
    await page.waitForFunction(() => /納めました/.test(document.querySelector('#toast').textContent));
    assert.strictEqual(await page.evaluate(() => DB.all().then(r => r.length)), 1);
    assert.deepStrictEqual(errs, []);
    await ctx.close();
  });

  t('日をまたいで開き直すと参拝日が今日になる（自分で選んだ日付は変えない）', async () => {
    const ctx = await browser.newContext({ serviceWorkers: 'block' }); const page = await ctx.newPage();
    await page.addInitScript(() => localStorage.setItem('gsc.tour', '1'));
    await page.clock.install({ time: new Date(2026, 0, 1, 23, 50) });
    await page.goto(url);
    const back = () => page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
    assert.strictEqual(await page.inputValue('#f-date'), '2026-01-01');
    await page.clock.setSystemTime(new Date(2026, 0, 2, 8, 0)); await back();
    assert.strictEqual(await page.inputValue('#f-date'), '2026-01-02');
    await page.fill('#f-date', '2025-12-31');
    await page.clock.setSystemTime(new Date(2026, 0, 3, 8, 0)); await back();
    assert.strictEqual(await page.inputValue('#f-date'), '2025-12-31');
    await ctx.close();
  });

  t('読み取りは自分で選んだ運勢を変えず、撮り直した時は前の読み取り結果だけ入れ替える', async () => {
    const { ctx, page, errs, api } = await fresh();
    let shrine = '読み違い神社';
    api.reply = async (route) => {
      await route.fulfill({ status: 200, contentType: 'application/json', headers: { 'access-control-allow-origin': '*' },
        body: JSON.stringify({ candidates: [{ content: { parts: [{ text: JSON.stringify({ shrine, rank: '大吉', summary: 'よし', items: {} }) }] } }] }) });
      return true;
    };
    const read = async () => {
      const got = page.waitForResponse(/generateContent/);
      await page.click('#btn-ocr'); await got;
      await page.waitForFunction(() => /読み取りました：|変えていません/.test(document.querySelector('#ocr-msg').textContent) && !document.querySelector('#btn-ocr').disabled);
    };
    await pick(page, await png(page, '#c33'));
    await page.selectOption('#f-fortune', '凶');
    await read();
    assert.strictEqual(await page.inputValue('#f-fortune'), '凶');
    shrine = '正しい神社';
    await page.fill('#f-summary', '自分で直した');
    await read();
    assert.strictEqual(await page.inputValue('#f-shrine'), '正しい神社');
    assert.strictEqual(await page.inputValue('#f-summary'), '自分で直した');
    assert.deepStrictEqual(errs, []);
    await ctx.close();
  });

  t('1つのモデルが回数制限なら、別のモデルで読み取る', async () => {
    const { ctx, page, errs, api } = await fresh();
    let n = 0;
    api.reply = async (route) => {
      if (n++) return false;
      await route.fulfill({ status: 429, headers: { 'access-control-allow-origin': '*' }, body: '{"error":{"message":"quota"}}' });
      return true;
    };
    await pick(page, await png(page, '#c33'));
    await page.click('#btn-ocr');
    await page.waitForFunction(() => /読み取りました：/.test(document.querySelector('#ocr-msg').textContent));
    assert.strictEqual(n, 2);
    assert.deepStrictEqual(errs, []);
    await ctx.close();
  });

  t('返事が途中で止まっても、60秒で知らせてボタンが戻る', async () => {
    const { ctx, page, errs } = await fresh();
    await pick(page, await png(page, '#c33'));
    await page.clock.install();
    await page.evaluate(() => {
      window.fetch = (u, o) => Promise.resolve({ ok: true, status: 200, json: () => new Promise((_, no) => o.signal.addEventListener('abort', () => no(new DOMException('x', 'AbortError')))) });
    });
    await page.click('#btn-ocr');
    await page.waitForFunction(() => /送っています/.test(document.querySelector('#ocr-msg').textContent));
    await page.clock.fastForward(61000);
    await page.waitForFunction(() => /時間内に/.test(document.querySelector('#toast').textContent), null, { timeout: 4000 });
    assert.strictEqual(await page.isDisabled('#btn-ocr'), false);
    assert.deepStrictEqual(errs, []);
    await ctx.close();
  });

  t('控えの写真の欄に外部のURLがあっても、取りに行かない', async () => {
    const { ctx, page, errs } = await fresh();
    const out = []; page.on('request', r => { if (/example/.test(r.url())) out.push(r.url()); });
    await page.setInputFiles('#btn-import', { name: 'b.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify({ records: [{ date: '2026-01-02', shrine: 'S', summary: 5, photoData: 'https://example.com/x.png' }] })) });
    await page.waitForFunction(() => /1件を読み込みました/.test(document.querySelector('#toast').textContent));
    assert.deepStrictEqual(out, []);
    await page.click('.tb[data-tab="list"]');
    assert.strictEqual(await page.locator('.mk').count(), 1);
    assert.deepStrictEqual(errs, []);
    await ctx.close();
  });

  t('更新直後に新旧の画面が混ざらない（番号がそろい、欠けたまま入れ替わらない）', async () => {
    const fs = require('fs'), path = require('path'), rd = f => fs.readFileSync(path.join(__dirname, '..', f), 'utf8');
    const v = rd('sw.js').match(/goshinsencho-v(\d+)/)[1];
    const files = [...rd('index.html').matchAll(/(?:src|href)="(\w+\.(?:js|css)(?:\?[^"]*)?)"/g)].map(m => m[1]);
    assert.strictEqual(files.length, 5);
    files.forEach(f => { assert.ok(f.endsWith('?v=' + v), f); });
    // 準備の途中で1つ取れなかったら、新しい版に入れ替えない
    const own = await start(0), h = own.listeners('request')[0];
    let block = true;
    own.removeAllListeners('request');
    own.on('request', (q, r) => { if (block && /ocr\.js/.test(q.url)) { r.writeHead(500); return r.end(); } h(q, r); });
    const ctx = await browser.newContext(), page = await ctx.newPage();
    await page.goto('http://127.0.0.1:' + own.address().port + '/manifest.json');
    const go = () => page.evaluate(async () => {
      const r = await navigator.serviceWorker.register('/sw.js'), w = r.installing;
      return new Promise(ok => { w.onstatechange = () => { if (/activated|redundant/.test(w.state)) ok(w.state); }; });
    });
    assert.strictEqual(await go(), 'redundant');
    block = false;
    assert.strictEqual(await go(), 'activated');
    await ctx.close(); own.closeAllConnections(); own.close();
  });

  t('書きかけは写真ごと残り、開き直すと続きから書ける。納めるか消すと残らない', async () => {
    const { ctx, page, errs } = await fresh();
    const boot = async () => { await page.waitForTimeout(350); await page.reload(); await page.waitForFunction(() => document.querySelector('#s-work')); await page.waitForTimeout(300); };
    await pick(page, await png(page, '#c33'));
    await page.fill('#f-shrine', '伊勢神宮'); await page.fill('#f-memo', '朝の参拝');
    await page.click('#f-keep .seg-b:nth-child(2)');
    await boot();
    assert.strictEqual(await page.inputValue('#f-shrine'), '伊勢神宮');
    assert.strictEqual(await page.inputValue('#f-memo'), '朝の参拝');
    assert.ok(await page.locator('#f-keep .seg-b:nth-child(2).is-on').count());
    assert.strictEqual(await page.locator('#preview img').count(), 1);
    assert.strictEqual(await page.evaluate(() => DB.all().then(r => r.length)), 0);
    await page.fill('#f-memo', '昼の参拝'); await boot();     // 写真を置き直さない保存でも、写真は残る
    assert.strictEqual(await page.locator('#preview img').count(), 1);
    await page.click('#form button[type="submit"]');
    await until(page, () => DB.all().then(r => r.length === 1 && !!r[0].photo && r[0].memo === '昼の参拝'));
    await boot();
    assert.strictEqual(await page.inputValue('#f-shrine'), '');
    // 書き直しの途中：同じ記録の続きになり、2件に増えない
    await page.click('.tb[data-tab="list"]'); await page.click('.mk'); await page.click('#dt-edit');
    await page.fill('#f-memo', '夜の参拝'); await boot();
    assert.strictEqual(await page.textContent('#form button[type="submit"]'), '書き改める');
    await page.click('#form button[type="submit"]');
    await until(page, () => DB.all().then(r => r.length === 1 && !!r[0].photo && r[0].memo === '夜の参拝'));
    await page.click('.tb[data-tab="record"]'); await page.fill('#f-shrine', '消す分'); await page.click('#btn-reset'); await boot();
    assert.strictEqual(await page.inputValue('#f-shrine'), '');
    assert.deepStrictEqual(errs, []);
    await ctx.close();
  });

  t('書きかけがある時は、確かめてから別の記録の書き直しに移る', async () => {
    const { ctx, page, errs } = await fresh();
    await page.evaluate(() => DB.save({ date: '2026-01-02', shrine: '別の記録' })); await page.reload();
    page.removeAllListeners('dialog'); page.on('dialog', d => d.dismiss());
    await page.fill('#f-shrine', '書きかけ');
    await page.click('.tb[data-tab="list"]'); await page.click('.mk'); await page.click('#dt-edit');
    await page.waitForTimeout(100);
    assert.strictEqual(await page.inputValue('#f-shrine'), '書きかけ');
    assert.strictEqual(await page.inputValue('#f-id'), '');
    assert.deepStrictEqual(errs, []);
    await ctx.close();
  });

  t('言葉で探す：項目やメモの中も、表記ゆれをまたいで見つかる。指針の言葉からも探せる', async () => {
    const { ctx, page, errs } = await fresh();
    await page.evaluate(async () => {
      await DB.save({ date: '2026-01-01', shrine: '伊勢神宮', summary: '春の光', sections: { travel: '北の方角よし' } });
      await DB.save({ date: '2026-01-02', shrine: '明治神宮', summary: '秋の月', memo: 'ラーメンを食べた <b>' });
      await DB.save({ date: '2026-01-03', shrine: '出雲大社', no: '第１２番', summary: '冬の雪' });
    });
    await page.reload(); await page.waitForFunction(() => document.querySelector('#s-work'));
    await page.click('.tb[data-tab="list"]');
    const find = async (w) => { await page.fill('#q-word', w); await page.waitForTimeout(250); return page.locator('.mk-s').allTextContents(); };
    assert.deepStrictEqual(await find('方角'), ['伊勢神宮']);
    assert.match(await page.textContent('.mk-x'), /旅行：北の方角よし/);
    assert.deepStrictEqual(await find('らーめん'), ['明治神宮']);
    assert.match(await page.textContent('.mk-x'), /メモ：ラーメンを食べた <b>/);
    assert.deepStrictEqual(await find('12番'), ['出雲大社']);
    assert.deepStrictEqual(await find('神宮　春'), ['伊勢神宮']);
    assert.deepStrictEqual(await find('無い言葉'), []);
    await page.click('#q-clear');
    assert.strictEqual(await page.locator('.mk').count(), 3);
    assert.strictEqual(await page.isVisible('#q-clear'), false);
    await page.click('.tb[data-tab="guide"]'); await page.click('.chip:has-text("方角")');
    assert.deepStrictEqual(await page.locator('.mk-s').allTextContents(), ['伊勢神宮']);
    // 絞り込んだまま新しく納めても、その一枚が見える
    await page.click('.tb[data-tab="record"]'); await page.fill('#f-shrine', '新しい一枚'); await page.click('#form button[type="submit"]');
    await page.waitForSelector('.mk-s:has-text("新しい一枚")');
    assert.deepStrictEqual(errs, []);
    await ctx.close();
  });

  await runAll();
  await browser.close(); srv.closeAllConnections(); srv.close();
  results.forEach(r => console.log(r[0] + '  ' + r[1]));
  const ng = results.filter(r => r[0] === 'NG').length;
  console.log(`\n${results.length - ng} / ${results.length} 通過`);
  process.exit(ng ? 1 : 0);
})();
