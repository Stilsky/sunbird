// Port of Equicord InRole: /inrole command + message action on messages that mention roles.

const pad = (id: string) => id.padStart(20, "0");
const plain = (raw: unknown): string | null => {
  const s = String(raw ?? "").split(":").pop() ?? "";
  return /^\d+$/.test(s) ? BigInt(s).toString() : null;
};

const ROLE_MENTION = /<@&(\d{16,20})>/g;

const guildForChannel = async (channelId: string): Promise<string | null> => {
  try {
    const rows = await phoenix.stores.sql<{ g: string | null }>(
      "SELECT json_extract(CAST(v AS TEXT), '$.guild_id') AS g FROM channels WHERE k = ? LIMIT 1",
      pad(channelId),
    );
    if (rows[0]?.g) return rows[0].g;
  } catch {}
  return null;
};

const showRoleMembers = async (guildId: string, query: string) => {
  const gRows = await phoenix.stores.sql<{ v: string }>(
    "SELECT CAST(v AS TEXT) AS v FROM guilds WHERE k = ? LIMIT 1",
    pad(guildId),
  );
  if (!gRows[0]) {
    phoenix.ui.toast("Server is not cached");
    return;
  }

  const guild = JSON.parse(gRows[0].v) as {
    roles?: Record<string, { id?: string; name?: string }> | { id: string; name: string }[];
  };
  const roleList = Array.isArray(guild.roles)
    ? guild.roles
    : Object.entries(guild.roles ?? {}).map(([id, r]) => ({ id: r.id ?? id, name: r.name ?? id }));

  const cleanId = query.match(/\d{16,20}/)?.[0];
  const lower = query.toLowerCase();
  const role =
    roleList.find((r) => cleanId && r.id === cleanId) ??
    roleList.find((r) => r.name.toLowerCase() === lower) ??
    roleList.find((r) => r.name.toLowerCase().includes(lower));

  if (!role) {
    phoenix.ui.toast(`Role "${query}" not found`);
    return;
  }

  const members = await phoenix.stores.sql<{ k: string; v: string }>(
    "SELECT k, CAST(v AS TEXT) AS v FROM members WHERE k LIKE ?",
    `${pad(guildId)}:%`,
  );
  const matched: { id: string; nick?: string | null }[] = [];
  for (const row of members) {
    try {
      const m = JSON.parse(row.v) as { roles?: string[]; nick?: string | null; user?: { id?: string } };
      if (!Array.isArray(m.roles) || !m.roles.includes(role.id)) continue;
      const uid = plain(m.user?.id ?? row.k);
      if (uid) matched.push({ id: uid, nick: m.nick });
    } catch {}
  }

  const userMap = new Map<string, string>();
  if (matched.length) {
    for (const u of await phoenix.stores.sql<{ k: string; u: string | null; g: string | null }>(
      "SELECT k, json_extract(CAST(v AS TEXT), '$.username') AS u, json_extract(CAST(v AS TEXT), '$.global_name') AS g FROM users",
    )) {
      const id = plain(u.k);
      if (id) userMap.set(id, u.g ? `${u.g} (@${u.u})` : `@${u.u ?? id}`);
    }
  }

  const lines = matched.map((m) => {
    const base = userMap.get(m.id) ?? m.id;
    return m.nick ? `${m.nick} (${base})` : base;
  });
  const text = lines.join("\n") || "No cached members found with this role.";

  phoenix.ui.openPage({
    title: `${role.name} (${lines.length} cached)`,
    sections: [
      {
        type: "buttons",
        buttons: [
          {
            label: "Copy list",
            icon: "message.actions.copy_text",
            onPress() {
              phoenix.ui.copy(text);
              phoenix.ui.toast(`Copied ${lines.length} members`);
            },
          },
        ],
      },
      { type: "text", text },
    ],
  });
};

phoenix.commands.register({
  name: "inrole",
  description: "Know who is in a role (name, mention, or ID)",
  async execute(args, ctx) {
    const query = args.trim();
    if (!query || !ctx.channelId) {
      phoenix.ui.toast("Usage: /inrole <role name or ID> (inside a server channel)");
      return;
    }
    const guildId = await guildForChannel(ctx.channelId);
    if (!guildId) {
      phoenix.ui.toast("Make sure that you are in a server.");
      return;
    }
    await showRoleMembers(guildId, query);
  },
});

phoenix.ui.addMessageAction({
  label: "View Members in Role",
  icon: "res://ic_mana_people",
  visible: (ctx) => Boolean(ctx.message?.content && /<@&\d{16,20}>/.test(ctx.message.content)),
  async onPress(ctx) {
    if (!ctx.channelId || !ctx.message?.content) return;
    const guildId = await guildForChannel(ctx.channelId);
    if (!guildId) return;
    const ids = [...new Set([...ctx.message.content.matchAll(ROLE_MENTION)].map((m) => m[1]))];
    if (!ids.length) return;
    let roleId = ids[0];
    if (ids.length > 1) {
      const idx = await phoenix.ui.choose({ title: "View Members in Role", options: ids.map((id) => `Role ${id}`) });
      if (idx < 0) return;
      roleId = ids[idx];
    }
    await showRoleMembers(guildId, roleId);
  },
});
