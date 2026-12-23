# MAINTENANCE.md — 维护手册

> 给未来的维护者（包括换了账号的自己）：接手前读这一页就够了。
> 面向使用者的说明在 [README.md](README.md)。

## 版本发布流程（每次更新照着走）

1. 改代码，改完两处版本号必须同步递增：
   - `app/package.json` 的 `"version"`
   - 分享包 `version.txt`（打包脚本会自动递增，见下）
2. 打包：`python package_share.py <新版本号>` → 生成 `wb-pet-share-<ver>.zip`（自动递增 version.txt，zip 内无外层目录、UTF-8 文件名）
3. **删除旧版本 zip**，避免发错
4. 本机验证：用分享包 `update.ps1` 升级本机安装（`%LOCALAPPDATA%\wb-pet`），确认启动、统计、老板键正常
5. 提交：`git add -A && git commit -m "v<ver>: <变更>" && git tag v<ver>`
6. GitHub Release：新建 Release（tag 同名），上传 zip 附件（API：`POST https://uploads.github.com/repos/<owner>/<repo>/releases`，附件传 `uploads.github.com`）

## 开发调试

```bash
# 语法检查
node --check app/main.js

# 隔离运行（不动真实配置）：把 userData 重定向到临时目录后启动
# 修改 main.js 中 path.join(app.getPath('appData'), 'wb-pet') 为临时路径，或直接改副本
electron ./app
```

### 测试钩子（环境变量）

| 变量 | 作用 |
|---|---|
| `WBPET_SNAPSHOT=<path>` | 启动后延时截图并自动退出（配 `WBPET_SNAPSHOT_DELAY` 毫秒） |
| `WBPET_CHAR=<id>` | 指定启动角色 |
| `WBPET_BOSS_TEST=1` | 自动走一遍老板键隐藏/显示 |
| `WBPET_QUOTA_WIN=1` | 自动弹余额设置窗（配 `WBPET_QUOTA_TESTVAL` 自动填值） |
| `WBPET_WB_NAME=<exe>` | 覆盖 WorkBuddy 进程名（默认 `WorkBuddy-app.exe`） |
| `WBPET_WB_FAKESEEN=1` | 配合上面：假装见过 WorkBuddy，测"跟随退出" |
| `WBPET_USERDATA=<dir>` | 重定向 userData（多实例隔离测试）；看门狗 exit.flag 路径同步生效，不再误判重启 |
| `WBPET_LOBBY_HOST=1` | 启动即创建大厅（配 `WBPET_LOBBY_NICK` 指定昵称），方便双实例联机自测 |
| `WBPET_LOBBY_JOIN=<码>` | 启动 4 秒后自动加入指定大厅（配 `WBPET_LOBBY_NICK`） |
| `WBPET_SOLO_CHAT=<文字>` / `WBPET_SOLO_EMOJI=<表情>` | 单机模式自动发送文字/表情，验证本地气泡 |
| `WBPET_SET_NICK=<昵称>` / `WBPET_LOBBY_RENAME=<昵称>` | 启动后修改昵称 / 加入大厅后修改昵称 |
| `WBPET_SET_BALANCE=<数值或 ∞>` | 启动后设置积分余额 |
| `WBPET_SNAPSHOT_MODE=<0\|1\|2>` | 截图前切换到今日/近 7 天/余额 |
| `WBPET_BOSS_TEST` / 隔离 userData | 见下 |

### 隔离测试注意事项

- 测试重定向 `WBPET_USERDATA` 时，看门狗会通过同名环境变量同步 `exit.flag` 路径；截图自检也会主动写 `exit.flag`，避免测试实例被重新拉起
- Windows 下若 shell 环境带 `ELECTRON_RUN_AS_NODE=1`，electron 会以 Node 模式起不来，启动前要清掉

## 新增角色

1. 立绘放 `app/assets/characters/`（透明背景，建议 ≥1024px，导出 WebP q92）
2. `app/chars.mjs` 注册（w/h/qx/qy/hx/hy/ts 字段含义见源码注释）
3. `python tools/gen_masks.py` 重新生成 `masks.mjs`（点击命中掩码）
4. 右键菜单即出现

## 已知坑（别再踩）

- **tar 打包中文文件名会乱码**（Windows 解压出空白名）→ 必须用 `package_share.py`（Python zipfile，UTF-8 flag）
- **zip 不能套外层目录**，解压即 `app/ runtime/ 安装WorkBuddy桌宠.vbs`
- `.vbs` 安装脚本必须 **GBK/ANSI 编码**（UTF-8 的 vbs 中文会报错）；`.cjs` 文件作为 `<script src>` 在 file:// 页面里不执行，要用 `.js`
- **`share.txt`（本机指向 share 目录）必须 ANSI/GBK 编码写**：update.ps1 用默认编码读，UTF-8 写入的中文路径（用户名）会变乱码 → 版本比对被跳过。用 PowerShell `Set-Content` 默认编码写，别用 `-Encoding ASCII`（中文变 `???`）
- **发布升级本机时先改 `share.txt` 再动 `version.txt`**：伴生每 5s 检测，桌宠退出后可能被旧 share（旧版本）抢先拉起并降级同步
- **桌宠正常退出（before-quit）总是写 `exit.flag`，伴生本轮不再拉起**：想再拉起要删掉 `%APPDATA%\wb-pet\exit.flag`；该 flag 只在伴生进程启动时清除
- **WorkBuddy 会话的工具环境带 `ELECTRON_RUN_AS_NODE=1`**：由此环境直接启动 electron 会以 Node 模式报 `BrowserWindow` 导出错误；需临时 vbs 用 `WshShell.Environment("PROCESS").Remove` 清掉再启动，或让伴生/用户双击（干净环境）
- 呆毛呼吸动画被裁 → `renderer.mjs` 顶部预留 `FIT_PAD_TOP=4`
- `usedBase`（余额基线）在统计库被重置后会错位 → 已有 `used < usedBase` 重锚逻辑
- 老板键冲突时注册会失败（`boss key register FAILED`），不影响其他功能

## Bongo Cat 式交互（v1.4.0+）

- **悬停快捷条**：鼠标悬停立绘 → 头顶浮现 `#quickbar`（6 表情 + 💬 + ✏️）；展开时窗口临时取消点击穿透（`setInteractive(true)`），收起后恢复 mask 命中穿透。点按钮 → IPC `pet:quick-emoji` / `pet:quick-chat` / `pet:quick-rename`
- **桌宠内直接打字**：`#chat-box` 内是真实 `<input>`（支持中文 IME），窗口需 `win.focus()`（`pet:focus-window`）否则收不到输入法；回车发送、Esc 取消；打字机装饰 `#type-deco` 仅在有输入时显示（避免与 placeholder 叠字）
- **正在输入同步**：chat 协议 `kind='typing'`（data '1'/'0'），**不走 2s 频控**；对方桌宠上方显示「XXX 正在输入…」
- **角色改名**：`config.charNames[charId]`；菜单「角色」→「✏️ 重命名当前角色…」/「↺ 恢复默认名」；显示名统一走 `displayCharName()`（自定义名优先）
- **快捷键族**：Ctrl+Alt+B 老板键 / Ctrl+Alt+M 打字 / Ctrl+Alt+E 快捷条（注册失败要容错，本机多实例会互相抢）
- **浮层定位**：气泡/打字框/输入提示都用 `positionOverSprite()`（立绘正上方，底边贴立绘顶）；打字框另固定在窗口顶部，避免与提示重叠
- **发现端口池**：UDP 39324~39328 依次尝试占用，guest 向全部端口广播探测 → 同机多开不互相看不见

## 联机大厅（v1.2.0+，局域网）
- 入口：右键菜单「创建大厅 / 用大厅码加入 / 扫描附近的大厅」；首次使用弹昵称窗（存 `config.nick`）
- 架构（`app/lobby.mjs`，纯 Node 内置模块）：房主 TCP 随机端口监听 + UDP 39324 **被动应答**探测（guest 随机源端口广播 `discover`，`code` 可为 `*` 扫描模式，房主单播回 `found`——多 guest 不抢端口）；6 位大厅码（去混淆字母表）
- 协议：JSON 行（`\n` 分隔）。c→h: `join/rename/ping/leave/chat`；h→c: `welcome/roster/rename-ack/pong/deny/bye/chat`
- 心跳：guest 每 5s ping，房主回 pong（**必须回**，否则 guest 12s 误判房主死亡）；房主 10s 无消息踢人；人数上限 8，昵称查重（重复 join 幂等）
- 互动（v1.3.0+）：`chat{kind: emoji|text}`——房主收到成员消息后**转发给除发送者外**的所有人（发送者由本地回调显示，避免重复）；主进程 2s 频控；文字 ≤60 字、表情 ≤16 字符
- 气泡展示：窗口顶部加高 `BUBBLE_AREA=120`（`config.layoutVer=2`，旧位置记忆自动作废清空）；立绘保持底部对齐（`ny = oy + prevH - nh` 用立绘高差，气泡区恒定不参与）；renderer 收 `lobby-chat` IPC 显示名牌气泡 4s
- 解散：房主 stop 给全员发 `bye`；guest 收 bye/断开回 idle；退出桌宠时 before-quit 自动清理
- 菜单实时性：roster 推送更新内存，右键打开菜单即最新快照（菜单打开期间不重绘）
- 测试钩子：`WBPET_LOBBY_CHAT=<文字>`（9s 自动发文字）、`WBPET_LOBBY_EMOJI=<表情>`（12s 自动发）、`WBPET_LOBBY_SCAN=1`（8s 自动扫描）——配 `WBPET_SNAPSHOT` 可截图看气泡渲染

## 昵称、单机互动与无限积分（v1.5.0+）

- **大厅昵称修改**：右键菜单「👤 修改昵称…」或快捷条 👤；`config.nick` 持久化。房主本地更新并广播 roster；guest 发 `rename`，房主查重后回 `rename-ack` 并广播 roster。重复昵称会被拒绝并提示。
- **单机互动**：`sendChatRateLimited()` 在无大厅时走 `showLocalBubble()`，表情/文字均在本机桌宠头顶展示；`smartLocalReply()` 对问候、感谢、疲惫、加油、玩笑和疑问做本地轻量回应，不联网。
- **智能快捷互动**：快捷条新增 ✨，按时间段发送早问好/午饭提醒/加油/休息/晚安；单机双击桌宠或 `Ctrl+Alt+M` 可直接打字。
- **无限积分**：`config.balanceUnlimited=true` 为默认值；统计返回 `balance=null`，renderer 显示 `∞` 且不执行数字滚动。菜单/自定义窗均可切回有限余额。
- **随机角色默认值**：`autoChar=true`；手动选角色不再自动关闭随机开关，只有用户明确取消勾选才关闭。
- **测试**：`node tools/test-lobby-rename.mjs` 验证房主/成员改名、名单同步、重复昵称拒绝和改名后消息名牌；`WBPET_SOLO_CHAT`、`WBPET_SOLO_EMOJI`、`WBPET_SET_NICK`、`WBPET_SET_BALANCE`、`WBPET_SNAPSHOT_MODE` 可用于界面自检。

## 运行时行为速查

- **启动**：伴生脚本（启动项 vbs → companion.ps1）每 5s 检测 `WorkBuddy-app` 进程 → 发现且桌宠未运行 → `update.ps1`（先同步版本再拉起）
- **退出跟随**：桌宠每 5s tasklist 查 WorkBuddy；见过且连续消失 >15s → `app.quit()`（写 exit.flag，看门狗自行退出）
- **手动退出**：右键退出写 `config.json` 的 `userQuit=true`，本轮 WB 会话内伴生不再拉起；WB 关闭后或桌宠再次启动时清除
- **升级**：`update.ps1` 比对 `version.txt` → robocopy 镜像到 `app.new` 暂存 → 校验 → 原子换名 → 失败回滚 `app.old`
- **统计**：stats-worker（worker_threads）增量读取 `~/.workbuddy/workbuddy.db` 的 `session_usage.credit_json` + transcript 字节偏移；隐藏/锁屏暂停轮询，恢复后补齐，不漏
