import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import net from 'node:net';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { setTimeout } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { resolvePort } from '../dev-server-utils.mjs';

const listen = (port, host) =>
  new Promise((resolve, reject) => {
    const server = net.createServer();
    server.once('error', reject);
    server.listen(port, host, () => resolve(server));
  });

const processExists = (pid) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return error.code !== 'ESRCH';
  }
};

const holdPort = async (t, host) => {
  let holder = await listen(0, host);
  // Leave room above the held port so the probe never walks past 65535.
  while (holder.address().port > 65000) {
    await new Promise((resolve) => holder.close(resolve));
    holder = await listen(0, host);
  }
  t.after(() => holder.close());
  return holder.address().port;
};

test('resolvePort skips a port already bound on the host Vite will use', async (t) => {
  const busyPort = await holdPort(t, '127.0.0.1');

  assert.notEqual(await resolvePort(busyPort, '127.0.0.1'), busyPort);
});

test('resolvePort skips a port held on the wildcard address by a default listen', async (t) => {
  const busyPort = await holdPort(t, undefined);

  assert.notEqual(await resolvePort(busyPort, '127.0.0.1'), busyPort);
});

const directServer = `
const { writeFileSync } = require('node:fs');
writeFileSync(process.env.SERVER_PID_FILE, String(process.pid));
setInterval(() => {}, 1000);
`;

// Like portless 0.11: the server runs in its own process group, and only
// SIGINT and SIGTERM stop it. Its setup commands need no actual network proxy.
const portlessLikeChild = `
const { spawn } = require('node:child_process');
const { writeFileSync } = require('node:fs');
if (['proxy', 'list'].includes(process.argv[2])) process.exit(0);
const server = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { stdio: 'ignore', detached: true });
for (const [signal, number] of [['SIGINT', 2], ['SIGTERM', 15]]) {
  process.on(signal, () => {
    process.kill(-server.pid, signal);
    process.exit(128 + number);
  });
}
writeFileSync(process.env.SERVER_PID_FILE, String(server.pid));
`;

const signalCases = [
  { binary: 'vite', target: 'launcher', signal: 'SIGTERM', exit: { code: null, signal: 'SIGTERM' } },
  { binary: 'vite', target: 'launcher', signal: 'SIGHUP', exit: { code: null, signal: 'SIGTERM' } },
  { binary: 'portless', target: 'launcher', signal: 'SIGTERM', exit: { code: 143, signal: null } },
  { binary: 'portless', target: 'launcher', signal: 'SIGHUP', exit: { code: 143, signal: null } },
  { binary: 'portless', target: 'group', signal: 'SIGHUP', exit: { code: 143, signal: null } },
  { binary: 'portless', target: 'group', signal: 'SIGINT', exit: { code: 130, signal: null } },
  { binary: 'portless', target: 'group', signal: 'SIGTERM', exit: { code: 143, signal: null } },
];

for (const { binary, target, signal, exit } of signalCases) {
  test(`start-dev stops the ${binary} server when its ${target} receives ${signal}`, async (t) => {
    const root = mkdtempSync(path.join(tmpdir(), 'dev-server-test-'));
    t.after(() => rmSync(root, { recursive: true, force: true }));
    const pidFile = path.join(root, 'server.pid');
    const bin = path.join(root, 'node_modules', '.bin');
    mkdirSync(bin, { recursive: true });
    writeFileSync(path.join(bin, binary), `#!/usr/bin/env node\n${binary === 'vite' ? directServer : portlessLikeChild}`, { mode: 0o755 });
    const launcher = spawn(process.execPath, [fileURLToPath(new URL('../start-dev.js', import.meta.url))], {
      cwd: root,
      stdio: 'ignore',
      detached: true,
      env: { ...process.env, PORTLESS: binary === 'vite' ? '0' : '1', BROWSER: 'none', SERVER_PID_FILE: pidFile },
    });
    const exited = new Promise((resolve) => launcher.on('close', (code, closeSignal) => resolve({ code, signal: closeSignal })));
    t.after(() => launcher.kill('SIGKILL'));

    let serverPid = 0;
    for (let attempt = 0; attempt < 300 && !serverPid; attempt += 1) {
      if (existsSync(pidFile)) serverPid = Number(readFileSync(pidFile, 'utf8'));
      if (!serverPid) await setTimeout(10);
    }
    assert.ok(serverPid > 0, 'the child never reported its server PID');
    t.after(() => {
      if (processExists(serverPid)) process.kill(serverPid, 'SIGKILL');
    });

    process.kill(target === 'group' ? -launcher.pid : launcher.pid, signal);
    const launcherExit = await exited;
    for (let attempt = 0; attempt < 200 && processExists(serverPid); attempt += 1) await setTimeout(10);
    assert.equal(processExists(serverPid), false, 'the server outlived its launcher');
    assert.deepEqual(launcherExit, exit);
  });
}
