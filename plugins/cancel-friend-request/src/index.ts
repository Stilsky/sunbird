const OUTGOING_REQUEST = 4;
const outgoing = new Set<string>();

const padId = (raw: unknown): string | null => {
  const s = String(raw ?? "").split(":").pop() ?? "";
  return /^\d+$/.test(s) ? BigInt(s).toString() : null;
};

const applyRelationship = (rel: { id?: string; user_id?: string; type?: number }) => {
  const id = padId(rel.user_id ?? rel.id);
  if (!id) return;
  if (rel.type === OUTGOING_REQUEST) outgoing.add(id);
  else outgoing.delete(id);
};

const syncOutgoing = async () => {
  try {
    const res = await phoenix.discord.get("/users/@me/relationships");
    if (!res.ok) return;
    outgoing.clear();
    for (const rel of res.json<{ id?: string; user_id?: string; type: number }[]>()) {
      applyRelationship(rel);
    }
  } catch {}
};

void syncOutgoing();
if (phoenix.gateway.ready) {
  phoenix.on(phoenix.gateway.ready, (ready: { relationships?: { id?: string; user_id?: string; type?: number }[] }) => {
    if (!Array.isArray(ready?.relationships)) return;
    outgoing.clear();
    for (const rel of ready.relationships) applyRelationship(rel);
  });
}
if (phoenix.gateway.relationshipAdd) {
  phoenix.on(phoenix.gateway.relationshipAdd, (rel: { id?: string; user_id?: string; type?: number }) => {
    if (rel) applyRelationship(rel);
  });
}
if (phoenix.gateway.relationshipRemove) {
  phoenix.on(phoenix.gateway.relationshipRemove, (rel: { id?: string; user_id?: string }) => {
    const id = padId(rel?.user_id ?? rel?.id);
    if (id) outgoing.delete(id);
  });
}

const isOutgoing = async (userId: string): Promise<boolean> => {
  if (outgoing.has(userId)) return true;
  await syncOutgoing();
  return outgoing.has(userId);
};

const cancelRequest = async (userId: string) => {
  const res = await phoenix.discord.delete(`/users/@me/relationships/${userId}`);
  if (res.ok) outgoing.delete(userId);
  phoenix.ui.toast(res.ok ? "Friend request cancelled" : `Failed to cancel request (${res.status})`);
};

phoenix.ui.addMessageAction({
  label: "Cancel Friend Request",
  icon: "res://ic_mana_trash",
  danger: true,
  visible: (ctx) => !!ctx.message?.author?.id && outgoing.has(ctx.message.author.id),
  onPress(ctx) {
    const userId = ctx.message?.author?.id;
    if (userId) void cancelRequest(userId);
  },
});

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
