// 本地统计：只读打开 ~/.workbuddy/workbuddy.db 的 session_usage 表（不写库、不联网、不需凭证）
// 口径：
//   - 消耗积分 = 各会话 credit_json（requestId -> 积分）求和
//   - 归日：优先用会话记录（transcript）里每个请求的实际时间戳精确归日；
//     找不到记录的会话退化为按会话 updated_at 归日（最后更新日）
//   - 同时提取每次请求的模型名，用于"今日消耗构成"
//
// 性能设计（增量）：
//   - transcript 按字节偏移增量读取：活跃会话每轮只读新追加的字节，历史文件只解析一次
//   - transcript 路径列表带短 TTL 缓存，文件变动由 worker 的 fs.watch 触发失效
//   - 会话汇总按 updated_at + credit_json + transcript 版本号缓存，未变化不重复解析
import { DatabaseSync } from 'node:sqlite';
import path from 'node:path';
import os from 'node:os';
import fs from 'node:fs';

const DB_PATH = path.join(os.homedir(), '.workbuddy', 'workbuddy.db');
const PROJECTS_DIR = path.join(os.homedir(), '.workbuddy', 'projects');
const LIST_TTL_MS = 2000;
const REQ_MARK = Buffer.from('conversationRequestId');

// transcript 路径列表缓存
let tmap = new Map();
let tmapAt = 0;
let tmapDirty = true;

// 会话记录缓存：sid -> { file, size, offset, tail, version, map: Map(requestId -> {ts, model}) }
const transcriptCache = new Map();
// 会话汇总缓存：sid -> { key, tmapVer, transVer, entries: [{credit, dayKey, model, ts}] }
const sessionCache = new Map();

const pad = (n) => String(n).padStart(2, '0');
const dayKey = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;

// 由 worker 的 fs.watch 回调调用：目录里有新文件/改名时让路径列表尽快刷新
export function invalidateTranscripts() {
  tmapDirty = true;
}

// 扫描 projects 目录，建立 sessionId -> transcript 文件路径映射
function listTranscripts(now) {
  if (!tmapDirty && now - tmapAt < LIST_TTL_MS) return tmap;
  const out = new Map();
  let dirs = [];
  try {
    dirs = fs.readdirSync(PROJECTS_DIR, { withFileTypes: true }).filter((e) => e.isDirectory());
  } catch {
    tmap = out;
    tmapAt = now;
    tmapDirty = false;
    return out;
  }
  for (const d of dirs) {
    const dir = path.join(PROJECTS_DIR, d.name);
    try {
      for (const f of fs.readdirSync(dir)) {
        if (f.endsWith('.jsonl')) out.set(f.slice(0, -6), path.join(dir, f));
      }
    } catch {
      /* ignore */
    }
  }
  tmap = out;
  tmapAt = now;
  tmapDirty = false;
  return out;
}

// 处理一行 jsonl：提取 conversationRequestId -> { ts, model }
// 规则与原实现一致：第一条带时间戳且（message/user 行 或 有模型字段）的记录定 ts；
// 缺模型时从后续同请求的行补齐（补到即止，不覆盖已有模型）
function processLine(buf, map) {
  if (!buf.includes(REQ_MARK)) return;
  let d;
  try {
    d = JSON.parse(buf.toString('utf8'));
  } catch {
    return;
  }
  const pd = d && d.providerData;
  if (!pd) return;
  const k = pd.conversationRequestId;
  if (!k) return;
  const ts = Number(d.timestamp);
  const hasTs = ts > 0;
  const model = pd.model || pd.requestModelId || pd.requestModelName || null;
  const exist = map.get(k);
  if (exist) {
    if (!exist.model && model) exist.model = model;
    return;
  }
  if (hasTs && (d.type === 'message' || d.type === 'user' || model)) {
    map.set(k, { ts, model: model || null });
  }
}

// 增量读取 transcript：只读新增字节；文件被截断/替换时整体重来
function ensureTranscript(sid, file, st) {
  let e = transcriptCache.get(sid);
  const size = st ? st.size : 0;
  const fresh =
    !e ||
    e.file !== file ||
    (e.size != null && size < e.size) ||
    (e.size != null && size < e.offset);
  if (fresh) {
    e = {
      file,
      size: -1,
      offset: 0,
      tail: Buffer.alloc(0),
      version: e ? e.version + 1 : 1,
      map: new Map(),
    };
    transcriptCache.set(sid, e);
  }
  if (size === e.size) return e;
  if (size > e.offset) {
    let fd;
    try {
      const len = size - e.offset;
      const buf = Buffer.allocUnsafe(len);
      fd = fs.openSync(file, 'r');
      let got = 0;
      while (got < len) {
        const n = fs.readSync(fd, buf, got, len - got, e.offset + got);
        if (n <= 0) break;
        got += n;
      }
      const chunk = got === len ? buf : buf.subarray(0, got);
      const all = e.tail.length ? Buffer.concat([e.tail, chunk]) : chunk;
      let start = 0;
      let idx;
      while ((idx = all.indexOf(10, start)) !== -1) {
        if (idx > start) processLine(all.subarray(start, idx), e.map);
        start = idx + 1;
      }
      e.tail = start === all.length ? Buffer.alloc(0) : Buffer.from(all.subarray(start));
      e.offset += got;
      e.version += 1;
    } catch {
      /* 读不到：保持旧状态，退化为 updated_at 口径 */
    } finally {
      if (fd != null) {
        try {
          fs.closeSync(fd);
        } catch {
          /* ignore */
        }
      }
    }
  }
  e.size = size;
  return e;
}

export function readStats(opts) {
  const now = opts && opts.now ? opts.now : Date.now();
  if (!fs.existsSync(DB_PATH)) throw new Error('找不到数据库: ' + DB_PATH);
  const db = new DatabaseSync(DB_PATH, { readOnly: true });
  try {
    const rows = db
      .prepare('select session_id, used, size, updated_at, credit_json from session_usage')
      .all();

    const tm = rows.length ? listTranscripts(now) : new Map();

    // 一次性 stat 所有 transcript：既用于活动检测，也给增量读取提供文件尺寸
    const fileStats = new Map();
    let maxMtime = 0;
    for (const [sid, f] of tm) {
      try {
        const st = fs.statSync(f);
        fileStats.set(sid, st);
        if (st.mtimeMs > maxMtime) maxMtime = st.mtimeMs;
      } catch {
        /* ignore */
      }
    }

    const today = new Date(now);
    const todayKey = dayKey(today);
    const days = []; // 近 7 天（含今天），[0]=6 天前 ... [6]=今天
    for (let i = 6; i >= 0; i--) {
      const d = new Date(today.getFullYear(), today.getMonth(), today.getDate() - i);
      days.push({ key: dayKey(d), label: `${pad(d.getMonth() + 1)}-${pad(d.getDate())}` });
    }
    const sinceKey = days[0].key;

    let total = 0;
    let totalReq = 0;
    let todayCredit = 0;
    let todayReq = 0;
    let weekCredit = 0;
    let weekReq = 0;
    let newest = null;
    let lastReq = null; // 全局最近一次请求 { ts, model }
    const byModelToday = {}; // model -> { reqs, credit }
    const byDay = {}; // dayKey -> { credit, reqs }

    const seen = new Set();
    for (const r of rows) {
      const sid = r.session_id;
      seen.add(sid);
      const file = tm.get(sid);
      let trans = null;
      if (file) trans = ensureTranscript(sid, file, fileStats.get(sid));
      const transVer = trans ? trans.version : 0;

      const rowKey = `${r.updated_at}|${r.credit_json || ''}|${transVer}`;
      let sum = sessionCache.get(sid);
      if (!sum || sum.key !== rowKey) {
        let map = {};
        try {
          map = JSON.parse(r.credit_json || '{}');
        } catch {
          /* 坏数据跳过 */
        }
        const keys = Object.keys(map);
        const fallbackDay = dayKey(new Date(Number(r.updated_at) || 0));
        const entries = [];
        for (const k of keys) {
          const credit = Number(map[k]) || 0;
          const hit = trans && trans.map.get(k);
          entries.push({
            credit,
            dayKey: hit ? dayKey(new Date(hit.ts)) : fallbackDay,
            model: hit && hit.model ? hit.model : '其他',
            ts: hit ? hit.ts : 0,
          });
        }
        sum = { key: rowKey, entries };
        sessionCache.set(sid, sum);
      }

      let sSum = 0;
      const ents = sum.entries;
      for (let i = 0; i < ents.length; i++) {
        const e = ents[i];
        sSum += e.credit;
        const key = e.dayKey;
        byDay[key] = byDay[key] || { credit: 0, reqs: 0 };
        byDay[key].credit += e.credit;
        byDay[key].reqs += 1;
        if (key === todayKey) {
          todayCredit += e.credit;
          todayReq += 1;
          byModelToday[e.model] = byModelToday[e.model] || { reqs: 0, credit: 0 };
          byModelToday[e.model].reqs += 1;
          byModelToday[e.model].credit += e.credit;
        }
        if (key >= sinceKey && key <= todayKey) {
          weekCredit += e.credit;
          weekReq += 1;
        }
        if (e.ts && (!lastReq || e.ts > lastReq.ts)) lastReq = { ts: e.ts, model: e.model === '其他' ? null : e.model };
      }
      total += sSum;
      totalReq += ents.length;

      if (!newest || Number(r.updated_at) > Number(newest.updated_at)) newest = r;
    }

    // 清理已从库里消失的会话缓存（防膨胀）
    if (sessionCache.size > seen.size + 32) {
      for (const k of sessionCache.keys()) if (!seen.has(k)) sessionCache.delete(k);
    }
    if (transcriptCache.size > 400) transcriptCache.clear();

    const ctxUsed = newest ? Number(newest.used) || 0 : 0;
    const ctxSize = newest ? Number(newest.size) || 0 : 0;

    // 活动检测：文件 mtime 最大值 + watcher 通知（任务执行中会持续写 jsonl）
    const watchAt = Number(opts && opts.watchAt) || 0;
    const activityAt = Math.max(maxMtime, watchAt);

    const weekDays = days.map((d) => ({
      day: d.label,
      credit: +((byDay[d.key] && byDay[d.key].credit) || 0).toFixed(2),
      reqs: (byDay[d.key] && byDay[d.key].reqs) || 0,
    }));

    return {
      ok: true,
      updatedAt: new Date(now).toISOString(),
      mode: 'per-request',
      today: { credit: +todayCredit.toFixed(2), reqs: todayReq },
      week: { credit: +weekCredit.toFixed(2), reqs: weekReq, days: 7 },
      total: { credit: +total.toFixed(2), reqs: totalReq, sessions: rows.length },
      byModelToday,
      weekDays,
      lastModel: lastReq && lastReq.model ? lastReq.model : null,
      lastReqAt: lastReq ? lastReq.ts : null,
      activityAt: activityAt || null,
      context: {
        used: ctxUsed,
        size: ctxSize,
        pct: ctxSize > 0 ? +((ctxUsed / ctxSize) * 100).toFixed(1) : 0,
      },
    };
  } finally {
    try {
      db.close();
    } catch {
      /* ignore */
    }
  }
}
