// Tests for the automatic-updates setup command and the native helper's protocol.
// The PowerShell parts run where `pwsh` is installed (GitHub's runners have it) and are skipped otherwise.
const { spawnSync } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');
const Store = require('../src/storage.js');

let pass = 0, fail = 0, skipped = 0;
const t = (name, got, want) => { const g = JSON.stringify(got), w = JSON.stringify(want); if (g === w) pass++; else { fail++; console.log('FAIL', name, '\n  got: ', g, '\n  want:', w); } };
const ID = 'nlcdpfemgmemcmfnocalnkaacoefmamh';
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'jotkey-updater-'));
const write = (p, s) => { fs.mkdirSync(path.dirname(p), { recursive: true }); fs.writeFileSync(p, s); };

// A fake Jotkey folder (path has a space) with stub installers that report how they were called.
const ext = path.join(tmp, 'My Tools', 'jotkey');
write(path.join(ext, 'updater', 'install-mac-linux.sh'), 'echo "INSTALL $1 FROM $(cd "$(dirname "$0")/.." && pwd)"\n');
const prefs = (extPath) => JSON.stringify({ extensions: { settings: {
  aaaabbbbccccddddeeeeffffgggghhhh: { path: '/opt/decoy', location: 4 },
  [ID]: { location: 4, manifest: { name: 'Jotkey "x"' }, path: extPath, state: 1 },
} } });

// --- Mac/Linux command: Chrome profile in ~/.config/google-chrome, Jotkey in "Profile 1"
const home = path.join(tmp, 'home');
write(path.join(home, '.config/google-chrome/Default/Secure Preferences'), '{"extensions":{"settings":{}}}');
write(path.join(home, '.config/google-chrome/Profile 1/Preferences'), prefs(ext));
const sh = Store.setupCommand(ID, 'mac');
let r = spawnSync('bash', ['-c', sh], { cwd: '/', env: Object.assign({}, process.env, { HOME: home }) });
t('mac/linux command finds folder', String(r.stdout).trim(), `INSTALL ${ID} FROM ${ext}`);
r = spawnSync('bash', ['-c', sh], { cwd: '/', env: Object.assign({}, process.env, { HOME: path.join(tmp, 'empty') }) });
t('mac/linux command, not found', String(r.stdout).trim(), 'Could not find the Jotkey folder. Reload Jotkey in chrome://extensions, then try again.');
t('bad id rejected', (() => { try { Store.setupCommand('nope', 'mac'); return 'no'; } catch (e) { return 'threw'; } })(), 'threw');

// --- Native helper (bash): ping over Chrome's length-prefixed protocol
const realExt = path.resolve(__dirname, '..');
function talk(cmd, args, action, env) {
  const body = Buffer.from(JSON.stringify({ action }));
  const len = Buffer.alloc(4); len.writeUInt32LE(body.length);
  const out = spawnSync(cmd, args, { input: Buffer.concat([len, body]), env: Object.assign({}, process.env, env) }).stdout;
  if (!out || out.length < 4) return null;
  const n = out.readUInt32LE(0);
  return out.length - 4 === n ? JSON.parse(out.slice(4).toString()) : 'length mismatch';
}
const ping = talk('bash', [path.join(realExt, 'updater/native-host.sh')], 'ping');
t('bash helper ping', ping && [ping.ok, ping.version, ping.folder], [true, require('../manifest.json').version, realExt]);

// --- Windows command and helper, with PowerShell
const pwsh = spawnSync('pwsh', ['-NoProfile', '-Command', '1'], { encoding: 'utf8' });
if (pwsh.status !== 0) {
  skipped += 3;
} else {
  const lad = path.join(tmp, 'LocalAppData');
  const winPath = 'C:\\Users\\Mazen Dahroug\\Tools\\jotkey';
  write(path.join(lad, 'Google/Chrome/User Data/Default/Secure Preferences'), prefs('C:\\Users\\Someone\\decoy'));
  fs.writeFileSync(path.join(lad, 'Google/Chrome/User Data/Default/Secure Preferences'), '{"extensions":{"settings":{"aaaabbbbccccddddeeeeffffgggghhhh":{"path":"C:\\\\x"}}}}');
  write(path.join(lad, 'Google/Chrome/User Data/Profile 1/Secure Preferences'), prefs(winPath));
  const ps = Store.setupCommand(ID, 'windows');
  r = spawnSync('pwsh', ['-NoProfile', '-Command', "function powershell { 'RUN ' + ($args -join '|') }; " + ps], { encoding: 'utf8', env: Object.assign({}, process.env, { LOCALAPPDATA: lad }) });
  t('windows command finds folder', r.stdout.trim(), `RUN -NoProfile|-ExecutionPolicy|Bypass|-File|${winPath}\\updater\\install-windows.ps1|-ExtensionId|${ID}`);
  r = spawnSync('pwsh', ['-NoProfile', '-Command', "function powershell { 'RUN' }; " + ps], { encoding: 'utf8', env: Object.assign({}, process.env, { LOCALAPPDATA: path.join(tmp, 'none') }) });
  t('windows command, not found', r.stdout.trim(), 'Could not find the Jotkey folder. Reload Jotkey in chrome://extensions, then try again.');
  const wping = talk('pwsh', ['-NoProfile', '-NonInteractive', '-File', path.join(realExt, 'updater/native-host.ps1')], 'ping');
  t('powershell helper ping', wping && [wping.ok, wping.version, wping.os], [true, require('../manifest.json').version, 'windows']);
}

fs.rmSync(tmp, { recursive: true, force: true });
console.log(`${pass} passed, ${fail} failed${skipped ? `, ${skipped} skipped (no pwsh)` : ''}`);
process.exit(fail ? 1 : 0);
