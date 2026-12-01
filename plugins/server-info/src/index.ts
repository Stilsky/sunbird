const DISCORD_EPOCH = 1420070400000n;
const VERIFICATION = ["None", "Low", "Medium", "High", "Highest"];

const createdAt = (id: string): string => {
  if (!/^\d{16,20}$/.test(id)) return "Unknown";
  const ms = Number((BigInt(id) >> 22n) + DISCORD_EPOCH);
  return new Date(ms).toISOString().slice(0, 10);
};

interface GuildPayload {
  id: string;
  name: string;
  description?: string | null;
  owner_id?: string;
  icon?: string | null;
  banner?: string | null;
  vanity_url_code?: string | null;
  verification_level?: number;
  premium_tier?: number;
  premium_subscription_count?: number;
  approximate_member_count?: number;
  approximate_presence_count?: number;
  roles?: unknown[];
  emojis?: unknown[];
  stickers?: unknown[];
  features?: string[];
}

const guildForChannel = async (channelId: string): Promise<string | null> => {
  try {
    const rows = await phoenix.stores.sql<{ g: string | null }>(
      "SELECT json_extract(CAST(v AS TEXT), '$.guild_id') AS g FROM channels WHERE k = ? LIMIT 1",
      channelId.padStart(20, "0"),
    );
    if (rows[0]?.g) return rows[0].g;
  } catch {}
  try {
    const res = await phoenix.discord.get(`/channels/${channelId}`);
    if (res.ok) return res.json<Phoenix.Channel>().guild_id ?? null;
  } catch {}
  return null;
};

const fmtNum = (n: number) => String(n).replace(/\B(?=(\d{3})+(?!\d))/g, ",");

const showServerInfo = async (guildId: string) => {
  const res = await phoenix.discord.get(`/guilds/${guildId}?with_counts=true`);
  if (!res.ok) {
    phoenix.ui.toast(`Could not load server info (${res.status})`);
    return;
  }
  const g = res.json<GuildPayload>();
  const summary = [
    `Name: ${g.name}`,
    `ID: ${g.id}`,
    `Created: ${createdAt(g.id)}`,
    g.owner_id ? `Owner ID: ${g.owner_id}` : null,
    typeof g.approximate_member_count === "number"
      ? `Members: ${fmtNum(g.approximate_member_count)} (${fmtNum(g.approximate_presence_count ?? 0)} online)`
      : null,
    `Boost Tier: ${g.premium_tier ?? 0} (${g.premium_subscription_count ?? 0} boosts)`,
    `Verification: ${VERIFICATION[g.verification_level ?? 0] ?? g.verification_level}`,
    g.vanity_url_code ? `Vanity URL: discord.gg/${g.vanity_url_code}` : null,
    g.roles ? `Roles: ${g.roles.length}` : null,
    g.emojis ? `Emojis: ${g.emojis.length}` : null,
    g.stickers ? `Stickers: ${g.stickers.length}` : null,
  ]
    .filter(Boolean)
    .join("\n");

  const buttons: Phoenix.PageButton[] = [
    {
      label: "Copy Server ID",
      icon: "message.actions.copy_id",
      onPress() {
        phoenix.ui.copy(g.id);
        phoenix.ui.toast("Copied server ID");
      },
    },
    {
      label: "Copy Summary",
      icon: "message.actions.copy_text",
      onPress() {
        phoenix.ui.copy(summary);
        phoenix.ui.toast("Copied server info");
      },
    },
  ];
  if (g.icon) {
    const ext = g.icon.startsWith("a_") ? "gif" : "png";
    const url = `https://cdn.discordapp.com/icons/${g.id}/${g.icon}.${ext}?size=1024`;
    buttons.push({
      label: "Copy Icon URL",
      onPress() {
        phoenix.ui.copy(url);
        phoenix.ui.toast("Copied icon URL");
      },
    });
  }

  const sections: Phoenix.PageSection[] = [
    { type: "buttons", buttons },
    { type: "text", title: "Overview", text: summary },
  ];
  if (g.description) sections.push({ type: "text", title: "Description", text: g.description });
  if (g.features?.length) sections.push({ type: "text", title: "Features", text: g.features.join(", ") });

  phoenix.ui.openPage({ title: `Server Info · ${g.name}`, sections });
};

phoenix.commands.register({
  name: "serverinfo",
  description: "View detailed information about the current server (or a server ID)",
  async execute(args, ctx) {
    const explicit = args.trim().match(/^\d{16,20}$/)?.[0];
    const guildId = explicit ?? (ctx.channelId ? await guildForChannel(ctx.channelId) : null);
    if (!guildId) {
      phoenix.ui.toast("Run /serverinfo inside a server channel or pass a server ID");
      return;
    }
    await showServerInfo(guildId);
  },
});
