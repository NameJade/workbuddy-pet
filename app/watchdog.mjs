// wb-pet 看门狗：由主进程以 detached 子进程拉起（ELECTRON_RUN_AS_NODE 模式）。
// 每 5 秒检查父进程：正常退出（exit.flag 存在）→ 删标记并退出；异常消失 → 重新拉起桌宠后退出。
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

const pid = Number(process.env.WBPET_PID || 0);
const dir = process.env.WBPET_DIR || '';
// exit.flag 与主进程 userData 同目录（WBPET_USERDATA 隔离测试时两者一致，避免误判）
const flagFile = path.join(
  process.env.WBPET_USERDATA || path.join(process.env.APPDATA || '', 'wb-pet'),
  'exit.flag'
);
const logFile = path.join(dir, 'watchdog.log');
const exe = process.execPath; // electron.exe

function log(...a) {
  try {
    fs.appendFileSync(logFile, `[${new Date().toISOString()}] ${a.join(' ')}\n`);
  } catch {
    /* ignore */
  }
}

function parentAlive() {
  if (!pid) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

async function sleep(ms) {
  return new Promise((r) => setTimeout(r, ms));
}

(async () => {
  log('watchdog start, watching pid', pid);
  for (;;) {
    await sleep(5000);
    try {
      if (fs.existsSync(flagFile)) {
        try {
          fs.unlinkSync(flagFile);
        } catch {
          /* ignore */
        }
        log('clean exit detected, watchdog exits');
        return;
      }
      if (!parentAlive()) {
        log('parent gone without exit flag, relaunching');
        const env = { ...process.env };
        delete env.ELECTRON_RUN_AS_NODE;
        const child = spawn(exe, [dir], { detached: true, stdio: 'ignore', env, windowsHide: true });
        child.unref();
        log('relaunched pid', child.pid);
        return; // 新实例会拉起自己的看门狗
      }
    } catch (e) {
      log('loop error', (e && e.message) || e);
    }
  }
})();
