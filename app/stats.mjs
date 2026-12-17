// 本地统计：只读打开 ~/.workbuddy/workbuddy.db 的 session_usage 表（不写库、不联网、不需凭证）
// 口径：
//   - 消耗积分 = 各会话 credit_json（requestId -> 积分）求和
//   - 归日：优先用会话记录（transcript）里每个请求的实际时间戳精确归日；
//     找不到记录的会话退化为按会话 updated_at 归日（最后更新日）
//   - 同时提取每次请求的模型名，用于"今日消耗构成"
import { DatabaseSync } from 'node:sqlite';
import path from 'node:path';
import os from 'node:os';
import fs from 'node:fs';

const DB_PATH = path.join(os.homedir(), '.workbuddy', 'workbuddy.db');
const PROJECTS_DIR = path.join(os.homedir(), '.workbuddy', 'projects');

// 会话记录缓存：sid -> { mtime, map: Map(requestId -> {ts, model}) }
const transcriptCache = new Map();

const pad = (n) => String(n).padStart(2, '0');
const dayKey = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;

// 扫描 projects 目录，建立 sessionId -> transcript 文件路径映射
function listTranscripts() {
  const out = new Map();
  let dirs = [];
  try {
    dirs = fs.readdirSync(PROJECTS_DIR, { withFileTypes: true }).filter((e) => e.isDirectory());
  } catch {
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
  return out;
}

// 解析一个 transcript，提取 conversationRequestId -> { ts, model }（取请求首条记录）
function parseTranscript(sid, file, wanted) {
  let st;
  try {
    st = fs.statSync(file);
  } catch {
    return null;
  }
  const mtime = st.mtimeMs;
  const cached = transcriptCache.get(sid);
  if (cached && cached.mtime === mtime) return cached;

  const needTs = new Set(wanted); // 还没定位到时间的 key
  const needModel = new Set(); // 有时间但还没拿到模型的 key
  const map = cached ? new Map(cached.map) : new Map();
  for (const k of map.keys()) needTs.delete(k);

  try {
    const data = fs.readFileSync(file, 'utf8');
    for (const line of data.split('\n')) {
      if (!line) continue;
      const hitTs = [];
      const hitModel = [];
      for (const k of needTs) if (line.includes(k)) hitTs.push(k);
      for (const k of needModel) if (line.includes(k)) hitModel.push(k);
      if (!hitTs.length && !hitModel.length) continue;

      let ts = null;
      let model = null;
      try {
        const d = JSON.parse(line);
        const t = Number(d.timestamp);
        if (t > 0) ts = t;
        const pd = d.providerData || {};
        model = pd.model || pd.requestModelId || pd.requestModelName || null;

        for (const k of hitTs) {
          // 首条 message/user 行的时间最接近请求发生时刻
          if (ts != null && (d.type === 'message' || d.type === 'user')) {
            map.set(k, { ts, model: model || null });
            needTs.delete(k);
            if (!model) needModel.add(k);
          } else if (ts != null && model) {
            // 兜底：没等到 message 行但有模型信息
            map.set(k, { ts, model });
            needTs.delete(k);
          }
        }
        // 有时间但缺模型的 key：从后续 reasoning/assistant 行补齐
        for (const k of hitModel) {
          const e = map.get(k);
          if (e && !e.model && model) {
            e.model = model;
            needModel.delete(k);
          }
        }
      } catch {
        /* 坏行跳过 */
      }
      if (!needTs.size && !needModel.size) break;
    }
  } catch {
    /* 读不到就退化为 updated_at 口径 */
  }
  const entry = { mtime, map, done: needTs.size === 0 && needModel.size === 0 };
  if (transcriptCache.size > 400) transcriptCache.clear(); // 防膨胀
  transcriptCache.set(sid, entry);
  return entry;
}

export function readStats() {
  if (!fs.existsSync(DB_PATH)) throw new Error('找不到数据库: ' + DB_PATH);
  const db = new DatabaseSync(DB_PATH, { readOnly: true });
  try {
    const rows = db
      .prepare('select session_id, used, size, updated_at, credit_json from session_usage')
      .all();

    // 只为有 credit 的会话找 transcript；transcript 列表同时用于活动检测
    const withCredit = rows.filter((r) => r.credit_json && r.credit_json.length > 4);
    let tmap = new Map();
    if (rows.length) {
      tmap = listTranscripts();
    }

    const today = new Date();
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
    let lastReq = null; // 全局最近一次请求 { ts, model }，用于按模型自动换角色
    const byModelToday = {}; // model -> { reqs, credit }
    const byDay = {}; // dayKey -> { credit, reqs }

    for (const r of rows) {
      let map = {};
      try {
        map = JSON.parse(r.credit_json || '{}');
      } catch {
        /* 坏数据跳过 */
      }
      const keys = Object.keys(map);
      const sum = keys.reduce((a, k) => a + (Number(map[k]) || 0), 0);

      total += sum;
      totalReq += keys.length;

      const fallbackDay = dayKey(new Date(Number(r.updated_at) || 0));

      // 每个请求的日期+模型：优先 transcript
      let entry = null;
      if (keys.length && tmap.has(r.session_id)) {
        entry = parseTranscript(r.session_id, tmap.get(r.session_id), keys);
      }

      for (const k of keys) {
        const credit = Number(map[k]) || 0;
        let key = fallbackDay;
        let model = '其他';
        const hit = entry && entry.map.get(k);
        if (hit) {
          key = dayKey(new Date(hit.ts));
          if (hit.model) model = hit.model;
          if (!lastReq || hit.ts > lastReq.ts) lastReq = hit;
        }
        byDay[key] = byDay[key] || { credit: 0, reqs: 0 };
        byDay[key].credit += credit;
        byDay[key].reqs += 1;

        if (key === todayKey) {
          todayCredit += credit;
          todayReq += 1;
          byModelToday[model] = byModelToday[model] || { reqs: 0, credit: 0 };
          byModelToday[model].reqs += 1;
          byModelToday[model].credit += credit;
        }
        if (key >= sinceKey && key <= todayKey) {
          weekCredit += credit;
          weekReq += 1;
        }
      }

      if (!newest || Number(r.updated_at) > Number(newest.updated_at)) newest = r;
    }

    const ctxUsed = newest ? Number(newest.used) || 0 : 0;
    const ctxSize = newest ? Number(newest.size) || 0 : 0;

    // 活动检测：最近一次 transcript 写入时间（任务执行中会持续写 jsonl）
    let activityAt = 0;
    for (const f of tmap.values()) {
      try {
        const st = fs.statSync(f);
        if (st.mtimeMs > activityAt) activityAt = st.mtimeMs;
      } catch {
        /* ignore */
      }
    }

    const weekDays = days.map((d) => ({
      day: d.label,
      credit: +((byDay[d.key] && byDay[d.key].credit) || 0).toFixed(2),
      reqs: (byDay[d.key] && byDay[d.key].reqs) || 0,
    }));

    return {
      ok: true,
      updatedAt: new Date().toISOString(),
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
