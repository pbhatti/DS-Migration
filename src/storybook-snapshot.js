import fs from "fs/promises";
import path from "path";
import { fileURLToPath } from "url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const DEFAULT_SNAPSHOT_PATH = path.join(__dirname, "..", "data", "storybook-snapshot.json");

export function getSnapshotPath() {
  return process.env.STORYBOOK_SNAPSHOT_PATH || DEFAULT_SNAPSHOT_PATH;
}

export async function loadSnapshotIds() {
  const filePath = getSnapshotPath();
  try {
    const raw = await fs.readFile(filePath, "utf8");
    const parsed = JSON.parse(raw);
    let ids;
    if (Array.isArray(parsed)) {
      ids = new Set(parsed);
    } else if (parsed && Array.isArray(parsed.ids)) {
      ids = new Set(parsed.ids);
    } else {
      ids = new Set();
    }
    return { ids, isFirstRun: false };
  } catch (err) {
    if (err.code === "ENOENT") {
      return { ids: new Set(), isFirstRun: true };
    }
    throw err;
  }
}

export function computeNewStorybookIds(currentEntries, previousIds) {
  const newOnes = [];
  for (const entry of currentEntries) {
    if (!previousIds.has(entry.id)) {
      newOnes.push({ id: entry.id, displayName: entry.displayName });
    }
  }
  return newOnes;
}

export async function saveSnapshotIds(entries) {
  const filePath = getSnapshotPath();
  const ids = entries.map((e) => e.id).sort();
  await fs.mkdir(path.dirname(filePath), { recursive: true });
  await fs.writeFile(filePath, JSON.stringify({ ids, updatedAt: new Date().toISOString() }, null, 2), "utf8");
}
