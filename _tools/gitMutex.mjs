import { existsSync, mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function pidAlive(pid) {
  if (!Number.isInteger(pid) || pid <= 0) {return false;}
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return err && err.code === 'EPERM';
  }
}

function staleLock(lockDir) {
  const ownerPath = join(lockDir, 'owner.json');
  if (!existsSync(ownerPath)) {
    try {return Date.now() - statSync(lockDir).mtimeMs > 10_000;}
    catch {return true;}
  }
  try {
    const owner = JSON.parse(readFileSync(ownerPath, 'utf8'));
    return !pidAlive(owner.pid);
  } catch {
    return true;
  }
}

/** Repo-wide mutex for git writes. The lock is a directory because mkdir is
 *  atomic on every filesystem git supports. */
export async function acquireGitWriteLock(commonDir, timeoutMs = 45_000) {
  const lockDir = join(commonDir, 'agent-git-write.lock');
  const started = Date.now();
  let waitMs = 100;
  for (;;) {
    try {
      mkdirSync(lockDir);
      writeFileSync(join(lockDir, 'owner.json'), JSON.stringify({
        pid: process.pid,
        cwd: process.cwd(),
        at: new Date().toISOString()
      }));
      return {
        release() {
          rmSync(lockDir, { recursive: true, force: true });
        }
      };
    } catch (err) {
      if (!err || err.code !== 'EEXIST') {throw err;}
      if (staleLock(lockDir)) {
        rmSync(lockDir, { recursive: true, force: true });
        continue;
      }
      if (Date.now() - started >= timeoutMs) {
        throw new Error(`git write lock busy for ${Math.round(timeoutMs / 1000)}s: ${lockDir}`);
      }
      await sleep(waitMs);
      waitMs = Math.min(Math.ceil(waitMs * 1.6), 1000);
    }
  }
}
