#!/usr/bin/env node
// Create an isolated task worktree and link the heavy dependency folders that
// git worktrees do not carry. Source files are isolated; dependency installs
// are not, so dependency changes belong in the primary checkout.
import { existsSync, lstatSync, mkdtempSync, mkdirSync, realpathSync, rmdirSync, rmSync, symlinkSync, unlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { acquireGitWriteLock } from './gitMutex.mjs';

const DEP_LINKS = ['node_modules', 'client/node_modules', 'server_bun/node_modules'];

function usage() {
  return 'usage: node _tools/agentwt.mjs create <task-slug> [--base <ref>]\n' +
    '       node _tools/agentwt.mjs remove <task-slug> [--force] [--delete-branch]';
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
  for (const rel of DEP_LINKS) {
    const src = path.join(root, rel);
    const dst = path.join(target, rel);
    if (!existsSync(src) || existsSync(dst)) {continue;}
    mkdirSync(path.dirname(dst), { recursive: true });
    symlinkSync(realpathSync(src), dst, process.platform === 'win32' ? 'junction' : 'dir');
    linked.push(rel);
  }
  return linked;
}

function unlinkDeps(target) {
  const unlinked = [];
  for (const rel of DEP_LINKS) {
    const dst = path.join(target, rel);
    if (!existsSync(dst) || !lstatSync(dst).isSymbolicLink()) {continue;}
    if (process.platform === 'win32') {rmdirSync(dst);}
    else {unlinkSync(dst);}
    unlinked.push(rel);
  }
  return unlinked;
}

function validateSlug(slug) {
  if (!/^[a-z0-9][a-z0-9-]{1,48}$/.test(slug)) {
    throw new Error('task slug must be lowercase letters, digits, and dashes');
  }
}

function taskPaths(root, slug) {
  const parent = path.join(path.dirname(root), `${path.basename(root)}_worktrees`);
  return {
    branch: `agent/${slug}`,
    parent,
    target: path.join(parent, slug)
  };
}

function repoRoots() {
  const root = gitText(['rev-parse', '--show-toplevel'], process.cwd());
  const commonDir = absFrom(root, gitText(['rev-parse', '--git-common-dir'], root));
  const primary = path.basename(commonDir) === '.git' ? path.dirname(commonDir) : root;
  return { root, commonDir, primary };
}

async function create(slug, base) {
  validateSlug(slug);
  const { commonDir, primary } = repoRoots();
  const { branch, parent, target } = taskPaths(primary, slug);
  if (existsSync(target)) {throw new Error(`worktree already exists: ${target}`);}
  if (runGit(['show-ref', '--verify', '--quiet', `refs/heads/${branch}`], primary, true).status === 0) {
    throw new Error(`branch already exists: ${branch}`);
  }
  runGit(['rev-parse', '--verify', base], primary);

  const lock = await acquireGitWriteLock(commonDir);
  try {
    mkdirSync(parent, { recursive: true });
    runGit(['worktree', 'add', '-b', branch, target, base], primary);
  } finally {
    lock.release();
  }

  const linked = linkDeps(primary, target);
  console.log(`worktree: ${target}`);
  console.log(`branch:   ${branch}`);
  if (linked.length) {console.log(`linked:   ${linked.join(', ')}`);}
  console.log('note: node_modules are shared links; change dependencies only in the primary checkout');
  console.log('commit there with: node _tools/git-safe.mjs commit --message-file FILE -- PATH...');
}

async function remove(slug, { force = false, deleteBranch = false } = {}) {
  validateSlug(slug);
  const { root, commonDir, primary } = repoRoots();
  const { branch, target } = taskPaths(primary, slug);
  if (path.resolve(root) === path.resolve(target)) {
    throw new Error('run remove from the primary checkout, not from inside the worktree being removed');
  }

  const lock = await acquireGitWriteLock(commonDir);
  try {
    if (existsSync(target)) {
      const unlinked = unlinkDeps(target);
      if (unlinked.length) {console.log(`unlinked: ${unlinked.join(', ')}`);}
      const args = ['worktree', 'remove'];
      if (force) {args.push('--force');}
      args.push(target);
      const res = runGit(args, primary, true);
      if (res.status !== 0) {
        if (!force) {throw new Error(`git ${args.join(' ')} failed (${res.status})\n${res.stdout}${res.stderr}`);}
        rmSync(target, { recursive: true, force: true });
      } else if (existsSync(target)) {
        if (!force) {throw new Error(`worktree metadata removed but directory remains: ${target}`);}
        rmSync(target, { recursive: true, force: true });
      }
    }
    runGit(['worktree', 'prune'], primary);

    if (deleteBranch) {
      if (runGit(['show-ref', '--verify', '--quiet', `refs/heads/${branch}`], primary, true).status === 0) {
        runGit(['branch', force ? '-D' : '-d', branch], primary);
        console.log(`deleted:  ${branch}`);
      }
    } else {
      console.log(`kept:     ${branch} (pass --delete-branch after integration)`);
    }
  } finally {
    lock.release();
  }
  console.log(`removed:  ${target}`);
}

async function main() {
  const args = process.argv.slice(2);
  const command = args[0];
  const slug = args[1];
  if (!slug) {throw new Error(usage());}

  if (command === 'create') {
    let base = 'master';
    if (args.length === 4 && args[2] === '--base') {base = args[3];}
    else if (args.length !== 2) {throw new Error(usage());}
    await create(slug, base);
    return;
  }

  if (command === 'remove') {
    const flags = new Set(args.slice(2));
    if ([...flags].some((flag) => flag !== '--force' && flag !== '--delete-branch') || flags.size !== args.length - 2) {
      throw new Error(usage());
    }
    await remove(slug, { force: flags.has('--force'), deleteBranch: flags.has('--delete-branch') });
    return;
  }

  throw new Error(usage());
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
    for (const rel of DEP_LINKS) {
      if (!existsSync(path.join(target, rel))) {throw new Error(`missing dependency link: ${rel}`);}
    }
    if (runGit(['show-ref', '--verify', '--quiet', 'refs/heads/agent/test-task'], repo, true).status !== 0) {
      throw new Error('task branch missing');
    }
    const removeRes = spawnSync(process.execPath, [script, 'remove', 'test-task', '--delete-branch'], {
      cwd: repo,
      encoding: 'utf8',
      windowsHide: true
    });
    if (removeRes.status !== 0) {throw new Error(`agentwt remove self-test failed\n${removeRes.stdout}${removeRes.stderr}`);}
    if (existsSync(target)) {throw new Error('worktree directory survived remove');}
    if (runGit(['show-ref', '--verify', '--quiet', 'refs/heads/agent/test-task'], repo, true).status === 0) {
      throw new Error('task branch survived --delete-branch');
    }
    if (!existsSync(path.join(repo, 'node_modules'))) {throw new Error('remove followed a dependency link into the primary checkout');}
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
