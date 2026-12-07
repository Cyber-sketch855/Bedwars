// Bed Wars server: serves the game and relays multiplayer.
// Players meet in rooms. Each player keeps one small "presence" object per room
// (position, name, game state); the server passes every change on to the others.
const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { WebSocketServer } = require('ws');

const PORT = process.env.PORT || 3000;
// The game can be in public/index.html, or right next to this file (index.html, Bedwars.html, or any .html file).
let PUB = path.join(__dirname, 'public');
function findGame() {
  const tries = [path.join(__dirname, 'public', 'index.html'), path.join(__dirname, 'index.html'), path.join(__dirname, 'Bedwars.html'), path.join(__dirname, 'bedwars.html')];
  for (const f of tries) if (fs.existsSync(f)) return f;
  for (const dir of [path.join(__dirname, 'public'), __dirname]) {
    try { const h = fs.readdirSync(dir).find(n => /\.html?$/i.test(n)); if (h) return path.join(dir, h); } catch (e) {}
  }
  return null;
}
const GAME = findGame();
if (GAME) PUB = path.dirname(GAME);
console.log(GAME ? 'Game file: ' + GAME : 'WARNING: no .html game file found next to server.js or in public/');
const MAX_MSG = 6000;          // bytes per message from a player
const MAX_PRES = 4096;         // bytes of one player's presence in one room
const MAX_ROOMS_PER = 16;      // rooms one player can be in at once
const MAX_PER_ROOM = 40;       // players in one room (the lobby is bigger)
const MAX_LOBBY = 2000;
const MSG_PER_SEC = 90;        // flood guard

const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.css': 'text/css', '.png': 'image/png', '.ico': 'image/x-icon', '.json': 'application/json', '.svg': 'image/svg+xml' };

const server = http.createServer((req, res) => {
  let u = decodeURIComponent((req.url || '/').split('?')[0]);
  if (u === '/health') { res.writeHead(200, { 'content-type': 'text/plain' }); return res.end('ok'); }
  if (u === '/' || u === '' || u === '/index.html') {
    if (!GAME) { res.writeHead(500, { 'content-type': 'text/plain' }); return res.end('The game file is missing: upload index.html next to server.js.'); }
    return fs.readFile(GAME, (e, d) => { if (e) { res.writeHead(500); return res.end('Could not read the game file.'); } res.writeHead(200, { 'content-type': TYPES['.html'], 'cache-control': 'no-cache' }); res.end(d); });
  }
  const f = path.normalize(path.join(PUB, u));
  if (!f.startsWith(PUB)) { res.writeHead(403); return res.end(); }
  fs.readFile(f, (err, data) => {
    if (err) {
      // any unknown page shows the game
      return fs.readFile(GAME || path.join(PUB, 'index.html'), (e2, d2) => {
        if (e2) { res.writeHead(404); return res.end('Not found'); }
        res.writeHead(200, { 'content-type': TYPES['.html'], 'cache-control': 'no-cache' }); res.end(d2);
      });
    }
    res.writeHead(200, { 'content-type': TYPES[path.extname(f)] || 'application/octet-stream', 'cache-control': 'no-cache' });
    res.end(data);
  });
});

const wss = new WebSocketServer({ server, path: '/ws', maxPayload: MAX_MSG * 2 });
const rooms = new Map(); // name -> Map(peer -> {ws, pres})
const roomOk = r => typeof r === 'string' && /^(lobby|[a-z0-9][a-z0-9_.-]{0,47})$/.test(r);

function send(ws, obj) { if (ws.readyState === 1) { try { ws.send(JSON.stringify(obj)); } catch (e) {} } }
function bcast(room, obj, except) {
  const m = rooms.get(room); if (!m) return;
  const s = JSON.stringify(obj);
  for (const [p, c] of m) if (p !== except && c.ws.readyState === 1) { try { c.ws.send(s); } catch (e) {} }
}
function leaveRoom(ws, r) {
  const m = rooms.get(r); if (!m || !m.has(ws.peer)) return;
  m.delete(ws.peer); ws.rooms.delete(r);
  if (!m.size) rooms.delete(r); else bcast(r, { t: 'left', r, peer: ws.peer });
}

wss.on('connection', ws => {
  ws.peer = crypto.randomBytes(8).toString('hex');
  ws.rooms = new Set(); ws.alive = true; ws.win = Date.now(); ws.cnt = 0;
  ws.on('pong', () => { ws.alive = true; });
  send(ws, { t: 'hello', peer: ws.peer });
  ws.on('message', buf => {
    if (buf.length > MAX_MSG) return;
    const now = Date.now(); if (now - ws.win > 1000) { ws.win = now; ws.cnt = 0; } if (++ws.cnt > MSG_PER_SEC) return;
    let m; try { m = JSON.parse(buf); } catch (e) { return; }
    if (!m || typeof m !== 'object' || !roomOk(m.r)) return;
    const r = m.r;
    if (m.t === 'join') {
      if (ws.rooms.has(r)) return send(ws, { t: 'joined', r, id: m.id, peers: [...rooms.get(r)].map(([p, c]) => ({ peer: p, presence: c.pres })) });
      if (ws.rooms.size >= MAX_ROOMS_PER) return send(ws, { t: 'joinerr', r, id: m.id, code: 'limit_reached' });
      let room = rooms.get(r); if (!room) { room = new Map(); rooms.set(r, room); }
      if (room.size >= (r === 'lobby' ? MAX_LOBBY : MAX_PER_ROOM)) return send(ws, { t: 'joinerr', r, id: m.id, code: 'limit_reached' });
      room.set(ws.peer, { ws, pres: {} }); ws.rooms.add(r);
      send(ws, { t: 'joined', r, id: m.id, peers: [...room].map(([p, c]) => ({ peer: p, presence: c.pres })) });
      bcast(r, { t: 'join', r, peer: ws.peer, presence: {} }, ws.peer);
    } else if (m.t === 'leave') {
      leaveRoom(ws, r);
    } else if (m.t === 'pres') {
      const room = rooms.get(r); const me = room && room.get(ws.peer);
      if (!me || !m.p || typeof m.p !== 'object' || Array.isArray(m.p)) return;
      const next = Object.assign({}, me.pres);
      for (const [k, v] of Object.entries(m.p)) { if (k === '__proto__' || k === 'constructor') continue; if (v === null) delete next[k]; else next[k] = v; }
      if (JSON.stringify(next).length > MAX_PRES) return send(ws, { t: 'preserr', r });
      me.pres = next;
      bcast(r, { t: 'pres', r, peer: ws.peer, p: m.p }, ws.peer);
    }
  });
  ws.on('close', () => { for (const r of [...ws.rooms]) leaveRoom(ws, r); });
  ws.on('error', () => {});
});

// keep connections open through proxies; drop dead ones
setInterval(() => {
  for (const ws of wss.clients) { if (!ws.alive) { ws.terminate(); continue; } ws.alive = false; try { ws.ping(); } catch (e) {} }
}, 25000);

server.listen(PORT, () => console.log('Bed Wars server on port ' + PORT));
