import { execFileSync } from 'node:child_process';
import { lstat, readFile, readlink, realpath } from 'node:fs/promises';
import { basename, dirname, isAbsolute, posix, relative, resolve, sep, win32 } from 'node:path';

// Scan the working copies of tracked paths without opening runtime environment files.
const root = await realpath(
  execFileSync('git', ['rev-parse', '--show-toplevel'], { encoding: 'utf8' }).replace(/\r?\n$/, ''),
);
const files = execFileSync('git', ['ls-files', '-z'], {
  cwd: root,
  encoding: 'utf8',
  maxBuffer: 16 * 1024 * 1024,
})
  .split('\0')
  .filter(Boolean);
const userHome =
  /(?:^|[\s"'`(=])(?:\/(?:home|Users)\/[^/\s"'`<>]+(?:\/|(?=$|[\s"'`<>]))|[A-Za-z]:[\\/]+(?:[Uu]sers|Documents and Settings)[\\/]+[^\\/\s"'`<>]+(?:[\\/]|(?=$|[\s"'`<>])))/;

function escapesRoot(location, separator) {
  return location === '..' || location.startsWith(`..${separator}`) || isAbsolute(location);
}

const findings = [];
for (const file of files) {
  const display = file.replace(
    /[\p{Cc}\p{Cf}]/gu,
    (character) => `\\u{${character.codePointAt(0).toString(16)}}`,
  );
  const name = basename(file);
  if (/^\.env(?:\.|$)/i.test(name) && name !== '.env.example') {
    findings.push(`${display}: runtime environment file must not be tracked`);
    continue;
  }
  const absolute = resolve(root, file);
  let info;
  try {
    const directory = await realpath(dirname(absolute));
    if (escapesRoot(relative(root, directory), sep)) {
      findings.push(`${display}: working directory escapes the repository`);
      continue;
    }
    info = await lstat(absolute);
  } catch (error) {
    if (error.code === 'ENOENT') continue; // A tracked deletion awaiting its commit.
    throw error;
  }
  if (info.isSymbolicLink()) {
    const target = await readlink(absolute);
    const normalized = posix.join(posix.dirname(file), target.replaceAll('\\', '/'));
    if (posix.isAbsolute(target) || win32.parse(target).root || escapesRoot(normalized, '/')) {
      findings.push(`${display}: symlink target escapes the repository`);
      continue;
    }
    try {
      const destination = await realpath(absolute);
      if (escapesRoot(relative(root, destination), sep))
        findings.push(`${display}: symlink target escapes the repository`);
    } catch (error) {
      if (error.code === 'ELOOP') findings.push(`${display}: symlink target has a cycle`);
      else if (error.code !== 'ENOENT') throw error;
    }
    continue; // Inspect the link, never read a possibly private external target.
  }
  if (!info.isFile()) continue;
  const bytes = await readFile(absolute);
  const bom = bytes.subarray(0, 2).toString('hex');
  let encoding = 'utf-8';
  if (bom === 'fffe') encoding = 'utf-16le';
  else if (bom === 'feff') encoding = 'utf-16be';
  else if (bytes.includes(0)) continue;
  const lines = new TextDecoder(encoding).decode(bytes).split(/\r?\n/);
  for (let i = 0; i < lines.length; i++) {
    if (userHome.test(lines[i])) findings.push(`${display}:${i + 1}: hardcoded user-home path`);
  }
}
if (findings.length) {
  console.error(findings.join('\n'));
  process.exitCode = 1;
} else {
  console.log(`Portability check passed for ${files.length} tracked paths.`);
}
