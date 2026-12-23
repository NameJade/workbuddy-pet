// 联机大厅（局域网 P2P）：UDP 广播发现 + TCP JSON 行协议，无服务器、无凭证、无外部依赖。
//
// 角色：
// - 房主（host）：创建大厅得到 6 位大厅码；TCP 随机端口监听；UDP 39324 被动响应
//   加入者的 discover 探测（单播应答 found）；维护玩家表，加入/离开/掉线时
//   向所有人全量推送 roster。
// - 加入者（guest）：输入大厅码 → 用随机源端口周期广播 discover{code} → 收到
//   房主单播应答 → 连 TCP → join → 收 welcome（含名单）→ 之后收 roster 推送。
//   （加入者不占用固定端口，多个加入者互不冲突；仅房主占用 UDP 39324）
//
// 心跳与容错：
// - guest 每 5s 发 ping；host 10s 没收到某连接的任何消息 → 判掉线踢出；
//   guest 12s 没收到 host 任何消息 → 判定大厅解散。
// - host 关闭/解散 → 给所有 guest 发 bye 后断开；guest 收 bye 或连接断开 → 回到空闲。
//
// 协议（每条一行 JSON + '\n'，仅房主接受连接）：
//   c→h: {"t":"join","nick":..} / {"t":"rename","nick":..} / {"t":"ping"} / {"t":"leave"}
//        （UDP 探测：c 广播 {"t":"discover","code":..}，code 可为 "*" 扫描全部大厅，h 单播回 {"t":"found",...}）
//   h→c: {"t":"welcome","id":..,"code":..,"players":[..]} / {"t":"roster","players":[..]}
//        {"t":"rename-ack","ok":..,"nick":..,"msg":..} / {"t":"pong"} / {"t":"deny","msg":..} / {"t":"bye","msg":..}
//        {"t":"chat","id":..,"nick":..,"kind":"emoji"|"text","data":..}  ← 房主转发给除发送者外的所有人
import net from 'node:net';
import dgram from 'node:dgram';
import crypto from 'node:crypto';

const UDP_PORT = 39324; // 发现应答端口（host 监听；guest 随机源端口探测）
// 发现端口池：host 依次尝试占用其中之一，guest 向全部端口广播探测。
// 这样同机开多个桌宠实例（或端口被别的程序占用）时，发现依然可用。
const UDP_PORTS = [39324, 39325, 39326, 39327, 39328];
const PING_MS = 5000;
const KICK_MS = 10000; // host：超过该时长无消息 → 踢
const DEAD_MS = 12000; // guest：超过该时长无 host 消息 → 判解散
const FIND_MS = 6000; // guest：UDP 找大厅超时
const SCAN_MS = 2000; // 扫描附近大厅的收集窗口
const CONNECT_MS = 4000;
const MAX_PLAYERS = 8; // 含房主
const NICK_MAX = 20;
const TEXT_MAX = 60; // 文字消息上限
const EMOJI_MAX = 16; // 表情字符上限（emoji 可能占多个 UTF-16 码元）

const CODE_CHARS = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789'; // 去掉易混淆的 I L O 0 1

function genCode() {
  const bytes = crypto.randomBytes(6);
  let s = '';
  for (let i = 0; i < 6; i++) s += CODE_CHARS[bytes[i] % CODE_CHARS.length];
  return s;
}

function cleanNick(n) {
  return String(n || '').replace(/[\r\n\t]/g, ' ').trim().slice(0, NICK_MAX);
}

// ---------- 房主 ----------
export function createLobby({ nick, onUpdate, onChat }) {
  const code = genCode();
  let udp = null;
  let server = null;
  let tcpPort = 0;
  let kickTimer = null;
  let closed = false;

  const chatEmit = (msg) => {
    if (closed || typeof onChat !== 'function') return;
    try {
      onChat(msg);
    } catch {
      /* ignore */
    }
  };
  let udpPort = 0;

  // id -> {id, nick, host, since, socket, lastSeen}
  const players = new Map();
  players.set('host', { id: 'host', nick: cleanNick(nick) || '房主', host: true, since: Date.now(), socket: null, lastSeen: 0 });

  const roster = () =>
    [...players.values()].map((p) => ({ id: p.id, nick: p.nick, host: p.host, since: p.since }));

  const emit = (patch) => {
    if (closed) return;
    onUpdate({ state: 'hosting', id: 'host', code, players: roster(), ...patch });
  };

  const sendLine = (sock, obj) => {
    try {
      sock.write(JSON.stringify(obj) + '\n');
    } catch {
      /* ignore */
    }
  };

  function broadcastRoster() {
    for (const p of players.values()) {
      if (p.socket) sendLine(p.socket, { t: 'roster', players: roster() });
    }
  }

  // 房主发出的互动消息：本机显示 + 广播给所有成员
  function hostSendChat(kind, data) {
    const msg = { t: 'chat', id: 'host', nick: players.get('host').nick, kind, data };
    for (const p of players.values()) {
      if (p.socket) sendLine(p.socket, msg);
    }
    chatEmit(msg);
  }

  // 房主改名：更新本机玩家并广播最新名单
  function hostRenameNick(raw) {
    const n = cleanNick(raw);
    if (!n) return { ok: false, msg: '昵称不能为空' };
    const dup = [...players.values()].find((p) => p.id !== 'host' && p.nick === n);
    if (dup) return { ok: false, msg: `昵称「${n}」已被使用，换一个试试` };
    const p = players.get('host');
    const old = p.nick;
    p.nick = n;
    emit();
    broadcastRoster();
    logLocal(`lobby: host rename ${old} -> ${n}`);
    return { ok: true, nick: n };
  }

  function removePlayer(id, reason) {
    const p = players.get(id);
    if (!p) return;
    players.delete(id);
    if (p.socket) {
      try {
        p.socket.destroy();
      } catch {
        /* ignore */
      }
    }
    logLocal(`lobby: left ${p.nick} (${reason || 'disconnected'}), ${players.size} in room`);
    emit();
    broadcastRoster();
  }

  function startServer() {
    return new Promise((resolve, reject) => {
      server = net.createServer((sock) => {
        let buf = Buffer.alloc(0);
        let joined = null; // 该连接对应 players 里的 id

        sock.on('data', (chunk) => {
          buf = Buffer.concat([buf, chunk]);
          let idx;
          while ((idx = buf.indexOf(10)) !== -1) {
            const line = buf.subarray(0, idx);
            buf = buf.subarray(idx + 1);
            if (!line.length) continue;
            let m;
            try {
              m = JSON.parse(line.toString('utf8'));
            } catch {
              continue;
            }
            if (!m || typeof m !== 'object') continue;
            if (joined) {
              const p = players.get(joined);
              if (p) p.lastSeen = Date.now();
            }
            if (m.t === 'join') {
              const n = cleanNick(m.nick);
              if (joined) {
                // 同一连接重复 join：幂等，重发 welcome
                sendLine(sock, { t: 'welcome', id: joined, code, players: roster() });
                continue;
              }
              if (!n) {
                sendLine(sock, { t: 'deny', msg: '昵称不能为空' });
                continue;
              }
              if (players.size >= MAX_PLAYERS) {
                sendLine(sock, { t: 'deny', msg: `大厅已满（${MAX_PLAYERS} 人）` });
                continue;
              }
              const dup = [...players.values()].find((p) => p.nick === n);
              if (dup) {
                sendLine(sock, { t: 'deny', msg: `昵称「${n}」已被使用，换一个试试` });
                continue;
              }
              const id = 'g' + crypto.randomBytes(4).toString('hex');
              players.set(id, { id, nick: n, host: false, since: Date.now(), socket: sock, lastSeen: Date.now() });
              joined = id;
              sendLine(sock, { t: 'welcome', id, code, players: roster() });
              logLocal(`lobby: join ${n}, ${players.size} in room`);
              emit();
              broadcastRoster();
            } else if (m.t === 'ping') {
              // 回 pong：加入者靠收到的任何消息刷新"房主存活"判定
              sendLine(sock, { t: 'pong' });
            } else if (m.t === 'rename' && joined) {
              const p = players.get(joined);
              const n = cleanNick(m.nick);
              if (!p) continue;
              if (!n) {
                sendLine(sock, { t: 'rename-ack', ok: false, msg: '昵称不能为空' });
                continue;
              }
              const dup = [...players.values()].find((q) => q.id !== joined && q.nick === n);
              if (dup) {
                sendLine(sock, { t: 'rename-ack', ok: false, msg: `昵称「${n}」已被使用，换一个试试` });
                continue;
              }
              const old = p.nick;
              p.nick = n;
              sendLine(sock, { t: 'rename-ack', ok: true, nick: n });
              emit();
              broadcastRoster();
              logLocal(`lobby: ${old} -> ${n}`);
            } else if (m.t === 'chat' && joined) {
              // 成员发言：房主本机显示 + 转发给除发送者外的所有人
              const p = players.get(joined);
              if (p) {
                const kind =
                  m.kind === 'emoji' ? 'emoji' : m.kind === 'typing' ? 'typing' : 'text';
                const data =
                  kind === 'typing'
                    ? m.data === '1'
                      ? '1'
                      : '0'
                    : kind === 'emoji'
                      ? String(m.data || '').slice(0, EMOJI_MAX)
                      : cleanNick(m.data).slice(0, TEXT_MAX);
                if (data) {
                  const msg = { t: 'chat', id: joined, nick: p.nick, kind, data };
                  for (const q of players.values()) {
                    if (q.socket && q.id !== joined) sendLine(q.socket, msg);
                  }
                  chatEmit(msg);
                }
              }
            } else if (m.t === 'leave') {
              if (joined) removePlayer(joined, 'leave');
              try {
                sock.end();
              } catch {
                /* ignore */
              }
            }
            // 其他消息（ping 等）已在上面刷新 lastSeen
          }
        });

        sock.on('close', () => {
          if (joined) removePlayer(joined, 'connection closed');
        });
        sock.on('error', () => {
          if (joined) removePlayer(joined, 'socket error');
        });
      });

      server.on('error', reject);
      server.listen(0, '0.0.0.0', () => resolve(server.address().port));
    });
  }

  function startDiscovery(port) {
    // 依次尝试发现端口池；全部占用时降级为"仅 TCP 直连"（仍可凭邀请码加入）
    const attempt = (idx) => {
      if (idx >= UDP_PORTS.length) {
        logLocal('lobby: discovery unavailable (all udp ports busy), TCP 直连仍可用');
        return;
      }
      const s = dgram.createSocket('udp4');
      let bound = false;
      s.on('error', (e) => {
        if (bound) {
          logLocal('lobby: discovery socket error - ' + ((e && e.message) || e));
          return;
        }
        logLocal(`lobby: discovery bind failed on udp/${UDP_PORTS[idx]} - ${((e && e.message) || e)}`);
        try {
          s.close();
        } catch {
          /* ignore */
        }
        attempt(idx + 1);
      });
      s.bind({ port: UDP_PORTS[idx], reuseAddr: true }, () => {
        bound = true;
        udp = s;
        logLocal('lobby: discovery listening udp/' + UDP_PORTS[idx]);
        s.on('message', (buf, rinfo) => {
          let m;
          try {
            m = JSON.parse(buf.toString('utf8'));
          } catch {
            return;
          }
          if (m && m.t === 'discover' && (m.code === code || m.code === '*')) {
            const reply = Buffer.from(
              JSON.stringify({ t: 'found', code, port, nick: players.get('host').nick, count: players.size })
            );
            try {
              s.send(reply, rinfo.port, rinfo.address);
            } catch {
              /* ignore */
            }
          }
        });
      });
    };
    attempt(0);
  }

  (async () => {
    try {
      const port = await startServer();
      tcpPort = port;
      startDiscovery(port);
      kickTimer = setInterval(() => {
        const now = Date.now();
        for (const p of [...players.values()]) {
          if (p.host) continue;
          if (p.lastSeen && now - p.lastSeen > KICK_MS) removePlayer(p.id, 'timeout');
        }
      }, PING_MS);
      logLocal(`lobby: hosting ${code} on tcp/${port}`);
      emit();
    } catch (e) {
      emit({ state: 'idle', error: '创建大厅失败：' + ((e && e.message) || e) });
      closed = true;
    }
  })();

  return {
    role: 'host',
    code,
    get port() { return tcpPort; },
    sendChat: hostSendChat,
    rename: hostRenameNick,
    stop() {
    if (closed) return;
    closed = true;
    if (kickTimer) clearInterval(kickTimer);
      // 通知所有加入者：大厅解散
      for (const p of [...players.values()]) {
        if (p.socket) {
          sendLine(p.socket, { t: 'bye', msg: '房主已解散大厅' });
          try {
            p.socket.destroy();
          } catch {
            /* ignore */
          }
        }
      }
      try {
        if (server) server.close();
      } catch {
        /* ignore */
      }
      try {
        if (udp) udp.close();
      } catch {
        /* ignore */
      }
      players.clear();
      emit({ state: 'idle' });
    },
  };
}

// ---------- 加入者 ----------
export function joinLobby({ code, nick, onUpdate, onChat, endpoint }) {
  code = String(code || '').trim().toUpperCase();
  nick = cleanNick(nick) || '玩家';
  let udp = null;
  let sock = null;
  let findTimer = null;
  let probeTimer = null;
  let pingTimer = null;
  let deadTimer = null;
  let closed = false;
  let myId = null;
  let lastRoster = [];
  let lastMsgAt = Date.now();

  const chatEmit = (msg) => {
    if (closed || typeof onChat !== 'function') return;
    try {
      onChat(msg);
    } catch {
      /* ignore */
    }
  };

  const emit = (patch) => {
    if (closed) return;
    onUpdate({ state: 'joined', id: myId, code, players: lastRoster, ...patch });
  };

  function stopInternal() {
    if (closed) return;
    closed = true;
    if (findTimer) clearTimeout(findTimer);
    if (probeTimer) clearInterval(probeTimer);
    if (pingTimer) clearInterval(pingTimer);
    if (deadTimer) clearInterval(deadTimer);
    try {
      if (sock) sock.destroy();
    } catch {
      /* ignore */
    }
    try {
      if (udp) udp.close();
    } catch {
      /* ignore */
    }
  }

  function fail(msg) {
    stopInternal();
    onUpdate({ state: 'idle', code: null, players: [], error: msg });
    logLocal('lobby: join failed - ' + msg);
  }

  function connect(port, hostIp) {
    sock = net.connect({ host: hostIp, port });
    sock.setTimeout(CONNECT_MS, () => {
      if (!closed && !myId) fail('连接房主超时');
    });

    let buf = Buffer.alloc(0);
    sock.on('data', (chunk) => {
      lastMsgAt = Date.now();
      buf = Buffer.concat([buf, chunk]);
      let idx;
      while ((idx = buf.indexOf(10)) !== -1) {
        const line = buf.subarray(0, idx);
        buf = buf.subarray(idx + 1);
        if (!line.length) continue;
        let m;
        try {
          m = JSON.parse(line.toString('utf8'));
        } catch {
          continue;
        }
        if (!m || typeof m !== 'object') continue;
        if (m.t === 'welcome') {
          myId = m.id;
          lastRoster = Array.isArray(m.players) ? m.players : [];
          sock.setTimeout(0);
          logLocal(`lobby: joined ${m.code || code}, ${lastRoster.length} in room`);
          emit();
        } else if (m.t === 'roster') {
          lastRoster = Array.isArray(m.players) ? m.players : [];
          emit();
        } else if (m.t === 'rename-ack') {
          if (m.ok) {
            nick = cleanNick(m.nick) || nick;
            lastRoster = lastRoster.map((p) => (p.id === myId ? { ...p, nick } : p));
            emit();
          } else {
            emit({ error: m.msg || '昵称修改失败' });
          }
        } else if (m.t === 'chat') {
          // 房主转发的互动消息（已排除发送者回环）
          const kind = m.kind === 'emoji' ? 'emoji' : m.kind === 'typing' ? 'typing' : 'text';
          chatEmit({ id: m.id, nick: m.nick, kind, data: m.data });
        } else if (m.t === 'deny') {
          fail(m.msg || '加入被拒绝');
          return;
        } else if (m.t === 'bye') {
          fail(m.msg || '房主已解散大厅');
          return;
        }
      }
    });
    sock.on('connect', () => {
      // UDP 匹配到广播即可连接；join 带昵称，等待 welcome/roster
      sock.write(JSON.stringify({ t: 'join', nick: cleanNick(nick) || '玩家' }) + '\n');
      pingTimer = setInterval(() => {
        try {
          sock.write(JSON.stringify({ t: 'ping' }) + '\n');
        } catch {
          /* ignore */
        }
      }, PING_MS);
      deadTimer = setInterval(() => {
        if (Date.now() - lastMsgAt > DEAD_MS) {
          fail('与房主失去连接，大厅已解散');
        }
      }, PING_MS);
    });
    sock.on('error', (e) => {
      if (!closed && !myId) fail('连接失败：' + ((e && e.message) || e));
    });
    sock.on('close', () => {
      if (!closed) fail('与房主的连接已断开');
    });
  }

  const handle = { role: 'guest', code, sendChat: guestSendChat, rename: guestRenameNick, stop: stopInternal };

  // 测试/内网直连兜底：已知房主地址时跳过 UDP 发现
  if (endpoint && endpoint.port) {
    connect(Number(endpoint.port), endpoint.host || '127.0.0.1');
    return handle;
  }

  if (!code) {
    fail('请输入大厅码');
    return handle;
  }

  // 1) 随机源端口广播探测（不占固定端口，多个加入者互不冲突），房主单播应答
  udp = dgram.createSocket('udp4');
  udp.on('message', (buf, rinfo) => {
    if (sock || closed) return; // 已在连接/已结束
    let m;
    try {
      m = JSON.parse(buf.toString('utf8'));
    } catch {
      return;
    }
    if (m && m.t === 'found' && m.code === code) {
      logLocal(`lobby: found ${code} at ${rinfo.address}:${m.port}`);
      try {
        udp.close(); // 找到了，停掉探测
      } catch {
        /* ignore */
      }
      udp = null;
      if (probeTimer) {
        clearInterval(probeTimer);
        probeTimer = null;
      }
      connect(m.port, rinfo.address);
    }
  });
  udp.on('error', (e) => {
    fail('本地发现服务启动失败：' + ((e && e.message) || e));
  });
  udp.bind(() => {
    try {
      udp.setBroadcast(true);
    } catch {
      /* ignore */
    }
    logLocal('lobby: probing for ' + code);
    probeTimer = setInterval(() => {
      if (sock || closed || !udp) return;
      const msg = Buffer.from(JSON.stringify({ t: 'discover', code }));
      for (const p of UDP_PORTS) {
        try {
          udp.send(msg, p, '255.255.255.255');
        } catch {
          /* ignore */
        }
      }
    }, 1500);
  });

  // 2) 超时兜底
  findTimer = setTimeout(() => {
    if (!sock && !closed) fail(`未找到大厅 ${code}（确认房主已创建大厅、且双方在同一网络）`);
  }, FIND_MS);

  // 成员发出的互动消息：本机显示 + 发给房主（由房主转发他人）
  function guestSendChat(kind, data) {
    if (!sock || closed) return;
    try {
      sock.write(JSON.stringify({ t: 'chat', kind, data }) + '\n');
      chatEmit({ id: myId, nick, kind, data });
    } catch {
      /* ignore */
    }
  }

  function guestRenameNick(raw) {
    const n = cleanNick(raw);
    if (!n) return { ok: false, msg: '昵称不能为空' };
    if (!sock || closed || !myId) return { ok: false, msg: '尚未加入大厅' };
    try {
      sock.write(JSON.stringify({ t: 'rename', nick: n }) + '\n');
      return { ok: true, pending: true };
    } catch {
      return { ok: false, msg: '发送失败，请稍后重试' };
    }
  }

  return handle;
}

// ---------- 公共 ----------
// 当前活跃大厅（host 或 guest 二选一；重复创建/加入时先停旧的）
let active = null;

export function stopLobby() {
  if (active) {
    const a = active;
    active = null;
    a.stop();
    return true;
  }
  return false;
}

export function hostLobby(opts) {
  stopLobby();
  active = createLobby(opts);
  return active;
}

export function guestJoin(opts) {
  stopLobby();
  active = joinLobby(opts);
  return active;
}

export function lobbyActive() {
  return active;
}

// 发送互动消息（表情/文字）到当前大厅；未在大厅时返回 false
export function sendLobbyChat(kind, data) {
  if (!active || typeof active.sendChat !== 'function') return false;
  active.sendChat(kind, data);
  return true;
}

// 修改当前大厅中的昵称；未在大厅时返回 false
export function renameLobbyNick(nick) {
  if (!active || typeof active.rename !== 'function') return false;
  return active.rename(nick);
}

// 扫描附近（同一局域网）已创建的大厅：广播通配 discover，收集 2s 内的应答。
// 返回 [{code, nick, count, host}]；不加入任何大厅，不影响当前状态。
export function scanLobbies() {
  return new Promise((resolve) => {
    const found = new Map();
    const udp = dgram.createSocket('udp4');
    let done = false;
    const finish = () => {
      if (done) return;
      done = true;
      try {
        udp.close();
      } catch {
        /* ignore */
      }
      resolve([...found.values()]);
    };
    udp.on('error', () => finish());
    udp.on('message', (buf, rinfo) => {
      let m;
      try {
        m = JSON.parse(buf.toString('utf8'));
      } catch {
        return;
      }
      if (m && m.t === 'found' && m.code) {
        found.set(m.code + '@' + rinfo.address, {
          code: m.code,
          nick: String(m.nick || '房主').slice(0, NICK_MAX),
          count: Number(m.count) || 1,
          host: rinfo.address,
        });
      }
    });
    udp.bind(() => {
      try {
        udp.setBroadcast(true);
      } catch {
        /* ignore */
      }
      const probe = Buffer.from(JSON.stringify({ t: 'discover', code: '*' }));
      let n = 0;
      const iv = setInterval(() => {
        if (done) {
          clearInterval(iv);
          return;
        }
        for (const p of UDP_PORTS) {
          try {
            udp.send(probe, p, '255.255.255.255');
          } catch {
            /* ignore */
          }
        }
        if (++n >= 3) {
          clearInterval(iv);
          setTimeout(finish, SCAN_MS);
        }
      }, 600);
    });
    // 兜底：bind 失败或事件不触发时也要结束
    setTimeout(finish, FIND_MS);
  });
}

// 独立测试/隔离运行时的本地日志兜底（main.js 未注入时）
let logFn = null;
export function setLobbyLogger(fn) {
  logFn = fn;
}
function logLocal(...args) {
  if (logFn) logFn(...args);
}
