import "dotenv/config";
import { Client } from "@notionhq/client";
import { normalizeName } from "./normalize-name.js";
import {
  FIGMA_PAGE_ATOMS,
  FIGMA_PAGE_MOLECULES,
  FIGMA_PAGE_ORGANISMS,
  NOTION_TYPE_ATOMS,
  NOTION_TYPE_MOLECULES,
  NOTION_TYPE_ORGANISMS,
  NOTION_TYPE_NOT_DEFINED,
  classifyByFigmaPages
} from "./figma-type-match.js";

const FIGMA_ACCESS_TOKEN = process.env.FIGMA_ACCESS_TOKEN;
const FIGMA_FILE_KEY = process.env.FIGMA_FILE_KEY;
const NOTION_TOKEN = process.env.NOTION_TOKEN;
const NOTION_DATABASE_ID = process.env.NOTION_DATABASE_ID;

const TYPE_PROPERTY = "Type";

const DRY_RUN = process.argv.includes("--dry-run");
/** Default on: exact + single partial per page. Set FIGMA_CLASSIFY_PARTIAL=0 for exact-only. */
const ALLOW_PARTIAL_MATCH =
  process.env.FIGMA_CLASSIFY_PARTIAL !== "0" &&
  process.env.FIGMA_CLASSIFY_PARTIAL !== "false";

if (!FIGMA_ACCESS_TOKEN || !FIGMA_FILE_KEY) {
  throw new Error("Missing FIGMA_ACCESS_TOKEN or FIGMA_FILE_KEY in .env");
}
if (!NOTION_TOKEN || !NOTION_DATABASE_ID) {
  throw new Error("Missing NOTION_TOKEN or NOTION_DATABASE_ID in .env");
}

const notion = new Client({ auth: NOTION_TOKEN });

const TYPE_SELECT_OPTIONS = [
  { name: NOTION_TYPE_ATOMS, color: "blue" },
  { name: NOTION_TYPE_MOLECULES, color: "purple" },
  { name: NOTION_TYPE_ORGANISMS, color: "orange" },
  { name: NOTION_TYPE_NOT_DEFINED, color: "gray" }
];

function extractFrameNames(nodes) {
  const names = new Set();
  if (!nodes || !Array.isArray(nodes)) return names;

  for (const node of nodes) {
    if (node.type === "FRAME" && node.name) {
      names.add(node.name.trim());
    } else if (node.type === "GROUP" && node.children) {
      for (const name of extractFrameNames(node.children)) {
        names.add(name);
      }
    }
  }
  return names;
}

function toEntries(rawNames) {
  return [...rawNames].map((displayName) => ({
    displayName,
    norm: normalizeName(displayName)
  }));
}

/**
 * Loads top-level FRAME names from Figma pages named Atoms, Molecules, Organisms.
 */
async function fetchFigmaEntriesByTier(fileKey, token) {
  const url = `https://api.figma.com/v1/files/${fileKey}?depth=2`;
  const res = await fetch(url, {
    headers: { "X-Figma-Token": token }
  });

  if (!res.ok) {
    const err = await res.text();
    throw new Error(`Figma API error ${res.status}: ${err}`);
  }

  const data = await res.json();
  const document = data.document;
  if (!document || !document.children) {
    throw new Error("Figma file has no document or pages");
  }

  const pages = [FIGMA_PAGE_ATOMS, FIGMA_PAGE_MOLECULES, FIGMA_PAGE_ORGANISMS];
  const byName = Object.fromEntries(pages.map((p) => [p, []]));

  for (const page of document.children) {
    if (page.type !== "CANVAS") continue;
    if (pages.includes(page.name)) {
      byName[page.name] = toEntries(extractFrameNames(page.children));
    }
  }

  for (const p of pages) {
    if (byName[p].length === 0) {
      console.warn(
        `Warning: No Figma page named exactly "${p}" found (or no artboards on that page).`
      );
    }
  }

  return {
    atomEntries: byName[FIGMA_PAGE_ATOMS],
    moleculeEntries: byName[FIGMA_PAGE_MOLECULES],
    organismEntries: byName[FIGMA_PAGE_ORGANISMS]
  };
}

function propToPlainText(prop) {
  if (!prop) return "";
  if (prop.type === "title") {
    return (prop.title || []).map((t) => t.plain_text).join("").trim();
  }
  if (prop.type === "rich_text") {
    return (prop.rich_text || []).map((t) => t.plain_text).join("").trim();
  }
  return "";
}

function getComponentLabelFromProps(props) {
  const p =
    props["Component name"] ||
    props["Task name"] ||
    props["Name"] ||
    Object.values(props || {}).find((x) => x.type === "title" || x.type === "rich_text");
  return propToPlainText(p);
}

function logManualTypeInstructions() {
  console.error(`
Create a **Select** property named "${TYPE_PROPERTY}" on your DS Migration database with exactly these options:
  - ${NOTION_TYPE_ATOMS}
  - ${NOTION_TYPE_MOLECULES}
  - ${NOTION_TYPE_ORGANISMS}
  - ${NOTION_TYPE_NOT_DEFINED}
Then share the database with your Notion integration and run again.
`);
}

async function queryAllDatabasePages(databaseId) {
  const results = [];
  let hasMore = true;
  let startCursor;

  while (hasMore) {
    const response = await notion.databases.query({
      database_id: databaseId,
      start_cursor: startCursor,
      page_size: 100
    });
    results.push(...response.results);
    hasMore = response.has_more;
    startCursor = response.next_cursor ?? undefined;
  }
  return results;
}

async function verifyTypePropertyExistsForRun() {
  const db = await notion.databases.retrieve({ database_id: NOTION_DATABASE_ID });
  const existing = db.properties[TYPE_PROPERTY];

  if (!existing) {
    console.error(`\nNotion database has no "${TYPE_PROPERTY}" property.\n`);
    logManualTypeInstructions();
    process.exit(1);
  }

  if (existing.type !== "select") {
    console.error(
      `\nNotion database has "${TYPE_PROPERTY}" with type "${existing.type}" (expected select).\n`
    );
    logManualTypeInstructions();
    process.exit(1);
  }

  return existing;
}

async function ensureTypePropertyExists() {
  const db = await notion.databases.retrieve({ database_id: NOTION_DATABASE_ID });
  const existing = db.properties[TYPE_PROPERTY];

  if (existing) {
    if (existing.type === "select") {
      const opts = existing.select?.options || [];
      const byName = new Map(opts.map((o) => [o.name, o]));
      let changed = false;
      for (const opt of TYPE_SELECT_OPTIONS) {
        if (!byName.has(opt.name)) {
          byName.set(opt.name, opt);
          changed = true;
        }
      }
      if (changed) {
        await notion.databases.update({
          database_id: NOTION_DATABASE_ID,
          properties: {
            [TYPE_PROPERTY]: {
              select: { options: [...byName.values()] }
            }
          }
        });
        console.log(
          `Updated "${TYPE_PROPERTY}" select options (ensured Atoms, Molecules, Organisms, not defined).`
        );
      }
      return;
    }

    console.error(
      `\nNotion database has "${TYPE_PROPERTY}" with type "${existing.type}" (expected select).`
    );
    logManualTypeInstructions();
    process.exit(1);
  }

  try {
    await notion.databases.update({
      database_id: NOTION_DATABASE_ID,
      properties: {
        [TYPE_PROPERTY]: {
          select: {
            options: TYPE_SELECT_OPTIONS.map((o) => ({ ...o }))
          }
        }
      }
    });
    console.log(
      `Created Notion property "${TYPE_PROPERTY}" (select: ${NOTION_TYPE_ATOMS}, ${NOTION_TYPE_MOLECULES}, ${NOTION_TYPE_ORGANISMS}, ${NOTION_TYPE_NOT_DEFINED}).`
    );
  } catch (e) {
    console.error(`\nCould not create "${TYPE_PROPERTY}" via API (${e.message}).\n`);
    logManualTypeInstructions();
    process.exit(1);
  }
}

async function main() {
  console.log(DRY_RUN ? "--- DRY RUN (no Notion writes) ---\n" : "");
  console.log(
    `Matching mode: ${ALLOW_PARTIAL_MATCH ? "unified: any exact beats any partial; duplicate exacts tie-break Atoms→Molecules→Organisms; duplicate partials tie-break by closest name length, then Molecules→Atoms→Organisms" : "exact artboard name only"}`
  );

  if (DRY_RUN) {
    await verifyTypePropertyExistsForRun();
    console.log(
      `[dry-run] "${TYPE_PROPERTY}" is a Select — OK. No Notion updates will be written.\n`
    );
  } else {
    await ensureTypePropertyExists();
  }

  console.log(
    `Fetching Figma artboards from "${FIGMA_PAGE_ATOMS}", "${FIGMA_PAGE_MOLECULES}", "${FIGMA_PAGE_ORGANISMS}" (depth=2)...`
  );
  const { atomEntries, moleculeEntries, organismEntries } = await fetchFigmaEntriesByTier(
    FIGMA_FILE_KEY,
    FIGMA_ACCESS_TOKEN
  );
  console.log(
    `Found ${atomEntries.length} on "${FIGMA_PAGE_ATOMS}", ${moleculeEntries.length} on "${FIGMA_PAGE_MOLECULES}", ${organismEntries.length} on "${FIGMA_PAGE_ORGANISMS}".`
  );

  console.log("Fetching Notion rows...");
  const pages = await queryAllDatabasePages(NOTION_DATABASE_ID);

  const figmaPayload = { atomEntries, moleculeEntries, organismEntries };
  const matchOpts = { allowPartialMatch: ALLOW_PARTIAL_MATCH };

  let updated = 0;
  for (const page of pages) {
    const props = page.properties || {};
    const label = getComponentLabelFromProps(props);
    if (!label) {
      console.log(
        `skip | notionPage=${page.id} | no Component/Task name | Type unchanged`
      );
      continue;
    }

    const r = classifyByFigmaPages(label, figmaPayload, matchOpts);
    const artboardInfo = r.matchedFigmaArtboard ? `"${r.matchedFigmaArtboard}"` : "—";

    console.log(
      `Notion: "${label}" | Figma page: ${r.matchedFigmaPage} | artboard: ${artboardInfo} | confidence: ${r.confidence} | Type: ${r.notionType}` +
        (r.note ? ` | (${r.note})` : "")
    );

    if (!DRY_RUN) {
      await notion.pages.update({
        page_id: page.id,
        properties: {
          [TYPE_PROPERTY]: {
            select: { name: r.notionType }
          }
        }
      });
      updated += 1;
    }
  }

  if (DRY_RUN) {
    console.log("\nDry run finished. Run without --dry-run to write Notion.");
  } else {
    console.log(`\nDone. Updated ${updated} row(s).`);
  }
}

main().catch((err) => {
  console.error("Classify failed:", err);
  process.exit(1);
});
