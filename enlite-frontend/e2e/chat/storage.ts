/**
 * Spec 134 (F13-19, criterion 5): looks for strings in everything the browser keeps for the origin, and can plant a
 * marker in the three places as the positive control of that search.
 */
import type { Page } from '@playwright/test';

const CONTROL_DB = 'qa134-control';

export interface Finding {
  where: 'localStorage' | 'sessionStorage' | 'indexedDB';
  needle: number;
}

/** One finding per place and needle. Bytes are searched as text and as base64. */
export function scanStorage(page: Page, needles: string[]): Promise<Finding[]> {
  return page.evaluate(async (wanted) => {
    const texts = (value: unknown, out: string[], seen = new Set<unknown>()): void => {
      if (typeof value === 'string') out.push(value);
      else if (value instanceof ArrayBuffer || ArrayBuffer.isView(value)) {
        const bytes = value instanceof ArrayBuffer ? new Uint8Array(value) : new Uint8Array(value.buffer, value.byteOffset, value.byteLength);
        out.push(new TextDecoder().decode(bytes), btoa(Array.from(bytes, (b) => String.fromCharCode(b)).join('')));
      } else if (value && typeof value === 'object' && !seen.has(value)) {
        seen.add(value);
        const entries = value instanceof Map || value instanceof Set ? Array.from(value.entries()) : Object.entries(value);
        entries.forEach((entry) => entry.forEach((part: unknown) => texts(part, out, seen)));
      }
    };
    const done = <T,>(request: IDBRequest<T>): Promise<T> =>
      new Promise((resolve, reject) => {
        request.onsuccess = () => resolve(request.result);
        request.onerror = () => reject(request.error);
      });

    const places: Record<string, string[]> = { localStorage: [], sessionStorage: [], indexedDB: [] };
    for (const [name, store] of [['localStorage', localStorage], ['sessionStorage', sessionStorage]] as const) {
      for (let i = 0; i < store.length; i += 1) places[name].push(store.key(i)!, store.getItem(store.key(i)!)!);
    }
    for (const { name } of await indexedDB.databases()) {
      const db = await done(indexedDB.open(name!));
      for (const storeName of Array.from(db.objectStoreNames)) {
        const store = db.transaction(storeName, 'readonly').objectStore(storeName);
        const [keys, values] = await Promise.all([done(store.getAllKeys()), done(store.getAll())]);
        texts([keys, values], places.indexedDB);
      }
      db.close();
    }
    return Object.entries(places).flatMap(([where, found]) =>
      wanted.flatMap((needle, index) => (found.some((text) => text.includes(needle)) ? [{ where, needle: index }] : [])),
    );
  }, needles) as Promise<Finding[]>;
}

export function plantMarker(page: Page, marker: string): Promise<void> {
  return page.evaluate(
    async ([text, dbName]) => {
      localStorage.setItem(dbName, text);
      sessionStorage.setItem(dbName, text);
      await new Promise<void>((resolve, reject) => {
        const request = indexedDB.open(dbName, 1);
        request.onupgradeneeded = () => request.result.createObjectStore('s');
        request.onerror = () => reject(request.error);
        request.onsuccess = () => {
          const tx = request.result.transaction('s', 'readwrite');
          tx.objectStore('s').put({ nested: [text] }, 'k');
          tx.oncomplete = () => {
            request.result.close();
            resolve();
          };
        };
      });
    },
    [marker, CONTROL_DB],
  );
}

export function removeMarker(page: Page): Promise<void> {
  return page.evaluate(async (dbName) => {
    localStorage.removeItem(dbName);
    sessionStorage.removeItem(dbName);
    await new Promise<void>((resolve, reject) => {
      const request = indexedDB.deleteDatabase(dbName);
      request.onsuccess = () => resolve();
      request.onerror = () => reject(request.error);
    });
  }, CONTROL_DB);
}
