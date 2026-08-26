'use strict';
/* 功能自测：模拟两台手机，验证中转服务器核心逻辑。无需任何第三方库。 */
process.env.PORT = '3999';
require('./server/relay.js'); // 启动服务器（模块底部会 listen）

const WS = globalThis.WebSocket;
if (!WS) { console.error('FAIL: 当前 Node 无全局 WebSocket，无法自测'); process.exit(1); }

const URL = 'ws://localhost:3999';
const ROOM = 'TEST01';
let failures = 0;
function ok(cond, label) {
  console.log((cond ? 'PASS' : 'FAIL') + ' - ' + label);
  if (!cond) failures++;
}

function open(name) {
  return new Promise((resolve, reject) => {
    const ws = new WS(URL);
    ws._msgs = [];
    ws.onmessage = (e) => { try { ws._msgs.push(JSON.parse(e.data)); } catch (_) {} };
    ws.onopen = () => { ws.send(JSON.stringify({ type: 'join', room: ROOM, name })); resolve(ws); };
    ws.onerror = (e) => reject(e);
  });
}
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
function lastOf(ws, type) { return [...ws._msgs].reverse().find((m) => m.type === type); }
function recv(ws, type, timeout = 1500) {
  return new Promise((resolve) => {
    const t0 = Date.now();
    const iv = setInterval(() => {
      const m = lastOf(ws, type);
      if (m || Date.now() - t0 > timeout) { clearInterval(iv); resolve(m || null); }
    }, 30);
  });
}

(async () => {
  // 1) A 加入，收到 welcome
  const A = await open('手机A');
  const wA = await recv(A, 'welcome');
  ok(wA && wA.room === ROOM, 'A 加入房间并收到 welcome');

  // 2) B 加入，A 应收到 peer-joined 系统消息
  const B = await open('手机B');
  const sysA = await recv(A, 'system');
  ok(sysA && sysA.event === 'peer-joined' && sysA.name === '手机B', 'A 收到 B 加入通知');

  // 3) A 发文字，B 应收到 msg（带 from）
  A.send(JSON.stringify({ type: 'msg', text: '你好', ts: Date.now() }));
  const mB = await recv(B, 'msg');
  ok(mB && mB.text === '你好' && mB.from === '手机A', '文字消息从 A 中转给 B（含发送者昵称）');

  // 4) B 发照片（base64 分两块），A 应收到并拼回
  const full = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+M8AAAMBAQDJ/pLvAAAAAElFTkSuQmCC'; // 1x1 png
  const CHUNK = 20;
  const total = Math.ceil(full.length / CHUNK);
  const id = 'p1';
  A._msgs = []; // 清空，确保下面 recv 等到的是本次新消息
  for (let i = 0; i < total; i++) {
    B.send(JSON.stringify({ type: 'photo-chunk', id, index: i, total, chunk: full.slice(i * CHUNK, (i + 1) * CHUNK) }));
  }
  B.send(JSON.stringify({ type: 'photo-end', id, name: 'dot.png', mime: 'image/png', size: full.length }));
  // 等待 A 收到 photo-end
  await recv(A, 'photo-end');
  // 重新拼装
  const pend = {};
  for (const m of A._msgs) {
    if (m.type === 'photo-chunk' && m.id === id) { pend[m.index] = m.chunk; }
  }
  let rebuilt = '';
  for (let i = 0; i < total; i++) rebuilt += (pend[i] || '');
  ok(rebuilt === full, '照片分块中转并在接收端完整拼回（' + total + ' 块）');

  // 5) 大照片压力：模拟 500KB base64 分块中转不丢块
  const big = 'A'.repeat(500000);
  const btotal = Math.ceil(big.length / CHUNK);
  const bid = 'p2';
  A._msgs = []; // 清空，避免被上一条 photo-end 误触发
  for (let i = 0; i < btotal; i++) B.send(JSON.stringify({ type: 'photo-chunk', id: bid, index: i, total: btotal, chunk: big.slice(i * CHUNK, (i + 1) * CHUNK) }));
  B.send(JSON.stringify({ type: 'photo-end', id: bid, name: 'big.bin', mime: 'image/png', size: big.length }));
  await recv(A, 'photo-end', 8000);
  const bpend = {};
  for (const m of A._msgs) if (m.type === 'photo-chunk' && m.id === bid) bpend[m.index] = m.chunk;
  let bRebuilt = ''; for (let i = 0; i < btotal; i++) bRebuilt += (bpend[i] || '');
  ok(bRebuilt === big, '大照片(' + btotal + ' 块) 中转完整无丢块');

  // 6) B 断开，A 应收到 peer-left
  A._msgs = []; // 清空，确保等到的是新的离开通知
  B.close();
  const left = await recv(A, 'system', 4000);
  ok(left && left.event === 'peer-left' && left.name === '手机B', 'B 断开后 A 收到离开通知');

  // 7) 静态托管：HTTP 取 index.html
  const http = require('http');
  const page = await new Promise((res) => {
    http.get('http://localhost:3999/', (r) => { let d = ''; r.on('data', (c) => d += c); r.on('end', () => res(d)); }).on('error', () => res(''));
  });
  ok(/互传/.test(page) && /app.js/.test(page), '静态托管：首页 HTML 可正常访问');

  A.close();
  console.log('\n结果：' + (failures === 0 ? '全部通过 ✅' : (failures + ' 项失败 ❌')));
  setTimeout(() => process.exit(failures === 0 ? 0 : 1), 200);
})().catch((e) => { console.error('自测异常：', e); process.exit(1); });
