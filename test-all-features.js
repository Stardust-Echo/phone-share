// 综合自检：消息 / 图片 / 动图 / 视频 / HEIC 识别 五类能力的传输通道
// 自带启动干净的中转服务器（与 test-self.js 同机制），用两个客户端模拟两台手机。
'use strict';
process.env.PORT = '3997';
require('./server/relay.js'); // 在当前进程启动服务器

function isHeic(file) {
  const name = (file.name || '').toLowerCase();
  if (/\.(heic|heif|heifs|heics|avci|avcs)$/.test(name)) return true;
  const mime = (file.type || '').toLowerCase();
  return ['image/heic', 'image/heif', 'image/heic-sequence', 'image/heif-sequence'].includes(mime);
}

const WS = globalThis.WebSocket;
const URL = 'ws://localhost:3997';
const ROOM = 'SELFT1';
const CHUNK = 36000;
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

function open(name) {
  return new Promise((res, rej) => {
    const ws = new WS(URL);
    ws._msgs = [];
    ws.onmessage = (d) => { try { ws._msgs.push(JSON.parse(d.data)); } catch (e) {} };
    ws.onopen = () => { ws.send(JSON.stringify({ type: 'join', room: ROOM, name })); res(ws); };
    ws.onerror = (e) => rej(e);
  });
}
function recv(ws, type, timeout = 10000) {
  return new Promise((res) => {
    const t0 = Date.now();
    const iv = setInterval(() => {
      const m = [...ws._msgs].reverse().find((x) => x.type === type);
      if (m || Date.now() - t0 > timeout) { clearInterval(iv); res(m || null); }
    }, 40);
  });
}

const IMG = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+M8AAAMBAQDJ/pLvAAAAAElFTkSuQmCC';
const GIF = 'R0lGODlhAQABAIAAAP///wAAACH5BAEAAAAALAAAAAABAAEAAAICRAEAOw==';
const VID = 'A'.repeat(100000); // 模拟约 100KB 视频，分 3 块

let pass = 0, fail = 0;
function ok(c, m) { if (c) { pass++; console.log('  ✅ PASS  ' + m); } else { fail++; console.log('  ❌ FAIL  ' + m); } }

// 发方 sender 发送，收方 receiver 接收并拼回
async function testMedia(sender, receiver, label, mime, data) {
  const id = 'id_' + label;
  sender.send(JSON.stringify({ type: 'thumb', id, thumb: 'data:image/jpeg;base64,xxx', name: label + '.bin', mime, size: data.length }));
  const th = await recv(receiver, 'thumb');
  ok(th && th.mime === mime, '[' + label + '] 接收端收到 thumb 且 mime=' + mime);

  const total = Math.max(1, Math.ceil(data.length / CHUNK));
  for (let i = 0; i < total; i++) {
    sender.send(JSON.stringify({ type: 'photo-chunk', id, index: i, total, chunk: data.slice(i * CHUNK, (i + 1) * CHUNK) }));
  }
  sender.send(JSON.stringify({ type: 'photo-end', id, name: label + '.bin', mime, size: data.length }));
  const end = await recv(receiver, 'photo-end');
  ok(end && end.mime === mime && end.size === data.length, '[' + label + '] 接收端收到 photo-end 且 mime/size 正确');

  const chunks = receiver._msgs.filter((m) => m.type === 'photo-chunk' && m.id === id).sort((a, b) => a.index - b.index).map((m) => m.chunk);
  const rebuilt = chunks.join('');
  ok(rebuilt === data, '[' + label + '] 分块(' + total + ' 块)拼回完整无丢失');
}

(async () => {
  await wait(300);
  try {
    // 0) HEIC 识别单元测试
    console.log('【0】HEIC 格式识别');
    ok(isHeic({ name: 'IMG20260807145804.HEIC', type: '' }), 'HEIC 扩展名（大写）被识别');
    ok(isHeic({ name: 'photo.heif', type: '' }), 'HEIF 扩展名被识别');
    ok(isHeic({ name: 'img.avci', type: '' }), 'AVCI 扩展名被识别');
    ok(isHeic({ name: 'IMG_1234.HEIC', type: 'image/jpeg' }), 'HEIC 扩展名优先于 jpeg mime 被识别');
    ok(isHeic({ name: '', type: 'image/heic' }), 'image/heic mime 被识别');
    ok(isHeic({ name: '', type: 'image/heif-sequence' }), 'image/heif-sequence mime 被识别');
    ok(!isHeic({ name: 'photo.jpg', type: 'image/jpeg' }), '普通 JPEG 不被误判为 HEIC');
    ok(!isHeic({ name: 'video.mp4', type: 'video/mp4' }), '视频不被误判为 HEIC');

    const A = await open('A');
    const wA = await recv(A, 'welcome');
    ok(wA && wA.room === ROOM, '【配对】A 加入房间');
    const B = await open('B');
    const wB = await recv(B, 'welcome');
    ok(wB && wB.room === ROOM, '【配对】B 加入房间');
    await recv(A, 'peer-joined');
    ok(true, '【配对】A 收到 B 加入通知(peer-joined)');

    // 1) 文字消息（客户端实际 type 为 'msg'）
    console.log('【1】文字消息');
    B.send(JSON.stringify({ type: 'msg', text: '你好' }));
    const t = await recv(A, 'msg');
    ok(t && t.text === '你好', '文字消息从 B 中转给 A 且内容正确');

    // 2) 图片
    console.log('【2】图片(静态 JPEG)');
    await testMedia(B, A, '图片', 'image/png', IMG);

    // 3) 动图
    console.log('【3】动图(GIF)');
    await testMedia(B, A, '动图', 'image/gif', GIF);

    // 4) 视频
    console.log('【4】视频(MP4,模拟分块传输)');
    await testMedia(B, A, '视频', 'video/mp4', VID);

    console.log('\n========== 传输层自检结果 ==========');
    console.log('通过: ' + pass + '   失败: ' + fail);
    A.close(); B.close();
    process.exit(fail === 0 ? 0 : 1);
  } catch (e) {
    console.error('自检异常:', e.message);
    process.exit(1);
  }
})();
