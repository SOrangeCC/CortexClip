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
- 展开「隐私盾」可设置「全局隐私盾」，默认关闭。当前仅保存偏好，采集控制待接入。Mock 保存在浏览器中，Live 的设置由本地服务保存，供所有会话共用。
- 全局隐私盾接口为 `/api/privacy/global-shield`。用 `GET` 读取，用 `POST` 提交 `{"enabled": true}` 或 `{"enabled": false}`，两者均返回当前保存的 `{"enabled": ...}`。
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
