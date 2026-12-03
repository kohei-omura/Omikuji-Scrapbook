/* テスト用の小さな静的サーバー（node tests/serve.js [port]） */
const http = require('http'), fs = require('fs'), path = require('path');
const root = path.join(__dirname, '..');
const types = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.css': 'text/css',
  '.json': 'application/json', '.png': 'image/png' };
function start(port) {
  return new Promise((res) => {
    const srv = http.createServer((req, rsp) => {
      let p = decodeURIComponent(req.url.split('?')[0]);
      if (p === '/') p = '/index.html';
      const f = path.join(root, path.normalize(p));
      if (!f.startsWith(root)) { rsp.writeHead(403); return rsp.end(); }
      fs.readFile(f, (e, d) => {
        if (e) { rsp.writeHead(404); return rsp.end(); }
        rsp.writeHead(200, { 'Content-Type': types[path.extname(f)] || 'application/octet-stream' });
        rsp.end(d);
      });
    }).listen(port || 0, '127.0.0.1', () => res(srv));
  });
}
module.exports = start;
if (require.main === module) start(Number(process.argv[2]) || 8123).then(s => console.log('http://127.0.0.1:' + s.address().port));
