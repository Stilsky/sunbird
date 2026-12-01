const CUSTOM_EMOJI = /<(a?):([\w-]+):(\d{16,20})>/g;

interface FoundEmoji {
  markdown: string;
  name: string;
  id: string;
  animated: boolean;
}

const findEmojis = (text: string | undefined): FoundEmoji[] => {
  if (!text || !text.includes("<")) return [];
  const seen = new Set<string>();
  const out: FoundEmoji[] = [];
  for (const m of text.matchAll(CUSTOM_EMOJI)) {
    if (seen.has(m[0])) continue;
    seen.add(m[0]);
    out.push({ markdown: m[0], animated: m[1] === "a", name: m[2], id: m[3] });
  }
  return out;
};

phoenix.ui.addMessageAction({
  label: "Copy emoji markdown",
  icon: "res://ic_mana_emoji_smiling_face_with_smiling_eyes",
  visible: (ctx) => findEmojis(ctx.message?.content).length > 0,
  async onPress(ctx) {
    const emojis = findEmojis(ctx.message?.content);
    if (!emojis.length) return;
    let target = emojis[0];
    if (emojis.length > 1) {
      const idx = await phoenix.ui.choose({
        title: "Copy emoji markdown",
        options: emojis.map((e) => `:${e.name}: (${e.animated ? "animated" : "static"})`),
      });
      if (idx < 0) return;
      target = emojis[idx];
    }
    phoenix.ui.copy(target.markdown);
    phoenix.ui.toast(`Copied ${target.markdown}`);
  },
});
