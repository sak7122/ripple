const TEXT_FIELDS = new Set(['summary', 'description', 'labels']);

/** Whether a Jira issue event could change which decisions the issue follows. */
export function worthChecking(event) {
  const items = event.changelog?.items;
  if (event.eventType !== 'avi:jira:updated:issue' || !Array.isArray(items)) return true;
  return items.some((item) => TEXT_FIELDS.has(item.field));
}
