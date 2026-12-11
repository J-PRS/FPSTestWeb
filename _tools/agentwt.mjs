#!/usr/bin/env node
// Create an isolated task worktree and link the heavy dependency folders that
// git worktrees do not carry. Source files are isolated; dependency installs
// are not, so dependency changes belong in the primary checkout.
import { existsSync, mkdtempSync, mkdirSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { acquireGitWriteLock } from './gitMutex.mjs';

function usage() {
  return 'usage: node _tools/agentwt.mjs create <task-slug> [--base <ref>]';
}

function runGit(args, cwd, allowFail = false) {
  const res = spawnSync('git', args, { cwd, encoding: 'utf8', windowsHide: true });
  if (res.error) {throw res.error;}
  if (res.status !== 0 && !allowFail) {
    throw new Error(`git ${args.join(' ')} failed (${res.status})\n${res.stdout}${res.stderr}`);
  }
  return res;
}

function gitText(args, cwd) {
  return runGit(args, cwd).stdout.trim();
}

function absFrom(root, p) {
  return path.isAbsolute(p) ? path.normalize(p) : path.resolve(root, p);
}

function linkDeps(root, target) {
  const linked = [];
  for (const rel of ['node_modules', 'client/node_modules', 'server_bun/node_modules']) {
    const src = path.join(root, rel);
    const dst = path.join(target, rel);
    if (!existsSync(src) || existsSync(dst)) {continue;}
    mkdirSync(path.dirname(dst), { recursive: true });
    symlinkSync(realpathSync(src), dst, process.platform === 'win32' ? 'junction' : 'dir');
    linked.push(rel);
  }
  return linked;
}

async function main() {
  const args = process.argv.slice(2);
  if (args[0] !== 'create' || !args[1]) {throw new Error(usage());}
  const slug = args[1];
  if (!/^[a-z0-9][a-z0-9-]{1,48}$/.test(slug)) {
    throw new Error('task slug must be lowercase letters, digits, and dashes');
  }
  let base = 'master';
  if (args.length === 4 && args[2] === '--base') {base = args[3];}
  else if (args.length !== 2) {throw new Error(usage());}

  const root = gitText(['rev-parse', '--show-toplevel'], process.cwd());
  const commonDir = absFrom(root, gitText(['rev-parse', '--git-common-dir'], root));
  const branch = `agent/${slug}`;
  const parent = path.join(path.dirname(root), `${path.basename(root)}_worktrees`);
  const target = path.join(parent, slug);
  if (existsSync(target)) {throw new Error(`worktree already exists: ${target}`);}
  if (runGit(['show-ref', '--verify', '--quiet', `refs/heads/${branch}`], root, true).status === 0) {
    throw new Error(`branch already exists: ${branch}`);
  }
  runGit(['rev-parse', '--verify', base], root);

  const lock = await acquireGitWriteLock(commonDir);
  try {
    mkdirSync(parent, { recursive: true });
    runGit(['worktree', 'add', '-b', branch, target, base], root);
  } finally {
    lock.release();
  }

  const linked = linkDeps(root, target);
  console.log(`worktree: ${target}`);
  console.log(`branch:   ${branch}`);
  if (linked.length) {console.log(`linked:   ${linked.join(', ')}`);}
  console.log('note: node_modules are shared links; change dependencies only in the primary checkout');
  console.log('commit there with: node _tools/git-safe.mjs commit --message-file FILE -- PATH...');
}

function selfTest() {
  const temp = mkdtempSync(path.join(tmpdir(), 'anabatic-agentwt-test-'));
  try {
    const repo = path.join(temp, 'repo');
    mkdirSync(repo, { recursive: true });
    runGit(['init', '-q', '-b', 'master'], repo);
    runGit(['config', 'user.name', 'Agent WT Test'], repo);
    runGit(['config', 'user.email', 'agentwt@example.invalid'], repo);
    mkdirSync(path.join(repo, 'node_modules'), { recursive: true });
    mkdirSync(path.join(repo, 'client', 'node_modules'), { recursive: true });
    mkdirSync(path.join(repo, 'server_bun', 'node_modules'), { recursive: true });
    writeFileSync(path.join(repo, 'tracked.txt'), 'base\n');
    runGit(['add', 'tracked.txt'], repo);
    runGit(['commit', '-qm', 'base'], repo);
    const script = fileURLToPath(import.meta.url);
    const res = spawnSync(process.execPath, [script, 'create', 'test-task'], {
      cwd: repo,
      encoding: 'utf8',
      windowsHide: true
    });
    if (res.status !== 0) {throw new Error(`agentwt self-test failed\n${res.stdout}${res.stderr}`);}
    const target = path.join(temp, 'repo_worktrees', 'test-task');
    if (!existsSync(path.join(target, 'tracked.txt'))) {throw new Error('worktree missing tracked file');}
    for (const rel of ['node_modules', 'client/node_modules', 'server_bun/node_modules']) {
      if (!existsSync(path.join(target, rel))) {throw new Error(`missing dependency link: ${rel}`);}
    }
    if (runGit(['show-ref', '--verify', '--quiet', 'refs/heads/agent/test-task'], repo, true).status !== 0) {
      throw new Error('task branch missing');
    }
    console.log('agentwt self-test ok');
  } finally {
    rmSync(temp, { recursive: true, force: true });
  }
}

if (process.argv[2] === '--self-test') {
  selfTest();
} else {
  main().catch((err) => {
    console.error(err && err.message ? err.message : err);
    process.exit(1);
  });
}
