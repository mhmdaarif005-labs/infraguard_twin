#!/usr/bin/env node
// Creates a lightweight Python env with ONLY what the window inference service
// needs (numpy, onnxruntime, pandas) -- no torch/lightgbm/onnxmltools/pyarrow/sklearn.
// Robust on Render: no interactive prompts (--no-input), hard timeouts (never hangs
// the build), installs into a .venv AND the system interpreter, and removes a
// broken .venv so the twin falls back to a working interpreter. Tolerant: if
// Python/venv/pip/network is unavailable it logs a warning and exits 0 so the
// Node service still deploys (ML falls back to heuristic; web stays up).
import { spawnSync } from 'node:child_process';
import { existsSync, rmSync } from 'node:fs';
import path from 'node:path';

const ROOT = process.cwd();
const VENV = path.join(ROOT, '.venv');
const LIGHT_DEPS = ['numpy', 'onnxruntime', 'pandas'];
const isWin = process.platform === 'win32';
const log = (...a) => console.log('[ml-deps]', ...a);
const PIP_TIMEOUT = 240000; // 4 min hard cap so the build can never hang

function run(cmd, args) {
  const r = spawnSync(cmd, args, { encoding: 'utf8', timeout: PIP_TIMEOUT, windowsHide: true });
  if (r.error && r.error.code === 'ETIMEDOUT') return { ok: false, out: 'TIMEOUT' };
  return { ok: r.status === 0, out: `${r.stdout || ''}${r.stderr || ''}` };
}

const pyCandidates = isWin ? ['python', 'py', 'python3'] : ['python3', 'python'];
let py = null;
for (const c of pyCandidates) if (run(c, ['--version']).ok) { py = c; break; }
if (!py) {
  log('WARNING: no Python interpreter found; skipping ML env (ML falls back, service stays up)');
  process.exit(0);
}

const venvBin = path.join(VENV, isWin ? 'Scripts' : 'bin');
const venvPython = path.join(venvBin, isWin ? 'python.exe' : 'python');
const venvPip = path.join(venvBin, isWin ? 'pip.exe' : 'pip');

// Fast path: if the interpreter already has everything, skip pip entirely.
// On a warm local machine this keeps `npm run build` to a single Vite pass;
// on a fresh Render box the check fails and the installs below still run.
const importsOk = run(py, ['-c', 'import numpy, onnxruntime, pandas; print("ok")']);
if (importsOk.ok) {
  log('system interpreter already has numpy, onnxruntime, pandas -- skipping pip installs');
  process.exit(0);
}

let venvOk = false;
if (existsSync(venvPython)) {
  const probe = run(venvPython, ['-c', 'import numpy, onnxruntime, pandas; print("ok")']);
  if (probe.ok) {
    venvOk = true;
    log('.venv already has light ML deps -- reusing');
  }
}
if (!venvOk && !existsSync(venvPython)) {
  log('creating venv .venv ...');
  const cr = run(py, ['-m', 'venv', '.venv']);
  if (!cr.ok) { log('WARNING: venv creation failed:', cr.out.trim().slice(0, 200)); }
}
if (existsSync(venvPython) && !venvOk) {
  log('installing light ML deps into venv (numpy, onnxruntime, pandas) ...');
  const r = run(venvPip, ['install', '--no-input', '--quiet', '--disable-pip-version-check', ...LIGHT_DEPS]);
  if (r.ok) { venvOk = true; log('OK: .venv ready with ' + LIGHT_DEPS.join(', ')); }
  else { log('WARNING: venv pip install failed:', r.out.trim().slice(0, 300)); rmSync(VENV, { recursive: true, force: true }); log('removed broken .venv (will use system interpreter)'); }
}

// The server prefers .venv, so skip the second (slow) system install when the venv works.
// On a fresh Render box this keeps the build inside the timeout instead of paying for two installs.
if (venvOk) {
  log('system interpreter install skipped (using .venv)');
} else {
  // Also install into the system interpreter so the default `python3` works too.
  const sys = run(py, ['-m', 'pip', 'install', '--no-input', '--quiet', '--disable-pip-version-check', ...LIGHT_DEPS]);
  if (sys.ok) log('OK: system interpreter has light ML deps');
  else log('note: system interpreter install skipped/unavailable');
}

// Prefer a functional venv; else system python.
const useVenv = venvOk && existsSync(venvPython);
log(useVenv ? 'RESULT: .venv available (twin will prefer it)' : 'RESULT: no venv; twin will use system python3');
process.exit(0);
