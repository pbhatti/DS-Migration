import "dotenv/config";
import { Client } from "@notionhq/client";

const FIGMA_ACCESS_TOKEN = process.env.FIGMA_ACCESS_TOKEN;
const FIGMA_FILE_KEY = process.env.FIGMA_FILE_KEY;
const NOTION_TOKEN = process.env.NOTION_TOKEN;
const NOTION_DATABASE_ID = process.env.NOTION_DATABASE_ID;

const TARGET_PAGES = ["Atoms", "Molecules", "Organisms"];

if (!FIGMA_ACCESS_TOKEN || !FIGMA_FILE_KEY) {
  throw new Error("Missing FIGMA_ACCESS_TOKEN or FIGMA_FILE_KEY in .env");
}
if (!NOTION_TOKEN || !NOTION_DATABASE_ID) {
  throw new Error("Missing NOTION_TOKEN or NOTION_DATABASE_ID in .env");
}

const notion = new Client({ auth: NOTION_TOKEN });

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

async function fetchFigmaArtboards(fileKey, token) {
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

  const allArtboards = new Set();
  for (const page of document.children) {
    if (page.type === "CANVAS" && TARGET_PAGES.includes(page.name)) {
      const names = extractFrameNames(page.children);
      for (const name of names) {
        allArtboards.add(name);
      }
    }
  }

  return allArtboards;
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

function getComponentNameFromProps(props) {
  const componentProp =
    props["Component name"] ||
    props["Task name"] ||
    props["Name"] ||
    Object.values(props || {}).find((p) => p.type === "title" || p.type === "rich_text");

  return propToPlainText(componentProp);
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

function getExistingComponentNames(notionPages) {
  const names = new Set();
  for (const page of notionPages) {
    const props = page.properties || {};
    const fromComponent = propToPlainText(props["Component name"]);
    const fromTask = propToPlainText(props["Task name"]);
    if (fromComponent) names.add(fromComponent.trim());
    if (fromTask) names.add(fromTask.trim());
  }
  return names;
}

function buildComponentNameProperty(value, propertyType) {
  const text = [{ type: "text", text: { content: value } }];
  if (propertyType === "title") {
    return { title: text };
  }
  return { rich_text: text };
}

async function main() {
  const db = await notion.databases.retrieve({ database_id: NOTION_DATABASE_ID });
  const componentSchema = db.properties["Component name"];
  if (!componentSchema) {
    throw new Error(
      'Notion database must have a "Component name" column (title or rich text).'
    );
  }
  const componentNameType = componentSchema.type;
  if (componentNameType !== "title" && componentNameType !== "rich_text") {
    throw new Error(
      `"Component name" must be title or rich_text (got ${componentNameType}).`
    );
  }

  console.log("Fetching Figma file...");
  const artboards = await fetchFigmaArtboards(FIGMA_FILE_KEY, FIGMA_ACCESS_TOKEN);
  console.log(
    `Found ${artboards.size} unique artboards from Atoms, Molecules, and Organisms.`
  );

  console.log("Fetching existing Notion rows...");
  const notionPages = await queryAllDatabasePages(NOTION_DATABASE_ID);
  const existingNames = getExistingComponentNames(notionPages);
  console.log(`Found ${existingNames.size} existing names (Component name / Task name).`);

  const toAdd = [...artboards].filter((name) => !existingNames.has(name));
  if (toAdd.length === 0) {
    console.log("No new artboards to add. All Figma artboards already exist in Notion.");
    return;
  }

  console.log(`Adding ${toAdd.length} new rows with Component name...`);

  for (const componentName of toAdd.sort()) {
    await notion.pages.create({
      parent: { database_id: NOTION_DATABASE_ID },
      properties: {
        "Component name": buildComponentNameProperty(componentName, componentNameType)
      }
    });
    console.log(`  Added: ${componentName}`);
  }

  console.log("Sync completed.");
}

main().catch((err) => {
  console.error("Sync failed:", err);
  process.exit(1);
});
