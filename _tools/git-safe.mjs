#!/usr/bin/env node
// Agent-safe git commit: file-backed message, explicit paths, private index,
// serialized write lock, and compare-and-swap branch update. This avoids the
// three shared-tree failure modes: shell-mangled messages, sibling files in
// the commit, and losing a HEAD race to another agent.
import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { acquireGitWriteLock } from './gitMutex.mjs';

const VERSION_FILES = ['server_bun/package.json', 'client/package.json', 'client/package-lock.json'];
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function usage() {
  return `usage:
  node _tools/git-safe.mjs commit --message-file FILE [--allow-small] [--no-verify] [--content PATH=FILE]... -- PATH...
  node _tools/git-safe.mjs --self-test`;
}

function fail(message) {
  const err = new Error(message);
  err.quiet = true;
  throw err;
}

function cleanEnv() {
  const env = { ...process.env };
  delete env.GIT_INDEX_FILE;
  delete env.GIT_DIR;
  delete env.GIT_WORK_TREE;
  return env;
}

function runGit(args, opts) {
  const res = spawnSync('git', args, {
    cwd: opts.cwd,
    env: opts.env,
    input: opts.input,
    encoding: 'utf8',
    windowsHide: true
  });
  if (res.error) {throw res.error;}
  if (res.status !== 0 && !opts.allowFail) {
    throw new Error(`git ${args.join(' ')} failed (${res.status})\n${res.stdout}${res.stderr}`);
  }
  return res;
}

function gitText(args, cwd, env) {
  return runGit(args, { cwd, env }).stdout.trim();
}

function absFrom(root, p) {
  return path.isAbsolute(p) ? path.normalize(p) : path.resolve(root, p);
}

function splitNull(text) {
  return text.split('\0').filter(Boolean);
}

function normalizeRel(rel) {
  const slash = rel.replaceAll('\\', '/');
  if (!slash || slash.startsWith('/') || /^[A-Za-z]:/.test(slash)) {
    fail(`path must be repo-relative: ${rel}`);
  }
  const norm = path.posix.normalize(slash);
  if (norm === '.' || norm === '..' || norm.startsWith('../')) {
    fail(`explicit file path required, not pathspec: ${rel}`);
  }
  return norm;
}

function bashExe() {
  const gitBash = 'C:\\Program Files\\Git\\bin\\bash.exe';
  if (process.platform === 'win32' && existsSync(gitBash)) {return gitBash;}
  return 'bash';
}

function bashPath(p) {
  if (process.platform !== 'win32') {return p;}
  return p.replace(/^([A-Za-z]):\\/, (_, drive) => `/${drive.toLowerCase()}/`).replaceAll('\\', '/');
}

function parseArgs(argv) {
  if (argv[0] !== 'commit') {fail(usage());}
  const sep = argv.indexOf('--');
  if (sep < 0 || sep === argv.length - 1) {fail(usage());}
  const flags = argv.slice(1, sep);
  const paths = argv.slice(sep + 1);
  const out = { paths, allowSmall: false, noVerify: false, messageFile: null, content: [] };
  for (let i = 0; i < flags.length; i += 1) {
    if (flags[i] === '--message-file') {out.messageFile = flags[i + 1]; i += 1;}
    else if (flags[i] === '--allow-small') {out.allowSmall = true;}
    else if (flags[i] === '--no-verify') {out.noVerify = true;}
    else if (flags[i] === '--content') {out.content.push(flags[i + 1]); i += 1;}
    else {fail(`unknown flag: ${flags[i]}\n${usage()}`);}
  }
  if (!out.messageFile) {fail('missing --message-file; write the message with a file tool, never shell quoting');}
  return out;
}

function validatePaths(paths, root, env) {
  const rels = [...new Set(paths.map(normalizeRel))];
  if (rels.length === 0) {fail('no paths given');}
  for (const rel of rels) {
    const abs = path.join(root, rel);
    if (existsSync(abs)) {
      if (statSync(abs).isDirectory()) {fail(`directory commits are not explicit enough: ${rel}`);}
    } else {
      const tracked = runGit(['ls-files', '--error-unmatch', '--', rel], { cwd: root, env, allowFail: true });
      if (tracked.status !== 0) {fail(`path is neither present nor a tracked deletion: ${rel}`);}
    }
  }
  return rels;
}

function parseContentOverrides(items, root, rels) {
  const selected = new Set(rels);
  return items.map((item) => {
    const eq = item.indexOf('=');
    if (eq <= 0 || eq === item.length - 1) {fail(`--content expects PATH=FILE: ${item}`);}
    const rel = normalizeRel(item.slice(0, eq));
    if (!selected.has(rel)) {fail(`--content path must also be an explicit commit path: ${rel}`);}
    const file = absFrom(root, item.slice(eq + 1));
    if (!existsSync(file) || !statSync(file).isFile()) {fail(`--content file does not exist: ${file}`);}
    return { rel, file };
  });
}

function applyContentOverrides(contentOverrides, root, tempEnv) {
  for (const ov of contentOverrides) {
    const mode = (gitText(['ls-files', '-s', '--', ov.rel], root, tempEnv).match(/^(\d+)/)?.[1]) ?? '100644';
    const hash = gitText(['hash-object', '-w', ov.file], root, tempEnv);
    runGit(['update-index', '--add', '--cacheinfo', `${mode},${hash},${ov.rel}`], { cwd: root, env: tempEnv });
  }
}

async function retryGitLock(args, cwd, env, what) {
  let last = null;
  for (let attempt = 0; attempt < 20; attempt += 1) {
    const res = runGit(args, { cwd, env, allowFail: true });
    if (res.status === 0) {return res;}
    last = res;
    const text = `${res.stdout}${res.stderr}`;
    const transient = what === 'ref'
      ? /cannot lock ref|unable to create .*refs\/.*\.lock/i.test(text)
      : /index\.lock|could not write index/i.test(text);
    if (!transient) {
      throw new Error(`git ${args.join(' ')} failed (${res.status})\n${text}`);
    }
    await sleep(100 + attempt * 100);
  }
  throw new Error(`git ${args.join(' ')} stayed lock-busy\n${last ? last.stdout + last.stderr : ''}`);
}

async function commitSafe(opts) {
  const realEnv = cleanEnv();
  const cwd = process.cwd();
  const root = gitText(['rev-parse', '--show-toplevel'], cwd, realEnv);
  const commonDir = absFrom(root, gitText(['rev-parse', '--git-common-dir'], root, realEnv));
  const messageFile = absFrom(cwd, opts.messageFile);
  if (!existsSync(messageFile)) {fail(`message file does not exist: ${opts.messageFile}`);}
  const message = readFileSync(messageFile, 'utf8');
  if (!message.trim()) {fail('message file is empty');}

  const rels = validatePaths(opts.paths, root, realEnv);
  const contentOverrides = parseContentOverrides(opts.content, root, rels);
  const lock = await acquireGitWriteLock(commonDir);
  let tempDir = null;
  try {
    const branchRes = runGit(['symbolic-ref', '-q', 'HEAD'], { cwd: root, env: realEnv, allowFail: true });
    const branchRef = branchRes.status === 0 ? branchRes.stdout.trim() : '';
    if (!branchRef) {fail('detached HEAD: check out a branch before committing');}
    const base = gitText(['rev-parse', 'HEAD'], root, realEnv);

    const protectedPaths = new Set([...rels, ...VERSION_FILES]);
    const sharedStaged = splitNull(gitText(['diff', '--cached', '--name-only', '-z'], root, realEnv));
    const overlap = sharedStaged.filter((p) => protectedPaths.has(p));
    if (overlap.length) {
      fail(`shared index already has staged entries for commit paths; ownership is ambiguous:\n  ${overlap.join('\n  ')}`);
    }

    tempDir = mkdtempSync(path.join(tmpdir(), 'anabatic-git-safe-'));
    const tempIndex = path.join(tempDir, 'index');
    const tempEnv = { ...realEnv, GIT_INDEX_FILE: tempIndex, FPS_SAFE_COMMIT: '1' };
    if (opts.allowSmall) {tempEnv.FPS_SMALL_OK = '1';}

    runGit(['read-tree', base], { cwd: root, env: tempEnv });
    // update-index treats arguments as exact pathnames, unlike add's
    // glob pathspec parsing; literal brackets are valid Windows filenames.
    runGit(['update-index', '--add', '--remove', '--', ...rels], { cwd: root, env: tempEnv });
    // A content override stages an exact file image instead of the shared
    // working-tree file. Multi-agent trees need this when one file carries
    // both finished local work and unfinished foreign work: the foreign
    // bytes stay untouched in the tree and simply never enter this commit.
    applyContentOverrides(contentOverrides, root, tempEnv);
    const stagedBeforeHook = splitNull(gitText(['diff', '--cached', '--name-only', '-z'], root, tempEnv));
    if (stagedBeforeHook.length === 0) {fail('selected paths have no committable changes');}
    const targetSet = new Set(rels);
    const stray = stagedBeforeHook.filter((p) => !targetSet.has(p));
    if (stray.length) {fail(`private index picked up non-target paths: ${stray.join(', ')}`);}

    if (!opts.noVerify) {
      const hook = path.join(root, '.githooks', 'pre-commit');
      if (existsSync(hook)) {
        const hookEnv = { ...tempEnv, GIT_PREFIX: '' };
        const res = spawnSync(bashExe(), [bashPath(hook)], {
          cwd: root,
          env: hookEnv,
          encoding: 'utf8',
          windowsHide: true
        });
        if (res.error) {throw res.error;}
        if (res.status !== 0) {
          throw new Error(`pre-commit refused the private-index commit (${res.status})\n${res.stdout}${res.stderr}`);
        }
      }
    }

    // Hooks run in the shared working tree even under a private index.
    // They must not mutate it in git-safe mode, but reapplying the immutable
    // images here keeps the override contract true even if a hook restages.
    applyContentOverrides(contentOverrides, root, tempEnv);

    const commitPaths = splitNull(gitText(['diff', '--cached', '--name-only', '-z'], root, tempEnv));
    if (!commitPaths.length) {fail('nothing staged after pre-commit');}
    const allowed = new Set([...rels, ...VERSION_FILES]);
    const unexpected = commitPaths.filter((p) => !allowed.has(p));
    if (unexpected.length) {
      fail(`pre-commit tried to add paths outside the declared commit: ${unexpected.join(', ')}`);
    }

    const tree = gitText(['write-tree'], root, tempEnv);
    const commit = gitText(['commit-tree', tree, '-p', base, '-F', messageFile], root, tempEnv);
    await retryGitLock(['update-ref', branchRef, commit, base], root, realEnv, 'ref');

    // The real per-worktree index still describes the old HEAD. Reset only the
    // committed paths so unrelated staged foreign work remains exactly as it was.
    const resetEnv = { ...realEnv };
    await retryGitLock(['reset', '-q', '--', ...commitPaths], root, resetEnv, 'index');

    const landed = gitText(['rev-parse', 'HEAD'], root, realEnv);
    if (landed !== commit) {throw new Error(`ref moved but HEAD check failed: ${landed} != ${commit}`);}
    console.log(`committed ${commit.slice(0, 8)} on ${branchRef.replace(/^refs\/heads\//, '')}`);
    for (const p of commitPaths) {console.log(`  ${p}`);}
  } finally {
    if (tempDir) {rmSync(tempDir, { recursive: true, force: true });}
    lock.release();
  }
}

function runSelfTestGit(args, cwd, allowFail = false) {
  const res = spawnSync('git', args, { cwd, encoding: 'utf8', windowsHide: true });
  if (res.error) {throw res.error;}
  if (res.status !== 0 && !allowFail) {
    throw new Error(`self-test git ${args.join(' ')} failed\n${res.stdout}${res.stderr}`);
  }
  return res;
}

function assert(condition, message) {
  if (!condition) {throw new Error(`self-test assertion failed: ${message}`);}
}

function selfTest() {
  const dir = mkdtempSync(path.join(tmpdir(), 'anabatic-git-safe-test-'));
  try {
    runSelfTestGit(['init', '-q'], dir);
    runSelfTestGit(['config', 'user.name', 'Git Safe Test'], dir);
    runSelfTestGit(['config', 'user.email', 'git-safe@example.invalid'], dir);
    runSelfTestGit(['config', 'core.hooksPath', '.no-hooks'], dir);
    writeFileSync(path.join(dir, 'a.txt'), 'base a\n');
    writeFileSync(path.join(dir, 'b.txt'), 'base b\n');
    writeFileSync(path.join(dir, 'c.txt'), 'base c\n');
    runSelfTestGit(['add', '.'], dir);
    runSelfTestGit(['commit', '-qm', 'base'], dir);

    writeFileSync(path.join(dir, 'a.txt'), 'changed a\n');
    writeFileSync(path.join(dir, 'new.txt'), 'new file\n');
    writeFileSync(path.join(dir, 'b.txt'), 'foreign staged b\n');
    writeFileSync(path.join(dir, 'c.txt'), 'dirty unstaged c\n');
    runSelfTestGit(['add', 'b.txt'], dir);
    const msg = path.join(dir, 'message.txt');
    writeFileSync(msg, 'private index commit\n\nbody with apostrophes, $dollars, and `backticks`\n');

    const script = fileURLToPath(import.meta.url);
    const res = spawnSync(process.execPath, [script, 'commit', '--message-file', msg, '--', 'a.txt', 'new.txt'], {
      cwd: dir,
      encoding: 'utf8',
      windowsHide: true
    });
    assert(res.status === 0, `helper exited ${res.status}\n${res.stdout}${res.stderr}`);
    assert(runSelfTestGit(['show', 'HEAD:a.txt'], dir).stdout === 'changed a\n', 'committed a.txt content');
    assert(runSelfTestGit(['show', 'HEAD:new.txt'], dir).stdout === 'new file\n', 'committed new.txt content');
    const names = runSelfTestGit(['diff-tree', '--no-commit-id', '--name-only', '-r', 'HEAD'], dir).stdout.trim().split(/\r?\n/);
    assert(names.includes('a.txt') && names.includes('new.txt'), 'commit path list');
    assert(!names.includes('b.txt') && !names.includes('c.txt'), 'foreign and unstaged files stayed out');
    const status = runSelfTestGit(['status', '--porcelain'], dir).stdout;
    assert(/^M  b\.txt$/m.test(status), 'foreign staged b.txt remains staged');
    assert(/^ M c\.txt$/m.test(status), 'unstaged c.txt remains unstaged');
    assert(!status.includes('a.txt') && !status.includes('new.txt'), 'committed paths are clean');
    assert(runSelfTestGit(['log', '-1', '--format=%B'], dir).stdout.includes('`backticks`'), 'message bytes survived');

    writeFileSync(path.join(dir, 'a.txt'), 'foreign unfinished a\n');
    mkdirSync(path.join(dir, '.githooks'));
    writeFileSync(path.join(dir, '.githooks', 'pre-commit'), '#!/bin/sh\ngit add a.txt\nexit 0\n');
    const override = path.join(dir, 'override-a.txt');
    writeFileSync(override, 'finished override a\n');
    writeFileSync(msg, 'content override commit\n');
    const res2 = spawnSync(process.execPath, [script, 'commit', '--message-file', msg, '--content', `a.txt=${override}`, '--', 'a.txt'], {
      cwd: dir,
      encoding: 'utf8',
      windowsHide: true
    });
    assert(res2.status === 0, `content helper exited ${res2.status}\n${res2.stdout}${res2.stderr}`);
    assert(runSelfTestGit(['show', 'HEAD:a.txt'], dir).stdout === 'finished override a\n', 'content override reached commit');
    assert(readFileSync(path.join(dir, 'a.txt'), 'utf8') === 'foreign unfinished a\n', 'content override left working-tree bytes untouched');
    console.log('git-safe self-test ok');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

if (process.argv[2] === '--self-test') {
  selfTest();
} else {
  commitSafe(parseArgs(process.argv.slice(2))).catch((err) => {
    console.error(err && err.message ? err.message : err);
    process.exit(1);
  });
}
