// Port of Equicord ExportMessages (exact single-message export format + /export).

const formatOne = (msg: Phoenix.Message): string => {
  const author = msg.author;
  const tag = author.discriminator && author.discriminator !== "0"
    ? `${author.username}#${author.discriminator}`
    : author.username;
  let out = `[${msg.timestamp}] ${tag}: ${msg.content || ""}`;

  if (msg.attachments?.length) {
    out += "\n  Attachments:";
    for (const a of msg.attachments) out += `\n    - ${a.filename} (${a.url})`;
  }
  if (msg.embeds?.length) {
    out += "\n  Embeds:";
    for (const e of msg.embeds) {
      if (e.title) out += `\n    Title: ${e.title}`;
      if (e.description) out += `\n    Description: ${e.description}`;
      if (e.url) out += `\n    URL: ${e.url}`;
    }
  }
  return out;
};

const showExport = (title: string, text: string) => {
  phoenix.ui.openPage({
    title,
    sections: [
      {
        type: "buttons",
        buttons: [
          {
            label: "Copy export",
            icon: "message.actions.copy_text",
            onPress() {
              phoenix.ui.copy(text);
              phoenix.ui.toast("Copied exported messages");
            },
          },
        ],
      },
      { type: "code", title: "Export", text, monospace: true, highlight: false },
    ],
  });
};

phoenix.ui.addMessageAction({
  label: "Export Message",
  icon: "res://ic_mana_download",
  visible: (ctx) => Boolean(ctx.message),
  onPress(ctx) {
    if (!ctx.message) return;
    showExport(`Export · ${ctx.message.id}`, formatOne(ctx.message));
  },
});

phoenix.commands.register({
  name: "export",
  description: "Export recent messages in this channel (optional count 1-100)",
  async execute(args, ctx) {
    if (!ctx.channelId) {
      phoenix.ui.toast("No active channel");
      return;
    }
    const n = Number(args.trim());
    const count = Number.isFinite(n) && n > 0 ? Math.min(100, Math.floor(n)) : 50;
    const res = await phoenix.discord.get(`/channels/${ctx.channelId}/messages?limit=${count}`);
    if (!res.ok) {
      phoenix.ui.toast(`Export failed (${res.status})`);
      return;
    }
    const messages = res.json<Phoenix.Message[]>().reverse();
    showExport(`Export (${messages.length} messages)`, messages.map(formatOne).join("\n"));
  },
});
