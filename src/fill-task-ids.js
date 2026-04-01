import "dotenv/config";
import { Client } from "@notionhq/client";

const NOTION_TOKEN = process.env.NOTION_TOKEN;
const NOTION_DATABASE_ID = process.env.NOTION_DATABASE_ID;
const TASK_ID_PREFIX = "CB-";

if (!NOTION_TOKEN || !NOTION_DATABASE_ID) {
  throw new Error("Missing NOTION_TOKEN or NOTION_DATABASE_ID in .env");
}

const notion = new Client({ auth: NOTION_TOKEN });

function getTaskIdFromProps(props, taskIdKey) {
  const prop = props[taskIdKey] || props["Task ID"] || props["Task Id"];
  if (!prop) return "";
  if (prop.type === "rich_text") {
    return (prop.rich_text || []).map((t) => t.plain_text).join("").trim();
  }
  if (prop.type === "formula" && prop.formula?.string) {
    return prop.formula.string.trim();
  }
  if (prop.type === "title") {
    return (prop.title || []).map((t) => t.plain_text).join("").trim();
  }
  if (prop.type === "number" && prop.number != null) {
    return String(prop.number);
  }
  return "";
}

function parseTaskIdNumber(value) {
  if (!value) return null;
  const match = String(value).match(/CB-(\d+)/i) || String(value).match(/(\d+)/);
  return match ? parseInt(match[1], 10) : null;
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

async function main() {
  const db = await notion.databases.retrieve({ database_id: NOTION_DATABASE_ID });
  const taskIdKey =
    Object.keys(db.properties).find((k) => k === "Task ID" || k === "Task Id") ||
    null;
  const taskIdProp = taskIdKey ? db.properties[taskIdKey] : null;
  if (!taskIdProp) {
    throw new Error('Database has no "Task ID" property. Check the column name.');
  }

  const propType = taskIdProp.type;
  console.log(`Task ID column: "${taskIdKey}" (${propType})`);

  console.log("Fetching Notion rows...");
  const pages = await queryAllDatabasePages(NOTION_DATABASE_ID);

  let maxNum = 0;
  const emptyPages = [];

  for (const page of pages) {
    const taskId = getTaskIdFromProps(page.properties, taskIdKey);
    const num = parseTaskIdNumber(taskId);
    if (num != null && num > maxNum) maxNum = num;
    if (!taskId || !taskId.trim()) {
      emptyPages.push(page);
    }
  }

  if (emptyPages.length === 0) {
    console.log("No empty Task ID cells found.");
    return;
  }

  console.log(`Found ${emptyPages.length} rows with empty Task ID. Assigning CB-${maxNum + 1} onwards...`);

  for (let i = 0; i < emptyPages.length; i++) {
    const newId = `${TASK_ID_PREFIX}${maxNum + 1 + i}`;
    const page = emptyPages[i];

    let updatePayload;
    if (propType === "rich_text") {
      updatePayload = {
        [taskIdKey]: {
          rich_text: [{ type: "text", text: { content: newId } }]
        }
      };
    } else if (propType === "formula") {
      console.log(`  Skipping ${page.id}: Task ID is a formula (read-only)`);
      continue;
    } else if (propType === "title") {
      updatePayload = {
        [taskIdKey]: {
          title: [{ type: "text", text: { content: newId } }]
        }
      };
    } else {
      throw new Error(`Unsupported Task ID property type: ${propType}`);
    }

    await notion.pages.update({
      page_id: page.id,
      properties: updatePayload
    });
    console.log(`  Filled: ${newId}`);
  }

  console.log("Done.");
}

main().catch((err) => {
  console.error("Failed:", err);
  process.exit(1);
});
