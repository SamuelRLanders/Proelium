import { decodeSave, encodeSave, SAVE_VERSION } from "../sim/save";
import type { WorldSave } from "../sim/world";

/**
 * Where saved games are kept. Behind this interface so the game can move to desktop (files on
 * disk) without touching anything else; in the browser it's IndexedDB.
 */
export interface SaveStore {
  /** Every save, newest first, without the game data. */
  list(): Promise<SaveMeta[]>;
  /** One save's game data, or undefined if there's no such save. */
  read(id: string): Promise<WorldSave | undefined>;
  /** Keeps a save under a new id and returns its summary. */
  write(name: string, save: WorldSave): Promise<SaveMeta>;
  remove(id: string): Promise<void>;
}

/** What a save list shows. */
export interface SaveMeta {
  id: string;
  name: string;
  /** When it was saved: ms since 1970 (wall clock; it's not part of the sim). */
  savedAt: number;
  tick: number;
  phase: number;
  version: number;
}

const DB_NAME = "proelium";
const DB_VERSION = 1;
const META = "saveMeta";
const DATA = "saveData";

function request<T>(r: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    r.onsuccess = () => resolve(r.result);
    r.onerror = () => reject(r.error);
  });
}

function done(tx: IDBTransaction): Promise<void> {
  return new Promise((resolve, reject) => {
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
    tx.onabort = () => reject(tx.error);
  });
}

/** Saves in the browser's IndexedDB: summaries and game data in separate stores, so listing stays cheap. */
export class IndexedDbSaveStore implements SaveStore {
  private db: Promise<IDBDatabase> | null = null;

  private open(): Promise<IDBDatabase> {
    if (!this.db) {
      const r = indexedDB.open(DB_NAME, DB_VERSION);
      r.onupgradeneeded = () => {
        const db = r.result;
        if (!db.objectStoreNames.contains(META)) db.createObjectStore(META, { keyPath: "id" });
        if (!db.objectStoreNames.contains(DATA)) db.createObjectStore(DATA);
      };
      this.db = request(r);
      this.db.catch(() => (this.db = null));
    }
    return this.db;
  }

  async list(): Promise<SaveMeta[]> {
    const db = await this.open();
    const all = await request(db.transaction(META).objectStore(META).getAll() as IDBRequest<SaveMeta[]>);
    return all.sort((a, b) => b.savedAt - a.savedAt);
  }

  async read(id: string): Promise<WorldSave | undefined> {
    const db = await this.open();
    return (await request(db.transaction(DATA).objectStore(DATA).get(id))) as WorldSave | undefined;
  }

  async write(name: string, save: WorldSave): Promise<SaveMeta> {
    const db = await this.open();
    const meta: SaveMeta = {
      id: crypto.randomUUID(),
      name,
      savedAt: Date.now(),
      tick: save.tick,
      phase: save.phase,
      version: save.version,
    };
    const tx = db.transaction([META, DATA], "readwrite");
    tx.objectStore(DATA).put(save, meta.id);
    tx.objectStore(META).put(meta);
    await done(tx);
    return meta;
  }

  async remove(id: string): Promise<void> {
    const db = await this.open();
    const tx = db.transaction([META, DATA], "readwrite");
    tx.objectStore(DATA).delete(id);
    tx.objectStore(META).delete(id);
    await done(tx);
  }
}

/** Downloads a save as a file. */
export function exportSave(save: WorldSave, fileName: string): void {
  const blob = new Blob([encodeSave(save)], { type: "application/json" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = fileName;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

/** Reads a save from a file the player picked. Throws if it isn't a save this version can read. */
export async function importSave(file: File): Promise<WorldSave> {
  let save: WorldSave;
  try {
    save = decodeSave(await file.text()) as WorldSave;
  } catch {
    throw new Error("that file isn't a proelium save");
  }
  if (!save || typeof save !== "object" || save.version !== SAVE_VERSION) {
    throw new Error(`can't read this save (version ${save?.version ?? "unknown"}, this game reads ${SAVE_VERSION})`);
  }
  return save;
}
