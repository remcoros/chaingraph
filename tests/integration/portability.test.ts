import { afterEach, expect, it } from 'vitest';
import { execFileSync, spawnSync } from 'node:child_process';
import { chmod, mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, relative, resolve } from 'node:path';

const checker = resolve('scripts/check-portability.mjs');
const directories: string[] = [];
afterEach(async () => {
  await Promise.all(
    directories.splice(0).map((path) => rm(path, { recursive: true, force: true })),
  );
});
async function repository(files: Record<string, string | Uint8Array>) {
  const directory = await mkdtemp(join(tmpdir(), 'portability-test-'));
  directories.push(directory);
  execFileSync('git', ['init', '-q'], { cwd: directory });
  for (const [name, content] of Object.entries(files)) {
    const file = join(directory, name);
    await mkdir(dirname(file), { recursive: true });
    await writeFile(file, content);
  }
  execFileSync('git', ['add', '--', '.'], { cwd: directory });
  return directory;
}
function check(cwd: string) {
  const result = spawnSync(process.execPath, [checker], { cwd, encoding: 'utf8' });
  return { status: result.status, output: result.stdout + result.stderr };
}

it('rejects hardcoded home paths without printing account names or matched contents', async () => {
  // Construct platform fixtures so this source itself remains portable.
  const account = 'fixture-account';
  const examples = [
    ['', 'home', account, 'project', 'file.ts'].join('/'),
    ['', 'Users', account].join('/'),
    ['C:', 'Users', account, 'project'].join('\\'),
    JSON.stringify(['C:', 'Users', account, 'project'].join('\\')),
  ];
  const directory = await repository({
    'notes.md': examples.map((path) => `Source: \`${path}\``).join('\n'),
  });
  const result = check(directory);
  expect(result.status).toBe(1);
  for (const line of [1, 2, 3, 4])
    expect(result.output).toContain(`notes.md:${line}: hardcoded user-home path`);
  expect(result.output).not.toContain(account);
});

it('rejects a tracked environment file without reading it, and never follows external links', async () => {
  const directory = await repository({
    '.Env.audit': 'NONPUBLIC_FIXTURE_VALUE',
    'notes.md': 'Portable notes',
  });
  await chmod(join(directory, '.Env.audit'), 0);
  const outside = await mkdtemp(join(tmpdir(), 'portability-external-'));
  directories.push(outside);
  await writeFile(join(outside, 'external.txt'), 'NONPUBLIC_FIXTURE_VALUE');
  await symlink(
    relative(directory, join(outside, 'external.txt')),
    join(directory, 'external-link'),
  );
  execFileSync('git', ['add', '--', 'external-link'], { cwd: directory });
  const result = check(directory);
  expect(result.status).toBe(1);
  expect(result.output).toContain('.Env.audit: runtime environment file must not be tracked');
  expect(result.output).toContain('external-link: symlink target escapes the repository');
  expect(result.output).not.toContain('NONPUBLIC_FIXTURE_VALUE');
  expect(result.output).not.toContain('EACCES');
});

it('accepts portable references and public attribution while leaving untracked local files alone', async () => {
  const directory = await repository({
    'notes.md':
      'See src/Core/Bitcoin/network.ts, use os.homedir(), or open http://127.0.0.1:3001.\nUpstream Author <author@example.org>\nKeyboard arrow/Home/End navigation.',
    '.env.example': 'BITCOIN_RPC_PASSWORD=replace-me',
    '..cache/file': 'Portable relative link target',
  });
  await writeFile(join(directory, '.env.untracked'), 'LOCAL_FIXTURE_VALUE');
  await symlink('..cache/file', join(directory, 'relative-link'));
  execFileSync('git', ['add', '--', 'relative-link'], { cwd: directory });
  expect(check(directory).status).toBe(0);
});

it('scans all tracked paths from a subdirectory and checks BOM-marked UTF-16 text', async () => {
  const source = `Path: ${['', 'home', 'fixture-account', 'project'].join('/')}`;
  const utf16 = Buffer.from(`\ufeff${source}`, 'utf16le');
  const directory = await repository({
    'utf16-le.txt': utf16,
    'utf16-be.txt': Buffer.from(utf16).swap16(),
    'other/notes.md': 'Subdirectory used to invoke the scanner',
  });
  const result = check(join(directory, 'other'));
  expect(result.status).toBe(1);
  for (const file of ['utf16-le.txt', 'utf16-be.txt'])
    expect(result.output).toContain(`${file}:1: hardcoded user-home path`);
  expect(result.output).not.toContain('fixture-account');
});

it.skipIf(process.platform === 'win32')(
  'escapes control characters in diagnostic filenames',
  async () => {
    const name = 'notes\nescape.md';
    const directory = await repository({
      [name]: ['', 'home', 'fixture-account', 'project'].join('/'),
    });
    const result = check(directory);
    expect(result.status).toBe(1);
    expect(result.output).toContain('notes\\u{a}escape.md:1: hardcoded user-home path');
    expect(result.output).not.toContain(name);
  },
);

it('rejects a tracked path whose directory, or whose link chain, resolves outside the checkout', async () => {
  const external = await repository({ 'notes.md': 'External fixture' });
  const directory = await repository({ 'docs/notes.md': 'Portable notes' });
  await symlink('docs/notes.md', join(directory, 'relative-link'));
  execFileSync('git', ['add', '--', 'relative-link'], { cwd: directory });
  await rm(join(directory, 'docs'), { recursive: true });
  await symlink(external, join(directory, 'docs'), 'dir');
  const result = check(directory);
  expect(result.status).toBe(1);
  expect(result.output).toContain('docs/notes.md: working directory escapes the repository');
  expect(result.output).toContain('relative-link: symlink target escapes the repository');
});

it.skipIf(process.platform === 'win32')(
  'rejects nonportable Windows symlink targets on POSIX',
  async () => {
    const directory = await repository({ 'notes.md': 'Portable notes' });
    await symlink('C:relative', join(directory, 'drive-link'));
    await symlink(['', '', 'fixture', 'share'].join('\\'), join(directory, 'unc-link'));
    await symlink(['..', 'outside'].join('\\'), join(directory, 'parent-link'));
    execFileSync('git', ['add', '--', 'drive-link', 'unc-link', 'parent-link'], { cwd: directory });
    const result = check(directory);
    expect(result.status).toBe(1);
    for (const name of ['drive-link', 'unc-link', 'parent-link'])
      expect(result.output).toContain(`${name}: symlink target escapes the repository`);
  },
);

it('rejects a relative symlink whose target lexically escapes the repository', async () => {
  const directory = await repository({ 'notes.md': 'Portable notes' });
  await symlink('../home/fixture-account/config', join(directory, 'external-link'));
  execFileSync('git', ['add', '--', 'external-link'], { cwd: directory });
  const result = check(directory);
  expect(result.status).toBe(1);
  expect(result.output).toContain('external-link: symlink target escapes the repository');
  expect(result.output).not.toContain('fixture-account');
});
