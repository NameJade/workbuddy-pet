import assert from 'node:assert/strict';
import { createLobby, joinLobby, setLobbyLogger } from '../app/lobby.mjs';

setLobbyLogger((...args) => console.log('[lobby]', ...args));

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
async function waitFor(fn, label, timeout = 8000) {
  const started = Date.now();
  while (Date.now() - started < timeout) {
    try {
      const value = fn();
      if (value) return value;
    } catch {
      // keep waiting
    }
    await sleep(50);
  }
  throw new Error('timeout: ' + label);
}

const hostUpdates = [];
const guestUpdates = [];
const hostChats = [];
const guestChats = [];

let host;
let guest;
try {
  host = createLobby({
    nick: '房主甲',
    onUpdate: (s) => hostUpdates.push(s),
    onChat: (m) => hostChats.push(m),
  });
  await waitFor(() => hostUpdates.some((s) => s.state === 'hosting') && host.port, 'host ready');
  await sleep(200);

  guest = joinLobby({
    code: host.code,
    nick: '玩家乙',
    endpoint: { host: '127.0.0.1', port: host.port },
    onUpdate: (s) => guestUpdates.push(s),
    onChat: (m) => guestChats.push(m),
  });
  await waitFor(() => guestUpdates.some((s) => s.state === 'joined'), 'guest joined');
  await waitFor(() => hostUpdates.at(-1)?.players?.length === 2, 'host sees guest');

  const hostRename = host.rename('新房主');
  assert.equal(hostRename.ok, true);
  await waitFor(
    () => guestUpdates.at(-1)?.players?.some((p) => p.id === 'host' && p.nick === '新房主'),
    'guest sees host rename'
  );

  const guestRename = guest.rename('新玩家');
  assert.equal(guestRename.ok, true);
  await waitFor(
    () => hostUpdates.at(-1)?.players?.some((p) => p.nick === '新玩家'),
    'host sees guest rename'
  );
  await waitFor(
    () => guestUpdates.at(-1)?.players?.some((p) => p.id === guestUpdates.at(-1)?.id && p.nick === '新玩家'),
    'guest sees own rename'
  );

  guest.rename('新房主');
  await waitFor(
    () => guestUpdates.at(-1)?.error?.includes('已被使用'),
    'duplicate nickname rejected'
  );

  host.sendChat('text', '改名后发言');
  await waitFor(() => guestChats.some((m) => m.nick === '新房主' && m.data === '改名后发言'), 'host chat nick');
  guest.sendChat('text', '成员改名后发言');
  await waitFor(() => hostChats.some((m) => m.nick === '新玩家' && m.data === '成员改名后发言'), 'guest chat nick');

  console.log('lobby rename test: OK');
} finally {
  if (guest) guest.stop();
  if (host) host.stop();
}
