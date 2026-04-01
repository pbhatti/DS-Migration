import dotenv from "dotenv";
import { Client } from "@notionhq/client";
import {
  loadSnapshotIds,
  computeNewStorybookIds,
  saveSnapshotIds
} from "./storybook-snapshot.js";
import { postAuditSummary } from "./slack-notify.js";
import {
  buildAuditChartUrl,
  createEmptyTypeBreakdown,
  notionTypeToCategory,
  appendChartSnapshotToNotion,
  setNotionChartUrlProperty
} from "./audit-chart.js";
import { normalizeName } from "./normalize-name.js";

dotenv.config();

const NOTION_TOKEN = process.env.NOTION_TOKEN;
const NOTION_DATABASE_ID = process.env.NOTION_DATABASE_ID;
const STORYBOOK_BASE_URL = process.env.STORYBOOK_BASE_URL || "https://www.cbx1.app/storybook";

if (!NOTION_TOKEN || !NOTION_DATABASE_ID) {
  throw new Error("Missing NOTION_TOKEN or NOTION_DATABASE_ID in environment variables.");
}

const notion = new Client({
  auth: NOTION_TOKEN
});

function prettifyStoryTitle(title = "") {
  return title
    .split("/")
    .pop()
    ?.replace(/([a-z])([A-Z])/g, "$1 $2")
    ?.trim() || title;
}

function titlePropToText(prop) {
  if (!prop || prop.type !== "title") return "";
  return (prop.title || []).map(t => t.plain_text).join("").trim();
}

function richTextToText(prop) {
  if (!prop || prop.type !== "rich_text") return "";
  return (prop.rich_text || []).map(t => t.plain_text).join("").trim();
}

function propToText(prop) {
  if (!prop) return "";
  if (prop.type === "title") return titlePropToText(prop);
  if (prop.type === "rich_text") return richTextToText(prop);
  return "";
}

function propSelectName(prop) {
  if (!prop || prop.type !== "select") {
    return null;
  }
  return prop.select?.name ?? null;
}

function buildDocsUrlFromStoryId(storyId) {
  return `${STORYBOOK_BASE_URL}/index.html?path=/docs/${storyId}`;
}

function bestMatch(taskName, storybookEntries) {
  const taskNorm = normalizeName(taskName);

  let exact = storybookEntries.find(entry => entry.norm === taskNorm);
  if (exact) {
    return { confidence: "high", match: exact, note: "Exact normalized match" };
  }

  const partials = storybookEntries.filter(entry =>
    entry.norm.includes(taskNorm) || taskNorm.includes(entry.norm)
  );

  if (partials.length === 1) {
    return { confidence: "medium", match: partials[0], note: "Single partial normalized match" };
  }

  if (partials.length > 1) {
    return {
      confidence: "low",
      match: partials[0],
      note: `Multiple possible matches: ${partials.slice(0, 3).map(p => p.displayName).join(", ")}`
    };
  }

  return { confidence: "none", match: null, note: "No Storybook match found" };
}

async function fetchStorybookIndex() {
  const url = `${STORYBOOK_BASE_URL}/index.json`;
  const res = await fetch(url);

  if (!res.ok) {
    throw new Error(`Failed to fetch Storybook index: ${res.status} ${res.statusText}`);
  }

  const data = await res.json();

  const entries = Object.values(data.entries || {})
    .filter(entry => entry.type === "story" || entry.type === "docs")
    .map(entry => {
      const displayName = prettifyStoryTitle(entry.title || entry.id);
      return {
        id: entry.id,
        title: entry.title || "",
        name: entry.name || "",
        type: entry.type || "",
        displayName,
        url: buildDocsUrlFromStoryId(entry.id),
        norm: normalizeName(displayName) || normalizeName(entry.name) || normalizeName(entry.id)
      };
    });

  const deduped = [];
  const seen = new Set();

  for (const entry of entries) {
    const key = entry.norm || entry.id;
    if (!seen.has(key)) {
      deduped.push(entry);
      seen.add(key);
    }
  }

  return deduped;
}

async function queryAllDatabasePages(databaseId) {
  let results = [];
  let hasMore = true;
  let startCursor = undefined;

  while (hasMore) {
    const response = await notion.databases.query({
      database_id: databaseId,
      start_cursor: startCursor,
      page_size: 100
    });

    results = results.concat(response.results);
    hasMore = response.has_more;
    startCursor = response.next_cursor ?? undefined;
  }

  return results;
}

function buildNotionUpdatePayload({ built, storybookUrl, note }) {
  const payload = {
    properties: {
      "Built in Storybook": {
        checkbox: built
      },
      "Storybook URL": {
        rich_text: storybookUrl
          ? [
              {
                type: "text",
                text: {
                  content: storybookUrl,
                  link: { url: storybookUrl }
                }
              }
            ]
          : []
      },
      "Mismatch note": {
        rich_text: note
          ? [
              {
                type: "text",
                text: {
                  content: note.slice(0, 1900)
                }
              }
            ]
          : []
      }
    }
  };
  return payload;
}

const DRY_RUN = process.argv.includes("--dry-run");
const NO_SLACK = process.argv.includes("--no-slack");
const NO_CHART = process.argv.includes("--no-chart");
const NOTION_TYPE_PROPERTY = process.env.NOTION_TYPE_PROPERTY || "Type";

async function main() {
  console.log("Fetching Storybook index...");
  const storybookEntries = await fetchStorybookIndex();
  console.log(`Found ${storybookEntries.length} deduped Storybook component entries.`);

  const { ids: previousIds, isFirstRun } = await loadSnapshotIds();
  const newComponents = isFirstRun
    ? []
    : computeNewStorybookIds(storybookEntries, previousIds);
  if (isFirstRun) {
    console.log("No Storybook snapshot yet — baseline will be saved after this run (0 'new' components).");
  } else if (newComponents.length > 0) {
    console.log(`${newComponents.length} new Storybook component(s) since last audit.`);
  }

  console.log("Fetching Notion database pages...");
  const notionPages = await queryAllDatabasePages(NOTION_DATABASE_ID);
  console.log(`Found ${notionPages.length} Notion rows.`);

  if (DRY_RUN) {
    console.log("\n--- DRY RUN (no Notion updates) ---\n");
  }

  const rowsToReview = [];
  let pendingCount = 0;
  let builtCount = 0;
  const typeBreakdown = createEmptyTypeBreakdown();

  for (const page of notionPages) {
    const props = page.properties || {};

    const taskNameProp =
      props["Component name"] ||
      props["Task name"] ||
      props["Name"] ||
      Object.values(props).find(p => p.type === "title" || p.type === "rich_text");

    const taskName = propToText(taskNameProp);

    if (!taskName) {
      console.log(`Skipping page ${page.id}: no title found (props: ${Object.keys(props).join(", ")})`);
      continue;
    }

    const existingSlug = props["Storybook Slug"] ? richTextToText(props["Storybook Slug"]) : "";
    let matchResult;

    if (existingSlug) {
      const slugNorm = normalizeName(existingSlug);
      const slugMatch = storybookEntries.find(entry => entry.norm === slugNorm || entry.id.includes(existingSlug));
      matchResult = slugMatch
        ? { confidence: "high", match: slugMatch, note: "Matched using stored Storybook Slug" }
        : { confidence: "none", match: null, note: "Stored Storybook Slug not found in Storybook" };
    } else {
      matchResult = bestMatch(taskName, storybookEntries);
    }

    const built = matchResult.confidence === "high";
    if (built) {
      builtCount += 1;
    } else {
      pendingCount += 1;
    }
    const typeCategory = notionTypeToCategory(propSelectName(props[NOTION_TYPE_PROPERTY]));
    if (built) {
      typeBreakdown[typeCategory].built += 1;
    } else {
      typeBreakdown[typeCategory].pending += 1;
    }
    const storybookUrl = matchResult.confidence === "high" && matchResult.match ? matchResult.match.url : null;
    const note = matchResult.note;
    const slugUsed = matchResult.match?.id;

    const logLine = `${taskName} -> ${built ? "FOUND" : "MISSING"} | ${note}`;
    console.log(DRY_RUN ? logLine : `Updating: ${logLine}`);

    if (DRY_RUN) {
      console.log(`  norm: "${normalizeName(taskName)}" | slug: ${slugUsed || "—"}`);
      if (matchResult.confidence === "low" || matchResult.confidence === "medium" || (built && !existingSlug)) {
        rowsToReview.push({
          taskName,
          slugUsed,
          confidence: matchResult.confidence,
          note
        });
      }
    } else {
      await notion.pages.update({
        page_id: page.id,
        ...buildNotionUpdatePayload({
          built,
          storybookUrl,
          note
        })
      });
    }
  }

  if (DRY_RUN && rowsToReview.length > 0) {
    console.log("\n--- Rows to verify in Notion (consider adding manual Storybook Slug if wrong) ---");
    rowsToReview.forEach(({ taskName, slugUsed, confidence }) => {
      console.log(`  ${taskName} → ${slugUsed || "MISSING"} (${confidence})`);
    });
  }

  console.log(DRY_RUN ? "\nDry run done. Run without --dry-run to update Notion." : "Audit completed.");

  if (!DRY_RUN) {
    await saveSnapshotIds(storybookEntries);
  }

  const slackUrl = process.env.SLACK_WEBHOOK_URL;
  if (DRY_RUN) {
    console.log("Slack: skipped (dry run).");
  } else if (slackUrl && !NO_SLACK) {
    try {
      const chartUrl =
        NO_CHART ? null : buildAuditChartUrl(typeBreakdown, storybookEntries.length);
      await postAuditSummary({
        webhookUrl: slackUrl,
        totalStorybook: storybookEntries.length,
        pendingCount,
        builtCount,
        chartUrl,
        newComponents
      });
      console.log("Slack notification sent.");
    } catch (slackErr) {
      console.warn("Slack notification failed:", slackErr.message);
    }
  } else if (!slackUrl) {
    console.log("Slack: skipped (set SLACK_WEBHOOK_URL to enable).");
  } else if (NO_SLACK) {
    console.log("Slack: skipped (--no-slack).");
  }

  const chartPageId = process.env.NOTION_CHART_PAGE_ID;
  if (DRY_RUN) {
    console.log("Notion chart: skipped (dry run).");
  } else if (NO_CHART) {
    console.log("Chart: skipped (--no-chart).");
  } else if (!chartPageId) {
    console.log("Notion chart: skipped (set NOTION_CHART_PAGE_ID to append chart to a page).");
  } else {
    try {
      const chartUrl = buildAuditChartUrl(typeBreakdown, storybookEntries.length);
      await appendChartSnapshotToNotion(notion, chartPageId, chartUrl);
      const urlProp = process.env.NOTION_CHART_URL_PROPERTY;
      if (urlProp) {
        await setNotionChartUrlProperty(notion, chartPageId, urlProp, chartUrl);
      }
      console.log("Notion chart snapshot appended.");
    } catch (chartErr) {
      console.warn("Notion chart snapshot failed:", chartErr.message);
    }
  }
}

function handleAuditError(err) {
  if (err.code === "object_not_found" && err.message?.includes("database")) {
    console.error("\n❌ Notion database not found or not shared with your integration.\n");
    console.error("To fix this:");
    console.error("  1. Open your Notion database in the browser");
    console.error("  2. Click the ••• menu (top right)");
    console.error("  3. Click 'Connections' or 'Add connections'");
    console.error("  4. Select 'DS Migration Audit Bot' to share the database\n");
    console.error("Also verify NOTION_DATABASE_ID in .env matches the database URL.");
    console.error("  (The ID is in the URL: notion.so/workspace/DATABASE_ID?v=...)");
  } else {
    console.error("Audit failed:", err);
  }
  process.exit(1);
}

main().catch(handleAuditError);
// Audit Storybook and Notion for design system migration
