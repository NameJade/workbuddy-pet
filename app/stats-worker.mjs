// 统计后台线程：把 sqlite 读取 / transcript 解析从主进程移出，避免阻塞窗口交互。
// 分档轮询：最近 12 秒有活动 → FAST_MS；空闲 → SLOW_MS；隐藏（老板键）/锁屏 → 暂停。
// fs.watch 监听 projects 目录：有新写入立即触发一轮（让"思考中"标记及时出现）。
import { parentPort } from 'node:worker_threads';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { readStats, invalidateTranscripts } from './stats.mjs';

const PROJECTS_DIR = path.join(os.homedir(), '.workbuddy', 'projects');
const FAST_MS = 1500;
const SLOW_MS = 5000;
const ACTIVE_WINDOW_MS = 12000;
const WATCH_DEBOUNCE_MS = 350;

let paused = false;
let busy = false;
let timer = null;
let debounce = null;
let watchAt = 0;
const pendingIds = [];

function post(msg) {
  try {
    parentPort.postMessage(msg);
  } catch {
    /* parent gone */
  }
}

function schedule(ms) {
  if (timer) clearTimeout(timer);
  timer = setTimeout(() => {
    timer = null;
    poll(null);
  }, ms);
}

function poll(reqId) {
  if (busy) {
    if (reqId != null) pendingIds.push(reqId);
    return;
  }
  if (timer) {
    clearTimeout(timer);
    timer = null;
  }
  busy = true;
  let stats;
  try {
    stats = readStats({ watchAt, now: Date.now() });
  } catch (e) {
    stats = { ok: false, error: String((e && e.message) || e), updatedAt: new Date().toISOString() };
  }
  busy = false;
  post({ type: 'stats', id: reqId, stats });
  while (pendingIds.length) post({ type: 'stats', id: pendingIds.shift(), stats });
  if (!paused) {
    const active =
      stats && stats.ok && stats.activityAt && Date.now() - Number(stats.activityAt) < ACTIVE_WINDOW_MS;
    schedule(active ? FAST_MS : SLOW_MS);
  }
}

try {
  const watcher = fs.watch(PROJECTS_DIR, { recursive: true }, (_evt, filename) => {
    invalidateTranscripts();
    const name = String(filename || '');
    if (name.endsWith('.jsonl')) {
      watchAt = Date.now();
      if (!paused && !debounce) {
        debounce = setTimeout(() => {
          debounce = null;
          poll(null);
        }, WATCH_DEBOUNCE_MS);
      }
    }
  });
  watcher.on('error', () => {});
} catch {
  /* 监听不可用时依赖定时轮询 + mtime 检测 */
}

parentPort.on('message', (m) => {
  if (!m || typeof m !== 'object') return;
  if (m.type === 'pause') {
    paused = !!m.paused;
    if (paused) {
      if (timer) {
        clearTimeout(timer);
        timer = null;
      }
    } else {
      schedule(30);
    }
  } else if (m.type === 'poll') {
    if (paused) poll(m.id); // 暂停时也能按需单次刷新
    else poll(m.id);
  }
});

// 启动即跑第一轮
poll(null);
