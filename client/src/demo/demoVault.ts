// DemoVault - personal clip persistence in IndexedDB (via `idb`, the
// 1.2KB promise wrapper). Server upload is the *share* lane; the vault
// is the *yours* lane - clips survive refresh and upload failures, and
// each is downloadable to a .demo file to send to yourself.
// FIFO-evict past CAP so clip spam can't grow storage unbounded - IDB
// quota is per-origin and shared with everything else the page stores.

import { openDB, type IDBPDatabase, type IDBPTransaction } from 'idb';
import type { DemoFile } from './types.js';
import { ChildLogger } from '../core/Logger.js';

const logger = new ChildLogger('DemoVault');

const DB_NAME = 'fps-demos';
const STORE = 'clips';
// Meta-only store - list() would otherwise structured-clone ~35MB of
// DemoFile payloads through getAll just to render the tile shelf.
const META_STORE = 'meta';
const CAP = 300;

export interface VaultEntry {
  id: string;
  timestamp: number;
  description: string;
  projectileLifetime: number;
  weapon?: string;
  distance?: number;
  score?: number;
  mp4Name?: string;
  data: DemoFile;
}

export type VaultMeta = Omit<VaultEntry, 'data'>;

// Stored row shape: v4 rows carry the clip as serialized bytes instead of
// the DemoFile object graph - structured-cloning the tape (thousands of
// frame objects) blocked the main thread ~600ms per coolshot, while an
// ArrayBuffer clones as a memcpy. v3 rows with a live `data` object still
// read back legacy-style.
type VaultRow = VaultMeta & { bytes?: ArrayBuffer; data?: DemoFile };

// Meta rows also carry the payload size so stats() never has to touch
// the clip store - reading payloads to sum sizes was itself a multi-second
// boot hitch while legacy object-graph rows exist.
type VaultMetaRow = VaultMeta & { byteLen?: number };

export class DemoVault {
  private dbp: Promise<IDBPDatabase> | null = null;

  private db(): Promise<IDBPDatabase> {
    // Lazy: opening IDB on module load would fault sessions that never
    // record a clip (and jsdom tests, where IDB may not exist).
    if (!this.dbp) {
      this.dbp = openDB(DB_NAME, 3, {
        upgrade(db, _oldVersion, _newVersion, tx): void {
          if (!db.objectStoreNames.contains(STORE)) {
            db.createObjectStore(STORE, { keyPath: 'id' });
          }
          const store = tx.objectStore(STORE);
          if (!store.indexNames.contains('ts')) {store.createIndex('ts', 'timestamp');}
          if (!db.objectStoreNames.contains(META_STORE)) {
            // Upgrade stays synchronous - async backfill inside an
            // upgrade transaction races its auto-commit. v2 rows get a
            // meta row lazily on the next list() (see drift check there).
            const meta = db.createObjectStore(META_STORE, { keyPath: 'id' });
            meta.createIndex('ts', 'timestamp');
          }
        },
      });
      this.dbp.catch((): void => { this.dbp = null; });
    }
    return this.dbp;
  }

  /** `bytes` is the caller's serializeDemo output - the save flow already
   *  serialized once for the upload lane, so re-walking the tape here
   *  would pay the same cost twice per coolshot. */
  async put(entry: VaultEntry, bytes: ArrayBuffer): Promise<void> {
    try {
      const db = await this.db();
      const tx = db.transaction([STORE, META_STORE], 'readwrite');
      const meta: VaultMetaRow = Object.assign({}, entry);
      delete (meta as { data?: unknown }).data;
      meta.byteLen = bytes.byteLength;
      const row: VaultRow = Object.assign({}, meta, { bytes });
      await tx.objectStore(STORE).put(row);
      await tx.objectStore(META_STORE).put(meta);
      await this.evict(tx);
      await tx.done;
    } catch (error) {
      // Vault failing must never eat a clip - memory copy is primary.
      logger.warn('Vault put failed', error);
    }
  }

  async get(id: string): Promise<DemoFile | undefined> {
    try {
      const rec = await (await this.db()).get(STORE, id) as VaultRow | undefined;
      if (!rec) {return undefined;}
      if (rec.bytes) {
        const { deserializeDemo } = await import('./demoReader.js');
        return deserializeDemo(rec.bytes);
      }
      if (rec.data) {
        // Legacy object-graph row: migrate it to bytes now that we've
        // paid the deserialize anyway (deliberate playback click), so no
        // path ever reads the graph again. Fire-and-forget - the vault
        // rewrite must not hold the play.
        const { data } = rec;
        void (async(): Promise<void> => {
          try {
            const { serializeDemo } = await import('./demoWriter.js');
            const bytes = serializeDemo(data);
            const tx = (await this.db()).transaction([STORE, META_STORE], 'readwrite');
            const meta = Object.assign({}, rec) as VaultRow;
            delete meta.data;
            delete meta.bytes;
            (meta as VaultMetaRow).byteLen = bytes.byteLength;
            await tx.objectStore(STORE).put(Object.assign({}, meta, { bytes }));
            await tx.objectStore(META_STORE).put(meta);
            await tx.done;
          } catch { /* migration is opportunistic - a failure just retries next play */ }
        })();
        return data;
      }
      return undefined;
    } catch (error) {
      logger.warn('Vault get failed', error);
      return undefined;
    }
  }

  async list(): Promise<VaultMeta[]> {
    try {
      const db = await this.db();
      // Meta-store drift check: v2 rows predate it (and a failed put could
      // leave clip-without-meta) - backfill once rather than 413-ing the
      // shelf permanently.
      const [clipCount, metaCount] = await Promise.all([
        db.count(STORE), db.count(META_STORE),
      ]);
      if (metaCount !== clipCount) {await this.backfillMeta(db);}
      const all = await db.getAll(META_STORE) as VaultMeta[];
      all.sort((a, b): number => b.timestamp - a.timestamp);
      return all;
    } catch (error) {
      logger.warn('Vault list failed', error);
      return [];
    }
  }

  // Serialized-size stats for the vault footer. Reads ONLY the meta store:
  // this runs at boot (panel constructor) and getAll(STORE) used to
  // deserialize every legacy object-graph tape on the main thread - the
  // multi-second IDB boot hitch. Legacy rows predating byteLen contribute
  // count but no size until they migrate (on play) or age out.
  async stats(): Promise<{ count: number; bytes: number }> {
    try {
      const db = await this.db();
      const all = await db.getAll(META_STORE) as VaultMetaRow[];
      let bytes = 0;
      for (const e of all) { bytes += e.byteLen ?? 0; }
      return { count: all.length, bytes };
    } catch { return { count: 0, bytes: 0 }; }
  }

  // Every clip as serialized bytes - the ZIP export source.
  async dumpAll(): Promise<{ name: string; data: Uint8Array }[]> {
    try {
      const db = await this.db();
      const all = await db.getAll(STORE) as VaultRow[];
      all.sort((a, b): number => a.timestamp - b.timestamp);
      const { serializeDemo } = await import('./demoWriter.js');
      return all.map((e, i): { name: string; data: Uint8Array } => ({
        name: `${String(i + 1).padStart(3, '0')}_${e.id.replace(/[^\w.-]/g, '_').slice(0, 40)}.demo`,
        data: e.bytes ? new Uint8Array(e.bytes) : new Uint8Array(serializeDemo(e.data!)),
      }));
    } catch { return []; }
  }

  // Rebuild the meta store from the clip rows - only runs when the two
  // counts disagree, i.e. on first list() after the v2→v3 upgrade.
  private async backfillMeta(db: IDBPDatabase): Promise<void> {
    try {
      const tx = db.transaction([STORE, META_STORE], 'readwrite');
      for await (const cursor of tx.objectStore(STORE).iterate()) {
        const m = Object.assign({}, cursor.value) as VaultRow;
        delete (m as { data?: unknown }).data;
        delete (m as { bytes?: unknown }).bytes;
        await tx.objectStore(META_STORE).put(m);
      }
      await tx.done;
    } catch (error) {
      logger.warn('Vault meta backfill failed', error);
    }
  }

  // FIFO: newest survive; oldest go once past CAP. The 'ts' index cursor
  // deletes by key without deserializing clip payloads - getAll would
  // pull ~35MB of DemoFiles through structured clone on every put.
  // Both stores evict in the same tx so meta can never orphan.
  private async evict(tx: IDBPTransaction<unknown, string[], 'readwrite'>): Promise<void> {
    const clips = tx.objectStore(STORE);
    let excess = (await clips.count()) - CAP;
    if (excess <= 0) { return; }
    const meta = tx.objectStore(META_STORE);
    for await (const cursor of clips.index('ts').iterate()) {
      if (excess <= 0) { break; }
      await cursor.delete();
      await meta.delete(cursor.primaryKey as string);
      excess -= 1;
    }
  }
}
