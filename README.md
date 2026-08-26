# 互传 · 两台手机互传照片和消息

一个**轻量、自用、无重型后端**的手机互传工具：文字消息 + 照片，跨网络（互联网）也能传。

- 手机端 App：原生 JS 写的网页（PWA，可「添加到主屏」），用 Capacitor 打包成 **Android APK**。
- 中转服务器：**零依赖**的 Node 程序（一个文件），负责房间码配对 + 消息中转。照片/消息在你和对方之间点对点经服务器转发，**不经过任何第三方**。

## 架构

```
手机A ──┐                      ┌── 手机B
        ├──► 中转服务器(relay.js) ──┤
手机A ◄─┘   房间码配对 + 转发      └──◄ 手机B
```

- 两人输入**同一个 6 位房间码**即配对。
- 文字消息、照片都通过 WebSocket 实时中转。
- 照片在发送端按 48KB 分块，接收端自动拼回原图，可一键「保存到手机」。

## 一、本地快速试玩（同一 WiFi）

```bash
node server/relay.js
```

- 电脑浏览器打开 `http://localhost:3000`
- 手机连同一个 WiFi，浏览器打开 `http://<电脑局域网IP>:3000`
- 两人各起一个房间（或一人建、另一人输同一房间码），即可互传。
- 局域网内不依赖外网，照片不出本地网络。

> 查电脑局域网 IP：`ipconfig`（Windows）看 IPv4 地址。

## 二、部署中转服务器（跨网络互传必须）

核心原理：两台手机**不在同一 WiFi / 流量**下也能互传，前提是它们都连到**同一个公网服务器地址**，并输入同一个房间码。中转服务器负责把消息从一方转发给另一方。

### 方案 A：Render 一键部署（推荐，拿到固定地址）

仓库已包含 `render.yaml`，部署后你会得到一个**永久不变**的公网地址（如 `https://huchuan-xxxx.onrender.com`）：

1. 把整个项目推到你的 GitHub 仓库。
2. 任选其一：
   - 访问 `https://render.com/deploy?repo=https://github.com/<你>/<仓库>` 直接部署；
   - 或在 Render 控制台 **New Web Service → Connect 仓库 → 选本仓库**，Render 会自动读取 `render.yaml`。
3. 部署完成后复制分配的地址（形如 `https://huchuan-xxxx.onrender.com`）。

> 部署后**无需手动填服务器**：App 打开该地址时，WebSocket 会自动连到「同域名的 `wss://`」，打开即用。
> 仅当通过 Capacitor APK / 本地 file:// 打开时，才需在「中转服务器设置」里填一次 `wss://你的地址`（会记忆）。

- 一台服务器可被任意多对房间共用，房间码互不干扰。
- 免费层约 15 分钟无请求会休眠，下次打开唤醒约 30s；可接受的话推荐免费层。

### 方案 B：临时公网预览（免部署，但地址会变）

不想部署、只想立刻跨网络试试：

```bash
npx cloudflared tunnel --url http://localhost:3000
```

终端会给出一个 `https://xxxx.trycloudflare.com` 临时地址。两台手机都打开**同一个**这个地址、输同一房间码即可跨网络互传。
**注意**：此地址是临时的，每次重启都不同、关掉就失效，仅适合临时测试。

### 其他平台

**Railway / Fly.io**：新建 Web Service，Build 命令 `npm install --omit=dev`，Start 命令 `node server/relay.js`，开放 `PORT=3000` 即可。

## 三、打包成 Android APK（真·安装包）

沿用 Capacitor + GitHub Actions 编译路线（本机无需 JDK/SDK）：

1. 把整个项目（含 `app/lib/heic2any.min.js`）推到 GitHub 仓库。
2. 在仓库 **Actions** 里手动运行 `Build Android APK` 工作流（push 也会自动触发）。
3. 构建完成后，在 Artifacts 里下载 `app-debug.apk`。
4. 手机允许「未知来源」安装，点开 APK 即可安装。

APK 首次打开时，在「中转服务器设置」填好上面部署的 `wss://` 地址一次即可（会记忆）；若以后改成网页 PWA，则部署后打开即自动连接。

> 想上架/正式签名，再配 `signing` 步骤用 keystore 出 release APK。

## 隐私说明

- 文字和照片**经你自己的中转服务器转发**，不经过微信/任何第三方。
- 服务器不落盘存储消息（仅内存中转，双方都在线才送达）。
- 若介意服务器看到明文，可后续升级为 WebRTC 端到端加密（已预留架构空间）。

## 文件结构

```
phone-share/
├─ app/                 # 手机端 App 本体（网页 + PWA）
│  ├─ index.html  style.css  app.js
│  ├─ lib/heic2any.min.js   # HEIC→JPEG 解码库（发送端转换，接收端直接预览）
│  ├─ manifest.webmanifest  sw.js  icon-*.png  icon.svg
├─ server/
│  ├─ relay.js          # 零依赖中转服务器（含静态托管 + WebSocket）
│  └─ make-icons.js     # 生成图标
├─ capacitor.config.json
├─ package.json
├─ render.yaml          # Render 一键部署配置（固定公网地址）
├─ .github/workflows/build-apk.yml
└─ README.md
```

## 已知限制 / 后续可加

- 目前为「实时中转」：对方不在线时消息不留存（可加离线队列）。
- 暂未做端到端加密（可加 WebRTC DataChannel）。
- 暂未做群聊（目前房间内所有人互通，适合两人）。
