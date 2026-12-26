/** @jest-environment node */
import { readFileSync } from "fs";
import { load } from "js-yaml";
import tauriConfig from "../src-tauri/tauri.conf.json";

test("publishes the latest image pulled by both Compose profiles", () => {
  const image = "dozengame/neatchat";
  const workflow = load(readFileSync(".github/workflows/docker.yml", "utf8"));
  const compose = load(readFileSync("docker-compose.yml", "utf8"));

  expect(workflow).toHaveProperty(
    "jobs.push_to_registry.steps",
    expect.arrayContaining([
      expect.objectContaining({
        id: "meta",
        with: expect.objectContaining({
          images: image,
          tags: expect.stringContaining("type=raw,value=latest"),
        }),
      }),
    ]),
  );
  for (const service of ["NeatChat", "NeatChat-proxy"]) {
    expect(compose).toHaveProperty(
      `services.${service}.image`,
      `${image}:latest`,
    );
  }
});

test("includes both distribution notices in standalone traces", () => {
  const env = jest.replaceProperty(process, "env", {
    ...process.env,
    BUILD_MODE: "standalone",
  });
  try {
    const config = require("../next.config.mjs").default;
    expect(config.experimental.outputFileTracingIncludes?.["/**"]).toEqual(
      expect.arrayContaining(["./LICENSE", "./NOTICE"]),
    );
  } finally {
    env.restore();
  }
});

test("retains the Windows installer identity used for upgrades", () => {
  // Tauri 1.x uses the second identifier segment when publisher is omitted.
  const bundle: { identifier: string; publisher?: string } =
    tauriConfig.tauri.bundle;
  const manufacturer = bundle.publisher ?? bundle.identifier.split(".")[1];
  expect(bundle.identifier).toBe("com.tianzhentech.neatchat");
  expect(manufacturer).toBe("tianzhentech");
  expect(tauriConfig.package.productName).toBe("NeatChat");
});
