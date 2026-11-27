import assert from "node:assert/strict";
import { readdir, readFile } from "node:fs/promises";
import { test } from "node:test";
import * as solids from "../index.js";

test("shipped grid catalog URLs reference exported models", async () => {
  const root = new URL(
    "../../../apps/terriamap/wwwroot/catalogs/",
    import.meta.url
  );
  let count = 0;
  async function scan(directory) {
    for (const entry of await readdir(directory, { withFileTypes: true })) {
      const path = new URL(
        entry.name + (entry.isDirectory() ? "/" : ""),
        directory
      );
      if (entry.isDirectory()) await scan(path);
      else if (entry.name.endsWith(".json")) {
        const text = await readFile(path, "utf8");
        const pattern =
          /api\/(?:createGrid|exportGrid)\/[^/"<>\s]+\/[^/"<>\s]+\/[^/"<>\s]+\/[^/"<>\s]+\/([^/"<>\s]+)\/([^/"<>\s]+)\//g;
        for (const [, category, model] of text.matchAll(pattern)) {
          assert.ok(
            solids[category]?.[model],
            `${path.pathname}: missing ${category}/${model}`
          );
          count++;
        }
      }
    }
  }
  await scan(root);
  assert.ok(count > 0, "expected catalog grid URLs");
});
