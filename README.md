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

- 在本地网页点「体验记忆终端」，再从顶栏切换 Mock / Live。Mock 使用模拟数据，Live 连接本机 `http://127.0.0.1:8000`。连接失败时会显示错误，可在会话栏重试。
- Live 可选择已有录制或新建会话，执行真实录制启停、记忆包 ZIP 下载和最近五分钟删除。启用隐私盾的前台识别规则后，下次录制会停用音频。后端完成删除后页面才确认结果。
- 展开「隐私盾」可开启「全局隐私模式（Gemma 4 12B 本地）」并管理预设软件（`微信` / `QQ` / `密码管理器` / `银行网页`）及「自定义不分析软件」。Live 模式下开启全局隐私模式会自动切换至本地 `llama-server`（Gemma 4 12B）、阻断云端接口并默认启用全部隐私盾预设；Mock 模式下对话召回也会优先尝试调用 `/api/recall/chat`，离线时自动回退本地演示数据。
- 全局隐私接口包括 `/api/privacy-mode`（完整控制本地 Gemma 4 12B 与云端阻断）、`/api/privacy-shield`（预设与自定义排除列表）以及兼容偏好接口 `/api/privacy/global-shield`（与全局隐私模式双向同步）。
- 前端依赖的 6 个接口：
  - `GET  /api/sessions/{id}/timeline`
  - `POST /api/sessions/{id}/recall`
  - `POST /api/sessions/{id}/events/{event_id}/star`
  - `GET  /api/sessions/{id}/graph`
  - `POST /api/sessions/{id}/consolidate`
  - `GET  /api/sessions/{id}/proactive-hint?current_event_id={id}`
- Mock 使用事件专属图形预览。Live 读取真实截图并显示缺失状态。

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
