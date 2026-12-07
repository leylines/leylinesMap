import { readFileSync, realpathSync } from "node:fs";
import path from "node:path";
import JSON5 from "json5";
import { loadPointStyles } from "../lib/pointStyles.js";

// Configuration preflight only: no listener, database, or generated-file writes.
try {
  if (process.argv.length !== 3) {
    throw new Error(
      "Usage: node check-point-styles.mjs /path/to/serverconfig.json"
    );
  }
  const file = realpathSync(process.argv[2]);
  let settings;
  try {
    settings = JSON5.parse(
      readFileSync(file, "utf8").replace(/^\s*#.*$/gm, "")
    );
  } catch {
    throw new Error("Unable to parse serverconfig as JSON5");
  }
  if (!settings || typeof settings !== "object" || Array.isArray(settings)) {
    throw new Error("serverconfig must be a JSON object");
  }
  if (typeof settings.pointStylesFile === "string") {
    console.log(
      `Checking point styles file: ${path.resolve(path.dirname(file), settings.pointStylesFile)}`
    );
  }
  const styles = loadPointStyles({
    pointStyles: settings.pointStyles,
    pointStylesFile: settings.pointStylesFile,
    configDir: path.dirname(file)
  });
  console.log(
    styles
      ? `Point styles OK (revision ${styles.revision}).`
      : "No point styling configured; legacy defaults apply."
  );
} catch (error) {
  console.error(`Point styles check failed: ${error.message}`);
  if (error.message === "Invalid JSON5 in pointStylesFile") {
    console.error(
      'A separate style file needs a complete object such as {"sources": {...}}, not the inline "pointStyles": {...} fragment.'
    );
  }
  process.exitCode = 1;
}
