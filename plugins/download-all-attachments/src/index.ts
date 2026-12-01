// Port of Equicord DownloadAllAttachments (respects downloadAllFileTypes default: false).

const settings = phoenix.settings.define({
  downloadAllFileTypes: {
    type: "switch",
    title: "Also include non-media attachments",
    description: "Only enable this if you trust what people send you",
    default: false,
  },
});

const MEDIA_EXT = /\.(png|jpe?g|webp|gif|bmp|avif|mp4|webm|mov|mkv|mp3|ogg|wav|flac|m4a)$/i;

const eligible = (msg: Phoenix.Message | undefined) =>
  (msg?.attachments ?? []).filter(
    (a) =>
      settings.downloadAllFileTypes ||
      a.content_type?.startsWith("image/") ||
      a.content_type?.startsWith("video/") ||
      a.content_type?.startsWith("audio/") ||
      MEDIA_EXT.test(a.filename),
  );

phoenix.ui.addMessageAction({
  label: "Download All Attachments",
  icon: "res://ic_mana_download",
  visible: (ctx) => eligible(ctx.message).length > 0,
  async onPress(ctx) {
    const attachments = eligible(ctx.message);
    if (!attachments.length) return;
    const urls = attachments.map((a) => a.url);
    if (phoenix.ui.openUrl) {
      const choice = await phoenix.ui.choose({
        title: `${attachments.length} attachment${attachments.length > 1 ? "s" : ""}`,
        options: ["Open all in browser", "Copy all URLs"],
      });
      if (choice === 0) {
        for (const url of urls) phoenix.ui.openUrl(url);
        phoenix.ui.toast(`Opened ${urls.length} attachment${urls.length > 1 ? "s" : ""}`);
      } else if (choice === 1) {
        phoenix.ui.copy(urls.join("\n"));
        phoenix.ui.toast(`Copied ${urls.length} link${urls.length > 1 ? "s" : ""}`);
      }
    } else {
      phoenix.ui.copy(urls.join("\n"));
      phoenix.ui.toast(`Copied ${urls.length} attachment link${urls.length > 1 ? "s" : ""}`);
    }
  },
});
