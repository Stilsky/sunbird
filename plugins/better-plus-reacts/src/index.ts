// Port of Equicord BetterPlusReacts: the number of leading '+' characters picks
// which recent message in the channel receives the reaction.

const customEmojis = new Map<string, { id: string; name: string }>();

const indexEmojis = (emojis: Phoenix.Emoji[] | undefined) => {
  for (const e of emojis ?? []) {
    if (e.id && e.name) customEmojis.set(e.name.toLowerCase(), { id: e.id, name: e.name });
  }
};

phoenix.on(phoenix.gateway.guildCreate, (g) => indexEmojis(g.emojis));

const resolveReactionKey = (raw: string): string | null => {
  const trimmed = raw.trim();
  const full = trimmed.match(/^<a?:([\w-]+):(\d{16,20})>$/);
  if (full) return `${full[1]}:${full[2]}`;

  const shortcode = trimmed.match(/^:([\w-]+):$/);
  if (shortcode) {
    const found = customEmojis.get(shortcode[1].toLowerCase());
    return found ? `${found.name}:${found.id}` : null;
  }

  // Raw unicode emoji (no spaces, not plain ASCII words/numbers).
  if (!/\s/.test(trimmed) && !/^[\x20-\x7e]+$/.test(trimmed)) {
    return trimmed;
  }
  return null;
};

phoenix.messages.onSend((text, ctx) => {
  const match = text.trim().match(/^(\+{1,20})\s*(.+)$/);
  if (!match || !ctx.channelId) return;

  const reactionKey = resolveReactionKey(match[2]);
  if (!reactionKey) return;

  const offset = match[1].length;
  const channelId = ctx.channelId;

  void (async () => {
    const res = await phoenix.discord.get(`/channels/${channelId}/messages?limit=${offset}`);
    if (!res.ok) {
      phoenix.ui.toast(`Could not load recent messages (${res.status})`);
      return;
    }
    const messages = res.json<Phoenix.Message[]>();
    const target = messages[offset - 1];
    if (!target) {
      phoenix.ui.toast("No message found at that offset");
      return;
    }
    const put = await phoenix.discord.put(
      `/channels/${channelId}/messages/${target.id}/reactions/${encodeURIComponent(reactionKey)}/@me`,
    );
    if (!put.ok) phoenix.ui.toast(`Could not add reaction (${put.status})`);
  })().catch((err) => phoenix.log.warn("better-plus-reacts:", err));

  return false;
});
