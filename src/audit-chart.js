/**
 * Categories match the Notion database chart (Type select + empty → No Type).
 */
export const CHART_TYPE_CATEGORIES = [
  "Molecules",
  "Atoms",
  "Organisms",
  "not defined",
  "No Type"
];

/**
 * Map a Notion Type select value to a chart bucket (same labels as Notion chart).
 */
export function notionTypeToCategory(selectName) {
  if (selectName == null || String(selectName).trim() === "") {
    return "No Type";
  }
  const t = String(selectName).trim();
  if (CHART_TYPE_CATEGORIES.includes(t)) {
    return t;
  }
  const lower = t.toLowerCase();
  if (lower === "molecules") {
    return "Molecules";
  }
  if (lower === "atoms") {
    return "Atoms";
  }
  if (lower === "organisms") {
    return "Organisms";
  }
  if (lower === "not defined") {
    return "not defined";
  }
  return "No Type";
}

export function createEmptyTypeBreakdown() {
  return Object.fromEntries(CHART_TYPE_CATEGORIES.map(k => [k, { built: 0, pending: 0 }]));
}

/**
 * Builds a QuickChart.io URL: horizontal stacked bar (Built vs not built by Type), Notion-style.
 */
export function buildAuditChartUrl(breakdown, totalStorybook) {
  const labels = CHART_TYPE_CATEGORIES;
  const pendingData = labels.map(l => breakdown[l]?.pending ?? 0);
  const builtData = labels.map(l => breakdown[l]?.built ?? 0);

  const config = {
    type: "bar",
    data: {
      labels,
      datasets: [
        {
          label: "No Built in Storybook",
          data: pendingData,
          backgroundColor: "#e8b339"
        },
        {
          label: "Built in Storybook",
          data: builtData,
          backgroundColor: "#3b7dd6"
        }
      ]
    },
    options: {
      indexAxis: "y",
      responsive: true,
      plugins: {
        title: {
          display: true,
          text: `Storybook: ${totalStorybook} components`,
          color: "#e5e5e5",
          font: { size: 14 }
        },
        legend: {
          position: "bottom",
          labels: { color: "#d4d4d4", boxWidth: 12, padding: 12 }
        }
      },
      scales: {
        x: {
          stacked: true,
          min: 0,
          grid: { color: "rgba(255,255,255,0.08)" },
          ticks: { color: "#a3a3a3", maxTicksLimit: 8 }
        },
        y: {
          stacked: true,
          grid: { display: false },
          ticks: { color: "#e5e5e5" }
        }
      }
    }
  };

  let encoded = encodeURIComponent(JSON.stringify(config));
  let url = `https://quickchart.io/chart?width=640&height=380&bkg=rgb(24,24,27)&c=${encoded}`;
  if (url.length > 1800) {
    const minimal = {
      type: "bar",
      data: config.data,
      options: {
        indexAxis: "y",
        plugins: { legend: { position: "bottom" } },
        scales: {
          x: { stacked: true, min: 0 },
          y: { stacked: true }
        }
      }
    };
    encoded = encodeURIComponent(JSON.stringify(minimal));
    url = `https://quickchart.io/chart?width=640&height=380&bkg=rgb(24,24,27)&c=${encoded}`;
  }
  return url;
}

/**
 * Appends a heading + chart image to a Notion page (e.g. a row or subpage in your DS Migration database).
 */
export async function appendChartSnapshotToNotion(notion, pageId, chartUrl) {
  const label = `Audit snapshot — ${new Date().toISOString().slice(0, 10)} ${new Date().toISOString().slice(11, 19)} UTC`;
  await notion.blocks.children.append({
    block_id: pageId,
    children: [
      {
        type: "paragraph",
        paragraph: {
          rich_text: [
            {
              type: "text",
              text: { content: label }
            }
          ]
        }
      },
      {
        type: "image",
        image: {
          type: "external",
          external: { url: chartUrl }
        }
      }
    ]
  });
}

/**
 * Sets a URL property on a database row (e.g. link to chart for quick access).
 */
export async function setNotionChartUrlProperty(notion, pageId, propertyName, chartUrl) {
  if (!propertyName || chartUrl.length > 2000) {
    return;
  }
  await notion.pages.update({
    page_id: pageId,
    properties: {
      [propertyName]: {
        url: chartUrl
      }
    }
  });
}
