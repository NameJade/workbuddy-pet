// WorkBuddy 桌宠（本地积分版）
// - 无边框透明置顶小窗，默认停靠桌面左下角
// - 数据只读 ~/.workbuddy/workbuddy.db，不联网、不需要凭证
// - 逐像素命中测试：角色轮廓内可交互（拖动/右键），其余区域点击穿透
import { app, BrowserWindow, Menu, ipcMain, screen, globalShortcut, powerMonitor, clipboard } from 'electron';
import path from 'node:path';
import fs from 'node:fs';
import { spawn, execFile } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { Worker } from 'node:worker_threads';
import { CHARS, PET_HEIGHT, getChar } from './chars.mjs';
import { readStats } from './stats.mjs';
import { hostLobby, guestJoin, stopLobby, setLobbyLogger, sendLobbyChat, renameLobbyNick, scanLobbies } from './lobby.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const LOG_FILE = path.join(__dirname, 'wb-pet.log');
const POLL_MS = 1500; // 仅在 worker 不可用时的回退轮询间隔

// 老板键：全局快捷键切换桌宠显示/隐藏
const BOSS_SHORTCUT = 'CommandOrControl+Alt+B';
const BOSS_SHORTCUT_LABEL = 'Ctrl+Alt+B';

// Bongo Cat 式快捷键族：Ctrl+Alt+M 唤起桌宠内打字，Ctrl+Alt+E 开关快捷条
const CHAT_SHORTCUT = 'CommandOrControl+Alt+M';
const EMOJI_SHORTCUT = 'CommandOrControl+Alt+E';

// 用户数据目录（固定路径，不受产品名影响）；WBPET_USERDATA 用于隔离测试（看门狗同步感知）
const USER_DATA_DIR = process.env.WBPET_USERDATA || path.join(app.getPath('appData'), 'wb-pet');
app.setPath('userData', USER_DATA_DIR);
const CONFIG_FILE = path.join(app.getPath('userData'), 'config.json');
const EXIT_FLAG = path.join(app.getPath('userData'), 'exit.flag');

// sound 字段已废弃（音效整体移除）；positions=按显示器记忆位置
// todayLimit（今日额度提醒）已移除；autoChar=每 30 分钟随机换角色
const AUTO_CHAR_MS = 30 * 60 * 1000;

const DEFAULTS = {
  char: 'dsh',
  alwaysOnTop: true,
  x: null,
  y: null,
  scale: 0.7,
  positions: {},
  autoChar: true, // 默认开启每 30 分钟随机换角色
  balance: 2000, // 剩余余额（balanceUnlimited=false 时使用）
  balanceUnlimited: true, // 无限积分：不扣减，展示为 ∞
  usedBase: null, // 设置余额时的累计消耗基线，用于计算新增消耗
  userQuit: false, // 本轮 WorkBuddy 会话内被用户手动退出（伴生脚本据此跳过自动拉起）
  nick: '', // 联机大厅昵称（首次使用时输入）
  charNames: {}, // 角色自定义名：{charId: 自定义名}
  layoutVer: 2, // 窗口几何版本：v2 起窗口顶部含气泡区（120px），旧位置记忆作废
};

// ---------- 联机大厅（内存态，不落盘；nick 持久化在 config） ----------
let lobbyHandle = null; // host/guest 句柄
let pendingLobbyAction = null; // 昵称设置完成后要继续的动作
let pendingNickRename = null; // guest 改名等待房主确认：{prev,next}
const lobbyState = { mode: 'idle', code: null, selfId: null, players: [], error: null };
let discovered = []; // 扫描到的附近大厅 [{code,nick,count,host}]
let lastChatAt = 0; // 文字/表情发送频控（2 秒）
const EMOJIS = ['👍', '😂', '🥰', '🎉', '❤️', '😭', '😡', '🤔', '👋', '😴', '🤡', '💪'];

// 互动气泡展示区：窗口在立绘上方加高一块透明区域，气泡渲染在这里
const BUBBLE_AREA = 120;

function log(...args) {
  const line = `[${new Date().toISOString()}] ${args.join(' ')}`;
  try {
    fs.appendFileSync(LOG_FILE, line + '\n');
  } catch {
    /* ignore */
  }
}

function trimLog() {
  try {
    if (fs.existsSync(LOG_FILE) && fs.statSync(LOG_FILE).size > 300 * 1024) {
      fs.writeFileSync(LOG_FILE, '');
    }
  } catch {
    /* ignore */
  }
}

function loadState() {
  try {
    const j = JSON.parse(fs.readFileSync(CONFIG_FILE, 'utf8'));
    return { ...DEFAULTS, ...j };
  } catch {
    return { ...DEFAULTS };
  }
}

let state = loadState();

// 几何版本迁移：窗口含气泡区后旧位置坐标语义变化，清空位置记忆（回到左下角）
if (state.layoutVer !== 2) {
  state.layoutVer = 2;
  state.positions = {};
  state.x = null;
  state.y = null;
}
let saveTimer = null;

// 原子写配置：先写临时文件再 rename 替换，避免半截文件
function saveState() {
  if (saveTimer) {
    clearTimeout(saveTimer);
    saveTimer = null;
  }
  const json = JSON.stringify(state, null, 2);
  try {
    const tmp = CONFIG_FILE + '.tmp';
    fs.writeFileSync(tmp, json);
    try {
      fs.renameSync(tmp, CONFIG_FILE);
    } catch {
      // 极少数文件系统不允许 rename 覆盖：退回直接写
      fs.writeFileSync(CONFIG_FILE, json);
      try {
        fs.unlinkSync(tmp);
      } catch {
        /* ignore */
      }
    }
  } catch (e) {
    log('saveState fail', e.message);
  }
}

// 扣减类高频写入合并为 5 秒一次，退出/隐藏/手动设置时立即落盘
function saveStateSoon() {
  if (saveTimer) return;
  saveTimer = setTimeout(() => {
    saveTimer = null;
    saveState();
  }, 5000);
}

function flushState() {
  if (saveTimer) {
    clearTimeout(saveTimer);
    saveTimer = null;
  }
  saveState();
}

let win = null;
let lastStats = null;
let ignoring = null; // 当前主进程的 ignoreMouseEvents 状态
let dragTimer = null;
let dragOffset = { dx: 0, dy: 0 };
let pollTimer = null;
let autoCharTimer = null;
let statsWorker = null;
let statsFallback = false;
let statsPausedFlag = false;
let bossHidden = false;
let screenLocked = false;
let bossRegistered = false;
let statsReqSeq = 0;
let statsWaiters = [];
let quitting = false;

// ---------- 跟随 WorkBuddy 生命周期 ----------
// 检测到 WorkBuddy 运行过之后，若 WorkBuddy 连续消失超过 WB_FOLLOW_MS，
// 桌宠正常退出（写 exit.flag，看门狗不会重启）。"随 WorkBuddy 启动"仍由伴生脚本负责。
const WB_PROC_NAME = process.env.WBPET_WB_NAME || 'WorkBuddy-app.exe';
const WB_FOLLOW_MS = 15000;
let wbSeen = false;
let wbGoneAt = 0;
let wbTimer = null;

function wbHandleFound(found) {
  const now = Date.now();
  if (found) {
    if (!wbSeen) log('wb follow: WorkBuddy detected');
    wbSeen = true;
    wbGoneAt = 0;
    return;
  }
  if (process.env.WBPET_WB_FAKESEEN) wbSeen = true; // 测试钩子：假装见过 WorkBuddy
  if (!wbSeen) return; // WorkBuddy 从未运行过（例如手动先开桌宠）→ 不退出
  if (!wbGoneAt) {
    wbGoneAt = now;
    log('wb follow: WorkBuddy missing, grace', WB_FOLLOW_MS + 'ms');
    return;
  }
  if (now - wbGoneAt >= WB_FOLLOW_MS) {
    log('wb follow: WorkBuddy gone >', WB_FOLLOW_MS + 'ms, pet exits');
    if (wbTimer) clearInterval(wbTimer);
    wbTimer = null;
    app.quit();
  }
}

function checkWorkBuddy() {
  if (quitting) return;
  execFile(
    'tasklist',
    ['/FI', `IMAGENAME eq ${WB_PROC_NAME}`, '/FO', 'CSV', '/NH'],
    { timeout: 4000, windowsHide: true },
    (err, stdout) => {
      if (err) return; // 查询失败时保持现状
      wbHandleFound(String(stdout).includes(WB_PROC_NAME));
    }
  );
}

function startWBFollow() {
  if (process.platform !== 'win32') return;
  wbTimer = setInterval(checkWorkBuddy, 5000);
  log('wb follow start, proc', WB_PROC_NAME);
}

// ---------- 位置 ----------
// 窗口几何：底部对齐。窗口总高 = 立绘高(petH) + 气泡区(BUBBLE_AREA)，窗口顶 = 立绘底 - 总高
function petH() {
  return Math.round(PET_HEIGHT * (state.scale || 0.7));
}

function winHeight() {
  return petH() + BUBBLE_AREA;
}

function winWidth(char) {
  return Math.round((petH() * char.w) / char.h);
}

function dockPos(char) {
  const wa = screen.getPrimaryDisplay().workArea;
  const w = winWidth(char);
  const h = winHeight();
  return { x: wa.x, y: wa.y + wa.height - h, w, h };
}

// 位置记忆 key：显示器工作区尺寸 + 缩放比
function dispKey(disp) {
  const b = disp.workArea;
  return `${b.width}x${b.height}@${disp.scaleFactor || 1}`;
}

// 当前显示器 remembered 的位置；兼容旧版全局 state.x/y（读取一次后由 savePos 迁移）
function savedPosFor(disp) {
  const k = dispKey(disp);
  const p = state.positions && state.positions[k];
  if (p && Number.isFinite(p.x) && Number.isFinite(p.y)) return p;
  if (state.x != null && state.y != null) return { x: state.x, y: state.y };
  return null;
}

function savePos(x, y) {
  state.positions = state.positions || {};
  const disp = screen.getDisplayMatching({
    x,
    y,
    width: winWidth(getChar(state.char)),
    height: winHeight(),
  });
  state.positions[dispKey(disp)] = { x, y };
  state.x = null;
  state.y = null;
  saveState();
}

function resolvePos(char) {
  const d = dockPos(char);
  const p = savedPosFor(screen.getPrimaryDisplay());
  if (!p) return d;
  // 在某个显示器范围内则夹取到该工作区，否则回到左下角
  for (const disp of screen.getAllDisplays()) {
    const b = disp.workArea;
    if (p.x + 60 > b.x && p.x < b.x + b.width - 60 && p.y + 60 > b.y && p.y < b.y + b.height - 60) {
      const cx = Math.min(Math.max(p.x, b.x), b.x + b.width - d.w);
      const cy = Math.min(Math.max(p.y, b.y), b.y + b.height - d.h);
      return { x: cx, y: cy, w: d.w, h: d.h };
    }
  }
  return d;
}

// ---------- 统计 ----------
// 余额扣减：只扣 usedBase 之后的新增消耗；累计值变小（库被清理/重置）时重新对齐基线
function applyStats(s) {
  if (s && s.ok) {
    const used = Number(s.total && s.total.credit) || 0;
    if (state.usedBase == null) {
      state.usedBase = used;
      saveState();
    } else if (used < Number(state.usedBase) - 0.005) {
      log('usedBase re-anchor', state.usedBase, '->', used);
      state.usedBase = used;
      saveState();
    } else {
      const delta = used - Number(state.usedBase);
      if (delta > 0) {
        state.usedBase = used;
        if (!state.balanceUnlimited) {
          state.balance = Math.round(((Number(state.balance) || 0) - delta) * 100) / 100;
          saveStateSoon();
          log('balance deduct', -delta, '->', state.balance);
        }
      }
    }
    s.balance = state.balanceUnlimited ? null : Number(state.balance) || 0;
  }
  lastStats = s;
  if (statsWaiters.length) {
    const ws = statsWaiters;
    statsWaiters = [];
    for (const w of ws) w(s);
  }
  if (!bossHidden && win && !win.isDestroyed()) win.webContents.send('stats', s);
  return s;
}

// 回退路径（worker 不可用时）：主进程内直接轮询
function legacyPoll() {
  if (bossHidden || screenLocked) return;
  try {
    applyStats(readStats());
  } catch (e) {
    applyStats({ ok: false, error: String((e && e.message) || e) });
  }
}

function startStatsFallback() {
  if (statsFallback) return;
  statsFallback = true;
  log('stats fallback to in-main polling');
  legacyPoll();
  pollTimer = setInterval(legacyPoll, POLL_MS);
}

function startStatsWorker() {
  try {
    const w = new Worker(new URL('./stats-worker.mjs', import.meta.url));
    statsWorker = w;
    w.on('message', (m) => {
      if (m && m.type === 'stats') applyStats(m.stats);
    });
    w.on('error', (e) => {
      log('stats worker error', (e && e.message) || e);
      if (!quitting) {
        statsWorker = null;
        startStatsFallback();
      }
    });
    w.on('exit', (code) => {
      if (quitting) return;
      if (code !== 0) {
        log('stats worker exited', code);
        statsWorker = null;
        startStatsFallback();
      }
    });
    log('stats worker started');
  } catch (e) {
    log('stats worker spawn fail', (e && e.message) || e);
    startStatsFallback();
  }
}

// 暂停/恢复统计（老板键隐藏或锁屏时暂停，省 CPU；恢复时立即补一轮）
function updateStatsPause() {
  const pause = bossHidden || screenLocked;
  if (statsWorker) {
    if (statsPausedFlag !== pause) {
      statsPausedFlag = pause;
      try {
        statsWorker.postMessage({ type: 'pause', paused: pause });
      } catch {
        /* ignore */
      }
    }
  }
  if (pause) flushState();
}

function pushStats() {
  if (statsWorker) {
    try {
      statsWorker.postMessage({ type: 'poll', id: ++statsReqSeq });
    } catch {
      /* ignore */
    }
  } else if (statsFallback && !bossHidden && !screenLocked) {
    legacyPoll();
  }
  return lastStats;
}

// 取一份尽可能新的统计（IPC 初始化 / 设置余额时用）
function getStatsNow(timeoutMs = 2000) {
  if (!statsWorker) {
    if (!lastStats) legacyPoll();
    return Promise.resolve(lastStats);
  }
  return new Promise((resolve) => {
    let done = false;
    const finish = (s) => {
      if (done) return;
      done = true;
      resolve(s);
    };
    statsWaiters.push(finish);
    try {
      statsWorker.postMessage({ type: 'poll', id: ++statsReqSeq });
    } catch {
      finish(lastStats);
      return;
    }
    setTimeout(() => finish(lastStats), timeoutMs);
  });
}

// 老板键：隐藏 / 显示切换
function toggleBoss() {
  if (!win || win.isDestroyed()) return;
  if (bossHidden || !win.isVisible()) {
    bossHidden = false;
    win.show();
    applyTop();
    updateStatsPause();
    pushStats();
    if (win && !win.isDestroyed()) win.webContents.send('visibility', true);
    log('boss key -> show');
  } else {
    bossHidden = true;
    win.hide();
    if (quotaWin && !quotaWin.isDestroyed()) quotaWin.close();
    updateStatsPause();
    if (win && !win.isDestroyed()) win.webContents.send('visibility', false);
    log('boss key -> hide');
  }
}

const fmt2 = (n) => Number(n || 0).toFixed(2);

// 每 30 分钟随机换一个角色（避开当前角色；手动选角色会自动关闭该开关）
function startAutoChar() {
  if (autoCharTimer) clearInterval(autoCharTimer);
  autoCharTimer = setInterval(() => {
    if (!state.autoChar) return;
    const others = CHARS.filter((c) => c.id !== state.char);
    if (!others.length) return;
    const pick = others[Math.floor(Math.random() * others.length)];
    log('auto char random ->', pick.id);
    setChar(pick.id);
  }, AUTO_CHAR_MS);
}

// ---------- 窗口 ----------
function createWindow() {
  const char = getChar(state.char);
  const pos = resolvePos(char);

  win = new BrowserWindow({
    width: pos.w,
    height: pos.h,
    x: pos.x,
    y: pos.y,
    transparent: true,
    frame: false,
    resizable: false,
    minimizable: false,
    maximizable: false,
    fullscreenable: false,
    skipTaskbar: true,
    alwaysOnTop: !!state.alwaysOnTop,
    hasShadow: false,
    backgroundColor: '#00000000',
    show: false,
    title: 'WorkBuddy Pet',
    webPreferences: {
      preload: path.join(__dirname, 'preload.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
      webSecurity: false, // 本地文件读取画布像素做轮廓命中测试（页面不加载任何远端内容）
      backgroundThrottling: false,
      autoplayPolicy: 'no-user-gesture-required',
    },
  });

  win.setMenu(null);
  win.setAlwaysOnTop(!!state.alwaysOnTop);
  setIgnore(true);
  win.loadFile(path.join(__dirname, 'index.html'));

  win.once('ready-to-show', () => {
    if (win && !win.isDestroyed()) win.show();
    if (win && !win.isDestroyed()) {
      win.webContents.send('visibility', true);
      const b = win.getBounds();
      const wa = screen.getPrimaryDisplay().workArea;
      log('shown bounds', JSON.stringify(b), 'workArea', JSON.stringify(wa), 'char', state.char);
    }
  });

  win.webContents.on('context-menu', () => {
    showMenu();
  });

  win.webContents.on('render-process-gone', (_e, d) => {
    log('render-process-gone', JSON.stringify(d));
    if (d && d.reason !== 'clean-exit' && win && !win.isDestroyed()) {
      log('reload after renderer gone');
      setTimeout(() => {
        if (win && !win.isDestroyed()) win.reload();
      }, 800);
    }
  });

  win.on('closed', () => {
    win = null;
  });

  maybeSnapshot();
}

function setIgnore(flag) {
  if (!win || win.isDestroyed()) return;
  if (flag === ignoring) return;
  ignoring = flag;
  if (flag) win.setIgnoreMouseEvents(true, { forward: true });
  else win.setIgnoreMouseEvents(false);
}

function applyTop() {
  if (win && !win.isDestroyed()) win.setAlwaysOnTop(!!state.alwaysOnTop);
}

function setChar(id) {
  const next = getChar(id);
  if (next.id === state.char) return;
  const prevH = petH();
  const [ox, oy] = win.getPosition();

  state.char = next.id;

  const nw = winWidth(next);
  const nh = petH();
  let nx, ny;
  if (!savedPosFor(screen.getPrimaryDisplay())) {
    const d = dockPos(next);
    nx = d.x;
    ny = d.y;
  } else {
    // 保持左下角不动（底部对齐：总高变化中气泡区恒定，等价于立绘高差）
    nx = ox;
    ny = oy + prevH - nh;
    savePos(nx, ny);
  }
  saveState();

  win.setBounds({ x: nx, y: ny, width: nw, height: nh + BUBBLE_AREA });
  win.webContents.send('char', next.id);
  log('char ->', next.id, JSON.stringify({ nx, ny, nw, nh: nh + BUBBLE_AREA }));
}

// ---------- 角色显示名 ----------
// 自定义名优先（config.charNames），留空或删除则回落到 chars.mjs 的原名
function displayCharName(charOrId) {
  const c = typeof charOrId === 'string' ? getChar(charOrId) : charOrId;
  if (!c) return '';
  const custom = state.charNames && state.charNames[c.id];
  return custom && String(custom).trim() ? String(custom).trim() : c.name;
}

// ---------- 大小 ----------
const SIZES = [
  { id: 0.55, name: '小' },
  { id: 0.7, name: '中（默认）' },
  { id: 0.85, name: '大' },
  { id: 1.0, name: '特大' },
];

function applyScale(s) {
  const v = Math.min(1.2, Math.max(0.4, Number(s) || 0.7));
  if (Math.abs(v - (state.scale || 0.7)) < 0.01) return;
  const char = getChar(state.char);
  const prevH = petH();
  const [ox, oy] = win.getPosition();
  state.scale = v;
  const nw = winWidth(char);
  const nh = petH();
  let nx, ny;
  if (!savedPosFor(screen.getPrimaryDisplay())) {
    const d = dockPos(char);
    nx = d.x;
    ny = d.y;
  } else {
    nx = ox;
    ny = oy + prevH - nh; // 左下角锚定
    savePos(nx, ny);
  }
  saveState();
  win.setBounds({ x: nx, y: ny, width: nw, height: nh + BUBBLE_AREA });
  log('scale ->', v, JSON.stringify({ nx, ny, nw, nh: nh + BUBBLE_AREA }));
}

// ---------- 剩余余额设置小窗 ----------
let quotaWin = null;
function promptBalance() {
  if (quotaWin && !quotaWin.isDestroyed()) {
    quotaWin.focus();
    return;
  }
  quotaWin = new BrowserWindow({
    width: 360,
    height: 160,
    resizable: false,
    minimizable: false,
    maximizable: false,
    fullscreenable: false,
    autoHideMenuBar: true,
    alwaysOnTop: true,
    center: true,
    title: '设置积分余额',
    webPreferences: {
      preload: path.join(__dirname, 'preload.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
    },
  });
  quotaWin.setMenu(null);
  quotaWin.loadFile(path.join(__dirname, 'quota-input.html'));
  quotaWin.webContents.once('did-finish-load', () => {
    if (quotaWin && !quotaWin.isDestroyed()) {
      quotaWin.focus();
      quotaWin.webContents.send('balance', state.balanceUnlimited ? null : state.balance);
      log('quota win opened');
    }
  });
  quotaWin.on('closed', () => {
    quotaWin = null;
  });
}

// 设置余额：n=null 表示无限；否则先取最新统计对齐消耗基线
function setBalance(n) {
  const unlimited = n === null || n === '∞';
  const bal = unlimited ? null : Math.round(Number(n) * 100) / 100;
  if (!unlimited && (!Number.isFinite(bal) || bal < 0)) return;
  getStatsNow(1000).then((s) => {
    state.balanceUnlimited = unlimited;
    if (!unlimited) state.balance = bal;
    if (s && s.ok) state.usedBase = Number(s.total && s.total.credit) || 0;
    saveState();
    log('balance set ->', unlimited ? '∞' : state.balance, 'base', state.usedBase);
    pushStats();
  });
}

// ---------- 联机大厅 ----------
setLobbyLogger((...args) => log(...args));

function lobbyUpdate(s) {
  const prevError = lobbyState.error;
  lobbyState.mode = s.state === 'hosting' || s.state === 'joined' ? s.state : 'idle';
  lobbyState.code = s.code || null;
  lobbyState.selfId = s.id || null;
  lobbyState.players = Array.isArray(s.players) ? s.players : [];
  lobbyState.error = s.error || null;
  if (pendingNickRename) {
    const self = lobbyState.players.find((p) => p.id === lobbyState.selfId);
    if (lobbyState.error) {
      state.nick = pendingNickRename.prev;
      pendingNickRename = null;
      saveState();
    } else if (self && self.nick === pendingNickRename.next) {
      const applied = pendingNickRename.next;
      pendingNickRename = null;
      showLocalBubble('提示', 'text', `昵称已同步为「${applied}」`);
    }
  }
  if (lobbyState.error && lobbyState.error !== prevError) {
    showLocalBubble('提示', 'text', lobbyState.error);
  }
  log('lobby ->', lobbyState.mode, lobbyState.code || '', lobbyState.players.length + '人', lobbyState.error || '');
  // 推送房间状态给渲染层（决定点桌宠是打字还是戳一戳）
  if (win && !win.isDestroyed()) {
    win.webContents.send('lobby-state', {
      mode: lobbyState.mode,
      code: lobbyState.code,
      selfId: lobbyState.selfId,
      players: lobbyState.players,
    });
  }
}

// 收到互动消息（房主转发/自己发出）→ 桌宠头顶气泡
function lobbyChatHandler(m) {
  const p = lobbyState.players.find((x) => x.id === m.id);
  if (win && !win.isDestroyed()) {
    win.webContents.send('lobby-chat', {
      nick: m.nick,
      host: !!(p && p.host),
      kind: m.kind,
      data: m.data,
    });
  }
  log('lobby chat', m.nick || '?', m.kind, m.data || '');
}

// 单机模式：在本机桌宠头顶展示表情/文字，不经过大厅协议
function showLocalBubble(nick, kind, data, host = false) {
  if (!win || win.isDestroyed()) return;
  win.webContents.send('lobby-chat', { nick, host, kind, data });
}

let localReplyTimer = null;
function smartLocalReply(text) {
  if (lobbyState.mode !== 'idle') return;
  const t = String(text || '').trim();
  let reply = '';
  if (/^(你好|嗨|哈喽|hello|hi)/i.test(t)) reply = '你好呀，今天也要加油！';
  else if (/(谢谢|感谢|多谢)/.test(t)) reply = '不客气～能帮上你就好。';
  else if (/(累|疲惫|难过|烦|压力)/.test(t)) reply = '先休息一下吧，你已经很努力了。';
  else if (/(加油|努力|坚持)/.test(t)) reply = '一起加油，我会陪着你。';
  else if (/(笑话|逗我|开心)/.test(t)) reply = '我不会讲笑话，但我会一直陪着你。';
  else if (/[?？]$/.test(t)) reply = '这个问题有点难，我觉得你最了解答案。';
  if (!reply) return;
  if (localReplyTimer) clearTimeout(localReplyTimer);
  localReplyTimer = setTimeout(() => {
    localReplyTimer = null;
    if (lobbyState.mode === 'idle') showLocalBubble(displayCharName(state.char), 'text', reply);
  }, 650);
}

let scanning = false;
function scanNearby() {
  if (scanning) return;
  scanning = true;
  discovered = [];
  log('lobby scan start');
  scanLobbies()
    .then((list) => {
      discovered = list || [];
      log('lobby scan done,', discovered.length, 'found:', discovered.map((d) => d.code + '(' + d.nick + 'x' + d.count + ')').join(', ') || 'none');
    })
    .finally(() => {
      scanning = false;
    });
}

function sendChatRateLimited(kind, data) {
  if (kind === 'typing') {
    // 输入状态实时性优先，不做频控
    sendLobbyChat('typing', data);
    return;
  }
  const now = Date.now();
  if (now - lastChatAt < 2000) {
    log('chat rate limited, drop', kind, data);
    return;
  }
  lastChatAt = now;
  if (!sendLobbyChat(kind, data)) {
    showLocalBubble(state.nick || '我', kind, data);
    if (kind === 'text') smartLocalReply(data);
    log('local chat', kind, data);
  }
}

function startHostLobby() {
  lobbyHandle = hostLobby({ nick: state.nick, onUpdate: lobbyUpdate, onChat: lobbyChatHandler });
}

function startJoinLobby(code) {
  lobbyHandle = guestJoin({ code, nick: state.nick, onUpdate: lobbyUpdate, onChat: lobbyChatHandler });
}

function lobbyStop() {
  if (lobbyHandle) {
    lobbyHandle = null;
    stopLobby();
    lobbyState.mode = 'idle';
    lobbyState.code = null;
    lobbyState.selfId = null;
    lobbyState.players = [];
    pendingNickRename = null;
    log('lobby stopped by user');
  }
}

// 有昵称就直接执行；没有先弹昵称窗，保存后自动继续
function ensureNickThen(action) {
  if (state.nick) return action();
  pendingLobbyAction = action;
  promptLobbyInput('nick');
}

// 通用输入小窗（昵称 / 大厅码）
let lobbyWin = null;
function promptLobbyInput(mode) {
  if (lobbyWin && !lobbyWin.isDestroyed()) {
    lobbyWin.focus();
    return;
  }
  lobbyWin = new BrowserWindow({
    width: 380,
    height: 150,
    resizable: false,
    minimizable: false,
    maximizable: false,
    fullscreenable: false,
    autoHideMenuBar: true,
    alwaysOnTop: true,
    center: true,
    title: mode === 'code' ? '加入大厅' : mode === 'text' ? '发消息' : mode === 'rename' ? '重命名角色' : '联机昵称',
    webPreferences: {
      preload: path.join(__dirname, 'preload.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
    },
  });
  lobbyWin.setMenu(null);
  lobbyWin.loadFile(path.join(__dirname, 'lobby-input.html'), { query: { mode } });
  lobbyWin.webContents.once('did-finish-load', () => {
    if (lobbyWin && !lobbyWin.isDestroyed()) {
      lobbyWin.focus();
      const prefill =
        mode === 'nick' ? state.nick || '' : mode === 'rename' ? displayCharName(state.char) : '';
      lobbyWin.webContents.send('lobby-prefill', prefill);
      log('lobby input win opened, mode', mode);
    }
  });
  lobbyWin.on('closed', () => {
    lobbyWin = null;
  });
}

function cleanNickForLobby(n) {
  return String(n || '').replace(/[\r\n\t]/g, ' ').trim().slice(0, 20);
}

function setNick(n) {
  const next = cleanNickForLobby(n);
  const inLobby = lobbyState.mode === 'hosting' || lobbyState.mode === 'joined';
  if (inLobby && !next) {
    showLocalBubble('提示', 'text', '大厅昵称不能为空');
    return;
  }
  if (inLobby) {
    const dup = lobbyState.players.find((p) => p.id !== lobbyState.selfId && p.nick === next);
    if (dup) {
      showLocalBubble('提示', 'text', `昵称「${next}」已被使用，换一个试试`);
      return;
    }
  }
  const prev = state.nick;
  state.nick = next;
  if (inLobby) {
    const result = renameLobbyNick(next);
    if (result === false || (result && result.ok === false)) {
      state.nick = prev;
      showLocalBubble('提示', 'text', (result && result.msg) || '昵称修改失败');
      return;
    }
    if (result && result.pending) pendingNickRename = { prev, next };
  }
  saveState();
  log('nick set ->', state.nick);
  if (lobbyWin && !lobbyWin.isDestroyed()) lobbyWin.close();
  if (inLobby) {
    showLocalBubble('提示', 'text', pendingNickRename ? '正在同步昵称…' : `昵称已修改为「${next}」`);
  }
  const action = pendingLobbyAction;
  pendingLobbyAction = null;
  if (action) action();
}

function setLobbyCode(code) {
  const c = String(code || '').trim().toUpperCase();
  if (lobbyWin && !lobbyWin.isDestroyed()) lobbyWin.close();
  if (c) startJoinLobby(c);
}

function showMenu() {
  const s = lastStats;
  const info =
    s && s.ok
      ? `今日 ${fmt2(s.today.credit)}（${s.today.reqs} 次）｜7 天 ${fmt2(s.week.credit)}｜上下文 ${s.context.pct}%`
      : `本地数据读取失败：${(s && s.error) || '未知'}`;

  // 今日消耗构成 / 近 7 天分布（只读展示行）
  const dataRows = [];
  if (s && s.ok) {
    const models = Object.entries(s.byModelToday || {}).sort((a, b) => b[1].credit - a[1].credit).slice(0, 5);
    if (models.length) {
      dataRows.push({ label: '今日构成：', enabled: false });
      for (const [m, v] of models) {
        dataRows.push({ label: `  ${m} · ${v.reqs} 次 / ${fmt2(v.credit)} 分`, enabled: false });
      }
    }
    if (Array.isArray(s.weekDays) && s.weekDays.length) {
      dataRows.push({ label: '近 7 天：', enabled: false });
      const max = Math.max(...s.weekDays.map((d) => d.credit), 1);
      for (const d of s.weekDays) {
        const n = Math.round((d.credit / max) * 8);
        dataRows.push({
          label: `  ${d.day} ${'▇'.repeat(n)}${'·'.repeat(8 - n)} ${fmt2(d.credit)}`,
          enabled: false,
        });
      }
    }
  }

  // 联机大厅（局域网）：状态行 + 玩家名牌列表只读行 + 互动 + 操作
  const lb = lobbyState;
  const lobbyRows = [
    {
      label: `👤 修改昵称…${state.nick ? `（当前：${state.nick}）` : ''}`,
      click: () => promptLobbyInput('nick'),
    },
  ];
  if (lb.mode === 'idle') {
    lobbyRows.push({
      label: '🤝 创建大厅',
      click: () => ensureNickThen(() => startHostLobby()),
    });
    lobbyRows.push({
      label: '🤝 用大厅码加入…',
      click: () => ensureNickThen(() => promptLobbyInput('code')),
    });
    // 扫描附近（同一网络）的大厅，点击行即可无密码直接加入
    if (scanning) {
      lobbyRows.push({ label: '  🔍 正在扫描附近的大厅…', enabled: false });
    } else {
      lobbyRows.push({ label: '🔍 扫描附近的大厅', click: () => scanNearby() });
    }
    if (discovered.length) {
      for (const d of discovered.slice(0, 6)) {
        lobbyRows.push({
          label: `  🏠 ${d.nick} 的大厅（${d.count} 人）· ${d.code}`,
          click: () => {
            if (state.nick) startJoinLobby(d.code);
            else {
              pendingLobbyAction = () => startJoinLobby(d.code);
              promptLobbyInput('nick');
            }
          },
        });
      }
    } else if (lb.error) {
      lobbyRows.push({ label: `  ⚠ ${lb.error}`, enabled: false });
    }
  } else {
    const who = lb.mode === 'hosting' ? '大厅' : '已加入';
    lobbyRows.push({ label: `🤝 ${who} ${lb.code}（${lb.players.length} 人）`, enabled: false });
    if (lb.error) lobbyRows.push({ label: `  ⚠ ${lb.error}`, enabled: false });
    // 玩家名牌列表（👑 房主 / 🟢 成员）
    for (const p of lb.players.slice(0, 8)) {
      lobbyRows.push({ label: `  ${p.host ? '👑' : '🟢'} ${p.nick}`, enabled: false });
    }
    if (lb.players.length > 8) lobbyRows.push({ label: `  … 共 ${lb.players.length} 人`, enabled: false });
    lobbyRows.push({ type: 'separator' });
    // 互动：文字气泡 / 表情，全员桌宠头顶实时展示
    lobbyRows.push({
      label: '💬 发消息…',
      click: () => {
        if (lobbyWin && !lobbyWin.isDestroyed()) lobbyWin.focus();
        else promptLobbyInput('text');
      },
    });
    lobbyRows.push({
      label: '😀 发表情',
      submenu: EMOJIS.map((e) => ({
        label: e,
        click: () => sendChatRateLimited('emoji', e),
      })),
    });
    lobbyRows.push({ type: 'separator' });
    lobbyRows.push({
      label: '📋 一键邀请（复制邀请码）',
      click: () => {
        clipboard.writeText(lb.code || '');
        // 本机气泡提示，确认复制成功
        if (win && !win.isDestroyed()) {
          win.webContents.send('lobby-chat', {
            nick: '邀请码 ' + (lb.code || ''),
            host: false,
            kind: 'text',
            data: '已复制，发给好友即可加入',
          });
        }
        log('lobby code copied ->', lb.code);
      },
    });
    lobbyRows.push({
      label: lb.mode === 'hosting' ? '解散大厅' : '离开大厅',
      click: () => lobbyStop(),
    });
  }

  const template = [
    { label: info, enabled: false },
    ...dataRows,
    { type: 'separator' },
    ...lobbyRows,
    { type: 'separator' },
    {
      label: '角色',
      submenu: [
        ...CHARS.map((c) => ({
          label: displayCharName(c),
          type: 'radio',
          checked: c.id === state.char,
          click: () => setChar(c.id),
        })),
        { type: 'separator' },
        {
          label: '✏️ 重命名当前角色…',
          click: () => promptLobbyInput('rename'),
        },
        {
          label: '↺ 恢复默认名',
          click: () => {
            state.charNames = state.charNames || {};
            delete state.charNames[state.char];
            saveState();
            log('char name reset ->', displayCharName(state.char));
          },
        },
      ],
    },
    {
      label: '每 30 分钟随机换角色',
      type: 'checkbox',
      checked: !!state.autoChar,
      click: (item) => {
        state.autoChar = item.checked;
        saveState();
      },
    },
    {
      label: '大小',
      submenu: SIZES.map((s) => ({
        label: s.name,
        type: 'radio',
        checked: Math.abs((state.scale || 0.7) - s.id) < 0.01,
        click: () => applyScale(s.id),
      })),
    },
    { type: 'separator' },
    {
      label: `积分余额：${state.balanceUnlimited ? '∞ 无限' : fmt2(state.balance)}`,
      submenu: [
        {
          label: '∞ 无限积分（不扣减）',
          type: 'radio',
          checked: !!state.balanceUnlimited,
          click: () => setBalance(null),
        },
        ...[2000, 4000, 6000, 8000, 10000].map((v) => ({
          label: `${v} 分`,
          type: 'radio',
          checked: !state.balanceUnlimited && Number(state.balance) === v,
          click: () => setBalance(v),
        })),
        { label: '自定义…', click: () => promptBalance() },
      ],
    },
    {
      label: '置顶显示',
      type: 'checkbox',
      checked: !!state.alwaysOnTop,
      click: (item) => {
        state.alwaysOnTop = item.checked;
        applyTop();
        saveState();
      },
    },
    {
      label: '回到左下角',
      click: () => {
        state.positions = {};
        state.x = null;
        state.y = null;
        saveState();
        const char = getChar(state.char);
        const d = dockPos(char);
        if (win && !win.isDestroyed()) win.setBounds({ x: d.x, y: d.y, width: d.w, height: d.h });
      },
    },
    { label: '立即刷新', click: () => pushStats() },
    { type: 'separator' },
    {
      label: bossRegistered
        ? `老板键：隐藏/显示（${BOSS_SHORTCUT_LABEL}）`
        : '老板键：隐藏/显示（快捷键注册失败）',
      click: () => toggleBoss(),
    },
    {
      label: '退出桌宠',
      click: () => {
        // 手动退出：记录标记，伴生脚本在本轮 WorkBuddy 会话内不再自动拉起；
        // 下次启动桌宠（手动双击或 WorkBuddy 新会话）时自动清除
        state.userQuit = true;
        app.quit();
      },
    },
  ];

  Menu.buildFromTemplate(template).popup({ window: win });
}

// ---------- 自检快照（仅测试用） ----------
function maybeSnapshot() {
  const snap = process.env.WBPET_SNAPSHOT;
  if (!snap) return;
  const delay = Number(process.env.WBPET_SNAPSHOT_DELAY || 3500);
  win.webContents.once('did-finish-load', () => {
    if (process.env.WBPET_SNAPSHOT_MODE != null) {
      win.webContents.send('mode', Number(process.env.WBPET_SNAPSHOT_MODE) || 0);
    }
    setTimeout(async () => {
      try {
        const img = await win.webContents.capturePage();
        fs.writeFileSync(snap, img.toPNG());
        log('snapshot saved', snap);
      } catch (e) {
        log('snapshot fail', e.message);
      }
      // 截图自检属于正常退出，避免看门狗把测试实例重新拉起
      try { fs.writeFileSync(EXIT_FLAG, String(Date.now())); } catch { /* ignore */ }
      app.exit(0);
    }, delay);
  });
}

// ---------- IPC ----------
ipcMain.handle('pet:stats', async () => {
  const s = await getStatsNow();
  return s || lastStats;
});
ipcMain.handle('pet:char', () => process.env.WBPET_CHAR || state.char);

ipcMain.on('pet:set-ignore', (_e, flag) => {
  setIgnore(!!flag);
});

ipcMain.on('pet:set-balance', (_e, v) => {
  if (v === null || v === '∞') setBalance(null);
  else {
    const n = Math.round(Number(v) * 100) / 100;
    if (Number.isFinite(n) && n >= 0) setBalance(n);
  }
  if (quotaWin && !quotaWin.isDestroyed()) quotaWin.close();
});

ipcMain.on('pet:set-nick', (_e, v) => setNick(v));
ipcMain.on('pet:set-lobby-code', (_e, v) => setLobbyCode(v));
ipcMain.on('pet:close-lobby-input', () => {
  if (lobbyWin && !lobbyWin.isDestroyed()) lobbyWin.close();
});

// 角色改名：存 config.charNames（按角色 id），留空则恢复默认名
ipcMain.on('pet:set-char-name', (_e, v) => {
  const name = String(v || '').replace(/[\r\n\t]/g, ' ').trim().slice(0, 20);
  state.charNames = state.charNames || {};
  if (name) state.charNames[state.char] = name;
  else delete state.charNames[state.char];
  saveState();
  log('char renamed ->', state.char, '=>', displayCharName(state.char));
  if (lobbyWin && !lobbyWin.isDestroyed()) lobbyWin.close();
});

// 快捷条一键发表情
ipcMain.on('pet:quick-emoji', (_e, e) => {
  const s = String(e || '').slice(0, 16);
  if (s) sendChatRateLimited('emoji', s);
});

// 快捷条「✏️」→ 重命名当前角色；「👤」→ 修改大厅昵称
ipcMain.on('pet:quick-rename', () => promptLobbyInput('rename'));
ipcMain.on('pet:quick-nick', () => promptLobbyInput('nick'));

// 桌宠内直接打字发送
ipcMain.on('pet:send-text', (_e, t) => {
  const s = String(t || '').trim().slice(0, 60);
  if (s) sendChatRateLimited('text', s);
});

// 「正在输入」状态同步（不走频控，实时性优先）
ipcMain.on('pet:send-typing', (_e, on) => {
  if (lobbyState.mode === 'hosting' || lobbyState.mode === 'joined') {
    sendLobbyChat('typing', on ? '1' : '0');
  }
});

// 聚焦主窗口（桌宠内打字需要窗口拿到键盘焦点）
ipcMain.on('pet:focus-window', () => {
  if (win && !win.isDestroyed()) {
    win.focus();
    win.setAlwaysOnTop(true);
  }
});

// 互动消息（表情/文字）：频控 2 秒防刷屏，转发到当前大厅（房主广播全员）
ipcMain.on('pet:lobby-chat', (_e, m) => {
  const kind = m && m.kind === 'emoji' ? 'emoji' : 'text';
  const data = String((m && m.data) || '').trim();
  if (!data) return;
  if (kind === 'text' && data.length > 60) return;
  if (kind === 'emoji' && data.length > 16) return;
  sendChatRateLimited(kind, data);
});

ipcMain.on('pet:log', (_e, msg) => {
  log('renderer:', msg);
});

ipcMain.on('pet:drag-start', () => {
  if (!win || win.isDestroyed() || dragTimer) return;
  const char = getChar(state.char);
  const fixedW = winWidth(char);
  const fixedH = winHeight();
  const cur = screen.getCursorScreenPoint();
  const [wx, wy] = win.getPosition();
  dragOffset = { dx: wx - cur.x, dy: wy - cur.y };
  // 拖动跟随屏幕刷新率（60Hz→16ms，120Hz→8ms，144Hz→7ms，最高 250Hz/4ms），不人为锁 60
  const disp = screen.getDisplayNearestPoint(cur);
  const freq = Number(disp && disp.displayFrequency) || 60;
  const stepMs = Math.min(16, Math.max(4, Math.round(1000 / freq)));
  const step = () => {
    if (!win || win.isDestroyed()) return;
    const p = screen.getCursorScreenPoint();
    // 用 setBounds 固定宽高，防止拖动过程中系统改变窗口尺寸导致比例失真
    win.setBounds({ x: p.x + dragOffset.dx, y: p.y + dragOffset.dy, width: fixedW, height: fixedH });
  };
  step(); // 按下立即跟一步，不等第一个间隔
  dragTimer = setInterval(step, stepMs);
  log('drag start', freq + 'Hz', stepMs + 'ms');
});

ipcMain.on('pet:drag-end', () => {
  if (dragTimer) {
    clearInterval(dragTimer);
    dragTimer = null;
  }
  if (win && !win.isDestroyed()) {
    // 拖动结束：按当前角色重新套用正确尺寸，纠正可能的比例失真
    const char = getChar(state.char);
    const [x, y] = win.getPosition();
    const w = winWidth(char);
    const h = winHeight();
    win.setBounds({ x, y, width: w, height: h });
    savePos(x, y);
  }
});

// 左键短按 = 戳一戳，渲染层本地处理（动画+音效），不弹菜单

// ---------- 启动 ----------
const gotLock = app.requestSingleInstanceLock();

if (!gotLock) {
  app.quit();
} else {
  app.on('second-instance', () => {
    // 已有实例：不重复开第二只
    log('second-instance ignored');
  });

  app.on('child-process-gone', (_e, d) => {
    log('child-process-gone', JSON.stringify(d));
  });

  // ---------- 看门狗：主进程异常退出时自动拉起；正常退出时看门狗自行退出 ----------
function startWatchdog() {
  try {
    // 清掉上次正常退出留下的标记，避免新看门狗误判
    try {
      fs.unlinkSync(EXIT_FLAG);
    } catch {
      /* 不存在也正常 */
    }
    const env = { ...process.env, ELECTRON_RUN_AS_NODE: '1', WBPET_PID: String(process.pid), WBPET_DIR: __dirname, WBPET_USERDATA: USER_DATA_DIR };
    const child = spawn(process.execPath, [path.join(__dirname, 'watchdog.mjs')], {
      detached: true,
      stdio: 'ignore',
      env,
      windowsHide: true,
    });
    child.unref();
    log('watchdog spawned pid', child.pid);
  } catch (e) {
    log('watchdog spawn fail', (e && e.message) || e);
  }
}

app.whenReady().then(() => {
    trimLog();
    log('app ready; electron', process.versions.electron, 'node', process.versions.node);
    if (state.userQuit) {
      // 任何一次启动（手动或自动）都视为恢复意愿，清除"手动退出"标记
      state.userQuit = false;
      saveState();
      log('userQuit flag cleared on start');
    }
    createWindow();
    startStatsWorker();
    startWatchdog();
    startAutoChar();
    startWBFollow();

    // 全局老板键：隐藏/显示桌宠
    try {
      bossRegistered = globalShortcut.register(BOSS_SHORTCUT, toggleBoss);
      log('boss key register', BOSS_SHORTCUT, bossRegistered ? 'ok' : 'FAILED');
    } catch (e) {
      bossRegistered = false;
      log('boss key register error', (e && e.message) || e);
    }

    // 互动快捷键：Ctrl+Alt+M 桌宠内打字 / Ctrl+Alt+E 快捷条
    try {
      const okChat = globalShortcut.register(CHAT_SHORTCUT, () => {
        if (win && !win.isDestroyed()) {
          win.focus();
          win.webContents.send('chat-begin');
        }
      });
      log('chat key register', CHAT_SHORTCUT, okChat ? 'ok' : 'FAILED');
    } catch (e) {
      log('chat key register error', (e && e.message) || e);
    }
    try {
      const okEmoji = globalShortcut.register(EMOJI_SHORTCUT, () => {
        if (win && !win.isDestroyed()) win.webContents.send('quick-toggle');
      });
      log('quickbar key register', EMOJI_SHORTCUT, okEmoji ? 'ok' : 'FAILED');
    } catch (e) {
      log('quickbar key register error', (e && e.message) || e);
    }

    // 锁屏时暂停统计轮询
    try {
      powerMonitor.on('lock-screen', () => {
        screenLocked = true;
        updateStatsPause();
      });
      powerMonitor.on('unlock-screen', () => {
        screenLocked = false;
        updateStatsPause();
        pushStats();
      });
    } catch {
      /* ignore */
    }

    // 测试钩子：WBPET_BOSS_TEST=1 自动走一遍 隐藏→显示，日志记录可见性
    if (process.env.WBPET_BOSS_TEST) {
      setTimeout(() => {
        toggleBoss();
        log('boss test hidden visible =', win && !win.isDestroyed() && win.isVisible());
        setTimeout(() => {
          toggleBoss();
          log('boss test shown visible =', win && !win.isDestroyed() && win.isVisible());
        }, 800);
      }, 2500);
    }

    // 测试钩子：WBPET_QUOTA_WIN=1 时自动弹出余额设置窗（自检用）；
    // 配合 WBPET_QUOTA_TESTVAL=数值 可自动填值保存，验证完整保存链路
    if (process.env.WBPET_QUOTA_WIN) {
      const tv = Number(process.env.WBPET_QUOTA_TESTVAL) || 0;
      setTimeout(() => {
        promptBalance();
        if (tv > 0) {
          setTimeout(() => {
            if (quotaWin && !quotaWin.isDestroyed()) {
              quotaWin.webContents
                .executeJavaScript(
                  `document.getElementById('q').value='${tv}';document.getElementById('ok').click();`
                )
                .catch(() => {});
            }
          }, 2000);
        }
      }, 1500);
    }

    // 测试钩子：WBPET_LOBBY_HOST=1 启动即创建大厅（配 WBPET_LOBBY_NICK 指定昵称）
    if (process.env.WBPET_LOBBY_HOST) {
      state.nick = cleanNickForLobby(process.env.WBPET_LOBBY_NICK || state.nick || '房主');
      setTimeout(() => startHostLobby(), 2500);
    }
    // 测试钩子：WBPET_LOBBY_JOIN=<CODE> 启动即加入大厅（配 WBPET_LOBBY_NICK 指定昵称）
    if (process.env.WBPET_LOBBY_JOIN) {
      state.nick = cleanNickForLobby(process.env.WBPET_LOBBY_NICK || state.nick || '玩家');
      const code = String(process.env.WBPET_LOBBY_JOIN).trim().toUpperCase();
      setTimeout(() => startJoinLobby(code), 4000); // 等房主先起
    }
    // 测试钩子：WBPET_LOBBY_CHAT=<文字> 加入大厅后自动发一条文字气泡
    if (process.env.WBPET_LOBBY_CHAT) {
      setTimeout(() => sendLobbyChat('text', String(process.env.WBPET_LOBBY_CHAT).slice(0, 60)), 9000);
    }
    // 测试钩子：WBPET_LOBBY_EMOJI=<表情> 加入大厅后自动发一个表情
    if (process.env.WBPET_LOBBY_EMOJI) {
      setTimeout(() => sendLobbyChat('emoji', String(process.env.WBPET_LOBBY_EMOJI).slice(0, 16)), 12000);
    }
    // 测试钩子：WBPET_LOBBY_SCAN=1 启动后自动扫描附近大厅并记录日志
    if (process.env.WBPET_LOBBY_SCAN) {
      setTimeout(() => scanNearby(), 8000);
    }
    // 测试钩子：WBPET_CHAR_NAME=<名字> 启动即把当前角色改名
    if (process.env.WBPET_CHAR_NAME) {
      const nm = cleanNickForLobby(process.env.WBPET_CHAR_NAME);
      state.charNames = state.charNames || {};
      state.charNames[state.char] = nm;
      saveState();
      log('char renamed ->', state.char, '=>', displayCharName(state.char));
    }
    // 测试钩子：WBPET_QUICKBAR=1 启动后强制显示悬停快捷条（配合截图自测）
    if (process.env.WBPET_QUICKBAR) {
      setTimeout(() => win.webContents.send('quick-show'), 5000);
    }
    // 测试钩子：WBPET_CHAT_BOX=1 启动后强制打开桌宠内打字框（配合截图自测）
    if (process.env.WBPET_CHAT_BOX) {
      setTimeout(() => win.webContents.send('chat-begin'), 6000);
    }
    // 测试钩子：WBPET_TYPING=1 加入房间后持续发"正在输入"状态（便于截图验证）
    if (process.env.WBPET_TYPING) {
      setTimeout(() => sendLobbyChat('typing', '1'), 9000);
      setInterval(() => sendLobbyChat('typing', '1'), 3000);
    }
    // 测试钩子：单机模式自动发表情/文字，验证本地气泡链路
    if (process.env.WBPET_SOLO_EMOJI) {
      setTimeout(() => sendChatRateLimited('emoji', String(process.env.WBPET_SOLO_EMOJI).slice(0, 16)), 5500);
    }
    if (process.env.WBPET_SOLO_CHAT) {
      setTimeout(() => sendChatRateLimited('text', String(process.env.WBPET_SOLO_CHAT).slice(0, 60)), 7000);
    }
    // 测试钩子：启动后修改昵称/积分，验证配置与大厅同步
    if (process.env.WBPET_SET_NICK) setTimeout(() => setNick(process.env.WBPET_SET_NICK), 5000);
    if (process.env.WBPET_LOBBY_RENAME) setTimeout(() => setNick(process.env.WBPET_LOBBY_RENAME), 10000);
    if (process.env.WBPET_SET_BALANCE) {
      setTimeout(() => setBalance(process.env.WBPET_SET_BALANCE === '∞' ? null : Number(process.env.WBPET_SET_BALANCE)), 5000);
    }

    // 屏幕变化时：停靠状态回到左下角；有记忆位置则保留位置、纠正尺寸
    const redock = () => {
      if (!win || win.isDestroyed()) return;
      const char = getChar(state.char);
      if (!savedPosFor(screen.getPrimaryDisplay())) {
        const d = dockPos(char);
        win.setBounds({ x: d.x, y: d.y, width: d.w, height: d.h });
      } else {
        const [x, y] = win.getPosition();
        win.setBounds({ x, y, width: winWidth(char), height: winHeight() });
      }
    };
    screen.on('display-metrics-changed', redock);
    screen.on('display-added', redock);
    screen.on('display-removed', redock);
  });

  app.on('window-all-closed', () => {
    app.quit();
  });

  app.on('before-quit', () => {
    quitting = true;
    if (pollTimer) clearInterval(pollTimer);
    if (saveTimer) {
      clearTimeout(saveTimer);
      saveTimer = null;
    }
    saveState(); // 落盘挂起的扣减
    try {
      if (statsWorker) statsWorker.terminate();
    } catch {
      /* ignore */
    }
    try {
      globalShortcut.unregisterAll();
    } catch {
      /* ignore */
    }
    if (dragTimer) clearInterval(dragTimer);
    if (autoCharTimer) clearInterval(autoCharTimer);
    // 正常退出标记：看门狗看到后不再拉起并自行退出
    try {
      fs.writeFileSync(EXIT_FLAG, String(Date.now()));
    } catch {
      /* ignore */
    }
    // 联机大厅清理：房主向所有加入者发 bye 后关闭；加入者直接断开（房主侧按掉线处理）
    try {
      lobbyStop();
    } catch {
      /* ignore */
    }
    log('quit');
  });

  process.on('uncaughtException', (e) => {
    log('uncaughtException', (e && e.stack) || String(e));
  });
  process.on('unhandledRejection', (e) => {
    log('unhandledRejection', (e && e.stack) || String(e));
  });
}
