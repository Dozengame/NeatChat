import { STORAGE_KEY } from "@/app/constant";
import type { SyncStore } from "@/app/store/sync";
import { requestBackup } from "./request";

export type WebDAVConfig = SyncStore["webdav"];
export type WebDavClient = ReturnType<typeof createWebDavClient>;

export function createWebDavClient(store: SyncStore) {
  const folder = STORAGE_KEY;
  const fileName = `${folder}/backup.json`;
  const config = store.webdav;
  const proxyUrl =
    store.useProxy && store.proxyUrl.length > 0 ? store.proxyUrl : undefined;

  return {
    async check() {
      try {
        // MKCOL returns 405 when the target collection already exists.
        return await requestBackup(
          this.path(folder, proxyUrl, "MKCOL"),
          { method: "GET", headers: this.headers() },
          (res) => [200, 201, 405].includes(res.status),
        );
      } catch {
        return false;
      }
    },

    async get(_key: string) {
      return requestBackup(
        this.path(fileName, proxyUrl),
        { method: "GET", headers: this.headers() },
        async (res) => {
          if (res.status === 404) return "";
          if (res.status !== 200) {
            throw new Error(`WebDAV read failed (${res.status})`);
          }
          const content = await res.text();
          if (!content.trim()) throw new Error("Empty WebDAV backup");
          return content;
        },
      );
    },

    async set(_key: string, value: string) {
      return requestBackup(
        this.path(fileName, proxyUrl),
        {
          method: "PUT",
          headers: this.headers(),
          body: value,
        },
        (res) => {
          if (![200, 201, 204].includes(res.status)) {
            throw new Error(`WebDAV write failed (${res.status})`);
          }
        },
      );
    },

    headers() {
      const auth = btoa(config.username + ":" + config.password);

      return {
        authorization: `Basic ${auth}`,
      };
    },
    path(path: string, proxyUrl: string = "", proxyMethod: string = "") {
      if (path.startsWith("/")) {
        path = path.slice(1);
      }

      if (proxyUrl.endsWith("/")) {
        proxyUrl = proxyUrl.slice(0, -1);
      }

      let url;
      const pathPrefix = "/api/webdav/";

      try {
        let u = new URL(proxyUrl + pathPrefix + path);
        // add query params
        u.searchParams.append("endpoint", config.endpoint);
        proxyMethod && u.searchParams.append("proxy_method", proxyMethod);
        url = u.toString();
      } catch (e) {
        url =
          pathPrefix +
          path +
          "?endpoint=" +
          encodeURIComponent(config.endpoint);
        if (proxyMethod) {
          url += "&proxy_method=" + proxyMethod;
        }
      }

      return url;
    },
  };
}
