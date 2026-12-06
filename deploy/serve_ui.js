// Serves the production UI build (application/ui/dist/app) on :4200 for the sumitra-ui service.
// No npm packages needed - plain Node. Build first with: bash deploy/build_ui.sh
//   UI_DIST=<folder>  UI_PORT=<port>  UI_HOST=<address>   (optional overrides)
'use strict';
const http = require('http');
const fs = require('fs');
const path = require('path');
const zlib = require('zlib');

const ROOT = path.resolve(process.env.UI_DIST || path.join(__dirname, '..', 'application', 'ui', 'dist', 'app'));
const PORT = parseInt(process.env.UI_PORT || '4200', 10);
const HOST = process.env.UI_HOST || '0.0.0.0';

const TYPES = {
  '.html': 'text/html; charset=utf-8', '.js': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8', '.json': 'application/json; charset=utf-8',
  '.geojson': 'application/geo+json; charset=utf-8', '.svg': 'image/svg+xml', '.png': 'image/png',
  '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.gif': 'image/gif', '.ico': 'image/x-icon',
  '.woff': 'font/woff', '.woff2': 'font/woff2', '.ttf': 'font/ttf', '.eot': 'application/vnd.ms-fontobject',
  '.wav': 'audio/wav', '.mp3': 'audio/mpeg', '.mp4': 'video/mp4', '.txt': 'text/plain; charset=utf-8',
};
const COMPRESS = new Set(['.html', '.js', '.css', '.json', '.geojson', '.svg', '.txt']);
const HASHED = /\.[0-9a-f]{16,}\.(js|css|woff2?|ttf|eot|svg)$/;   // file names with a build hash never change
const gzCache = new Map();   // path -> { mtimeMs, buf }

if (!fs.existsSync(path.join(ROOT, 'index.html'))) {
  console.error(`No UI build in ${ROOT} - run: bash deploy/build_ui.sh`);
  process.exit(1);
}

function send(req, res, file, st) {
  const ext = path.extname(file).toLowerCase();
  const isIndex = path.basename(file) === 'index.html';
  const headers = {
    'Content-Type': TYPES[ext] || 'application/octet-stream',
    // index.html always re-checked so a new build is picked up on reload; hashed files cached for a year
    'Cache-Control': isIndex ? 'no-cache' : (HASHED.test(file) ? 'public, max-age=31536000, immutable' : 'public, max-age=3600'),
  };
  if (req.method === 'HEAD') { headers['Content-Length'] = st.size; res.writeHead(200, headers); return res.end(); }
  if (COMPRESS.has(ext) && /\bgzip\b/.test(req.headers['accept-encoding'] || '')) {
    let c = gzCache.get(file);
    if (!c || c.mtimeMs !== st.mtimeMs) {
      c = { mtimeMs: st.mtimeMs, buf: zlib.gzipSync(fs.readFileSync(file), { level: 6 }) };
      gzCache.set(file, c);
    }
    headers['Content-Encoding'] = 'gzip';
    headers['Vary'] = 'Accept-Encoding';
    headers['Content-Length'] = c.buf.length;
    res.writeHead(200, headers);
    return res.end(c.buf);
  }
  headers['Content-Length'] = st.size;
  res.writeHead(200, headers);
  fs.createReadStream(file).pipe(res);
}

http.createServer((req, res) => {
  if (req.method !== 'GET' && req.method !== 'HEAD') { res.writeHead(405); return res.end(); }
  let rel;
  try { rel = decodeURIComponent((req.url || '/').split('?')[0]); } catch (e) { res.writeHead(400); return res.end(); }
  const file = path.resolve(ROOT, '.' + rel);
  if (file !== ROOT && !file.startsWith(ROOT + path.sep)) { res.writeHead(403); return res.end(); }
  fs.stat(file, (err, st) => {
    if (!err && st.isFile()) return send(req, res, file, st);
    // a missing file with an extension is a real 404; anything else is an app route (/maps, /login ...)
    if (path.extname(rel)) { res.writeHead(404); return res.end('Not found'); }
    const index = path.join(ROOT, 'index.html');
    fs.stat(index, (e2, st2) => (e2 ? (res.writeHead(500), res.end()) : send(req, res, index, st2)));
  });
}).listen(PORT, HOST, () => console.log(`SUMITRA UI (production build) on http://${HOST}:${PORT} from ${ROOT}`));
