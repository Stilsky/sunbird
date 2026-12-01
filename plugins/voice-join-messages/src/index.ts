// Direct port of Equicord VoiceJoinMessages: posts client-side messages in a
// friend's DM channel when that friend joins a voice channel.

const settings = phoenix.settings.define({
  friendDirectMessages: {
    type: "switch",
    title: "Friend DM join messages",
    description: "Receive local messages in your friends' DMs when they join a voice channel",
    default: true,
  },
  friendDirectMessagesShowMembers: {
    type: "switch",
    title: "Show other members",
    description: "List other members currently in the voice channel",
    default: true,
  },
  friendDirectMessagesShowMemberCount: {
    type: "switch",
    title: "Show member count",
    description: "Show the count of other members in the voice channel",
    default: false,
  },
  friendDirectMessagesSelf: {
    type: "switch",
    title: "Include when in same VC",
    description: "Still post in your friend's DM when you are in the same voice channel",
    default: false,
  },
  allowedFriends: {
    type: "text",
    title: "Allowed friend IDs",
    description: "Comma or space separated friend user IDs (empty = all friends)",
    default: "",
  },
  ignoredFriends: {
    type: "text",
    title: "Ignored friend IDs",
    description: "Comma or space separated friend user IDs to ignore",
    default: "",
  },
  ignoreBlockedUsers: {
    type: "switch",
    title: "Ignore blocked users",
    default: true,
  },
});

const friends = new Set<string>();
const blocked = new Set<string>();
const dmByUser = new Map<string, string>();
const userChannel = new Map<string, string>();
let selfId: string | null = null;
let myChannel: string | null = null;

const padId = (raw: unknown): string | null => {
  const s = String(raw ?? "").split(":").pop() ?? "";
  return /^\d+$/.test(s) ? BigInt(s).toString() : null;
};

const loadCache = async () => {
  selfId = (await phoenix.discord.me().catch(() => null))?.id ?? selfId;
  try {
    const rels = await phoenix.stores.sql<{ id: string | null; t: number }>(
      "SELECT json_extract(CAST(v AS TEXT), '$.user_id') AS id, json_extract(CAST(v AS TEXT), '$.type') AS t FROM relationships",
    );
    for (const r of rels) {
      const id = padId(r.id);
      if (!id) continue;
      if (Number(r.t) === 1) friends.add(id);
      else if (Number(r.t) === 2) blocked.add(id);
    }
  } catch {}

  try {
    const dms = await phoenix.stores.sql<{ k: string; r: string | null }>(
      "SELECT k, json_extract(CAST(v AS TEXT), '$.recipient_ids') AS r FROM channels WHERE json_extract(CAST(v AS TEXT), '$.type') = 1",
    );
    for (const row of dms) {
      const cid = padId(row.k);
      if (!cid || !row.r) continue;
      const ids = (JSON.parse(row.r) as unknown[]).map(padId).filter((x): x is string => Boolean(x));
      if (ids.length === 1) dmByUser.set(ids[0], cid);
    }
  } catch {}
};

void loadCache();
phoenix.on(phoenix.gateway.ready, (ready) => {
  selfId = ready.user.id;
  void loadCache();
});

const parseIds = (raw: string) =>
  raw
    .split(/[,\s]+/)
    .map((s) => s.trim())
    .filter(Boolean);

const isFriendAllowed = (uid: string): boolean => {
  if (!friends.has(uid)) return false;
  const ignored = parseIds(settings.ignoredFriends);
  if (ignored.includes(uid)) return false;
  const allowed = parseIds(settings.allowedFriends);
  return allowed.length === 0 || allowed.includes(uid);
};

const humanJoin = (items: string[]): string => {
  if (items.length <= 1) return items[0] ?? "";
  if (items.length === 2) return `${items[0]} and ${items[1]}`;
  return `${items.slice(0, -1).join(", ")}, and ${items[items.length - 1]}`;
};

const voiceSig = phoenix.gateway.voiceStateUpdate;
if (voiceSig) {
  phoenix.on(voiceSig, (raw) => {
    const v = raw as { user_id?: string; channel_id?: string | null; member?: { user?: Phoenix.User } } | null;
    const uid = v?.user_id;
    if (!uid) return;
    const prev = userChannel.get(uid) ?? null;
    const next = v.channel_id ?? null;
    if (next) userChannel.set(uid, next);
    else userChannel.delete(uid);

    if (uid === selfId) {
      myChannel = next;
      return;
    }
    if (settings.ignoreBlockedUsers && blocked.has(uid)) return;
    if (prev === next) return;

    if (settings.friendDirectMessages && !prev && next && isFriendAllowed(uid)) {
      const selfInChannel = myChannel === next;
      if (selfInChannel && !settings.friendDirectMessagesSelf) return;

      const dmChannelId = dmByUser.get(uid);
      if (!dmChannelId) return;

      let suffix = "";
      if (settings.friendDirectMessagesShowMembers || settings.friendDirectMessagesShowMemberCount) {
        const others: string[] = [];
        for (const [otherId, ch] of userChannel) {
          if (ch === next && otherId !== uid) others.push(otherId);
        }
        if (others.length === 0) {
          suffix += ", nobody else is in the voice channel";
        } else {
          if (settings.friendDirectMessagesShowMemberCount) {
            suffix += ` with ${others.length} other member${others.length === 1 ? "" : "s"}`;
          }
          if (settings.friendDirectMessagesShowMembers) {
            suffix += settings.friendDirectMessagesShowMemberCount ? ", " : " with ";
            suffix += humanJoin(others.map((id) => `<@${id}>`));
          }
        }
      }

      const authorName = v.member?.user?.global_name || v.member?.user?.username || "VoiceJoinMessages";
      phoenix.messages.addLocal(dmChannelId, `Joined voice channel <#${next}>${suffix}`, { author: authorName });
    }
  });
}
