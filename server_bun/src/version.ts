// Manifest version, read once at boot so /health and /serverinfo can say
// which code a box runs. CI advances the patch on every push to master.
//
// This file is inside the browser bundle too (P2P host embeds the server
// modules), so it must not statically import node:fs - vite externalizes
// it and the shim's property access throws the module eval away, taking
// MessageHandler down with it. process.getBuiltinModule is invisible to
// vite's static analysis and exists in both node 22+ and Bun; in the
// browser there is no process and the version is informational anyway.
declare const process: {
  getBuiltinModule?: (m: string) => { readFileSync: (p: URL, e: 'utf8') => string } | undefined;
} | undefined;

function fsRead(url: URL): string | null {
  try {
    const g = globalThis as { Bun?: unknown };
    if (g.Bun && typeof process !== 'undefined') {
      const fs = process.getBuiltinModule?.('node:fs');
      return fs?.readFileSync(url, 'utf8') ?? null;
    }
    return null;
  } catch {
    return null;
  }
}

function readVersion(): string {
  // An image built without the manifest must still boot; the version is informational.
  const text = fsRead(new URL('../package.json', import.meta.url));
  if (text === null) { return '0.0.0'; }
  try {
    const pkg = JSON.parse(text) as { version?: string };
    return pkg.version ?? '0.0.0';
  } catch {
    return '0.0.0';
  }
}

// Deploy-stamped build hash - _tools/deploy_server.sh writes build.txt
// next to this dir with the source commit, so /health can report exactly
// what the box runs (the box has no .git). Absent locally = dev build.
function readBuild(): string | null {
  return fsRead(new URL(/* @vite-ignore */ '../build.txt', import.meta.url))?.trim() || null;
}

export const SERVER_VERSION = readVersion();
export const SERVER_BUILD = readBuild();
