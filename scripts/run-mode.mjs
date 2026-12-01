import { spawn } from 'node:child_process';

const [mode, ...args] = process.argv.slice(2);
const commands = new Map([
  ['demo', { script: 'build', flag: 'CHAINGRAPH_DEMO' }],
  ['production-e2e', { script: 'test:e2e', flag: 'CHAINGRAPH_E2E_PREVIEW' }],
]);
const command = commands.get(mode);
const npm = process.env.npm_execpath;

if (!command || !npm) throw new Error('Run this command through its npm script.');

const child = spawn(process.execPath, [npm, 'run', command.script, '--', ...args], {
  env: { ...process.env, [command.flag]: '1' },
  stdio: 'inherit',
});
child.once('error', () => {
  console.error('Unable to start the npm script.');
  process.exitCode = 1;
});
child.once('exit', (code) => {
  process.exitCode = code ?? 1;
});
