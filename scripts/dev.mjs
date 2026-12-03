// Starts the API (with --watch) and the Vite dev server together, no extra dependency needed.
import { spawn } from 'node:child_process';

const run = (args) => spawn(process.execPath, args, { stdio: 'inherit' });
const children = [
  run(['--watch', 'src/server/main.ts']),
  run(['node_modules/vite/bin/vite.js']),
];

const stop = () => children.forEach((child) => child.kill('SIGTERM'));
process.on('SIGINT', stop);
process.on('SIGTERM', stop);
// If either process dies, take the other down too.
children.forEach((child) => child.on('exit', () => { stop(); process.exitCode ??= 0; }));
