// Port of Vencord/Equicord MessageLinkEmbeds (skips <suppressed> links,
// supports blacklist/whitelist IDs, max 5 linked previews per message).

const settings = phoenix.settings.define({
  listMode: {
    type: "select",
    title: "List mode",
    description: "Whether to use ID list as blacklist or whitelist",
    options: [
      { value: "blacklist", label: "Blacklist" },
      { value: "whitelist", label: "Whitelist" },
    ],
    default: "blacklist",
  },
  idList: {
    type: "text",
    title: "ID List",
    description: "Guild/channel/user IDs to blacklist or whitelist (comma separated)",
    multiline: true,
    default: "",
  },
});

// Matches Equicord's exact regex: ignores links wrapped in <...>.
const LINK_RE = /(?<!<)https?:\/\/(?:\w+\.)?discord(?:app)?\.com\/channels\/(\d{17,20}|@me)\/(\d{17,20})\/(\d{17,20})/g;
const MUTED = 0xffb5bac1;
const pad = (id: string) => id.padStart(20, "0");

const cache = new Map<string, Promise<string | null>>();
const seenMsgs = new Map<string, { content: string; authorId?: string }>();

const remember = (msg: { id?: string; content?: string; author?: { id?: string } }) => {
  if (!msg.id || typeof msg.content !== "string") return;
  if (seenMsgs.size > 1000) seenMsgs.delete(seenMsgs.keys().next().value!);
  seenMsgs.set(msg.id, { content: msg.content, authorId: msg.author?.id });
};

phoenix.on(phoenix.gateway.messageCreate, remember);
phoenix.on(phoenix.gateway.messageUpdate, remember);
phoenix.discord.onResponse({ method: "GET", pathPrefix: "/channels/", pathSuffix: "/messages" }, (res) => {
  if (res.status !== 200 || !res.body.includes("/channels/")) return;
  const list = res.json<Phoenix.Message[]>();
  if (Array.isArray(list)) for (const msg of list) remember(msg);
});

const loadSource = async (id: string): Promise<{ content: string; authorId?: string } | null> => {
  const cached = seenMsgs.get(id);
  if (cached) return cached;
  try {
    const rows = await phoenix.stores.sql<{ c: string | null; a: string | null }>(
      "SELECT json_extract(CAST(v AS TEXT), '$.content') AS c, json_extract(CAST(v AS TEXT), '$.author.id') AS a FROM messages WHERE k LIKE ? LIMIT 1",
      `%:${pad(id)}`,
    );
    if (!rows[0]?.c) return null;
    const entry = { content: rows[0].c, authorId: rows[0].a ?? undefined };
    seenMsgs.set(id, entry);
    return entry;
  } catch {
    return null;
  }
};

const noContent = (attachments: number, embeds: number): string => {
  if (!attachments && !embeds) return "";
  if (!attachments) return `[no content, ${embeds} embed${embeds !== 1 ? "s" : ""}]`;
  if (!embeds) return `[no content, ${attachments} attachment${attachments !== 1 ? "s" : ""}]`;
  return `[no content, ${attachments} attachment${attachments !== 1 ? "s" : ""} and ${embeds} embed${embeds !== 1 ? "s" : ""}]`;
};

const loadQuote = (channelId: string, messageId: string): Promise<string | null> => {
  const key = `${channelId}:${messageId}`;
  let pending = cache.get(key);
  if (!pending) {
    pending = phoenix.discord
      .get(`/channels/${channelId}/messages?around=${messageId}&limit=1`)
      .then((res) => {
        if (!res.ok) return null;
        const list = res.json<Phoenix.Message[]>();
        const msg = Array.isArray(list) ? list.find((m) => m.id === messageId) : undefined;
        if (!msg) return null;
        const author = msg.author.global_name || msg.author.username;
        const body = msg.content.replace(/\s+/g, " ").trim();
        const snippet = body
          ? body.length > 220
            ? `${body.slice(0, 217)}...`
            : body
          : noContent(msg.attachments?.length ?? 0, msg.embeds?.length ?? 0) || "(empty)";
        return `↳ ${author}: ${snippet}`;
      })
      .catch(() => null);
    if (cache.size > 200) cache.delete(cache.keys().next().value!);
    cache.set(key, pending);
  }
  return pending;
};

phoenix.ui.addMessageAccessory({
  async render(ctx) {
    const src = ctx.message
      ? { content: ctx.message.content, authorId: ctx.message.author?.id }
      : await loadSource(ctx.messageId);
    if (!src?.content || !src.content.includes("/channels/")) return null;

    const idList = settings.idList
      .split(/[,\s]+/)
      .map((s) => s.trim())
      .filter(Boolean);

    const seen = new Set<string>();
    const targets: [string, string][] = [];
    for (const m of src.content.matchAll(LINK_RE)) {
      const guildId = m[1];
      const channelId = m[2];
      const messageId = m[3];
      if (seen.has(messageId) || targets.length >= 5) continue;
      const isListed = [guildId, channelId, src.authorId].some((id) => id && idList.includes(id));
      if (settings.listMode === "blacklist" && isListed) continue;
      if (settings.listMode === "whitelist" && !isListed) continue;
      seen.add(messageId);
      targets.push([channelId, messageId]);
    }

    if (!targets.length) return null;
    const lines = (await Promise.all(targets.map(([ch, mid]) => loadQuote(ch, mid)))).filter(
      (line): line is string => Boolean(line),
    );
    return lines.length ? { text: lines.join("\n"), color: MUTED } : null;
  },
});
