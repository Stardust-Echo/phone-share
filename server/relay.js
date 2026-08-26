'use strict';
/*
 * 互传 · 零依赖中转服务器
 * - 用 Node 内置模块实现一个最小可用的 WebSocket 服务器（无需 npm 安装任何包）
 * - 同时托管 app/ 下的静态网页（手机 App 本体）
 * - 负责「房间码」配对 + 文字/照片消息中转
 *
 * 运行： node server/relay.js   （默认端口 3000，可用 PORT 环境变量覆盖）
 * 部署： 直接把这个文件 + app/ 目录丢到任意支持 Node 的平台（Render / Railway / Fly 等）即可
 */

const http = require('http');
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');

const PORT = parseInt(process.env.PORT, 10) || 3000;
const HOST = process.env.HOST || '0.0.0.0';
const APP_DIR = path.join(__dirname, '..', 'app');
const WS_GUID = '258EAFA5-E914-47DA-95CA-C5AB0DC85B11';

/* -------------------- 静态文件服务器 -------------------- */
const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.webmanifest': 'application/manifest+json',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
};

const server = http.createServer((req, res) => {
  const urlPath = decodeURIComponent((req.url || '/').split('?')[0]);
  if (urlPath === '/healthz') {
    res.writeHead(200, { 'Content-Type': 'text/plain' });
    res.end('ok');
    return;
  }
  const rel = urlPath === '/' ? '/index.html' : urlPath;
  const filePath = path.join(APP_DIR, path.normalize(rel));
  if (!filePath.startsWith(APP_DIR)) {
    res.writeHead(403);
    res.end('Forbidden');
    return;
  }
  fs.readFile(filePath, (err, data) => {
    if (err) {
      res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('找不到文件：' + rel);
      return;
    }
    const ext = path.extname(filePath).toLowerCase();
    res.writeHead(200, { 'Content-Type': MIME[ext] || 'application/octet-stream' });
    res.end(data);
  });
});

/* -------------------- WebSocket 服务器（最小实现） -------------------- */
const rooms = new Map(); // code -> Set<conn>
let nextId = 1;

server.on('upgrade', (req, socket) => {
  const key = req.headers['sec-websocket-key'];
  if (!key) { socket.destroy(); return; }
  const accept = crypto.createHash('sha1').update(key + WS_GUID).digest('base64');
  socket.write(
    'HTTP/1.1 101 Switching Protocols\r\n' +
    'Upgrade: websocket\r\n' +
    'Connection: Upgrade\r\n' +
    'Sec-WebSocket-Accept: ' + accept + '\r\n\r\n'
  );
  const conn = {
    id: nextId++,
    socket,
    room: null,
    name: '匿名',
    alive: true,
    buf: Buffer.alloc(0),
    fragChunks: [],
  };
  socket.on('data', (chunk) => handleData(conn, chunk));
  socket.on('close', () => onClose(conn));
  socket.on('error', () => onClose(conn));
});

function handleData(conn, chunk) {
  conn.buf = Buffer.concat([conn.buf, chunk]);
  while (true) {
    if (conn.buf.length < 2) return;
    const b0 = conn.buf[0];
    const b1 = conn.buf[1];
    const fin = (b0 & 0x80) !== 0;
    const opcode = b0 & 0x0f;
    const masked = (b1 & 0x80) !== 0;
    let len = b1 & 0x7f;
    let offset = 2;
    if (len === 126) {
      if (conn.buf.length < offset + 2) return;
      len = conn.buf.readUInt16BE(offset);
      offset += 2;
    } else if (len === 127) {
      if (conn.buf.length < offset + 8) return;
      const hi = conn.buf.readUInt32BE(offset);
      const lo = conn.buf.readUInt32BE(offset + 4);
      len = hi * Math.pow(2, 32) + lo;
      offset += 8;
    }
    let maskKey;
    if (masked) {
      if (conn.buf.length < offset + 4) return;
      maskKey = conn.buf.subarray(offset, offset + 4);
      offset += 4;
    }
    if (conn.buf.length < offset + len) return;
    let payload = conn.buf.subarray(offset, offset + len);
    if (masked) {
      const out = Buffer.allocUnsafe(len);
      for (let i = 0; i < len; i++) out[i] = payload[i] ^ maskKey[i & 3];
      payload = out;
    } else {
      payload = Buffer.from(payload); // copy out of shared buffer
    }
    conn.buf = conn.buf.subarray(offset + len);
    onFrame(conn, fin, opcode, payload);
  }
}

function onFrame(conn, fin, opcode, payload) {
  if (opcode === 0x8) { // close
    try { conn.socket.end(); } catch (e) {}
    return;
  }
  if (opcode === 0x9) { // ping -> pong
    sendFrame(conn, 0xA, payload);
    return;
  }
  if (opcode === 0xA) { // pong
    conn.alive = true;
    return;
  }
  if (opcode === 0x1 || opcode === 0x2) {
    if (!fin) { conn.fragChunks = [payload]; }
    else { handleMessage(conn, payload); }
  } else if (opcode === 0x0) { // continuation
    conn.fragChunks.push(payload);
    if (fin) {
      const full = Buffer.concat(conn.fragChunks);
      conn.fragChunks = [];
      handleMessage(conn, full);
    }
  }
}

function handleMessage(conn, payload) {
  let msg;
  try { msg = JSON.parse(payload.toString('utf8')); } catch (e) { return; }
  if (!msg || typeof msg !== 'object') return;
  switch (msg.type) {
    case 'join': {
      const code = String(msg.room || '').toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 12) || 'ROOM';
      conn.name = String(msg.name || '匿名').slice(0, 24);
      conn.room = code;
      if (!rooms.has(code)) rooms.set(code, new Set());
      const set = rooms.get(code);
      set.add(conn);
      broadcast(code, conn, { type: 'system', event: 'peer-joined', name: conn.name, peers: set.size });
      sendTo(conn, { type: 'welcome', room: code, name: conn.name, peers: set.size });
      break;
    }
    case 'msg':
    case 'typing':
    case 'thumb':
    case 'received': {
      if (!conn.room) return;
      msg.from = conn.name;
      broadcast(conn.room, conn, msg);
      break;
    }
    case 'photo-chunk':
    case 'photo-end': {
      if (!conn.room) return;
      msg.from = conn.name;
      broadcast(conn.room, conn, msg);
      // 给发送者一个服务器已收到的回执，让发送端知道不是本地卡住
      if (msg.type === 'photo-end') {
        sendTo(conn, { type: 'ack', id: msg.id, kind: 'photo-end' });
      }
      break;
    }
    case 'leave': {
      doLeave(conn);
      break;
    }
    default:
      break;
  }
}

function broadcast(code, except, obj) {
  const set = rooms.get(code);
  if (!set) return;
  const data = JSON.stringify(obj);
  for (const c of [...set]) {
    if (c !== except) sendText(c, data);
  }
}
function sendTo(conn, obj) { sendText(conn, JSON.stringify(obj)); }
function sendText(conn, str) {
  try { sendFrame(conn, 0x1, Buffer.from(str, 'utf8')); } catch (e) {}
}

function sendFrame(conn, opcode, payload) {
  const len = payload.length;
  let header;
  if (len < 126) {
    header = Buffer.alloc(2);
    header[1] = len;
  } else if (len <= 0xffff) {
    header = Buffer.alloc(4);
    header[1] = 126;
    header.writeUInt16BE(len, 2);
  } else {
    header = Buffer.alloc(10);
    header[1] = 127;
    header.writeUInt32BE(Math.floor(len / Math.pow(2, 32)), 2);
    header.writeUInt32BE(len >>> 0, 6);
  }
  header[0] = 0x80 | opcode; // FIN + opcode
  try { conn.socket.write(Buffer.concat([header, payload])); } catch (e) {}
}

function doLeave(conn) {
  const code = conn.room;
  if (!code) return;
  const set = rooms.get(code);
  if (set) {
    set.delete(conn);
    if (set.size === 0) rooms.delete(code);
    else broadcast(code, conn, { type: 'system', event: 'peer-left', name: conn.name });
  }
  conn.room = null;
}
function onClose(conn) {
  try { conn.socket.destroy(); } catch (e) {}
  if (conn.room) doLeave(conn);
}

/* 心跳：清理掉线连接 */
const heartbeat = setInterval(() => {
  for (const [code, set] of rooms) {
    for (const c of [...set]) {
      if (!c.alive) { c.socket.destroy(); set.delete(c); continue; }
      c.alive = false;
      sendFrame(c, 0x9, Buffer.alloc(0));
    }
    if (set.size === 0) rooms.delete(code);
  }
}, 30000);

server.on('close', () => clearInterval(heartbeat));

server.listen(PORT, HOST, () => {
  console.log('互传服务器已启动：');
  console.log('  本机访问  http://localhost:' + PORT);
  console.log('  手机访问  http://<你的局域网IP>:' + PORT + '  （手机和电脑连同一 WiFi）');
  console.log('  部署时设置环境变量 PORT 即可，WebSocket 与网页共用同一端口。');
});
