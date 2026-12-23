# PEL监控室

多平台直播同屏监控墙：后端用 `streamget` 以游客身份解析抖音 / 快手 / 斗鱼 / 虎牙的公开直播流，前端用 `<video>` + `mpegts.js` 播放，支持同屏多路、真实静音与独立调音、黑白主题切换。

## 本地运行

```bash
pip install -r requirements.txt
python server.py
# 打开 http://127.0.0.1:3000
```

## 部署到 Render

### 方式一：Blueprint（推荐）

1. 登录 [Render](https://render.com)，点击 **New → Blueprint**，连接 GitHub 仓库 `huaxueshu01-beep/pel-monitor-wall`。
2. Render 会自动读取仓库里的 `render.yaml`，点击 **Apply** 即可创建 Web Service。
3. 等待构建完成，访问生成的 `https://pel-monitor-wall.onrender.com` 链接。

### 方式二：手动创建 Web Service

1. **New → Web Service**，连接 GitHub 仓库。
2. 配置：
   - Runtime：`Python`
   - Build Command：`pip install -r requirements.txt`
   - Start Command：`python server.py`
3. 点击 **Create Web Service**。

## 说明

- 服务监听环境变量 `PORT`（默认 3000）并绑定 `0.0.0.0`。
- Render 免费实例 15 分钟无访问会休眠，再次打开冷启动约 30–60 秒；正在观看期间不会休眠。
- 抖音 / 快手对海外 IP 有风控，Render 节点上部分房间可能解析失败；斗鱼 / 虎牙一般可用。
- 项目需要 Python 3.10+；Render 通过 `render.yaml` 里的 `PYTHON_VERSION=3.11.9` 指定版本。`.python-version` 写的是 `system`（让 WorkBuddy 云端 pyenv 使用默认 Python，避免找不到固定版本导致安装失败）。
