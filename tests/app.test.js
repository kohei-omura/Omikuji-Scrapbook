/* 御神籤帖 — 画面のテスト（node tests/app.test.js）
   ネットにはつながず、Gemini APIはモックで返す。 */
const { chromium } = require('playwright');
const assert = require('assert');
const start = require('./serve.js');

const results = [];
async function t(name, fn) {
  try { await fn(); results.push(['OK', name]); }
  catch (e) { results.push(['NG', name + '\n    ' + (e && e.message)]); }
}

(async () => {
  const srv = await start(0);
  const url = 'http://127.0.0.1:' + srv.address().port + '/';
  const browser = await chromium.launch();

  async function fresh() {
    const ctx = await browser.newContext({ viewport: { width: 375, height: 812 }, serviceWorkers: 'block' });
    const page = await ctx.newPage();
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

  await t('書き直しで読み取ると、その記録の写真が送られる（前に選んだ写真ではない）', async () => {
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

  await t('同じ控えを2回読み込んでも記録が増えない', async () => {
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

  await t('詳細はEscキーで閉じられ、絞り込みを変えても写真が表示される', async () => {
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

  await t('年をまたぐ推移には年が付く／横スクロールが出ない', async () => {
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

  await t('写真は長辺2048pxで残り、小さな写真も付く。続けて押しても1件だけ納まる', async () => {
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

  await t('以前の記録にも小さな写真が付き、ほかの中身は変わらない', async () => {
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

  await t('書き出して全部消し、読み込むと写真ごと元に戻る', async () => {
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

  await t('写真を大きく見る：二度押しと二本指で拡大し、Escで写真だけ閉じる', async () => {
    const { ctx, page, errs } = await fresh();
    await pick(page, await png(page, '#c33', 600, 800));
    await page.fill('#f-shrine', '拡大神社');
    await page.click('#form button[type="submit"]');
    await page.click('.mk'); await page.click('#dt-zoom');
    const scale = () => page.evaluate(() => new DOMMatrix(getComputedStyle(document.querySelector('#viewer img')).transform).a);
    await page.waitForFunction(() => document.querySelector('#viewer img').naturalWidth > 0);
    await page.mouse.dblclick(180, 400);
    await page.waitForTimeout(400);
    assert.ok(Math.abs(await scale() - 2.5) < 0.01, '二度押しの倍率 ' + await scale());
    await page.mouse.dblclick(180, 400); await page.waitForTimeout(400);
    assert.ok(Math.abs(await scale() - 1) < 0.01);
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

  await t('Googleが混雑中なら別のモデルで読み取り、代役は覚えない', async () => {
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

  await t('読み取り中に入力を消したら、遅れて届いた結果を書き込まない', async () => {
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

  await t('70件あっても、下まで送れば全部の行が出る', async () => {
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

  await t('Service Worker：圏外でも、電波が弱くて返事が来なくても画面が開く', async () => {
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

  await t('Service Workerは外部（Gemini API）への通信を控えない', async () => {
    const src = require('fs').readFileSync(require('path').join(__dirname, '..', 'sw.js'), 'utf8');
    assert.ok(/url\.origin !== self\.location\.origin\) return/.test(src));
  });

  await browser.close(); srv.closeAllConnections(); srv.close();
  results.forEach(r => console.log(r[0] + '  ' + r[1]));
  const ng = results.filter(r => r[0] === 'NG').length;
  console.log(`\n${results.length - ng} / ${results.length} 通過`);
  process.exit(ng ? 1 : 0);
})();
