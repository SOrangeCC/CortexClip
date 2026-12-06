# 全局隐私模式（本地 Gemma 4 12B 接管）与隐私盾后端接口说明

本文件供前端同学对接「**全局隐私模式**」与升级版「**隐私盾**」使用。后端已完整接管模型切换、隐私盾默认联动、`QQ` 预设及自定义屏蔽软件。

---

## 一、核心行为

1. **开启全局隐私模式后**：
   - **所有分析严格锁死本地回环地址**（默认 `http://127.0.0.1:8080/v1/chat/completions`，模型别名 `gemma-4-12b-local`）：
     - 关键帧画面分析（VLM）→ 本地 Gemma 4 12B
     - 右下角模糊语义召回（Recall）→ 本地 Gemma 4 12B（返回 `provider: "local-gemma4"`，离线时仅回退本地关键词检索，绝不访问外网）
     - 语音转写（若开启 ASR）→ 本地 Gemma 4 12B 音频编码器
   - 即使 `.env.collect` 配了云端 `CORTEX_VLM_API_KEY` 与 `CORTEX_VLM_BASE_URL`，也会被后端彻底屏蔽并拒绝非 `127.0.0.1/localhost` 请求。
   - 首次开启时若本机 `8080` 端口尚未启动模型，后端会自动拉起 `llama-server.exe` 加载 `gemma-4-12B-it-qat-UD-Q4_K_XL.gguf` 与对应 `mmproj-F16 (2).gguf`；关闭时自动回收释放显存。
2. **隐私盾默认开启 + 预设升级**：
   - 全局隐私模式从关闭切为开启时，后端自动默认启用全部 4 个预设开关：
     - `wechat`：**微信**（`WeChat.exe` / `Weixin.exe`）
     - `qq`：**QQ**（`QQ.exe` / `QQNT.exe` / `TIM.exe`）
     - `password_manager`：**密码管理器**（1Password / Bitwarden / KeePass）
     - `banking`：**银行网页**（网上银行 / 手机银行 / 网银）
   - 支持 **自定义不分析软件**（进程名如 `Feishu.exe` 或窗口关键字如 `飞书` / `Telegram` / `Slack`），后端在 `/record/start` 时自动与前端传入的规则去重合并并生效。

---

## 二、HTTP 接口契约

### 1. 查询全局隐私模式状态
`GET /api/privacy-mode`

返回示例：
```json
{
  "enabled": true,
  "active_provider": "local-gemma4",
  "cloud_blocked": true,
  "model_name": "gemma-4-12B-it-qat-UD-Q4_K_XL",
  "model_alias": "gemma-4-12b-local",
  "model_path": "C:\\Users\\CC123\\Desktop\\Model\\gemma-4-12B-it-qat-UD-Q4_K_XL.gguf",
  "model_exists": true,
  "mmproj_path": "C:\\Users\\CC123\\Desktop\\Model\\新建文件夹\\mmproj-F16 (2).gguf",
  "mmproj_exists": true,
  "vision_supported": true,
  "audio_supported": true,
  "llama_server_bin": "C:\\Users\\CC123\\Desktop\\Model\\llama.cpp\\llama-server.exe",
  "endpoint": "http://127.0.0.1:8080/v1/chat/completions",
  "server_status": "starting",
  "managed_by_backend": true,
  "error": "",
  "privacy_shield": {
    "presets": [
      { "key": "wechat", "label": "微信", "enabled": true, "processes": ["WeChat.exe", "Weixin.exe"], "titles": ["微信", "WeChat"] },
      { "key": "qq", "label": "QQ", "enabled": true, "processes": ["QQ.exe", "QQNT.exe", "TIM.exe"], "titles": ["QQ", "TIM"] },
      { "key": "password_manager", "label": "密码管理器", "enabled": true, "processes": [...], "titles": [...] },
      { "key": "banking", "label": "银行网页", "enabled": true, "processes": [], "titles": [...] }
    ],
    "custom_apps": ["Feishu.exe"],
    "effective_exclude_processes": ["WeChat.exe", "Weixin.exe", "QQ.exe", "QQNT.exe", "TIM.exe", "Feishu.exe", ...],
    "effective_exclude_window_titles": ["微信", "WeChat", "QQ", "TIM", "Feishu", ...],
    "active_rule_count": 5
  }
}
```
> **前端轮询提示**：当 `enabled === true` 且 `server_status === "starting"` 时，Gemma 4 12B 正在加载进显存（约 5–12 秒），前端每 1.5s 轮询一次 `GET /api/privacy-mode` 直到变为 `"ready"`，即可显示绿点「本地 Gemma 4 已就绪」。

---

### 2. 开启 / 关闭全局隐私模式
`POST /api/privacy-mode`

请求体：
```json
{
  "enabled": true,
  "auto_start": true,
  "stop_server_on_disable": true
}
```
- 可选字段：`model_path`、`mmproj_path`、`shield_presets`、`custom_apps`。
- 返回与 `GET /api/privacy-mode` 完全相同的状态对象。

---

### 3. 隐私盾独立查询与配置（预设 + 自定义软件）
- **查询**：`GET /api/privacy-shield`
- **批量更新预设或自定义列表**：`PUT /api/privacy-shield`（或 `POST /api/privacy-shield`）
  ```json
  {
    "presets": { "wechat": true, "qq": true, "password_manager": true, "banking": false },
    "custom_apps": ["Feishu.exe", "Telegram", "钉钉"]
  }
  ```
- **添加单个自定义不分析软件**：`POST /api/privacy-shield/custom`
  ```json
  { "app": "Feishu.exe" }
  ```
- **移除单个自定义不分析软件**：`DELETE /api/privacy-shield/custom?app=Feishu.exe`

---

### 4. 无会话通用记忆助手对话接口（供 Mock 模式或空会话直连大模型）
- **端点**：`POST /api/recall/chat`
- **请求体**：
  ```json
  {
    "query": "你好，刚才报错前在看哪个网页？",
    "events": []
  }
  ```
- 当全局隐私模式开启时走本地 Gemma 4 12B（返回 `provider: "local-gemma4"`）；关闭时走云端 Gemini（返回 `provider: "gemini"`）；即使 `events` 为空，大模型也能自然对话并返回 `hits: []`。

---

### 5. 给前端同学的对接建议
1. **顶栏新增「全局隐私模式」开关**：调用 `POST /api/privacy-mode`，开启后前端可拉取 `GET /api/privacy-mode` 返回的 `privacy_shield` 自动同步隐私盾勾选项（4 个预设默认全亮：`微信`、`QQ`、`密码管理器`、`银行网页`）并展示当前服务状态（`stopped` / `starting` / `ready` / `error`）。
2. **隐私盾菜单**：
   - 从 `BLACKLIST_APPS` 补上 `'QQ'`，与后端 `qq` 预设对齐；
   - 底部加一行输入框 + 添加按钮，调 `POST /api/privacy-shield/custom` / `DELETE /api/privacy-shield/custom` 添加/删除自定义软件 Tag；
   - 开始录制时无论前端传了哪些 `exclude_processes` / `exclude_window_titles`，后端 `Jobs.start_record` 都会**自动把后端激活的预设和自定义规则合并进去**，前后端双保险不漏屏蔽。
