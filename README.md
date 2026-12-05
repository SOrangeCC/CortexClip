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

- 顶栏右侧可切换 Mock / Live。Mock 使用本地模拟数据，Live 请求 `http://127.0.0.1:8000`，连不上时自动回退 Mock。
- 前端依赖的 6 个接口：
  - `GET  /api/sessions/{id}/timeline`
  - `POST /api/sessions/{id}/recall`
  - `POST /api/sessions/{id}/events/{event_id}/star`
  - `GET  /api/sessions/{id}/graph`
  - `POST /api/sessions/{id}/consolidate`
  - `GET  /api/sessions/{id}/proactive-hint?current_event_id={id}`
- 事件预览：`frame_path` 指向的图片加载失败时，自动显示对应事件的 SVG 预览。把截图放进 `public/frames/evt_XX.jpg` 即可替换。

## 后端

`backend/` 是独立的 Python 项目，详见 [backend/README.md](backend/README.md)。当前状态：

- 已有：屏幕关键帧与音频采集（SQLite `memory.db`）、候选片段、人工审核、ASR、剪辑与导出、PySide6 桌面壳、CLI。
- 没有 HTTP 服务，上面 6 个接口尚未实现，前端 Live 模式暂时无法连接真实数据。
- 没有 `salience_score`、`memory_strength`、`is_starred` 这些前端使用的字段。

```powershell
cd backend
python -m venv .venv
.\.venv\Scripts\Activate.ps1
python -m pip install -e ".[dev]"
python -m pytest
```

## 协作约定

- 直接推送到 `main`，提交信息写清楚改了什么。
- 不要提交 `node_modules`、`dist`、`backend/sessions/`、录屏和录音、`.env`。
