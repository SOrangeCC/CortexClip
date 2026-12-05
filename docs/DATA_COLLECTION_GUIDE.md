# CortexClip 4 台电脑数据采集操作指南

本指南用于让 4 名队友直接在各自的 Windows 电脑上**零 Node.js 依赖、一键启动**并开始采集情景记忆数据。

## 1. 环境准备（仅首次）
- **Python 3.10–3.14**（安装时勾选 `Add Python to PATH`）
- **FFmpeg（可选但推荐）**：若需同时录麦克风/桌面音频，请确保 `ffmpeg.exe` 与 `ffprobe.exe` 在系统 `PATH` 或 `C:\ffmpeg\bin` 目录；若无 FFmpeg 仍可正常采集屏幕关键帧与窗口上下文。
- **可选云端 VLM / 语音转写（ASR）配置**：
  复制根目录 `collect.env.example` 为 `.env.collect`，把 `CORTEX_VLM_API_KEY` 改成你的真实 Key（其余已预设好中转站与模型），保存后重新双击 `start-collect.bat` 即可自动生效（**`.env.collect` 已被 `.gitignore` 忽略，切勿提交到 Git**）。若不配置，系统会自动走离线 Mock VLM，不影响采集原始画面与音频。
  - **语音转写（ASR）为可选功能、默认关闭**：这样停止录制后只需等几并发的 VLM 看图摘要即可快速完成索引；原始音频切片仍会正常录下保存。如确实需要生成逐句字幕，可在 Live 顶部的**「语音转写 关 / 开」**开关手动开启后再开始录制（自动复用上述云端 Gemini 配置）。

## 2. 一键启动采集
1. 同步最新仓库并双击根目录的 **`start-collect.bat`**（或在 PowerShell 运行 `.\scripts\start-collect.ps1`）。
2. 脚本会自动创建 `backend\.venv`、安装 `.[api,capture]` 依赖、运行环境自检，并在服务就绪后自动用浏览器打开：
   **`http://127.0.0.1:8000/terminal`**
3. 在终端右上角从 `Mock` 切换到 **`Live`**。

## 3. 4 台电脑录制与命名建议
- **建议按机位建独立会话名**（或录制前在终端检查会话目录，停止后可到 `backend\sessions\` 重命名）：
  - 1 号机：`pc1-dev` / `pc1-01`
  - 2 号机：`pc2-paper` / `pc2-01`
  - 3 号机：`pc3-video` / `pc3-01`
  - 4 号机：`pc4-debug` / `pc4-01`
- **开启隐私盾**：开始录制前先展开顶栏「隐私盾」，勾选需要屏蔽的敏感窗口/进程（如微信、密码管理器、网银网页）；命中规则时将跳过截屏与录音。
- **点击「开始录制」**：正常使用电脑（写代码、看报错、查文档、看视频等，建议每段录制 3–15 分钟），结束后点**「停止录制」**，等待自动索引完成出现事件卡片。

## 4. 采集完成后汇交数据
- 原始数据保存在 **`backend/sessions/<session_id>/`**（包含 `memory.db`、`frames/*.jpg`、`audio/*.mkv`）。
- 可直接在网页详情页导出 **Memory Pack ZIP**，或将整份 `backend/sessions/<session_id>/` 打包发给汇总同学（**切勿 `git push` 到代码仓库**）。
- 如发现前 5 分钟录进了不想保留的内容，点击网页顶部**「一键遗忘 5 分钟」**即可物理彻底删除对应帧、音频与 SQLite 记录。
