const MAX_NEW_LIST = 15;

export async function postAuditSummary({
  webhookUrl,
  totalStorybook,
  pendingCount,
  builtCount = 0,
  chartUrl,
  newComponents
}) {
  if (!webhookUrl) {
    return;
  }

  const newCount = newComponents.length;
  const newList = newComponents
    .slice(0, MAX_NEW_LIST)
    .map((c) => `• ${c.displayName || c.id}`)
    .join("\n");
  const more =
    newCount > MAX_NEW_LIST ? `\n_…and ${newCount - MAX_NEW_LIST} more_` : "";

  const blocks = [
    {
      type: "header",
      text: {
        type: "plain_text",
        text: "DS Migration audit",
        emoji: true
      }
    },
    {
      type: "section",
      fields: [
        {
          type: "mrkdwn",
          text: `*Total Storybook components*\n${totalStorybook}`
        },
        {
          type: "mrkdwn",
          text: `*Pending in Storybook (Notion)*\n${pendingCount}`
        },
        {
          type: "mrkdwn",
          text: `*New since last run*\n${newCount}`
        }
      ]
    }
  ];

  if (newCount > 0) {
    blocks.push({
      type: "section",
      text: {
        type: "mrkdwn",
        text: `*New components*\n${newList}${more}`
      }
    });
  } else {
    blocks.push({
      type: "context",
      elements: [
        {
          type: "mrkdwn",
          text: "_No new Storybook components since last successful audit._"
        }
      ]
    });
  }

  if (chartUrl) {
    blocks.push({
      type: "image",
      image_url: chartUrl,
      alt_text: "DS Migration: built vs not built by component type (stacked bar)"
    });
    blocks.push({
      type: "context",
      elements: [
        {
          type: "mrkdwn",
          text: `_Built ${builtCount} · Pending ${pendingCount} · Storybook ${totalStorybook} components_`
        }
      ]
    });
  }

  const res = await fetch(webhookUrl, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      text: `DS Migration audit: ${totalStorybook} Storybook components, ${pendingCount} pending in Notion, ${newCount} new since last run.`,
      blocks
    })
  });

  if (!res.ok) {
    const text = await res.text();
    throw new Error(`Slack webhook failed ${res.status}: ${text}`);
  }
}
