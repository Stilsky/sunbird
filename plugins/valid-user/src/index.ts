const MENTION = /<@!?(\d{16,20})>/g;
const MUTED = 0xff949ba4;
const pad = (id: string) => id.padStart(20, "0");

const users = new Map<string, Promise<string | null>>();
const seenMsgs = new Map<string, { content: string; mentions: string[] }>();

const remember = (msg: Phoenix.Message) => {
  if (!msg.id || typeof msg.content !== "string") return;
  if (seenMsgs.size > 1000) seenMsgs.delete(seenMsgs.keys().next().value!);
  seenMsgs.set(msg.id, {
    content: msg.content,
    mentions: (msg.mentions ?? []).map((u) => u.id),
  });
};

phoenix.on(phoenix.gateway.messageCreate, remember);
phoenix.on(phoenix.gateway.messageUpdate, remember);
phoenix.discord.onResponse({ method: "GET", pathPrefix: "/channels/", pathSuffix: "/messages" }, (res) => {
  if (res.status !== 200 || !res.body.includes("<@")) return;
  const list = res.json<Phoenix.Message[]>();
  if (Array.isArray(list)) for (const msg of list) remember(msg);
});

const loadMsg = async (id: string): Promise<{ content: string; mentions: string[] } | null> => {
  const cached = seenMsgs.get(id);
  if (cached) return cached;
  try {
    const rows = await phoenix.stores.sql<{ v: string }>(
      "SELECT CAST(v AS TEXT) AS v FROM messages WHERE k LIKE ? LIMIT 1",
      `%:${pad(id)}`,
    );
    if (!rows[0]) return null;
    const msg = JSON.parse(rows[0].v) as Phoenix.Message;
    remember(msg);
    return seenMsgs.get(id) ?? null;
  } catch {
    return null;
  }
};

const lookup = (id: string): Promise<string | null> => {
  let pending = users.get(id);
  if (!pending) {
    pending = phoenix.stores
      .sql<{ u: string | null; g: string | null }>(
        "SELECT json_extract(CAST(v AS TEXT), '$.username') AS u, json_extract(CAST(v AS TEXT), '$.global_name') AS g FROM users WHERE k = ? LIMIT 1",
        pad(id),
      )
      .then(async (rows) => {
        if (rows[0]?.u) return rows[0].g ? `${rows[0].g} (@${rows[0].u})` : `@${rows[0].u}`;
        const res = await phoenix.discord.get(`/users/${id}`);
        if (!res.ok) return null;
        const user = res.json<Phoenix.User>();
        return user.global_name ? `${user.global_name} (@${user.username})` : `@${user.username}`;
      })
      .catch(() => null);
    if (users.size > 400) users.delete(users.keys().next().value!);
    users.set(id, pending);
  }
  return pending;
};

phoenix.ui.addMessageAccessory({
  async render(ctx) {
    const data = ctx.message
      ? { content: ctx.message.content, mentions: (ctx.message.mentions ?? []).map((u) => u.id) }
      : await loadMsg(ctx.messageId);
    if (!data?.content || !data.content.includes("<@")) return null;
    const known = new Set(data.mentions);
    const missing = [...new Set([...data.content.matchAll(MENTION)].map((m) => m[1]))]
      .filter((id) => !known.has(id))
      .slice(0, 4);
    if (!missing.length) return null;
    const resolved = (
      await Promise.all(
        missing.map(async (id) => {
          const name = await lookup(id);
          return name ? `${id} → ${name}` : null;
        }),
      )
    ).filter((v): v is string => Boolean(v));
    return resolved.length ? { text: resolved.join(" · "), color: MUTED } : null;
  },
});
