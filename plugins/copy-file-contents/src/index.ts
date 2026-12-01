const TEXT_EXT =
  /\.(txt|md|json|yaml|yml|toml|ini|cfg|conf|log|csv|xml|html?|css|scss|js|mjs|cjs|ts|tsx|jsx|rs|py|go|java|kt|c|h|cpp|hpp|cs|rb|php|sh|ps1|sql|lua|diff|patch)$/i;
const MAX_BYTES = 1024 * 1024;

const textFiles = (msg: Phoenix.Message | undefined) =>
  (msg?.attachments ?? []).filter(
    (att) =>
      att.size <= MAX_BYTES &&
      (att.content_type?.startsWith("text/") ||
        att.content_type?.includes("json") ||
        att.content_type?.includes("javascript") ||
        att.content_type?.includes("xml") ||
        TEXT_EXT.test(att.filename)),
  );

phoenix.ui.addMessageAction({
  label: "Copy file contents",
  icon: "message.actions.copy_text",
  visible: (ctx) => textFiles(ctx.message).length > 0,
  async onPress(ctx) {
    const files = textFiles(ctx.message);
    if (!files.length) return;
    let file = files[0];
    if (files.length > 1) {
      const idx = await phoenix.ui.choose({
        title: "Copy file contents",
        options: files.map((f) => f.filename),
      });
      if (idx < 0) return;
      file = files[idx];
    }
    try {
      const res = await phoenix.fetch(file.url);
      if (!res.ok) {
        phoenix.ui.toast(`Failed to fetch ${file.filename} (${res.status})`);
        return;
      }
      phoenix.ui.copy(res.text());
      phoenix.ui.toast(`Copied contents of ${file.filename}`);
    } catch (err) {
      phoenix.log.warn("copy-file-contents:", err);
      phoenix.ui.toast("Could not fetch attachment");
    }
  },
});
