'use strict';
/*
 * 生成 App 图标（192 / 512 PNG），纯 Node 实现，不依赖任何图片库。
 * 运行： node server/make-icons.js
 */
const fs = require('fs');
const path = require('path');
const zlib = require('zlib');

const OUT = path.join(__dirname, '..', 'app');

function lerp(a, b, t) { return a + (b - a) * t; }

function sdfRoundRect(x, y, w, h, r) {
  const qx = Math.abs(x - w / 2) - (w / 2 - r);
  const qy = Math.abs(y - h / 2) - (h / 2 - r);
  const outside = Math.hypot(Math.max(qx, 0), Math.max(qy, 0));
  const inside = Math.min(Math.max(qx, qy), 0);
  return outside + inside; // 负=内部
}

function drawIcon(size) {
  const buf = Buffer.alloc(size * size * 4);
  const corner = size * 0.22;
  const ringR = size * 0.30;
  const stroke = size * 0.055;
  const dotR = size * 0.085;
  const cx = size / 2, cy = size / 2;
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      let R, G, B, A;
      const t = y / size;
      R = lerp(59, 29, t); G = lerp(130, 78, t); B = lerp(246, 216, t); A = 255;
      // 圆角背景（带 1px 抗锯齿）
      const sd = sdfRoundRect(x + 0.5, y + 0.5, size, size, corner);
      A = Math.max(0, Math.min(255, Math.round((0.5 - sd) * 255)));
      // 白色环 + 中心圆点（分享/节点意象）
      const d = Math.hypot(x - cx, y - cy);
      if (Math.abs(d - ringR) < stroke / 2 || d < dotR) {
        R = 255; G = 255; B = 255; A = 255;
      }
      const i = (y * size + x) * 4;
      buf[i] = R; buf[i + 1] = G; buf[i + 2] = B; buf[i + 3] = A;
    }
  }
  return buf;
}

// ---- PNG 编码 ----
const CRC_TABLE = (() => {
  const t = new Int32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = (c & 1) ? (0xEDB88320 ^ (c >>> 1)) : (c >>> 1);
    t[n] = c;
  }
  return t;
})();
function crc32(buf) {
  let c = 0xFFFFFFFF;
  for (let i = 0; i < buf.length; i++) c = CRC_TABLE[(c ^ buf[i]) & 0xFF] ^ (c >>> 8);
  return (c ^ 0xFFFFFFFF) >>> 0;
}
function chunk(type, data) {
  const len = Buffer.alloc(4); len.writeUInt32BE(data.length, 0);
  const t = Buffer.from(type, 'ascii');
  const crc = Buffer.alloc(4); crc.writeUInt32BE(crc32(Buffer.concat([t, data])), 0);
  return Buffer.concat([len, t, data, crc]);
}
function encodePNG(rgba, size) {
  const sig = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(size, 0); ihdr.writeUInt32BE(size, 4);
  ihdr[8] = 8; ihdr[9] = 6; ihdr[10] = 0; ihdr[11] = 0; ihdr[12] = 0;
  const raw = Buffer.alloc(size * (size * 4 + 1));
  for (let y = 0; y < size; y++) {
    raw[y * (size * 4 + 1)] = 0; // filter none
    rgba.copy(raw, y * (size * 4 + 1) + 1, y * size * 4, (y + 1) * size * 4);
  }
  const idat = zlib.deflateSync(raw, { level: 9 });
  return Buffer.concat([sig, chunk('IHDR', ihdr), chunk('IDAT', idat), chunk('IEND', Buffer.alloc(0))]);
}

for (const size of [192, 512]) {
  const png = encodePNG(drawIcon(size), size);
  const file = path.join(OUT, 'icon-' + size + '.png');
  fs.writeFileSync(file, png);
  console.log('已生成', file, png.length, 'bytes');
}
