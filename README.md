# CortexClip

跨模态类脑情景记忆时间线终端。2026 济客松 S1 · 类脑记忆与个人智能终端。

## 仓库结构

```
CortexClip/
├─ src/            前端：Vite + React + TypeScript + Tailwind
├─ backend/        后端：Python 3.14 本地采集、审核、ASR、导出工具链
├─ index.html · package.json · vite.config.ts · tailwind.config.js ...
```

## 前端

```bash
npm install
npm run dev        # http://127.0.0.1:5173
npm run build
```

- 在 Windows 上运行 `start-collect.bat` 可启动本机采集服务并打开记忆终端。开发时也可以在启动后端后，从 Vite 首页点击「打开终端」。终端连接本机 `http://127.0.0.1:8000`。
- 点击「开始录制」后，时间轴会随本机采集到的画面更新。可以在终端设置中选择已有录制，也可导出记忆包 ZIP 或删除最近五分钟。启用隐私盾的前台识别规则后，下次录制会停用音频。
- 展开「隐私盾」可开启「全局隐私模式（Gemma 4 12B 本地）」并管理预设软件（`微信` / `QQ` / `密码管理器` / `银行网页`）及「自定义不分析软件」。开启全局隐私模式会自动切换至本地 `llama-server`（Gemma 4 12B）、阻断云端接口并默认启用全部隐私盾预设。
- 全局隐私接口包括 `/api/privacy-mode`（完整控制本地 Gemma 4 12B 与云端阻断）、`/api/privacy-shield`（预设与自定义排除列表）以及兼容偏好接口 `/api/privacy/global-shield`（与全局隐私模式双向同步）。
- 时间轴按每条切片的录制时间或上次复习时间估算当前强度。打开切片详情并点击「记录复习」，会将时间和次数保存到本地会话，恢复该切片的强度并延缓后续衰减。星标切片固定显示 100%。时间轴滑块可预览未来七天的强度。
- 前端使用的记忆接口：
  - `GET  /api/sessions/{id}/timeline`
  - `POST /api/sessions/{id}/recall`
  - `POST /api/sessions/{id}/events/{event_id}/star`
  - `POST /api/sessions/{id}/events/{event_id}/review`，传入点击复习时的 Unix 毫秒时间戳 `reviewed_at`
  - `GET  /api/sessions/{id}/graph`
  - `POST /api/sessions/{id}/consolidate`
  - `GET  /api/sessions/{id}/proactive-hint?current_event_id={id}`
- 切片详情读取本次采集的截图，并显示文件缺失状态。

## 后端

`backend/` 提供 Python 采集、索引和 FastAPI 服务。FFmpeg、语音识别和本地视觉模型的配置见 [backend/README.md](backend/README.md)。

```powershell
cd backend
python -m venv .venv
.\.venv\Scripts\Activate.ps1
python -m pip install -e ".[api,capture,dev]"
python -m pytest
python -m app.api.server
```

## 协作约定

- 直接推送到 `main`，提交信息写清楚改了什么。
- 不要提交 `node_modules`、`dist`、`backend/sessions/`、录屏和录音、`.env`。
