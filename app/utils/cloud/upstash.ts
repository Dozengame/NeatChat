import { STORAGE_KEY } from "@/app/constant";
import type { SyncStore } from "@/app/store/sync";
import { chunks } from "../format";
import { requestBackup } from "./request";
import { chunkKey, INDEX_SUFFIX, parseIndex } from "./upstash-protocol";
import SparkMD5 from "spark-md5";

function newGeneration() {
  return Array.from(crypto.getRandomValues(new Uint8Array(16)), (byte) =>
    byte.toString(16).padStart(2, "0"),
  ).join("");
}

export type UpstashConfig = SyncStore["upstash"];
export type UpStashClient = ReturnType<typeof createUpstashClient>;

export function createUpstashClient(store: SyncStore) {
  const config = store.upstash;
  const storeKey = config.username.length === 0 ? STORAGE_KEY : config.username;
  const chunkCountKey = storeKey + INDEX_SUFFIX;
  let previousIndex: string | null | undefined;

  const proxyUrl =
    store.useProxy && store.proxyUrl.length > 0 ? store.proxyUrl : undefined;

  return {
    async check() {
      try {
        await this.redisGet(chunkCountKey);
        return true;
      } catch {
        return false;
      }
    },

    async redisGet(key: string): Promise<string | null> {
      return requestBackup(
        this.path(`get/${encodeURIComponent(key)}`, proxyUrl),
        {
          method: "GET",
          headers: this.headers(),
        },
        async (res) => {
          if (!res.ok) throw new Error(`Upstash read failed (${res.status})`);
          const data = await res.json();
          if (
            data?.error ||
            (data?.result !== null && typeof data?.result !== "string")
          ) {
            throw new Error("Invalid Upstash read response");
          }
          return data.result;
        },
      );
    },

    async redisWrite(action: "stage" | "publish", key: string, value: string) {
      return requestBackup(
        this.path(`${action}/${encodeURIComponent(key)}`, proxyUrl),
        {
          method: "POST",
          headers: this.headers(),
          body: value,
        },
        async (res) => {
          if (!res.ok) throw new Error(`Upstash write failed (${res.status})`);
          const data = await res.json();
          if (action === "publish" && data?.result === 0) {
            throw new Error("Remote backup changed during sync");
          }
          if (action === "publish" && data?.result === -1) {
            throw new Error("Incomplete backup");
          }
          if (data?.error || data?.result !== (action === "stage" ? "OK" : 1)) {
            throw new Error("Upstash did not confirm the write");
          }
        },
      );
    },

    async get() {
      const raw = await this.redisGet(chunkCountKey);
      if (raw === null) {
        previousIndex = null;
        return "";
      }
      const { count, generation, checksum } = parseIndex(raw);
      const parts: string[] = [];
      for (let i = 0; i < count; i += 4) {
        const batch = await Promise.all(
          Array.from({ length: Math.min(4, count - i) }, (_, offset) =>
            this.redisGet(chunkKey(storeKey, i + offset, generation)),
          ),
        );
        for (const part of batch) {
          if (!part) throw new Error("Incomplete backup");
          parts.push(part);
        }
      }
      const value = parts.join("");
      // The checksum detects incomplete or mixed generations, not authenticity.
      if (checksum !== undefined && SparkMD5.hash(value) !== checksum) {
        throw new Error("Backup checksum mismatch");
      }
      previousIndex = raw;
      return value;
    },

    async set(_: string, value: string) {
      if (!value) throw new Error("Empty backup");
      const current = await this.redisGet(chunkCountKey);
      if (previousIndex !== undefined && current !== previousIndex) {
        throw new Error("Remote backup changed during sync");
      }
      if (current !== null) parseIndex(current);
      // Concurrent writers must never share chunk keys, even on first sync.
      const generation = newGeneration();
      let count = 0;
      for (const part of chunks(value)) {
        await this.redisWrite(
          "stage",
          chunkKey(storeKey, count, generation),
          part,
        );
        count += 1;
      }
      const index = JSON.stringify({
        version: 2,
        count,
        generation,
        checksum: SparkMD5.hash(value),
      });
      await this.redisWrite(
        "publish",
        chunkCountKey,
        JSON.stringify({ expected: current, next: index }),
      );
      previousIndex = index;
    },

    headers() {
      return {
        Authorization: `Bearer ${config.apiKey}`,
      };
    },
    path(path: string, proxyUrl: string = "") {
      if (!path.endsWith("/")) {
        path += "/";
      }
      if (path.startsWith("/")) {
        path = path.slice(1);
      }

      if (proxyUrl.length > 0 && !proxyUrl.endsWith("/")) {
        proxyUrl += "/";
      }

      let url;
      const pathPrefix = "/api/upstash/";

      try {
        let u = new URL(proxyUrl + pathPrefix + path);
        // add query params
        u.searchParams.append("endpoint", config.endpoint);
        url = u.toString();
      } catch (e) {
        url =
          pathPrefix +
          path +
          "?endpoint=" +
          encodeURIComponent(config.endpoint);
      }

      return url;
    },
  };
}
