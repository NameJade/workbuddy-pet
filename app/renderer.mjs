import { CHARS, getChar } from './chars.mjs';
import { MASKS, MASK_CELL } from './masks.mjs';

const $ = (id) => document.getElementById(id);
const stage = $('stage');
const sprite = $('sprite');
const screenEl = $('screen');
const labelEl = $('label');
const numEl = $('num');
const flashEl = $('flash');
const hurtEl = $('hurt');
const angryEl = $('angry');
const markEl = $('mark');
const bubbleEl = $('bubble');
const bubbleNameEl = $('bubble-name');
const bubbleContentEl = $('bubble-content');
const typingHintEl = $('typing-hint');
const quickbarEl = $('quickbar');
const chatBoxEl = $('chat-box');
const chatInputEl = $('chat-input');
const typeDecoEl = $('type-deco');

const SCREEN_W = 300;
const SCREEN_H = 170;
const ALPHA_THRESHOLD = 24;

let cur = null;
let textScale = 1; // 角色级文字缩放（平板在立绘中占比不同）
let mask = null; // 位打包的降采样掩码（1 bit / cell）
let maskW = 0;
let maskH = 0;
let maskCols = 0;
let maskRows = 0;
let maskCell = MASK_CELL || 4;
let maskSource = '';
// 预计算掩码解码缓存：charId -> 位打包字节
const maskCache = new Map();
// 不透明像素包围盒（用于头/身体分区）
let bbox = { minX: 0, minY: 0, maxX: 0, maxY: 0 };
let scale = 1;
let prevCredit = null;
let lastReactAt = 0;
let interactive = false;
let dragging = false;

// ---------- 轮播显示 ----------
const MODES = [
  { id: 'today', label: '今日消耗' },
  { id: 'week', label: '近 7 天' },
  { id: 'balance', label: '积分余额' },
];
let modeIdx = 0;
let modeTimer = null;

// ---------- 滚动数字 ----------
let rollRaf = null;
const rollState = { from: 0, to: 0, start: 0, dur: 1600, cur: 0 };

// ---------- 连戳生气 ----------
let pokeTimes = [];
let angryUntil = 0;

// ---------- 待机 ----------
let nextIdleAt = 0;

function mode() {
  return MODES[modeIdx % MODES.length];
}

// ---------- 角色 ----------
function setChar(id) {
  const c = getChar(id);
  cur = c;
  textScale = c.ts || 1;
  mask = null;
  sprite.src = c.file;
  labelEl.textContent = mode().label;
  labelEl.style.fontSize = Math.round(30 * textScale) + 'px';
}

function onSpriteLoad() {
  if (!cur) return;
  applyMask();
  fitSprite();
  layout();
  window.pet.log(
    `sprite loaded ${cur.id} ${cur.w}x${cur.h} mask=${mask ? maskW + 'x' + maskH : 'FAIL'}(${maskSource}) scale=${scale.toFixed(3)}`
  );
  // 画布被污染等异常情况下退化为整窗可交互
  if (!mask) setInteractive(true);
}

function decodeBase64(s) {
  const bin = atob(s);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

// 优先用预计算掩码（masks.mjs），直径读位图；没有预计算的角色退回现场扫描
function applyMask() {
  const id = cur.id;
  const meta = MASKS[id];
  const nw = sprite.naturalWidth;
  const nh = sprite.naturalHeight;
  if (meta && nw && nh && meta.w === nw && meta.h === nh) {
    let bits = maskCache.get(id);
    if (!bits) {
      bits = decodeBase64(meta.data);
      maskCache.set(id, bits);
    }
    mask = bits;
    maskW = meta.w;
    maskH = meta.h;
    maskCols = meta.cols;
    maskRows = meta.rows;
    maskCell = MASK_CELL || 4;
    bbox = {
      minX: meta.bbox[0],
      minY: meta.bbox[1],
      maxX: meta.bbox[2],
      maxY: meta.bbox[3],
    };
    maskSource = 'precomputed';
    return;
  }
  buildMask();
  maskSource = 'dynamic';
}

// 回退：从图片 alpha 通道现场生成降采样掩码（自定义角色没有预计算掩码时走这里）
function buildMask() {
  const w = sprite.naturalWidth;
  const h = sprite.naturalHeight;
  if (!w || !h) return;
  try {
    const cv = document.createElement('canvas');
    cv.width = w;
    cv.height = h;
    const ctx = cv.getContext('2d', { willReadFrequently: true });
    ctx.drawImage(sprite, 0, 0, w, h);
    const data = ctx.getImageData(0, 0, w, h).data;
    const cell = MASK_CELL || 4;
    const cols = Math.ceil(w / cell);
    const rows = Math.ceil(h / cell);
    const bits = new Uint8Array(Math.ceil((cols * rows) / 8));
    let minX = w, minY = h, maxX = 0, maxY = 0;
    for (let y = 0; y < h; y++) {
      const rb = y * w;
      const rc = ((y / cell) | 0) * cols;
      for (let x = 0; x < w; x++) {
        if (data[(rb + x) * 4 + 3] > ALPHA_THRESHOLD) {
          if (x < minX) minX = x;
          if (x > maxX) maxX = x;
          if (y < minY) minY = y;
          if (y > maxY) maxY = y;
          const idx = rc + ((x / cell) | 0);
          bits[idx >> 3] |= 1 << (idx & 7);
        }
      }
    }
    mask = bits;
    maskW = w;
    maskH = h;
    maskCols = cols;
    maskRows = rows;
    maskCell = cell;
    bbox = { minX, minY, maxX, maxY };
  } catch {
    mask = null;
  }
}

// 自然像素坐标（可带小数）命中测试
function maskHit(nx, ny) {
  if (!mask) return false;
  const cx = Math.floor(nx / maskCell);
  const cy = Math.floor(ny / maskCell);
  if (cx < 0 || cy < 0 || cx >= maskCols || cy >= maskRows) return false;
  const idx = cy * maskCols + cx;
  return (mask[idx >> 3] & (1 << (idx & 7))) !== 0;
}

// 把平板屏幕四角映射到 300x170 的文字层
function layout() {
  if (!cur) return;
  const r = sprite.getBoundingClientRect();
  if (!r.width || !r.height) return;
  scale = r.width / cur.w;

  const [tlx, trx, brx, blx] = cur.qx;
  const [tly, try_, bry, bly] = cur.qy;

  const a = ((trx - tlx) * scale) / SCREEN_W;
  const b = ((try_ - tly) * scale) / SCREEN_W;
  const c = ((blx - tlx) * scale) / SCREEN_H;
  const d = ((bly - tly) * scale) / SCREEN_H;
  // 相对 sprite 实际位置（含窗口内偏移），窗口尺寸与角色图不完全匹配时也不会错位
  const e = tlx * scale + r.left;
  const f = tly * scale + r.top;

  screenEl.style.transform = `matrix(${a}, ${b}, ${c}, ${d}, ${e}, ${f})`;
  void brx;
  void bry;
}

// 按图片比例在窗口内做 contain 适配（底部对齐），绝不拉伸变形
// 顶部预留 4px：呼吸动画会整体上移 3px，不少角色的呆毛/头饰贴顶，不留空会被窗口上沿裁掉
const FIT_PAD_TOP = 4;
function fitSprite() {
  if (!cur || !sprite.naturalWidth) return;
  const winW = window.innerWidth;
  const winH = window.innerHeight;
  const iw = sprite.naturalWidth;
  const ih = sprite.naturalHeight;
  const k = Math.min(winW / iw, (winH - FIT_PAD_TOP) / ih);
  const w = iw * k;
  const h = ih * k;
  sprite.style.width = w + 'px';
  sprite.style.height = h + 'px';
  sprite.style.left = Math.round((winW - w) / 2) + 'px';
  sprite.style.top = Math.round(winH - h) + 'px'; // 底部对齐
}

// ---------- 数字显示 ----------
function fmtCredit(v) {
  if (v === null) return '∞';
  return Number(v || 0).toLocaleString('en-US', {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  });
}

function setNum(text) {
  numEl.textContent = text;
  // 按字符数自适应字号，避免超出平板宽度；ts 放宽字号上限（宽度约束仍在）
  const n = Math.max(text.length, 5);
  const size = Math.min(78 * textScale, Math.max(40, Math.floor((SCREEN_W - 26) / (n * 0.58))));
  numEl.style.fontSize = size + 'px';
}

// 数字滚动：从当前值平滑滚到目标值
function rollTo(target) {
  target = Number(target) || 0;
  rollState.from = rollState.cur;
  rollState.to = target;
  rollState.start = performance.now();
  if (rollRaf) cancelAnimationFrame(rollRaf);
  const step = (now) => {
    const p = Math.min(1, (now - rollState.start) / rollState.dur);
    const eased = 1 - Math.pow(1 - p, 3);
    const v = rollState.from + (rollState.to - rollState.from) * eased;
    rollState.cur = v;
    setNum(fmtCredit(v));
    if (p < 1) rollRaf = requestAnimationFrame(step);
    else rollRaf = null;
  };
  rollRaf = requestAnimationFrame(step);
}

function currentModeValue(s) {
  if (!s || !s.ok) return 0;
  if (mode().id === 'today') return Number(s.today.credit) || 0;
  if (mode().id === 'balance') return s.balance === null ? null : Number(s.balance) || 0;
  return Number(s.week.credit) || 0;
}

function renderModeValue(s) {
  const v = currentModeValue(s);
  if (v === null) {
    if (rollRaf) {
      cancelAnimationFrame(rollRaf);
      rollRaf = null;
    }
    rollState.cur = 0;
    setNum('∞');
    return;
  }
  rollTo(v);
}

function switchMode(idx) {
  modeIdx = ((idx % MODES.length) + MODES.length) % MODES.length;
  labelEl.textContent = mode().label;
  scheduleModeTimer();
  if (lastStatsOk) renderModeValue(lastStats);
}

let lastStatsOk = null;
let lastStats = null;
let lastActAt = 0; // 最近一次 transcript 活动（任务执行的判断依据）

// ---------- 状态标记 ----------
let markBusy = false;
let markHideTimer = null;
let nextFishAt = Date.now() + 120000;

function showMark(text, cls, durMs) {
  markEl.className = '';
  void markEl.offsetWidth;
  markEl.textContent = text;
  markEl.classList.add('on', cls);
  if (markHideTimer) {
    clearTimeout(markHideTimer);
    markHideTimer = null;
  }
  if (durMs > 0) markHideTimer = setTimeout(hideMark, durMs);
}

function hideMark() {
  markEl.classList.remove('on', 'think', 'done', 'fish');
}

// 任务执行中（transcript 12 秒内有写入）→ 思考标记；转为安静 → 完成标记
function updateMark(s) {
  const act = Number(s.activityAt) || 0;
  if (act > 0) lastActAt = act;
  const busy = act > 0 && Date.now() - act < 12000;
  if (busy && !markBusy) showMark('💭 思考中…', 'think', 0);
  if (!busy && markBusy) showMark('✨ 完成！', 'done', 20000);
  markBusy = busy;
}

function scheduleModeTimer() {
  if (modeTimer) clearInterval(modeTimer);
  modeTimer = setInterval(() => switchMode(modeIdx + 1), 600000);
}

function onStats(s) {
  lastStats = s;
  if (!s || !s.ok) {
    setNum('--');
    lastStatsOk = false;
    document.title = 'WorkBuddy Pet · 本地数据读取失败';
    return;
  }
  lastStatsOk = true;
  const credit = Number(s.today && s.today.credit) || 0;
  renderModeValue(s);
  updateMark(s);
  document.title =
    `今日 ${fmtCredit(credit)}（${s.today.reqs} 次）· 近 7 天 ${fmtCredit(s.week.credit)} · 上下文 ${s.context.pct}%`;

  // 扣分红闪 + 抖动 + 飘字（今天口径）
  if (prevCredit != null && credit > prevCredit + 0.004) {
    const delta = credit - prevCredit;
    if (Date.now() - lastReactAt > 400) {
      lastReactAt = Date.now();
      triggerHit(delta);
    }
  }
  prevCredit = credit;
}

// ---------- 扣分动画 ----------
function triggerHit(delta) {
  // 红闪
  flashEl.classList.remove('on');
  void flashEl.offsetWidth;
  flashEl.classList.add('on');

  // 抖动
  stage.classList.remove('shake');
  void stage.offsetWidth;
  stage.classList.add('shake');
  setTimeout(() => stage.classList.remove('shake'), 430);

  // 飘字 -N
  const shown = delta >= 10 ? Math.round(delta) : Number(delta.toFixed(2));
  hurtEl.textContent = '-' + shown;
  const x = cur ? cur.hx * scale : 150;
  const y = cur ? cur.hy * scale : 80;
  hurtEl.style.left = x + 'px';
  hurtEl.style.top = y + 'px';
  hurtEl.classList.remove('run');
  void hurtEl.offsetWidth;
  hurtEl.classList.add('run');
}

// ---------- 戳一戳（左键短按，分区反应） ----------
function playAnim(cls, dur) {
  stage.classList.remove('poke-squash', 'poke-wiggle', 'idle-sway', 'angry', 'shake');
  void stage.offsetWidth;
  stage.classList.add(cls);
  setTimeout(() => stage.classList.remove(cls), dur);
}

function poke(clientX, clientY) {
  const now = Date.now();
  if (now < angryUntil) return; // 生气期间不再累积

  // 在互动房间里：点一下桌宠直接开始打字（Bongo Cat 式即时响应）
  if (inRoom) {
    beginChat();
    return;
  }

  // 分区：点击点在角色不透明包围盒上部约 40% 内 → 戳头，否则戳身体
  const r = sprite.getBoundingClientRect();
  const headBoundary = bbox.minY + (bbox.maxY - bbox.minY) * 0.4;
  const px = ((clientX - r.left) / r.width) * maskW;
  const py = ((clientY - r.top) / r.height) * maskH;
  const isHead = py < headBoundary;

  // 连戳检测：2.5 秒内累计
  pokeTimes = pokeTimes.filter((t) => now - t < 2500);
  pokeTimes.push(now);
  lastReactAt = now;

  if (pokeTimes.length >= 6) {
    // 触发生气：3.5 秒红脸 + 剧烈抖动
    pokeTimes = [];
    angryUntil = now + 3500;
    angryEl.classList.add('on');
    playAnim('angry', 3500);
    setTimeout(() => angryEl.classList.remove('on'), 3500);
    return;
  }

  playAnim(isHead ? 'poke-wiggle' : 'poke-squash', 600);
  // 戳一下立即切换轮播内容
  switchMode(modeIdx + 1);
}

// ---------- 待机动画 ----------
function idleTick() {
  if (document.hidden) return;
  const now = Date.now();
  // 摸鱼标记：空闲 3 分钟以上，随机冒出来一次（9 秒）
  if (
    !markBusy &&
    now >= angryUntil &&
    !dragging &&
    now > nextFishAt &&
    !markEl.classList.contains('on') &&
    now - lastActAt > 180000
  ) {
    nextFishAt = now + 60000 + Math.random() * 120000;
    showMark('🍚 吃白饭中…', 'fish', 9000);
  }
  if (now < angryUntil || dragging) return;
  if (now < nextIdleAt) return;
  if (now - lastReactAt < 5000) return;
  nextIdleAt = now + 30000 + Math.random() * 30000; // 30~60 秒后下次
  playAnim('idle-sway', 1600);
}

// 待机/滚动定时器：窗口隐藏（老板键）时暂停，省 CPU
let idleTimer = null;
let pageVisible = true;
function startIdleTimer() {
  if (idleTimer || !pageVisible) return;
  idleTimer = setInterval(idleTick, 2000);
}
function stopIdleTimer() {
  if (idleTimer) {
    clearInterval(idleTimer);
    idleTimer = null;
  }
}
function setPageVisible(visible) {
  visible = !!visible;
  if (visible === pageVisible) return;
  pageVisible = visible;
  if (!visible) {
    stopIdleTimer();
    if (rollRaf) {
      cancelAnimationFrame(rollRaf);
      rollRaf = null;
    }
  } else {
    startIdleTimer();
    if (lastStatsOk) renderModeValue(lastStats);
  }
  window.pet.log('visibility -> ' + (visible ? 'visible' : 'hidden'));
}
document.addEventListener('visibilitychange', () => setPageVisible(!document.hidden));
window.pet.onVisibility((v) => setPageVisible(v));

// ---------- 命中测试（决定是否穿透） ----------
function setInteractive(flag) {
  const want = !!flag;
  if (want === interactive) return;
  interactive = want;
  window.pet.setIgnore(!want);
  window.pet.log('interactive -> ' + want);
}

function updateHitTest(e) {
  if (!mask || dragging) return;
  const r = sprite.getBoundingClientRect();
  if (!r.width || !r.height) return;
  const nx = ((e.clientX - r.left) / r.width) * maskW;
  const ny = ((e.clientY - r.top) / r.height) * maskH;
  setInteractive(maskHit(nx, ny));
}

window.addEventListener('mousemove', (e) => {
  // 快捷条展开时保持窗口可交互（否则按钮点不到）；收起时按立绘轮廓做穿透判定
  if (quickbarOn) {
    if (!dragging) setInteractive(true);
    return;
  }
  updateHitTest(e);
  if (dragging || chatMode) return;
  if (interactive) showQuickbar();
  else hideQuickbar();
}, { passive: true });

// ---------- 拖动与戳 ----------
let downAt = null; // {x, y, t, moved}

stage.addEventListener('pointerdown', (e) => {
  if (e.button !== 0) return;
  downAt = { x: e.clientX, y: e.clientY, t: Date.now(), moved: false };
  dragging = true;
  try {
    stage.setPointerCapture(e.pointerId);
  } catch {
    /* ignore */
  }
  window.pet.dragStart();
});

window.addEventListener('pointermove', (e) => {
  if (dragging && downAt) {
    const dx = e.clientX - downAt.x;
    const dy = e.clientY - downAt.y;
    if (Math.abs(dx) > 5 || Math.abs(dy) > 5) downAt.moved = true;
  }
});

function endDrag(e) {
  if (!dragging) return;
  dragging = false;
  try {
    if (e && e.pointerId != null) stage.releasePointerCapture(e.pointerId);
  } catch {
    /* ignore */
  }
  window.pet.dragEnd();
  // 松手位置仍在角色上，确保可右键/再拖动
  setInteractive(true);
  if (downAt && Date.now() - downAt.t < 500) {
    if (downAt.moved) {
      // 拖动松手回弹
      playAnim('poke-squash', 600);
      lastReactAt = Date.now();
    } else {
      // 戳一戳（分区反应 + 轮播切换），不弹菜单
      poke(downAt.x, downAt.y);
    }
  }
  downAt = null;
}

stage.addEventListener('pointerup', endDrag);
stage.addEventListener('pointercancel', endDrag);
// 单机模式下双击直接进入聊天，保留单击戳一戳的乐趣
stage.addEventListener('dblclick', (e) => {
  e.preventDefault();
  if (!inRoom) beginChat();
});

// ---------- 联机互动气泡（表情 / 文字 + 发送者名牌） ----------
let bubbleHideTimer = null;
let typingHideTimer = null;

// 把浮层定位到立绘头顶（底边贴住立绘顶），与气泡一致
function positionOverSprite(el) {
  const r = sprite.getBoundingClientRect();
  if (!r.width) {
    // 立绘尚未加载：退到窗口上部中间
    el.style.left = '50%';
    el.style.top = '30px';
    return;
  }
  el.style.left = Math.round(r.left + r.width / 2) + 'px';
  el.style.top = Math.round(Math.max(2, r.top - 6)) + 'px';
}

function showBubble(nick, isHost, kind, data) {
  bubbleNameEl.textContent = (isHost ? '👑 ' : '') + String(nick || '玩家');
  bubbleContentEl.textContent = String(data || '');
  bubbleEl.classList.toggle('emoji', kind === 'emoji');
  // 位置：立绘不透明包围盒顶部上方，水平居中于立绘
  const r = sprite.getBoundingClientRect();
  const cx = r.left + r.width / 2;
  const top = Math.max(2, r.top - 6);
  bubbleEl.style.left = Math.round(cx) + 'px';
  bubbleEl.style.top = Math.round(top) + 'px';
  bubbleEl.classList.remove('on');
  void bubbleEl.offsetWidth;
  bubbleEl.classList.add('on');
  if (bubbleHideTimer) clearTimeout(bubbleHideTimer);
  bubbleHideTimer = setTimeout(() => bubbleEl.classList.remove('on'), 4000);
  window.pet.log('bubble <- ' + nick + (isHost ? '(host)' : '') + ' ' + kind + ' ' + data);
}

// 房间内他人正在输入的提示
function showTyping(nick, on) {
  if (typingHideTimer) {
    clearTimeout(typingHideTimer);
    typingHideTimer = null;
  }
  if (!on) {
    typingHintEl.classList.remove('on');
    return;
  }
  typingHintEl.textContent = String(nick || '有人') + ' 正在输入…';
  positionOverSprite(typingHintEl);
  typingHintEl.classList.add('on');
  typingHideTimer = setTimeout(() => typingHintEl.classList.remove('on'), 6000);
}

window.pet.onLobbyChat((m) => {
  if (m && m.kind === 'typing') {
    showTyping(m.nick, m.data === '1');
    return;
  }
  showBubble(m && m.nick, !!(m && m.host), m && m.kind, m && m.data);
});

// ---------- 悬停快捷条（Bongo Cat 式：悬停即出，一键操作） ----------
let quickbarOn = false;
let quickbarHideTimer = null;

function showQuickbar() {
  if (quickbarOn) return;
  quickbarOn = true;
  quickbarEl.classList.add('on');
  setInteractive(true); // 快捷条需要可点击
  if (quickbarHideTimer) {
    clearTimeout(quickbarHideTimer);
    quickbarHideTimer = null;
  }
}

function hideQuickbar() {
  if (!quickbarOn) return;
  quickbarHideTimer = setTimeout(() => {
    quickbarHideTimer = null;
    if (chatMode) return; // 正在打字时保持
    quickbarOn = false;
    quickbarEl.classList.remove('on');
    setInteractive(false); // 恢复点击穿透
  }, 600);
}

quickbarEl.addEventListener('mouseenter', () => {
  if (quickbarHideTimer) {
    clearTimeout(quickbarHideTimer);
    quickbarHideTimer = null;
  }
});
quickbarEl.addEventListener('mouseleave', () => hideQuickbar());
quickbarEl.addEventListener('pointerdown', (e) => e.stopPropagation()); // 不触发拖动
quickbarEl.addEventListener('click', (e) => {
  const btn = e.target.closest('.qb');
  if (!btn) return;
  e.stopPropagation();
  const emo = btn.dataset.emo;
  if (emo) {
    window.pet.quickEmoji(emo);
    return;
  }
  const act = btn.dataset.act;
  if (act === 'chat') beginChat();
  else if (act === 'smart') sendSmartPhrase();
  else if (act === 'nick') window.pet.quickNick();
  else if (act === 'rename') window.pet.quickRename();
});

// 智能问候：按当前时间选择更合适的互动内容，单机/房间模式都可用
function sendSmartPhrase() {
  const h = new Date().getHours();
  let text;
  if (h >= 5 && h < 10) text = '早呀，今天也要加油！';
  else if (h >= 11 && h < 14) text = '午饭时间，记得吃点好的～';
  else if (h >= 14 && h < 18) text = '加油，完成一小步也很棒！';
  else if (h >= 18 && h < 23) text = '辛苦啦，休息一下吧～';
  else text = '夜深了，早点睡哦。';
  if (inRoom) text = '大家好，' + text;
  window.pet.sendLobbyText(text);
}

// ---------- 桌宠内直接打字（Bongo Cat 键盘模式：输入即表演） ----------
const DECO_CHARS = 'qwertyuiopasdfghjklzxcvbnmQWERTYUIOPASDFGHJKLZXCVBNM1234567890';
let chatMode = false;
let decoTimer = null;
let lastTypingSent = 0;

function startTypeDeco() {
  stopTypeDeco();
  const roll = () => {
    let s = '';
    for (let i = 0; i < 8; i++) s += DECO_CHARS[Math.floor(Math.random() * DECO_CHARS.length)];
    typeDecoEl.textContent = s;
  };
  roll();
  decoTimer = setInterval(roll, 110);
}

function stopTypeDeco() {
  if (decoTimer) {
    clearInterval(decoTimer);
    decoTimer = null;
  }
  typeDecoEl.textContent = '';
}

function sendTyping(on) {
  const now = Date.now();
  if (on && now - lastTypingSent < 1500) return; // 节流，避免刷屏
  lastTypingSent = now;
  window.pet.sendLobbyTyping(on);
}

function beginChat() {
  chatMode = true;
  chatBoxEl.classList.add('on');
  chatInputEl.value = '';
  typeDecoEl.classList.remove('typing');
  window.pet.focusWindow(); // 让桌宠窗口拿到键盘焦点（否则 input 收不到中文输入法）
  chatInputEl.focus();
  startTypeDeco();
  window.pet.log('chat mode on');
}

function endChat(cancelled) {
  chatMode = false;
  chatBoxEl.classList.remove('on');
  try {
    chatInputEl.blur();
  } catch {
    /* ignore */
  }
  stopTypeDeco();
  if (!cancelled) sendTyping(false);
  window.pet.log('chat mode off, cancelled=' + !!cancelled);
}

chatInputEl.addEventListener('keydown', (e) => {
  if (e.key === 'Enter') {
    e.preventDefault();
    e.stopPropagation();
    const v = chatInputEl.value.trim();
    if (v) window.pet.sendLobbyText(v);
    endChat(false);
  } else if (e.key === 'Escape') {
    e.preventDefault();
    e.stopPropagation();
    endChat(true);
  }
});

chatInputEl.addEventListener('input', () => {
  // 真的有字了才显示打字机装饰（避免和 placeholder 叠字）
  typeDecoEl.classList.toggle('typing', !!chatInputEl.value.trim());
  sendTyping(true);
});

// 快捷键唤起：主进程 Ctrl+Alt+M / Ctrl+Alt+E
window.pet.onChatBegin(() => beginChat());
window.pet.onQuickToggle(() => {
  if (quickbarOn) hideQuickbar();
  else showQuickbar();
});
window.pet.onQuickShow(() => showQuickbar()); // 测试钩子：强制显示快捷条

// 房间状态（是否在互动房间里，决定点桌宠是打字还是戳一戳）
let inRoom = false;
window.pet.onLobbyState((s) => {
  inRoom = !!(s && s.mode && s.mode !== 'idle');
});

// ---------- 初始化和事件 ----------
sprite.addEventListener('load', onSpriteLoad);
window.addEventListener('resize', () => {
  fitSprite();
  layout();
});

window.pet.onStats(onStats);
window.pet.onChar((id) => setChar(id));
window.pet.onMode((idx) => switchMode(idx));

(async function init() {
  const [id, stats] = await Promise.all([window.pet.char(), window.pet.stats()]);
  setChar(id);
  scheduleModeTimer();
  startIdleTimer();
  nextIdleAt = Date.now() + 15000;
  if (stats) onStats(stats);
})();

// 调试用：面板里可查看
window.__pet = {
  get cur() {
    return cur && cur.id;
  },
  get interactive() {
    return interactive;
  },
  get mode() {
    return mode().id;
  },
  chars: CHARS.map((c) => c.id),
};
