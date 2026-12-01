const OUTGOING_REQUEST = 4;

const padId = (raw: unknown): string | null => {
  const s = String(raw ?? "").split(":").pop() ?? "";
  return /^\d+$/.test(s) ? BigInt(s).toString() : null;
};

const isOutgoing = async (userId: string): Promise<boolean> => {
  try {
    const rows = await phoenix.stores.sql<{ t: number }>(
      "SELECT json_extract(CAST(v AS TEXT), '$.type') AS t FROM relationships WHERE json_extract(CAST(v AS TEXT), '$.user_id') = ? OR k = ? LIMIT 1",
      userId,
      userId.padStart(20, "0"),
    );
    if (rows[0]) return Number(rows[0].t) === OUTGOING_REQUEST;
  } catch {}
  try {
    const res = await phoenix.discord.get("/users/@me/relationships");
    if (res.ok) {
      const list = res.json<{ id?: string; user_id?: string; type: number }[]>();
      return list.some((r) => padId(r.user_id ?? r.id) === userId && r.type === OUTGOING_REQUEST);
    }
  } catch {}
  return false;
};

const cancelRequest = async (userId: string) => {
  const res = await phoenix.discord.delete(`/users/@me/relationships/${userId}`);
  phoenix.ui.toast(res.ok ? "Friend request cancelled" : `Failed to cancel request (${res.status})`);
};

phoenix.ui.addProfileTab({
  title: "Friend Request",
  async render({ userId }) {
    if (!userId || !(await isOutgoing(userId))) return [];
    return [
      { type: "text", text: "You have a pending outgoing friend request to this user." },
      {
        type: "button",
        label: "Cancel friend request",
        danger: true,
        onPress() {
          void cancelRequest(userId);
        },
      },
    ];
  },
});

phoenix.commands.register({
  name: "cancel-request",
  description: "Cancel an outgoing friend request by user ID or mention",
  async execute(args) {
    const id = args.match(/\d{16,20}/)?.[0];
    if (!id) {
      phoenix.ui.toast("Usage: /cancel-request <userId or mention>");
      return;
    }
    await cancelRequest(id);
  },
});
