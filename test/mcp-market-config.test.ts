import {
  buildConfiguredServerConfig,
  buildUserConfigFromServer,
} from "../app/components/mcp-market/helpers";
import { getPresetServersForLang } from "../app/components/mcp-market/presets";

test.each(["en", "cn"] as const)(
  "round-trips database and working directory paths in %s presets",
  (lang) => {
    const presets = getPresetServersForLang(lang);
    const directory = "/example folder/app";
    for (const id of ["git", "sqlite"]) {
      const preset = presets.find((server) => server.id.toLowerCase() === id)!;
      const form =
        id === "git"
          ? { directory }
          : { directory, dbPath: "/example folder/report.db" };
      const config = buildConfiguredServerConfig(preset, form);
      expect(config.args).toEqual([
        "--directory",
        directory,
        "run",
        "mcp-server-" + id,
        ...(form.dbPath ? ["--db-path", form.dbPath] : []),
      ]);
      expect(
        buildUserConfigFromServer(preset, { mcpServers: { [id]: config } }, id),
      ).toEqual(form);
      expect(() =>
        buildConfiguredServerConfig(preset, { ...form, directory: "   " }),
      ).toThrow("Invalid MCP path");
    }
  },
);
