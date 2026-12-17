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
| `WBPET_BOSS_TEST` / 隔离 userData | 见下 |

### 隔离测试注意事项

- 测试时若重定向了 `userData`，**看门狗的 exit.flag 路径不会跟着变**（它固定用 `%APPDATA%\wb-pet`），会导致看门狗误判重启——生产环境两者一致，无此问题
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
- 呆毛呼吸动画被裁 → `renderer.mjs` 顶部预留 `FIT_PAD_TOP=4`
- `usedBase`（余额基线）在统计库被重置后会错位 → 已有 `used < usedBase` 重锚逻辑
- 老板键冲突时注册会失败（`boss key register FAILED`），不影响其他功能

## 运行时行为速查

- **启动**：伴生脚本（启动项 vbs → companion.ps1）每 5s 检测 `WorkBuddy-app` 进程 → 发现且桌宠未运行 → `update.ps1`（先同步版本再拉起）
- **退出跟随**：桌宠每 5s tasklist 查 WorkBuddy；见过且连续消失 >15s → `app.quit()`（写 exit.flag，看门狗自行退出）
- **手动退出**：右键退出写 `config.json` 的 `userQuit=true`，本轮 WB 会话内伴生不再拉起；WB 关闭后或桌宠再次启动时清除
- **升级**：`update.ps1` 比对 `version.txt` → robocopy 镜像到 `app.new` 暂存 → 校验 → 原子换名 → 失败回滚 `app.old`
- **统计**：stats-worker（worker_threads）增量读取 `~/.workbuddy/workbuddy.db` 的 `session_usage.credit_json` + transcript 字节偏移；隐藏/锁屏暂停轮询，恢复后补齐，不漏
