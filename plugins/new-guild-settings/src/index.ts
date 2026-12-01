// Direct port of Vencord/Equicord NewGuildSettings (exact settings & payload).

const settings = phoenix.settings.define({
  guild: {
    type: "switch",
    title: "Mute Guild automatically",
    default: true,
  },
  messages: {
    type: "select",
    title: "Server Notification Settings",
    options: [
      { value: "3", label: "Server default" },
      { value: "0", label: "All messages" },
      { value: "1", label: "Only @mentions" },
      { value: "2", label: "Nothing" },
    ],
    default: "3",
  },
  everyone: {
    type: "switch",
    title: "Suppress @everyone and @here",
    default: true,
  },
  role: {
    type: "switch",
    title: "Suppress All Role @mentions",
    default: true,
  },
  highlights: {
    type: "switch",
    title: "Suppress Highlights automatically",
    default: true,
  },
  events: {
    type: "switch",
    title: "Mute New Events automatically",
    default: true,
  },
  mobilePush: {
    type: "switch",
    title: "Mute Mobile Push Notifications automatically",
    default: true,
  },
});

const known = new Set<string>();
let primed = false;

void phoenix.stores
  .sql<{ k: string }>("SELECT k FROM guilds")
  .then((rows) => {
    for (const row of rows) {
      const id = String(row.k).split(":").pop();
      if (id && /^\d+$/.test(id)) known.add(BigInt(id).toString());
    }
    primed = true;
  })
  .catch(() => {
    primed = true;
  });

const startedAt = Date.now();

const applySettings = async (guildId: string) => {
  const payload: Record<string, unknown> = {
    muted: settings.guild,
    mobile_push: !settings.mobilePush,
    suppress_everyone: settings.everyone,
    suppress_roles: settings.role,
    mute_scheduled_events: settings.events,
    notify_highlights: settings.highlights ? 1 : 0,
  };
  const msgMode = Number(settings.messages);
  if (msgMode !== 3) payload.message_notifications = msgMode;

  const res = await phoenix.discord.patch(`/users/@me/guilds/${guildId}/settings`, payload);
  if (res.ok) phoenix.log.info(`new-guild-settings: applied to ${guildId}`);
  else phoenix.log.warn(`new-guild-settings: failed for ${guildId} (${res.status})`);
  return res.ok;
};

phoenix.on(phoenix.gateway.guildCreate, (guild) => {
  const id = guild.id;
  if (!id || known.has(id)) return;
  known.add(id);
  if (!primed || Date.now() - startedAt < 10_000) return;
  void applySettings(id).catch((err) => phoenix.log.warn("new-guild-settings:", err));
});

phoenix.commands.register({
  name: "apply-guild-settings",
  description: "Apply NewGuildSettings defaults to the current server",
  async execute(_args, ctx) {
    if (!ctx.channelId) return;
    const rows = await phoenix.stores
      .sql<{ g: string | null }>(
        "SELECT json_extract(CAST(v AS TEXT), '$.guild_id') AS g FROM channels WHERE k = ? LIMIT 1",
        ctx.channelId.padStart(20, "0"),
      )
      .catch(() => []);
    const guildId = rows[0]?.g;
    if (!guildId) {
      phoenix.ui.toast("Run inside a server channel");
      return;
    }
    const ok = await applySettings(guildId);
    phoenix.ui.toast(ok ? "Applied NewGuildSettings" : "Failed to apply settings");
  },
});
