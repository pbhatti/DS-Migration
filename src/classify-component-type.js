import "dotenv/config";
import { Client } from "@notionhq/client";
import { normalizeName } from "./normalize-name.js";

const FIGMA_ACCESS_TOKEN = process.env.FIGMA_ACCESS_TOKEN;
const FIGMA_FILE_KEY = process.env.FIGMA_FILE_KEY;
const NOTION_TOKEN = process.env.NOTION_TOKEN;
const NOTION_DATABASE_ID = process.env.NOTION_DATABASE_ID;

const ATOMS_PAGE_NAME = "Atoms";
const MOLECULES_PAGE_NAME = "Molecules";
const TYPE_PROPERTY = "Type";
/** Notion select option label (must match database options exactly). */
const TYPE_ATOMS = "Atoms";
const TYPE_MOLECULES = "Molecules";
const TYPE_NOT_DEFINED = "not defined";

const DRY_RUN = process.argv.includes("--dry-run");
/** When false (default), only exact normalized artboard names match. Prevents "Table" → "Table Filters". Set to 1 to allow single partial match (legacy). */
const ALLOW_PARTIAL_MATCH =
  process.env.FIGMA_CLASSIFY_PARTIAL === "1" ||
  process.env.FIGMA_CLASSIFY_PARTIAL === "true";

if (!FIGMA_ACCESS_TOKEN || !FIGMA_FILE_KEY) {
  throw new Error("Missing FIGMA_ACCESS_TOKEN or FIGMA_FILE_KEY in .env");
}
if (!NOTION_TOKEN || !NOTION_DATABASE_ID) {
  throw new Error("Missing NOTION_TOKEN or NOTION_DATABASE_ID in .env");
}

const notion = new Client({ auth: NOTION_TOKEN });

const TYPE_SELECT_OPTIONS = [
  { name: TYPE_ATOMS, color: "blue" },
  { name: TYPE_MOLECULES, color: "purple" },
  { name: TYPE_NOT_DEFINED, color: "gray" }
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

async function fetchAtomsAndMoleculesEntries(fileKey, token) {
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

  let atomEntries = [];
  let moleculeEntries = [];

  for (const page of document.children) {
    if (page.type !== "CANVAS") continue;
    if (page.name === ATOMS_PAGE_NAME) {
      atomEntries = toEntries(extractFrameNames(page.children));
    }
    if (page.name === MOLECULES_PAGE_NAME) {
      moleculeEntries = toEntries(extractFrameNames(page.children));
    }
  }

  if (atomEntries.length === 0) {
    console.warn(
      `Warning: No Figma page named exactly "${ATOMS_PAGE_NAME}" found (or no artboards).`
    );
  }
  if (moleculeEntries.length === 0) {
    console.warn(
      `Warning: No Figma page named exactly "${MOLECULES_PAGE_NAME}" found (or no artboards).`
    );
  }

  return { atomEntries, moleculeEntries };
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

/**
 * Default: exact normalized match only (same artboard name as in Figma).
 * Optional partial: exactly one substring match (can misclassify e.g. Table vs Table Filters).
 */
function matchOnPage(componentName, entries) {
  const taskNorm = normalizeName(componentName);
  if (!taskNorm) return { kind: "empty" };

  const exact = entries.find((e) => e.norm === taskNorm);
  if (exact) {
    return { kind: "exact", matchedName: exact.displayName };
  }

  if (!ALLOW_PARTIAL_MATCH) {
    return { kind: "none" };
  }

  const partials = entries.filter(
    (e) => e.norm.includes(taskNorm) || taskNorm.includes(e.norm)
  );

  if (partials.length === 1) {
    return { kind: "partial", matchedName: partials[0].displayName };
  }
  if (partials.length > 1) {
    return { kind: "ambiguous", count: partials.length };
  }
  return { kind: "none" };
}

/**
 * 1) Atoms: exact match (optional single partial if FIGMA_CLASSIFY_PARTIAL=1)
 * 2) Else Molecules: same
 * 3) Else → not defined
 */
function classifyComponent(componentName, atomEntries, moleculeEntries) {
  const taskNorm = normalizeName(componentName);
  if (!taskNorm) {
    return {
      notionType: TYPE_NOT_DEFINED,
      matchedFigmaPage: "none",
      confidence: "none",
      matchedFigmaArtboard: null,
      note: "empty component name"
    };
  }

  const atomMatch = matchOnPage(componentName, atomEntries);
  if (
    atomMatch.kind === "exact" ||
    (ALLOW_PARTIAL_MATCH && atomMatch.kind === "partial")
  ) {
    return {
      notionType: TYPE_ATOMS,
      matchedFigmaPage: ATOMS_PAGE_NAME,
      confidence: atomMatch.kind === "exact" ? "exact" : "partial",
      matchedFigmaArtboard: atomMatch.matchedName,
      note: null
    };
  }

  const molMatch = matchOnPage(componentName, moleculeEntries);
  if (
    molMatch.kind === "exact" ||
    (ALLOW_PARTIAL_MATCH && molMatch.kind === "partial")
  ) {
    return {
      notionType: TYPE_MOLECULES,
      matchedFigmaPage: MOLECULES_PAGE_NAME,
      confidence: molMatch.kind === "exact" ? "exact" : "partial",
      matchedFigmaArtboard: molMatch.matchedName,
      note: null
    };
  }

  return {
    notionType: TYPE_NOT_DEFINED,
    matchedFigmaPage: "none",
    confidence: "none",
    matchedFigmaArtboard: null,
    note:
      atomMatch.kind === "ambiguous"
        ? `ambiguous partial on Atoms (${atomMatch.count} candidates)`
        : molMatch.kind === "ambiguous"
          ? `ambiguous partial on Molecules (${molMatch.count} candidates)`
          : ALLOW_PARTIAL_MATCH
            ? "no exact or single-partial match on Atoms or Molecules"
            : "no exact artboard name match on Atoms or Molecules (set FIGMA_CLASSIFY_PARTIAL=1 to allow partial)"
  };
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

function logManualTypeInstructions() {
  console.error(`
Create a **Select** property named "${TYPE_PROPERTY}" on your DS Migration database with exactly these options:
  - ${TYPE_ATOMS}
  - ${TYPE_MOLECULES}
  - ${TYPE_NOT_DEFINED}
Then share the database with your Notion integration and run again.
`);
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
          `Updated "${TYPE_PROPERTY}" select options (ensured Atoms, Molecules, not defined).`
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
      `Created Notion property "${TYPE_PROPERTY}" (select: ${TYPE_ATOMS}, ${TYPE_MOLECULES}, ${TYPE_NOT_DEFINED}).`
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
    `Matching mode: ${ALLOW_PARTIAL_MATCH ? "exact + single partial" : "exact artboard name only"}`
  );

  console.log("Fetching Figma Atoms + Molecules artboards (depth=2)...");
  const { atomEntries, moleculeEntries } = await fetchAtomsAndMoleculesEntries(
    FIGMA_FILE_KEY,
    FIGMA_ACCESS_TOKEN
  );
  console.log(
    `Found ${atomEntries.length} on "${ATOMS_PAGE_NAME}", ${moleculeEntries.length} on "${MOLECULES_PAGE_NAME}".`
  );

  console.log("Fetching Notion rows...");
  const pages = await queryAllDatabasePages(NOTION_DATABASE_ID);

  if (!DRY_RUN) {
    await ensureTypePropertyExists();
  } else {
    console.log(
      `[dry-run] Skipping schema. Ensure a Select "${TYPE_PROPERTY}" exists with: ${TYPE_ATOMS}, ${TYPE_MOLECULES}, ${TYPE_NOT_DEFINED}.\n`
    );
  }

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

    const r = classifyComponent(label, atomEntries, moleculeEntries);
    const artboardInfo = r.matchedFigmaArtboard
      ? `"${r.matchedFigmaArtboard}"`
      : "—";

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
