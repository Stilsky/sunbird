const MUTED = 0xff949ba4;
const pad = (id: string) => id.padStart(20, "0");
const fetched = new Map<string, Promise<Phoenix.Message | null>>();
const seenRefs = new Map<string, { channelId: string; messageId: string; hasRef: boolean }>();

const remember = (msg: Phoenix.Message) => {
  const ref = msg.message_reference;
  if (!ref || (ref.type !== undefined && ref.type !== 0) || !ref.message_id) return;
  if (seenRefs.size > 1000) seenRefs.delete(seenRefs.keys().next().value!);
  seenRefs.set(msg.id, {
    channelId: ref.channel_id,
    messageId: ref.message_id,
    hasRef: Boolean(msg.referenced_message),
  });
};

phoenix.on(phoenix.gateway.messageCreate, remember);
phoenix.on(phoenix.gateway.messageUpdate, remember);
phoenix.discord.onResponse({ method: "GET", pathPrefix: "/channels/", pathSuffix: "/messages" }, (res) => {
  if (res.status !== 200 || !res.body.includes("message_reference")) return;
  const list = res.json<Phoenix.Message[]>();
  if (Array.isArray(list)) for (const msg of list) remember(msg);
});

const loadMissingRef = async (id: string): Promise<{ channelId: string; messageId: string } | null> => {
  const cached = seenRefs.get(id);
  if (cached) return cached.hasRef ? null : { channelId: cached.channelId, messageId: cached.messageId };
  try {
    const rows = await phoenix.stores.sql<{ v: string }>(
      "SELECT CAST(v AS TEXT) AS v FROM messages WHERE k LIKE ? LIMIT 1",
      `%:${pad(id)}`,
    );
    if (!rows[0]) return null;
    const msg = JSON.parse(rows[0].v) as Phoenix.Message;
    remember(msg);
    const ref = msg.message_reference;
    if (!ref || (ref.type !== undefined && ref.type !== 0) || !ref.message_id || msg.referenced_message) {
      return null;
    }
    return { channelId: ref.channel_id, messageId: ref.message_id };
  } catch {
    return null;
  }
};

const fetchRef = (channelId: string, messageId: string): Promise<Phoenix.Message | null> => {
  const key = `${channelId}:${messageId}`;
  let pending = fetched.get(key);
  if (!pending) {
    pending = phoenix.discord
      .get(`/channels/${channelId}/messages?around=${messageId}&limit=1`)
      .then((res) => {
        if (!res.ok) return null;
        const list = res.json<Phoenix.Message[]>();
        return Array.isArray(list) ? (list.find((m) => m.id === messageId) ?? null) : null;
      })
      .catch(() => null);
    if (fetched.size > 200) fetched.delete(fetched.keys().next().value!);
    fetched.set(key, pending);
  }
  return pending;
};

phoenix.ui.addMessageAccessory({
  async render(ctx) {
    let ref: { channelId: string; messageId: string } | null = null;
    if (ctx.message) {
      const r = ctx.message.message_reference;
      if (r && (r.type === undefined || r.type === 0) && r.message_id && !ctx.message.referenced_message) {
        ref = { channelId: r.channel_id, messageId: r.message_id };
      }
    } else {
      ref = await loadMissingRef(ctx.messageId);
    }
    if (!ref) return null;
    const target = await fetchRef(ref.channelId, ref.messageId);
    if (!target) return null;
    const author = target.author.global_name || target.author.username;
    const text = target.content.replace(/\s+/g, " ").trim();
    const snippet = text.length > 140 ? `${text.slice(0, 137)}...` : text || "(attachment/embed)";
    return { text: `↩ Replying to ${author}: ${snippet}`, color: MUTED };
  },
});
