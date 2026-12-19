// Rolling deploy diagnostics, dependency-free so networking and gameplay
// producers can report without importing the Alt+Q formatting module.

// Every X-press pack-throw attempt with the gate verdicts that decided it
// (user 2026-12-16: 'i cant drop second one' needs the WHY in the dump,
// not a silent keypress). Same ring shape as the battle log.
export const deployLog: string[] = [];
const DEPLOY_LOG_MAX = 20;

/** Called by deployables.deploy at every gate - one line per press,
 *  with belt/seated/airborne/lock state and the outcome. */
export function noteDeploy(line: string): void {
  const t = (performance.now() / 1000).toFixed(1);
  deployLog.push(`${t}s ${line}`);
  if (deployLog.length > DEPLOY_LOG_MAX) {deployLog.splice(0, deployLog.length - DEPLOY_LOG_MAX);}
}

/** Live post-drop state, rewritten by deployables while any pod is
 *  airborne or a medkit is seated: the Alt+Q answer to 'i dropped it and
 *  nothing happened' - pod position/ttl, ack state, orb state. */
export const deployLive: string[] = [];
export function setDeployLive(lines: string[]): void {
  deployLive.length = 0;
  for (const l of lines) {deployLive.push(l);}
}
