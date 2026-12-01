// Direct port of Vencord/Equicord FriendInvites.

interface FriendInvite {
  code: string;
  uses?: number;
  max_uses?: number;
  expires_at?: string | null;
}

const expiryTag = (iso: string | null | undefined) =>
  iso ? `<t:${Math.round(Date.parse(iso) / 1000)}:R>` : "never";

const replyLocal = (ctx: Phoenix.UiContext, text: string) => {
  if (ctx.channelId) phoenix.messages.addLocal(ctx.channelId, text, { author: "FriendInvites" });
  else phoenix.ui.toast(text);
};

phoenix.commands.register({
  name: "create-friend-invite",
  description: "Generates a friend invite link.",
  async execute(_args, ctx) {
    const res = await phoenix.discord.post("/users/@me/invites", {});
    if (!res.ok) {
      phoenix.ui.toast(`Could not create friend invite (${res.status})`);
      return;
    }
    const invite = res.json<FriendInvite>();
    phoenix.ui.copy(`https://discord.gg/${invite.code}`);
    replyLocal(
      ctx,
      `discord.gg/${invite.code} · Expires: ${expiryTag(invite.expires_at)} · Max uses: \`${invite.max_uses ?? 0}\``,
    );
  },
});

phoenix.commands.register({
  name: "view-friend-invites",
  description: "View a list of all generated friend invites.",
  async execute(_args, ctx) {
    const res = await phoenix.discord.get("/users/@me/invites");
    if (!res.ok) {
      phoenix.ui.toast(`Could not list friend invites (${res.status})`);
      return;
    }
    const invites = res.json<FriendInvite[]>();
    const list = invites.map(
      (i) =>
        `_discord.gg/${i.code}_ · Expires: ${expiryTag(i.expires_at)} · Times used: \`${i.uses ?? 0}/${i.max_uses ?? 0}\``,
    );
    replyLocal(ctx, list.join("\n") || "You have no active friend invites!");
  },
});

phoenix.commands.register({
  name: "revoke-friend-invites",
  description: "Revokes all generated friend invites.",
  async execute(_args, ctx) {
    const res = await phoenix.discord.delete("/users/@me/invites");
    if (!res.ok) {
      phoenix.ui.toast(`Could not revoke friend invites (${res.status})`);
      return;
    }
    replyLocal(ctx, "All friend invites have been revoked.");
  },
});
