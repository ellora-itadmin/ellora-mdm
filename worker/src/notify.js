// Optional alert notifications. Set the TEAMS_WEBHOOK_URL secret (a Microsoft Teams "Incoming
// Webhook" or Workflows URL) to receive critical alerts in a Teams channel:
//   npx wrangler@4 secret put TEAMS_WEBHOOK_URL
// Without it nothing is sent and nothing fails.
export async function notify(env, title, text) {
  const url = env && env.TEAMS_WEBHOOK_URL;
  if (!url) return;
  try {
    await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        type: 'message',
        attachments: [{
          contentType: 'application/vnd.microsoft.card.adaptive',
          content: {
            $schema: 'http://adaptivecards.io/schemas/adaptive-card.json',
            type: 'AdaptiveCard',
            version: '1.4',
            body: [
              { type: 'TextBlock', text: `Ellora MDM: ${title}`, weight: 'Bolder', wrap: true },
              { type: 'TextBlock', text: String(text).slice(0, 1000), wrap: true }
            ]
          }
        }]
      })
    });
  } catch (e) {
    console.error(JSON.stringify({ level: 'error', msg: 'notification failed', error: String(e && e.message) }));
  }
}

export function notifyLater(c, title, text) {
  const p = notify(c.env, title, text);
  try { c.executionCtx.waitUntil(p); } catch (e) { /* no execution context (tests) */ }
  return p;
}
