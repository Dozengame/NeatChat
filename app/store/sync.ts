import { getClientConfig } from "../config/client";
import { ApiPath, STORAGE_KEY, StoreKey } from "../constant";
import { createPersistStore } from "../utils/store";
import {
  getLocalAppState,
  GetStoreState,
  mergeAppState,
  parseBackup,
  serializeBackup,
  setLocalAppState,
} from "../utils/sync";
import { downloadAs, readFromFile } from "../utils";
import { showToast } from "../components/ui-lib-actions";
import Locale from "../locales";
import { createSyncClient, ProviderType } from "../utils/cloud";
import {
  collectBackupImages,
  restoreBackupImages,
} from "../utils/backup-images";

export interface WebDavConfig {
  server: string;
  username: string;
  password: string;
}

const isApp = !!getClientConfig()?.isApp;
let syncing = false;
export type SyncStore = GetStoreState<typeof useSyncStore>;

const DEFAULT_SYNC_STATE = {
  provider: ProviderType.WebDAV,
  useProxy: true,
  proxyUrl: ApiPath.Cors as string,

  webdav: {
    endpoint: "",
    username: "",
    password: "",
  },

  upstash: {
    endpoint: "",
    username: STORAGE_KEY,
    apiKey: "",
  },

  lastSyncTime: 0,
  lastProvider: "",
};

export const useSyncStore = createPersistStore(
  DEFAULT_SYNC_STATE,
  (set, get) => ({
    cloudSync() {
      const config = get()[get().provider];
      return Object.values(config).every((c) => c.toString().length > 0);
    },

    async export() {
      const datePart = isApp
        ? `${new Date().toLocaleDateString().replace(/\//g, "_")} ${new Date()
            .toLocaleTimeString()
            .replace(/:/g, "_")}`
        : new Date().toLocaleString();

      const fileName = `Backup-${datePart}.json`;
      try {
        const state = getLocalAppState();
        const images = await collectBackupImages(state);
        if (!(await downloadAs(serializeBackup(state, images), fileName)))
          return false;
        if (images.missing.length) {
          showToast(Locale.Settings.Sync.ExportMissing);
          return false;
        }
        return true;
      } catch {
        console.error("[Export] failed to create backup");
        showToast(Locale.Settings.Sync.ExportFailed);
        return false;
      }
    },

    async import() {
      try {
        const input = await readFromFile(true);
        if (input === undefined) return;
        const remoteState = parseBackup(input);
        const missing = await restoreBackupImages(remoteState);
        const localState = getLocalAppState();
        const mergedState = mergeAppState(localState, remoteState);
        setLocalAppState(mergedState);
        // Chat persistence is deferred. Reloading here can discard the import.
        showToast(
          missing
            ? Locale.Settings.Sync.ImportMissing
            : Locale.Settings.Sync.ImportSuccess,
        );
      } catch {
        console.error("[Import] failed to restore backup");
        showToast(Locale.Settings.Sync.ImportFailed);
      }
    },

    getClient() {
      const provider = get().provider;
      const client = createSyncClient(provider, get());
      return client;
    },

    async sync() {
      if (syncing) throw new Error("Sync is already running");
      const provider = get().provider;
      const config = get()[provider];
      const client = this.getClient();

      syncing = true;
      try {
        const remoteContent = await client.get(config.username);
        const localState = getLocalAppState();
        if (remoteContent !== "") {
          mergeAppState(localState, parseBackup(remoteContent));
          setLocalAppState(localState);
        }
        await client.set(config.username, serializeBackup(localState));
        set({ lastSyncTime: Date.now(), lastProvider: provider });
      } catch {
        console.error("[Sync] failed to synchronize state");
        throw new Error("Sync failed");
      } finally {
        syncing = false;
      }
    },

    async check() {
      const client = this.getClient();
      return await client.check();
    },
  }),
  {
    name: StoreKey.Sync,
    version: 1.2,

    migrate(persistedState, version) {
      const newState = persistedState as typeof DEFAULT_SYNC_STATE;

      if (version < 1.1) {
        newState.upstash.username = STORAGE_KEY;
      }

      if (version < 1.2) {
        if (
          (persistedState as typeof DEFAULT_SYNC_STATE).proxyUrl ===
          "/api/cors/"
        ) {
          newState.proxyUrl = "";
        }
      }

      return newState as any;
    },
  },
);
