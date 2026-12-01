// Port of Equicord CopyProfileColors (exact clipboard format:
// `Primary-color #xxxxxx, Secondary-Color #yyyyyy`).

interface ProfilePayload {
  user?: { id?: string };
  user_profile?: { theme_colors?: number[] | null };
  guild_member_profile?: { theme_colors?: number[] | null };
}

const cache = new Map<string, [number, number]>();
const toHex = (n: number) => (n & 0xffffff).toString(16).padStart(6, "0");

const record = (p: ProfilePayload | null) => {
  const id = p?.user?.id;
  if (!id) return;
  const cols = p?.guild_member_profile?.theme_colors ?? p?.user_profile?.theme_colors;
  if (Array.isArray(cols) && cols.length >= 2) {
    if (cache.size > 300) cache.delete(cache.keys().next().value!);
    cache.set(id, [cols[0], cols[1]]);
  }
};

phoenix.discord.onResponse({ method: "GET", pathPrefix: "/users/", pathIncludes: "/profile" }, (res) => {
  if (res.status === 200) record(res.json<ProfilePayload>());
});

phoenix.ui.addMessageAction({
  label: "Copy Profile Colors",
  icon: "message.actions.copy_text",
  visible: (ctx) => Boolean(ctx.message?.author?.id),
  async onPress(ctx) {
    const id = ctx.message?.author?.id;
    if (!id) return;
    let cols = cache.get(id);
    if (!cols) {
      const res = await phoenix.discord.get(`/users/${id}/profile`).catch(() => null);
      if (res?.ok) record(res.json<ProfilePayload>());
      cols = cache.get(id);
    }
    if (!cols) {
      phoenix.ui.toast("No profile colors found");
      return;
    }
    const formatted = `Primary-color #${toHex(cols[0])}, Secondary-Color #${toHex(cols[1])}`;
    phoenix.ui.copy(formatted);
    phoenix.ui.toast("Profile colors copied to clipboard");
  },
});
