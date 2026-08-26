'use strict';
/* 互传 · 手机端逻辑（原生 JS，无框架依赖，纯中文界面） */

const $ = (s) => document.querySelector(s);
const els = {
  home: $('#home'), chat: $('#chat'),
  nameInput: $('#nameInput'), roomInput: $('#roomInput'),
  createBtn: $('#createBtn'), joinBtn: $('#joinBtn'), settingsBtn: $('#settingsBtn'),
  homeNotice: $('#homeNotice'),
  leaveBtn: $('#leaveBtn'), roomCode: $('#roomCode'), status: $('#status'),
  shareBtn: $('#shareBtn'), messages: $('#messages'),
  typing: $('#typing'), photoBtn: $('#photoBtn'), textInput: $('#textInput'),
  sendBtn: $('#sendBtn'), fileInput: $('#fileInput'),
  settings: $('#settings'), serverInput: $('#serverInput'),
  serverTip: $('#serverTip'), settingsClose: $('#settingsClose'), settingsSave: $('#settingsSave'),
  toast: $('#toast'),
};

const CHUNK = 36000; // 每张照片 base64 分块大小（字符数），cloudflared 大帧更稳
const PREVIEWABLE = ['image/jpeg', 'image/jpg', 'image/png', 'image/gif', 'image/webp', 'image/bmp', 'image/svg+xml'];
const VIDEO_PREVIEWABLE = ['video/mp4', 'video/webm', 'video/quicktime', 'video/x-matroska', 'video/3gpp'];
const ANIMATED = ['image/gif', 'image/webp', 'image/apng'];
function isAnimated(mime) { return ANIMATED.includes(mime); }
function isVideo(mime) { return VIDEO_PREVIEWABLE.includes(mime); }
const ACK_TIMEOUT = 15000; // 等待对方回执超时

const state = {
  ws: null, connected: false, joined: false,
  myName: '', room: '', peers: 0,
  serverUrl: localStorage.getItem('share_server') || '',
  pending: {}, // photoId -> {name,mime,size,total,chunks,received}
  photoEls: {}, // photoId -> DOM div
  outbox: {}, // photoId -> {div, timer, acked, received}
  reconnectTimer: null,
  pingTimer: null,
};

/* ---------- 服务器地址解析 ---------- */
function defaultServerFromLocation() {
  const h = location.host;
  if (!h || h === 'localhost' || h.startsWith('127.') || h === '') return '';
  return (location.protocol === 'https:' ? 'wss://' : 'ws://') + h;
}
function resolveServer() {
  const v = (state.serverUrl || '').trim();
  if (v) return v;
  return defaultServerFromLocation();
}

/* ---------- 视图切换 ---------- */
function show(view) {
  els.home.classList.toggle('hidden', view !== 'home');
  els.chat.classList.toggle('hidden', view !== 'chat');
}

/* ---------- Toast ---------- */
let toastTimer;
function toast(msg) {
  els.toast.textContent = msg;
  els.toast.classList.remove('hidden');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => els.toast.classList.add('hidden'), 2200);
}

/* ---------- 房间码 ---------- */
function genCode() {
  const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'; // 去掉易混字符
  let s = '';
  for (let i = 0; i < 6; i++) s += chars[Math.floor(Math.random() * chars.length)];
  return s;
}

/* ---------- WebSocket ---------- */
function connect() {
  const url = resolveServer();
  if (!url) {
    toast('请先在「中转服务器设置」里填写地址');
    openSettings();
    return;
  }
  if (state.ws && (state.ws.readyState === 1 || state.ws.readyState === 0)) return;
  setStatus('连接中…', '');
  let ws;
  try { ws = new WebSocket(url); }
  catch (e) { toast('地址格式不正确'); return; }
  state.ws = ws;
  ws.onopen = () => {
    state.connected = true; state.joined = false;
    startPing();
    ws.send(JSON.stringify({ type: 'join', room: state.room, name: state.myName }));
  };
  ws.onmessage = (ev) => {
    let msg; try { msg = JSON.parse(ev.data); } catch (e) { return; }
    handleServer(msg);
  };
  ws.onclose = () => {
    state.connected = false; state.joined = false;
    stopPing();
    setStatus('已断开，重连中…', '');
    scheduleReconnect();
  };
  ws.onerror = () => { /* close 会随后触发 */ };
}

function startPing() {
  stopPing();
  state.pingTimer = setInterval(() => {
    if (state.ws && state.ws.readyState === 1) {
      state.ws.send(JSON.stringify({ type: 'ping' }));
    }
  }, 20000);
}
function stopPing() { clearInterval(state.pingTimer); }

function scheduleReconnect() {
  clearTimeout(state.reconnectTimer);
  state.reconnectTimer = setTimeout(() => {
    if (!els.chat.classList.contains('hidden')) connect();
  }, 2500);
}

function handleServer(msg) {
  switch (msg.type) {
    case 'welcome':
      state.joined = true; state.room = msg.room; state.peers = msg.peers || 0;
      els.roomCode.textContent = msg.room;
      show('chat');
      renderShareLink();
      updateStatus();
      break;
    case 'system':
      if (msg.event === 'peer-joined') {
        state.peers = msg.peers || state.peers + 1;
        toast((msg.name || '对方') + ' 加入了房间');
        updateStatus();
      } else if (msg.event === 'peer-left') {
        state.peers = msg.peers != null ? msg.peers : Math.max(0, state.peers - 1);
        toast((msg.name || '对方') + ' 离开了房间');
        updateStatus();
      }
      break;
    case 'msg':
      renderText(msg.from, msg.text, msg.ts, false);
      break;
    case 'typing':
      showTyping(msg.from);
      break;
    case 'thumb':
      handleThumb(msg);
      break;
    case 'photo-chunk':
      recvChunk(msg);
      break;
    case 'photo-end':
      recvEnd(msg);
      break;
    case 'ack':
      handleAck(msg);
      break;
    case 'received':
      handleReceived(msg);
      break;
    default: break;
  }
}

function updateStatus() {
  if (!state.connected) { setStatus('未连接', ''); return; }
  if (state.peers >= 2) setStatus('已连接 · 对方在线', 'ok');
  else if (state.joined) setStatus('等待对方加入…', 'wait');
  else setStatus('连接中…', '');
}
function setStatus(text, cls) {
  els.status.textContent = text;
  els.status.className = 'status' + (cls ? ' ' + cls : '');
}

/* ---------- 渲染消息 ---------- */
function renderText(who, text, ts, mine) {
  const div = document.createElement('div');
  div.className = 'msg ' + (mine ? 'mine' : 'other');
  if (!mine) {
    const w = document.createElement('div'); w.className = 'who'; w.textContent = who || '对方';
    div.appendChild(w);
  }
  const p = document.createElement('div'); p.textContent = text; div.appendChild(p);
  els.messages.appendChild(div);
  scrollBottom();
}

function formatSize(n) {
  if (!n || n < 0) return '';
  if (n < 1024) return n + ' B';
  if (n < 1024 * 1024) return (n / 1024).toFixed(1) + ' KB';
  return (n / (1024 * 1024)).toFixed(1) + ' MB';
}

function createMsgDiv(who, mine, extraClass) {
  const div = document.createElement('div');
  div.className = 'msg ' + (mine ? 'mine' : 'other') + ' ' + (extraClass || '');
  if (!mine) {
    const w = document.createElement('div'); w.className = 'who'; w.textContent = who || '对方';
    div.appendChild(w);
  }
  return div;
}

// 文件卡片（无缩略图或发送中占位）
function renderPhotoFile(who, name, size, mine, id, mime) {
  const div = createMsgDiv(who, mine, 'photo file-card');
  div.dataset.who = who || '对方';
  div.dataset.id = id || '';
  div.innerHTML = '';
  const icon = document.createElement('div'); icon.className = 'file-icon';
  icon.textContent = (mime && mime.indexOf('video/') === 0) ? '🎬' : '📎';
  div.appendChild(icon);
  const info = document.createElement('div'); info.className = 'file-info';
  const nm = document.createElement('div'); nm.className = 'file-name'; nm.textContent = name || '未命名';
  info.appendChild(nm);
  if (size) { const sz = document.createElement('div'); sz.className = 'file-size'; sz.textContent = formatSize(size); info.appendChild(sz); }
  const status = document.createElement('div'); status.className = 'file-status'; status.textContent = '生成预览…';
  info.appendChild(status);
  div.appendChild(info);
  els.messages.appendChild(div);
  scrollBottom();
  return div;
}

function setStatusText(div, text) {
  const st = div.querySelector('.file-status') || div.querySelector('.msg-status');
  if (st) st.textContent = text;
}

// 媒体元素：图片用 <img>，视频用 <video>
function mediaEl(src, mime, name) {
  if (isVideo(mime)) {
    const v = document.createElement('video');
    v.src = src; v.controls = true; v.preload = 'metadata';
    v.style.display = 'block'; v.style.maxWidth = '100%'; v.style.borderRadius = '11px';
    v.addEventListener('click', () => openLightbox(src, mime));
    return v;
  }
  const img = document.createElement('img');
  img.src = src; img.alt = name || '媒体';
  if (isAnimated(mime)) img.classList.add('animated');
  img.addEventListener('click', () => openLightbox(src, mime));
  return img;
}

// 设置/替换消息卡片里的图片或视频
function setPhotoContent(div, src, name, mine, mime) {
  div.classList.remove('file-card');
  div.innerHTML = '';
  if (!mine) {
    const w = document.createElement('div'); w.className = 'who'; w.textContent = div.dataset.who || '对方';
    div.appendChild(w);
  }
  const wrap = document.createElement('div'); wrap.className = 'img-wrap';
  wrap.appendChild(mediaEl(src, mime, name));
  if (isVideo(mime)) {
    const badge = document.createElement('span'); badge.className = 'anim-badge'; badge.textContent = '视频';
    wrap.appendChild(badge);
  } else if (isAnimated(mime)) {
    const badge = document.createElement('span'); badge.className = 'anim-badge'; badge.textContent = '动图';
    wrap.appendChild(badge);
  }
  div.appendChild(wrap);
  const meta = document.createElement('div'); meta.className = 'photo-meta';
  const a = document.createElement('a');
  a.className = 'save'; a.href = src; a.download = name || ('media_' + Date.now());
  a.textContent = '保存到手机 ↓';
  meta.appendChild(a);
  const st = document.createElement('span'); st.className = 'msg-status';
  meta.appendChild(st);
  div.appendChild(meta);
}

// 缩略图渲染（接收 thumb 时调用；也可能在本地发送时复用）
function renderThumb(who, thumb, name, size, mime, error, mine, id) {
  let div = state.photoEls[id];
  if (!div) {
    div = createMsgDiv(who, mine, 'photo');
    div.dataset.who = who || '对方';
    div.dataset.id = id || '';
    els.messages.appendChild(div);
  }
  if (thumb) {
    setPhotoContent(div, thumb, name, mine, mime);
  } else {
    div.classList.add('file-card');
    div.innerHTML = '';
    const icon = document.createElement('div'); icon.className = 'file-icon'; icon.textContent = (mime && mime.indexOf('video/') === 0) ? '🎬' : '📎';
    div.appendChild(icon);
    const info = document.createElement('div'); info.className = 'file-info';
    const nm = document.createElement('div'); nm.className = 'file-name'; nm.textContent = name || '未命名';
    info.appendChild(nm);
    if (size) { const sz = document.createElement('div'); sz.className = 'file-size'; sz.textContent = formatSize(size); info.appendChild(sz); }
    const status = document.createElement('div'); status.className = 'file-status';
    status.textContent = error || '该格式无法预览，请保存后查看';
    info.appendChild(status);
    div.appendChild(info);
  }
  scrollBottom();
  return div;
}

function handleThumb(msg) {
  try {
    renderThumb(msg.from, msg.thumb, msg.name, msg.size, msg.mime, msg.error, false, msg.id);
    // 告诉发送者已收到缩略图
    sendReceived(msg.id, 'thumb');
  } catch (e) { console.error('handleThumb error', e); }
}

// 原图到达后替换缩略图
function replaceWithOriginal(id, dataURL, name, mime) {
  const div = state.photoEls[id];
  if (!div) return;
  const previewable = PREVIEWABLE.includes(mime) || VIDEO_PREVIEWABLE.includes(mime) || (!mime && dataURL.startsWith('data:image/'));
  if (previewable) {
    setPhotoContent(div, dataURL, name, false, mime);
  } else {
    let a = div.querySelector('a.save');
    if (!a) {
      a = document.createElement('a'); a.className = 'save'; a.textContent = '保存原图 ↓';
      const meta = div.querySelector('.photo-meta') || div;
      meta.appendChild(a);
    }
    a.href = dataURL; a.download = name || ('photo_' + Date.now());
  }
  setStatusText(div, '原图已接收');
}

function scrollBottom() { els.messages.scrollTop = els.messages.scrollHeight; }

let typingTimer;
function showTyping(who) {
  els.typing.textContent = (who || '对方') + ' 正在输入…';
  els.typing.classList.remove('hidden');
  clearTimeout(typingTimer);
  typingTimer = setTimeout(() => els.typing.classList.add('hidden'), 1500);
}

/* ---------- 发送 ---------- */
function sendText() {
  const text = els.textInput.value.trim();
  if (!text || !state.ws || state.ws.readyState !== 1) return;
  state.ws.send(JSON.stringify({ type: 'msg', text, ts: Date.now() }));
  renderText(state.myName, text, Date.now(), true);
  els.textInput.value = '';
}
let typingSent = false;
function sendTyping() {
  if (typingSent || !state.ws || state.ws.readyState !== 1) return;
  typingSent = true;
  state.ws.send(JSON.stringify({ type: 'typing' }));
  setTimeout(() => (typingSent = false), 1200);
}

function makeThumb(dataURL, mime, cb) {
  const MAX = 800;
  const draw = (source) => {
    let w = source.naturalWidth || source.width;
    let h = source.naturalHeight || source.height;
    if (!w || !h) { cb(null); return; }
    if (w > h && w > MAX) { h = Math.round(h * MAX / w); w = MAX; }
    else if (h > MAX) { w = Math.round(w * MAX / h); h = MAX; }
    const canvas = document.createElement('canvas');
    canvas.width = w; canvas.height = h;
    const ctx = canvas.getContext('2d');
    ctx.fillStyle = '#ffffff'; ctx.fillRect(0, 0, w, h);
    ctx.drawImage(source, 0, 0, w, h);
    try { cb(canvas.toDataURL('image/jpeg', 0.72)); }
    catch (e) { cb(null); }
  };
  const viaImage = () => {
    const img = new Image();
    img.onload = () => draw(img);
    img.onerror = () => cb(null);
    img.src = dataURL;
  };
  // 先用 createImageBitmap，对 HEIC/WebP 等格式支持更好
  try {
    fetch(dataURL).then(r => r.blob()).then(blob => createImageBitmap(blob)).then(bitmap => {
      draw(bitmap);
    }).catch(() => viaImage());
  } catch (e) { viaImage(); }
}

function sendSafe(obj) {
  if (state.ws && state.ws.readyState === 1) {
    state.ws.send(JSON.stringify(obj));
    return true;
  }
  return false;
}

function sendReceived(id, kind) {
  sendSafe({ type: 'received', id, kind, ts: Date.now() });
}

function isHeic(file) {
  const name = (file.name || '').toLowerCase();
  if (/\.(heic|heif|heifs|heics|avci|avcs)$/.test(name)) return true;
  const mime = (file.type || '').toLowerCase();
  return ['image/heic', 'image/heif', 'image/heic-sequence', 'image/heif-sequence'].includes(mime);
}

function setOutbox(id, div) {
  const old = state.outbox[id];
  if (old && old.timer) clearTimeout(old.timer);
  state.outbox[id] = { div, acked: false, received: false, timer: null };
}

function markServerAck(id) {
  const ob = state.outbox[id];
  if (ob && !ob.acked) {
    ob.acked = true;
    setStatusText(ob.div, '服务器已收到');
  }
}

function markPeerReceived(id) {
  const ob = state.outbox[id];
  if (ob && !ob.received) {
    ob.received = true;
    if (ob.timer) clearTimeout(ob.timer);
    setStatusText(ob.div, '对方已收到');
  }
}

function startAckTimeout(id) {
  const ob = state.outbox[id];
  if (!ob) return;
  if (ob.timer) clearTimeout(ob.timer);
  ob.timer = setTimeout(() => {
    if (!ob.received) {
      setStatusText(ob.div, '未确认送达，可重发');
      toast('照片可能未送达，建议重新发送');
    }
  }, ACK_TIMEOUT);
}

// 流控分块发送：每几块让出事件循环，避免浏览器/隧道缓冲区溢出
async function sendChunks(base64, id, total) {
  for (let i = 0; i < total; i++) {
    if (!state.ws || state.ws.readyState !== 1) throw new Error('连接已断开');
    const chunk = base64.slice(i * CHUNK, (i + 1) * CHUNK);
    state.ws.send(JSON.stringify({ type: 'photo-chunk', id, index: i, total, chunk }));
    // 每 4 块暂停 5ms，给浏览器和隧道喘息时间
    if (i % 4 === 3 && i < total - 1) await new Promise(r => setTimeout(r, 5));
  }
}

function makeVideoThumb(dataURL, cb) {
  try {
    const v = document.createElement('video');
    v.muted = true; v.playsInline = true; v.preload = 'metadata';
    v.src = dataURL;
    v.addEventListener('loadeddata', () => {
      try {
        const w0 = v.videoWidth, h0 = v.videoHeight;
        if (!w0 || !h0) { cb(null); return; }
        const MAX = 800;
        let w = w0, h = h0;
        if (w > h && w > MAX) { h = Math.round(h * MAX / w); w = MAX; }
        else if (h > MAX) { w = Math.round(w * MAX / h); h = MAX; }
        const canvas = document.createElement('canvas');
        canvas.width = w; canvas.height = h;
        const ctx = canvas.getContext('2d');
        ctx.drawImage(v, 0, 0, w, h);
        cb(canvas.toDataURL('image/jpeg', 0.7));
      } catch (e) { cb(null); }
    });
    v.addEventListener('error', () => cb(null));
  } catch (e) { cb(null); }
}

async function sendMedia(file) {
  if (!state.ws || state.ws.readyState !== 1) { toast('尚未连接'); return; }

  let actualFile = file;
  if (isHeic(file)) {
    if (typeof heic2any === 'undefined') {
      toast('HEIC 解码库未加载，将原样发送');
    } else {
      const id = Math.random().toString(36).slice(2) + Date.now().toString(36);
      const localDiv = renderPhotoFile(state.myName, file.name, file.size, true, id, file.type);
      state.photoEls[id] = localDiv;
      setOutbox(id, localDiv);
      setStatusText(localDiv, '正在转换 HEIC 格式…');
      try {
        const result = await heic2any({ blob: file, toType: 'image/jpeg', quality: 0.88 });
        const blob = Array.isArray(result) ? result[0] : result;
        const newName = file.name.replace(/\.(heic|heif|heifs|heics|avci|avcs)$/i, '.jpg');
        actualFile = new File([blob], newName, { type: 'image/jpeg' });
        setStatusText(localDiv, '转换完成，开始发送…');
      } catch (e) {
        console.error('HEIC 转换失败', e);
        setStatusText(localDiv, 'HEIC 转换失败，将发送原图');
        toast('HEIC 转换失败，对方需保存后查看');
      }
      sendMediaCore(actualFile, id, localDiv);
      return;
    }
  }

  sendMediaCore(file);
}

function sendMediaCore(file, reuseId, reuseDiv) {
  const reader = new FileReader();
  reader.onload = () => {
    const dataURL = reader.result;
    const base64 = String(dataURL).split(',')[1] || '';
    const id = reuseId || (Math.random().toString(36).slice(2) + Date.now().toString(36));
    const total = Math.max(1, Math.ceil(base64.length / CHUNK));
    const localDiv = reuseDiv || renderPhotoFile(state.myName, file.name, file.size, true, id, file.type);
    if (!reuseDiv) state.photoEls[id] = localDiv;
    setOutbox(id, localDiv);

    const done = (thumb) => {
      if (!state.ws || state.ws.readyState !== 1) {
        setStatusText(localDiv, '连接已断开'); return;
      }
      if (thumb) {
        setPhotoContent(localDiv, thumb, file.name, true, file.type);
        state.ws.send(JSON.stringify({ type: 'thumb', id, thumb, name: file.name, mime: file.type, size: file.size }));
      } else {
        const st = localDiv.querySelector('.file-status');
        if (st) st.textContent = '该格式无法预览，已发送原' + (file.type.indexOf('video/') === 0 ? '视频' : '图');
        state.ws.send(JSON.stringify({ type: 'thumb', id, name: file.name, mime: file.type, size: file.size, error: '该格式无法预览，请保存后查看' }));
      }
      sendChunks(base64, id, total)
        .then(() => {
          if (!state.ws || state.ws.readyState !== 1) throw new Error('连接已断开');
          state.ws.send(JSON.stringify({ type: 'photo-end', id, name: file.name, mime: file.type, size: file.size }));
          setStatusText(localDiv, '等待对方接收…');
          startAckTimeout(id);
        })
        .catch((e) => {
          setStatusText(localDiv, '发送失败：' + e.message);
          toast((file.type.indexOf('video/') === 0 ? '视频' : '照片') + '发送失败，请重试');
        });
    };

    if (file.type.indexOf('video/') === 0) makeVideoThumb(dataURL, done);
    else makeThumb(dataURL, file.type, done);
  };
  reader.onerror = () => toast('读取文件失败');
  reader.readAsDataURL(file);
}

function handleAck(msg) {
  if (msg.kind === 'photo-end') markServerAck(msg.id);
}
function handleReceived(msg) {
  if (msg.kind === 'thumb' || msg.kind === 'photo-end') markPeerReceived(msg.id);
}

/* ---------- 接收照片 ---------- */
function recvChunk(msg) {
  const p = state.pending[msg.id] || (state.pending[msg.id] = {
    name: '', mime: 'image/*', size: 0, total: msg.total, chunks: new Array(msg.total), received: 0,
  });
  if (msg.index >= 0 && msg.index < p.total) {
    p.chunks[msg.index] = msg.chunk;
    p.received++;
  }
}
function recvEnd(msg) {
  const p = state.pending[msg.id];
  if (!p) return;
  if (p.received < p.total || p.chunks.some((c) => c == null)) {
    toast('照片接收不完整，请重发');
    delete state.pending[msg.id];
    return;
  }
  const base64 = p.chunks.join('');
  const dataURL = 'data:' + (msg.mime || 'image/*') + ';base64,' + base64;
  replaceWithOriginal(msg.id, dataURL, msg.name, msg.mime);
  sendReceived(msg.id, 'photo-end');
  delete state.pending[msg.id];
}

/* ---------- 分享链接 ---------- */
function renderShareLink() {
  const url = resolveServer().replace(/^wss?:\/\//, 'https://');
  state.shareLink = url + '/?room=' + state.room;
}
async function shareRoom() {
  const link = state.shareLink || (resolveServer() + '/?room=' + state.room);
  const text = '互传房间码：' + state.room + '\n打开链接加入：' + link;
  try {
    if (navigator.share) { await navigator.share({ title: '互传', text }); return; }
  } catch (e) {}
  try {
    await navigator.clipboard.writeText(text);
    toast('房间码和链接已复制，发给对方即可');
  } catch (e) {
    toast('房间码：' + state.room + '（请口头/其他途径告知对方）');
  }
}

/* ---------- 设置 ---------- */
function openSettings() {
  const def = defaultServerFromLocation();
  els.serverInput.value = state.serverUrl || '';
  els.serverTip.textContent = state.serverUrl
    ? ''
    : (def ? ('当前网页地址可自动作为服务器：' + def) : '当前是本地/打包环境，必须手动填写部署后的地址。');
  els.settings.classList.remove('hidden');
}
function closeSettings() { els.settings.classList.add('hidden'); }
function saveSettings() {
  const v = els.serverInput.value.trim();
  if (v && !/^wss?:\/\/.+/.test(v)) { toast('地址需以 ws:// 或 wss:// 开头'); return; }
  state.serverUrl = v;
  localStorage.setItem('share_server', v);
  closeSettings();
  toast('已保存，重新连接生效');
  if (!els.chat.classList.contains('hidden')) { leaveRoom(); }
}

/* ---------- 离开 ---------- */
function leaveRoom() {
  clearTimeout(state.reconnectTimer);
  stopPing();
  if (state.ws) {
    try { state.ws.send(JSON.stringify({ type: 'leave' })); } catch (e) {}
    try { state.ws.close(); } catch (e) {}
  }
  state.ws = null; state.connected = false; state.joined = false;
  state.pending = {}; state.photoEls = {}; state.outbox = {};
  els.messages.innerHTML = '';
  show('home');
}

/* ---------- 事件绑定 ---------- */
function startRoom(create) {
  const name = els.nameInput.value.trim() || '我';
  const room = create ? genCode() : els.roomInput.value.trim().toUpperCase().replace(/[^A-Z0-9]/g, '');
  if (!room) { toast('请填写房间码'); return; }
  if (!resolveServer()) { toast('请先设置中转服务器地址'); openSettings(); return; }
  state.myName = name; state.room = room;
  connect();
}

els.createBtn.addEventListener('click', () => startRoom(true));
els.joinBtn.addEventListener('click', () => startRoom(false));
els.settingsBtn.addEventListener('click', openSettings);
els.settingsClose.addEventListener('click', closeSettings);
els.settingsSave.addEventListener('click', saveSettings);
els.leaveBtn.addEventListener('click', leaveRoom);
els.shareBtn.addEventListener('click', shareRoom);
els.sendBtn.addEventListener('click', sendText);
els.textInput.addEventListener('input', sendTyping);
els.textInput.addEventListener('keydown', (e) => { if (e.key === 'Enter') sendText(); });
els.photoBtn.addEventListener('click', () => els.fileInput.click());
els.fileInput.addEventListener('change', () => {
  for (const f of els.fileInput.files) sendMedia(f);
  els.fileInput.value = '';
});

/* 从分享链接带房间码进入 */
(function initFromUrl() {
  const params = new URLSearchParams(location.search);
  const r = params.get('room');
  if (r) { els.roomInput.value = r.toUpperCase(); }
  const saved = localStorage.getItem('share_name');
  if (saved) els.nameInput.value = saved;
})();
els.nameInput.addEventListener('change', () => localStorage.setItem('share_name', els.nameInput.value.trim()));

/* ---------- 查看大图 ---------- */
function openLightbox(src, mime) {
  let box = document.getElementById('lightbox');
  if (!box) {
    box = document.createElement('div');
    box.id = 'lightbox';
    box.className = 'lightbox hidden';
    box.addEventListener('click', () => box.classList.add('hidden'));
    document.body.appendChild(box);
  }
  box.innerHTML = '';
  let el;
  if (isVideo(mime)) {
    el = document.createElement('video');
    el.src = src; el.controls = true; el.autoplay = true;
    el.style.maxWidth = '92vw'; el.style.maxHeight = '85vh'; el.style.background = '#000'; el.style.borderRadius = '8px';
  } else {
    el = document.createElement('img');
    el.src = src;
    el.style.maxWidth = '92vw'; el.style.maxHeight = '85vh'; el.style.objectFit = 'contain'; el.style.borderRadius = '8px';
  }
  box.appendChild(el);
  box.classList.remove('hidden');
}

if ('serviceWorker' in navigator) {
  navigator.serviceWorker.register('sw.js').catch(() => {});
}

show('home');
