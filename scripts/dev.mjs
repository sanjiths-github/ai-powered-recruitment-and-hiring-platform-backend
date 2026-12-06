// 1. Local development runs the API and its required queue worker together.
import { spawn } from 'node:child_process';
import { fileURLToPath, URL } from 'node:url';
import process from 'node:process';
import console from 'node:console';
const cwd = fileURLToPath(new URL('..', import.meta.url));
const cli = fileURLToPath(new URL('../node_modules/tsx/dist/cli.mjs', import.meta.url));
const children = ['src/server.ts', 'src/workers/main.ts'].map((entry) =>
  spawn(process.execPath, [cli, 'watch', entry], {
    cwd,
    stdio: 'inherit',
    windowsHide: true,
    env: process.env,
  }),
);
let stopping = false;
function stop(code = 0) {
  if (stopping) return;
  stopping = true;
  process.exitCode = code;
  for (const child of children) if (child.exitCode === null) child.kill('SIGTERM');
}
for (const child of children) {
  child.on('error', (error) => {
    console.error('Development service could not start:', error.message);
    stop(1);
  });
  child.on('exit', (code, signal) => {
    if (!stopping) stop(code ?? (signal ? 1 : 0));
  });
}
process.on('SIGINT', () => stop());
process.on('SIGTERM', () => stop());
