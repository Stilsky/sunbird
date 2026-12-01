// Port of Equicord ShowMessageEmbeds: calls /unfurl-embed-urls and updates the
// message's embeds locally via gateway messageUpdate.

const URL_RE = /https?:\/\/[^\s<>()]+/gi;

const extractUrls = (msg: Phoenix.Message | undefined): string[] => {
  if (!msg?.content) return [];
  return [...new Set([...msg.content.matchAll(URL_RE)].map((m) => m[0].replace(/[.,!?;:\]]+$/, "")))];
};

const isEmbedded = (msg: Phoenix.Message, url: string) =>
  (msg.embeds ?? []).some((e) => e.url === url);

const unfurl = async (msg: Phoenix.Message, url: string) => {
  const res = await phoenix.discord.post("/unfurl-embed-urls", { urls: [url] });
  if (!res.ok) {
    phoenix.ui.toast(`Failed to get embed (${res.status})`);
    return;
  }
  const data = res.json<{ embeds?: Phoenix.Embed[] }>();
  const fetched = data?.embeds ?? [];
  if (!fetched.length) {
    phoenix.ui.toast("No embeds found for this link");
    return;
  }
  const next = [...(msg.embeds ?? []), ...fetched];
  phoenix.enqueue(phoenix.gateway.messageUpdate, {
    id: msg.id,
    channel_id: msg.channel_id,
    embeds: next,
  });
};

phoenix.ui.addMessageAction({
  label: "Show Embed",
  icon: "res://ic_mana_image",
  visible: (ctx) => {
    const msg = ctx.message;
    if (!msg) return false;
    return extractUrls(msg).some((u) => !isEmbedded(msg, u));
  },
  async onPress(ctx) {
    const msg = ctx.message;
    if (!msg) return;
    const missing = extractUrls(msg).filter((u) => !isEmbedded(msg, u));
    if (!missing.length) return;
    let url = missing[0];
    if (missing.length > 1) {
      const idx = await phoenix.ui.choose({ title: "Show embed for link", options: missing });
      if (idx < 0) return;
      url = missing[idx];
    }
    await unfurl(msg, url).catch((err) => {
      phoenix.log.warn("show-message-embeds:", err);
      phoenix.ui.toast("Failed to get embed");
    });
  },
});

phoenix.ui.addMessageAction({
  label: "Remove Embed (local)",
  icon: "res://ic_mana_eye_slash",
  visible: (ctx) => (ctx.message?.embeds?.length ?? 0) > 0,
  onPress(ctx) {
    const msg = ctx.message;
    if (!msg) return;
    phoenix.enqueue(phoenix.gateway.messageUpdate, {
      id: msg.id,
      channel_id: msg.channel_id,
      embeds: [],
    });
  },
});
