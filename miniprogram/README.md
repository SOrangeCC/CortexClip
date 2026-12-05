# CortexClip 微信小程序只读展示端（测试号）

本目录为 **CortexClip** 的原生微信小程序展示端，采用 Apple 浅色设计语言与严格只读架构：

- **零手机数据采集**：不申请麦克风、相机、相册、定位、蓝牙等任何敏感权限。
- **严格只读**：仅浏览时间轴波形、艾宾浩斯遗忘推演、记忆星图、语义召回、睡眠巩固与切片详情，不提供录制、删除、星标修改或导出功能。

---

## 一、在微信开发者工具中打开（测试 AppID）

1. 打开 **微信开发者工具** → 选择「导入项目」。
2. **目录** 选择本仓库的 `miniprogram/` 目录。
3. **AppID** 可直接使用 `project.config.json` 中预设的测试号 `touristappid`（或选择「测试号」）。
4. 在开发者工具右上角 **「详情」→「本地设置」** 中勾选：
   - **不校验合法域名、web-view（业务域名）、TLS 版本以及 HTTPS 证书**

---

## 二、以 Showcase 只读模式启动电脑端后端

如仅体验内置黄金数据集（12 条 CUDA OOM 因果链 + 既视感唤醒），无需启动后端，小程序默认即处于 **Demo 演示模式**。

如需连接电脑端实时只读展示（Live 模式），请在电脑端以 Showcase 模式启动后端服务：

```powershell
# PowerShell 示例（请替换为你的局域网 IP 与自定义只读 Token）
$env:CORTEX_SHOWCASE_ENABLE = "1"
$env:CORTEX_SHOWCASE_TOKEN = "your-readonly-showcase-token"
$env:CORTEX_SHOWCASE_HOSTS = "192.168.1.23,127.0.0.1"
$env:CORTEX_HOST = "0.0.0.0"

cd backend
python -m uvicorn app.api.server:app --host 0.0.0.0 --port 8000
```

> 请确保 Windows 防火墙放行 TCP `8000` 端口，且手机与电脑处于同一局域网。

---

## 三、在小程序中连接 Live 后端

1. 点击时间轴右上角 **「连接」** 进入 `连接与展示模式` 页面。
2. 选择 **「连接电脑 (Live)」**。
3. 填写：
   - **PC 后端地址（Base URL）**：电脑局域网地址，例如 `http://192.168.1.23:8000`（真机预览勿填 `127.0.0.1`）。
   - **只读展示 Token**：与电脑端 `CORTEX_SHOWCASE_TOKEN` 一致。
4. 点击 **「测试连接」** 验证延迟与会话数，确认通过后点击 **「保存并应用」**。
5. 真机调试提示：在手机端小程序右上角点击「···」→「打开调试」即可放行局域网 HTTP 请求。
