// Wedge regression gate - the 2026-12-14 frozen-world root cause was the
// spacebar (jump) toggling demo playback whenever a clip was merely LOADED
// (isLoadedForPlayback stays true after any clip ends). This probe drives
// the exact chain headlessly:
//   record gameplay -> load clip (idle-but-loaded = the invisible armed
//   state) -> press Space -> mode must stay 'idle', input must not freeze.
// Pre-fix this flipped mode to 'playing' - input froze, the clip parked
// at terminal 'paused', and every transient visual froze mid-life forever.
// Mutation-verified 2026-12-14: reverting the one-line fix fails every arm.
//
// Run:  bun _tools/e2e/wedgeprobe.ts    (needs vite dev on :5400 - __test
// is dev-only; offline boot, no game server required)
import { launchClient, closeClient } from './browser.ts';

const URL = process.env.WEDGE_URL ?? 'http://localhost:5400/?debug=1&autopilot=1';
const client = await launchClient(URL);
let failures = 0;
const verdict = (ok: boolean, label: string, detail: unknown): void => {
  if (!ok) { failures += 1; }
  console.log(`${ok ? 'PASS' : 'FAIL'} ${label} ${JSON.stringify(detail)}`);
};

try {
  await client.waitFor('t.demoManager', 60000);
  // Let gameplay (and the auto-recorder) accumulate a few seconds.
  await new Promise((r) => setTimeout(r, 8000));

  // Arm the exact pre-wedge state: clip loaded, mode idle. finishLoad's
  // own sequence: stopRecording, then player.load - isLoaded=true forever.
  const armed = await client.page.evaluate((): unknown => {
    const dm = (window as unknown as { __test: { demoManager: never } }).__test.demoManager as {
      recorder: { buildDemoFile(): { frames: unknown[] } };
      player: { load(d: unknown): void; isLoaded: boolean };
      stopRecording(): void; mode: string; isLoadedForPlayback: boolean;
    };
    const data = dm.recorder.buildDemoFile();
    dm.stopRecording();
    dm.player.load(data);
    return { frames: data.frames.length, isLoaded: dm.player.isLoaded, mode: dm.mode, loadedForPlayback: dm.isLoadedForPlayback };
  }) as { frames: number; isLoaded: boolean; mode: string; loadedForPlayback: boolean };
  verdict(armed.isLoaded && armed.mode === 'idle', 'arm: idle-but-loaded', armed);

  // THE trigger: space (the jump key) in live play.
  await client.page.keyboard.press('Space');
  await new Promise((r) => setTimeout(r, 600));
  const afterSpace = await client.page.evaluate((): unknown => ({
    mode: (window as unknown as { __test: { demoManager: { mode: string } } }).__test.demoManager.mode,
    frozen: (window as unknown as { __test: { player: { inputFrozen: boolean } } }).__test.player.inputFrozen,
  })) as { mode: string; frozen: boolean };
  verdict(afterSpace.mode === 'idle', 'space is jump in live play', afterSpace);
  verdict(!afterSpace.frozen, 'input never freezes', afterSpace);

  // Control: deliberate playback start - space must still pause/resume
  // ACTIVE playback (the video-player convenience the fix preserves).
  const started = await client.page.evaluate((): string => {
    const dm = (window as unknown as { __test: { demoManager: { togglePlayPause(): void; mode: string } } }).__test.demoManager;
    dm.togglePlayPause();
    return dm.mode;
  });
  verdict(started === 'playing', 'control: deliberate start plays', { started });
  await client.page.keyboard.press('Space');
  await new Promise((r) => setTimeout(r, 400));
  const paused = await client.page.evaluate((): string =>
    (window as unknown as { __test: { demoManager: { mode: string } } }).__test.demoManager.mode);
  verdict(paused === 'paused', 'control: space pauses active playback', { paused });
  await client.page.keyboard.press('Space');
  await new Promise((r) => setTimeout(r, 400));
  const resumed = await client.page.evaluate((): string =>
    (window as unknown as { __test: { demoManager: { mode: string } } }).__test.demoManager.mode);
  verdict(resumed === 'playing', 'control: space resumes paused playback', { resumed });
  await client.page.evaluate((): void =>
    (window as unknown as { __test: { demoManager: { stopPlayback(): void } } }).__test.demoManager.stopPlayback());

  console.log(failures === 0 ? 'WEDGE-PROBE PASS' : `WEDGE-PROBE FAIL (${failures} verdicts)`);
  if (failures > 0) { process.exitCode = 1; }
} finally {
  await closeClient(client);
}
