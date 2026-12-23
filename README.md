# WorkBuddy 桌宠 (wb-pet)

> WorkBuddy 本地积分统计桌面宠物 —— 停在桌面左下角的 AI 看板娘，实时汇报你的积分消耗。
>
> A desktop pet for WorkBuddy that shows your local credit usage. Local-only, no network, no credentials.

<div align="center">

| ![](docs/screenshots/dsh.png) | ![](docs/screenshots/gpt.png) |
|:---:|:---:|
| ![](docs/screenshots/claude.png) | ![](docs/screenshots/gemini.png) |

</div>

## 功能特性

- 🖥️ **常驻桌面左下角**：无边框透明置顶小窗，逐像素点击穿透——只有角色轮廓内可交互，其余区域不影响操作
- 📊 **实时积分统计**：累计消耗 / 今日消耗 / 近 7 天排行，读取本地 WorkBuddy 数据库（只读，不联网，无需任何凭证）
- 💰 **积分余额跟踪**：默认无限积分（显示 ∞，不扣减），也可切回预设余额或自定义数值
- 💭 **状态标记**：任务思考中显示「💭 思考中…」，完成后显示「✨ 完成！」，空闲时偶尔冒出「🍚 吃白饭中…」
- 👥 **多角色**：4 款角色 × 普通/精细两档立绘，每 30 分钟随机换装（默认开启，可随时关闭）
- 🤝 **局域网互动房间**：创建/扫描/邀请码加入，实时玩家列表；大厅昵称可随时修改并同步给所有成员
- 💬 **单机也能互动**：未加入大厅时，表情和文字气泡会在本机桌宠头顶显示；支持智能问候、关键词安慰和计时提醒
- 🎯 **老板键**：`Ctrl+Alt+B` 全局快捷键一键隐藏 / 显示
- 🖱️ **跟手拖拽**：拖动轮询跟随显示器刷新率（60Hz→16ms / 120Hz→8ms / 144Hz→7ms），位置按显示器记忆
- 🌙 **统计不漏**：隐藏 / 锁屏时暂停轮询，恢复后自动补齐暂停期间的消耗
- ⚡ **轻量**：动画全走 GPU 合成（transform/opacity），素材 WebP 高质量压缩，命中测试用预计算掩码

## 安装（普通用户）

1. 到 [**Releases**](../../releases) 下载最新的 `wb-pet-share-x.y.z.zip`
2. 解压到一个**固定的目录**（后续升级会以这个目录为源）
3. 双击 `安装WorkBuddy桌宠.vbs`
4. 打开 WorkBuddy，桌宠约 5 秒内自动出现

安装内容：

| 位置 | 说明 |
|---|---|
| `%LOCALAPPDATA%\wb-pet\` | 程序本体（runtime + app） |
| 桌面快捷方式「WorkBuddy桌宠」 | 手动启动入口 |
| 启动项 `wb-pet-companion.vbs` | 伴生监听：WorkBuddy 打开时自动拉起桌宠，关闭后桌宠跟随退出 |

**卸载**：右键菜单「退出桌宠」→ 删除 `%LOCALAPPDATA%\wb-pet\`、桌面快捷方式、启动项里的 `wb-pet-companion.vbs` 即可，无残留服务。

## 使用

| 操作 | 效果 |
|---|---|
| 左键单击 | 戳一戳（随机动画反馈）；房间内直接开始打字 |
| 左键双击 | 单机模式下直接进入聊天 |
| 左键拖动 | 移动位置（按显示器记忆） |
| 悬停桌宠 | 显示快捷条：表情 / 发消息 / 智能互动 / 修改昵称 / 角色改名 |
| 右键 | 菜单：大厅与昵称 / 角色切换 / 积分余额 / 老板键 / 每 30 分钟随机换装 / 回到左下角 |
| `Ctrl+Alt+B` | 老板键：隐藏 / 显示 |
| `Ctrl+Alt+M` / `Ctrl+Alt+E` | 打字 / 开关快捷条 |
| 看板轮换 | 每 10 分钟轮换：累计消耗 → 今日消耗 → 积分余额 |

余额设置：右键菜单 →「积分余额」→「∞ 无限积分（不扣减）」、预设挡位（2000/4000/…）或「自定义…」（支持两位小数）。自定义窗留空也会设为无限。

## 隐私

- 数据源只有本机文件：`~/.workbuddy/workbuddy.db` 与 `~/.workbuddy/projects/`（均为**只读**）
- 全程不联网、不上传、无遥测
- 你的配置在 `%APPDATA%\wb-pet\config.json`，不属于程序目录，分享包/仓库中不含任何个人数据

## 开发

```bash
git clone https://github.com/<you>/wb-pet.git
cd wb-pet
npm install electron@44 --no-save   # 或使用任意 Electron 44 运行时
npx electron ./app
```

### 目录结构

```
app/                  应用源码（Electron 主进程 + 渲染层）
  main.js             主进程：窗口/菜单/IPC/余额/老板键/生命周期
  renderer.mjs        渲染层：动画/看板/标记/命中测试
  stats.mjs           统计核心：增量读取 session_usage + transcript
  stats-worker.mjs    worker_threads 统计线程
  chars.mjs           角色注册表（新增角色在这里加）
  masks.mjs           预计算点击掩码（由 tools/gen_masks.py 生成）
  watchdog.mjs        看门狗：异常退出自动拉起
assets/characters/    角色立绘（WebP）
tools/gen_masks.py    从立绘生成掩码（新增角色后运行一次）
dist/                 安装/升级/伴生脚本（install.ps1 / update.ps1 / companion.ps1 等）
package_share.py      打包分享 zip（自动递增版本号）
docs/screenshots/     README 截图
```

### 新增一个角色

1. 放一张透明背景立绘（建议 1024×1024 以上）到 `app/assets/characters/`
2. 在 `app/chars.mjs` 注册（名字、文件、尺寸、看板锚点等字段）
3. 运行 `python tools/gen_masks.py` 重新生成 `masks.mjs`
4. 重启桌宠即可在右键菜单中看到

### 打包分发

`package_share.py` 会把 `runtime/（Electron 44）+ app/ + 安装脚本` 打成免安装分享 zip，自动递增 `version.txt`；接收方解压后双击安装脚本即可，之后每次用新 zip 覆盖源目录，桌宠会在重启时自动完成升级（staging 原子替换，失败回滚）。

## 二创

欢迎改角色、改功能。约定：改完把 `app/package.json` 与分享包 `version.txt` 的版本号各加一档；想合回主线的话，只发你改过的文件并注明基准版本，逐文件对比合并。

## 许可

[MIT](LICENSE) © 2026 wb-pet contributors。角色立绘为 AI 生成，随本项目以相同许可分发。

**免责声明**：本项目为个人兴趣作品，与 WorkBuddy 官方无关；WorkBuddy 是其所属方的商标/产品名。
