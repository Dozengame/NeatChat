import { StateStorage } from "zustand/middleware";
import { get, set, del, clear } from "idb-keyval";
import { safeLocalStorage } from "@/app/utils/storage";

const localStorage = safeLocalStorage();

class IndexedDBStorage implements StateStorage {
  constructor(private readonly validateHydration = true) {}

  // Only failed writes use this key. Unlike a legacy localStorage snapshot,
  // it supersedes IndexedDB until the next successful write to that database.
  private pendingKey(name: string) {
    return name + ":pending-indexeddb";
  }

  public async getItem(name: string): Promise<string | null> {
    if (!this.validateHydration) {
      const pending = localStorage.getItem(this.pendingKey(name));
      if (pending !== null) return pending;
    }
    try {
      return (await get(name)) ?? localStorage.getItem(name);
    } catch (error) {
      const fallback = localStorage.getItem(name);
      // A failed read is not evidence of an empty conversation database.
      if (!this.validateHydration && fallback === null) throw error;
      return fallback;
    }
  }

  public async setItem(name: string, value: string): Promise<void> {
    try {
      if (this.validateHydration) {
        const parsedValue = JSON.parse(value);
        if (!parsedValue?.state?._hasHydrated) {
          return;
        }
      }
      await set(name, value);
    } catch (error) {
      const key = this.validateHydration ? name : this.pendingKey(name);
      localStorage.setItem(key, value);
      if (!this.validateHydration && localStorage.getItem(key) !== value)
        throw error;
      return;
    }
    if (!this.validateHydration) localStorage.removeItem(this.pendingKey(name));
    localStorage.removeItem(name);
  }

  public async removeItem(name: string): Promise<void> {
    try {
      await del(name);
    } catch (error) {
      // The local fallback is authoritative while IndexedDB is unavailable.
    }
    if (!this.validateHydration) localStorage.removeItem(this.pendingKey(name));
    localStorage.removeItem(name);
  }

  public async clear(): Promise<void> {
    try {
      await clear();
    } catch (error) {
      // Always clear the fallback even when IndexedDB cannot be reached.
    }
    localStorage.clear();
  }
}

export const indexedDBStorage = new IndexedDBStorage();
export const rawIndexedDBStorage = new IndexedDBStorage(false);
