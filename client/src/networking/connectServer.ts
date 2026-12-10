import type { NetworkManager } from './NetworkManager.js';
import type { ChildLogger } from '../core/Logger.js';
import type { LoadProfiler } from '../utils/profiling.js';
import type { MapSnapshot } from '../game/net/mapAssets.js';

export interface ConnectCtx {
  serverUrl: string;
  /** Classic is a solo ruleset - connecting would hand ball ownership to the
   *  server sim, which enrages and spawns the full roster behind your back. */
  classicMode: boolean;
  networkManager: NetworkManager;
  logger: ChildLogger;
  fragMessages?: { show(text: string): void } | null;
  profiler: LoadProfiler;
  /** The map this client built - an online session must hand it to peers through
   *  gameState or both ends silently live in different worlds. */
  bootMap?: MapSnapshot | null;
  /** Fleet only: re-resolve the ws target through the matchmaker before a
   *  reconnect - the room's worker may have re-homed since the last URL. */
  resolveUrl?: () => Promise<string | null>;
}

export async function connectServer(ctx: ConnectCtx): Promise<void> {
  const { serverUrl, classicMode, networkManager, logger, profiler } = ctx;
  if (!classicMode) {
    profiler.markTime('networkConnectStart');
    networkManager.connect(serverUrl, undefined, ctx.resolveUrl).then((): void => {
      profiler.markTime('networkConnected');
      logger.info(`Connected to server at ${serverUrl}`);
    return; }).catch((error): void => {
      logger.error('Failed to connect to server', error);
    });
  }
}
