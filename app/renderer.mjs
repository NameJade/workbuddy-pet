import { CHARS, getChar } from './chars.mjs';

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

const SCREEN_W = 300;
const SCREEN_H = 170;
const ALPHA_THRESHOLD = 24;

let cur = null;
let textScale = 1; // 角色级文字缩放（平板在立绘中占比不同）
let mask = null;
let maskW = 0;
let maskH = 0;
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
  buildMask();
  fitSprite();
  layout();
  window.pet.log(`sprite loaded ${cur.id} ${cur.w}x${cur.h} mask=${mask ? maskW + 'x' + maskH : 'FAIL'} scale=${scale.toFixed(3)}`);
  // 画布被污染等异常情况下退化为整窗可交互
  if (!mask) setInteractive(true);
}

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
    const m = new Uint8Array(w * h);
    let minX = w, minY = h, maxX = 0, maxY = 0;
    for (let i = 0, p = 3; i < m.length; i++, p += 4) {
      if (data[p] > ALPHA_THRESHOLD) {
        m[i] = 1;
        const x = i % w;
        const y = (i / w) | 0;
        if (x < minX) minX = x;
        if (x > maxX) maxX = x;
        if (y < minY) minY = y;
        if (y > maxY) maxY = y;
      }
    }
    mask = m;
    maskW = w;
    maskH = h;
    bbox = { minX, minY, maxX, maxY };
  } catch {
    mask = null;
  }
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
function fitSprite() {
  if (!cur || !sprite.naturalWidth) return;
  const winW = window.innerWidth;
  const winH = window.innerHeight;
  const iw = sprite.naturalWidth;
  const ih = sprite.naturalHeight;
  const k = Math.min(winW / iw, winH / ih);
  const w = iw * k;
  const h = ih * k;
  sprite.style.width = w + 'px';
  sprite.style.height = h + 'px';
  sprite.style.left = Math.round((winW - w) / 2) + 'px';
  sprite.style.top = Math.round(winH - h) + 'px'; // 底部对齐
}

// ---------- 数字显示 ----------
function fmtCredit(v) {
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
  if (mode().id === 'balance') return Number(s.balance) || 0;
  return Number(s.week.credit) || 0;
}

function switchMode(idx) {
  modeIdx = ((idx % MODES.length) + MODES.length) % MODES.length;
  labelEl.textContent = mode().label;
  scheduleModeTimer();
  if (lastStatsOk) rollTo(currentModeValue(lastStats));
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
  rollTo(currentModeValue(s));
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
setInterval(idleTick, 2000);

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
  const nx = Math.floor(((e.clientX - r.left) / r.width) * maskW);
  const ny = Math.floor(((e.clientY - r.top) / r.height) * maskH);
  let over = false;
  if (nx >= 0 && ny >= 0 && nx < maskW && ny < maskH) {
    over = mask[ny * maskW + nx] === 1;
  }
  setInteractive(over);
}

window.addEventListener('mousemove', updateHitTest, { passive: true });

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

// ---------- 初始化和事件 ----------
sprite.addEventListener('load', onSpriteLoad);
window.addEventListener('resize', () => {
  fitSprite();
  layout();
});

window.pet.onStats(onStats);
window.pet.onChar((id) => setChar(id));

(async function init() {
  const [id, stats] = await Promise.all([window.pet.char(), window.pet.stats()]);
  setChar(id);
  scheduleModeTimer();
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
