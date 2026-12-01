const stickerUrl = (sticker: { id: string; format_type: number }): string => {
  switch (sticker.format_type) {
    case 3:
      return `https://cdn.discordapp.com/stickers/${sticker.id}.json`;
    case 4:
      return `https://media.discordapp.net/stickers/${sticker.id}.gif`;
    default:
      return `https://media.discordapp.net/stickers/${sticker.id}.png?size=320`;
  }
};

const listStickers = (msg: Phoenix.Message | undefined) => msg?.sticker_items ?? msg?.stickers ?? [];

phoenix.ui.addMessageAction({
  label: "Copy sticker link",
  icon: "message.actions.copy_text",
  visible: (ctx) => listStickers(ctx.message).length > 0,
  async onPress(ctx) {
    const stickers = listStickers(ctx.message);
    if (!stickers.length) return;
    let target = stickers[0];
    if (stickers.length > 1) {
      const idx = await phoenix.ui.choose({
        title: "Copy sticker link",
        options: stickers.map((s) => s.name),
      });
      if (idx < 0) return;
      target = stickers[idx];
    }
    phoenix.ui.copy(stickerUrl(target));
    phoenix.ui.toast(`Copied link for ${target.name}`);
  },
});
