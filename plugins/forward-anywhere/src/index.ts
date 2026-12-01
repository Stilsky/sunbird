// Port of Equicord BetterForwards (exact resendOnFail & forwardPreface options).

const settings = phoenix.settings.define({
  resendOnFail: {
    type: "switch",
    title: "Resend if forward fails",
    description: "Resends the message content as a quote when Discord rejects forwarding (e.g. NSFW)",
    default: true,
  },
  forwardPreface: {
    type: "select",
    title: "Forward preface",
    options: [
      { value: ">", label: ">" },
      { value: "-#", label: "-#" },
    ],
    default: ">",
  },
});

interface TargetChannel {
  id: string;
  label: string;
}

const padId = (raw: unknown): string | null => {
  const s = String(raw ?? "").split(":").pop() ?? "";
  return /^\d+$/.test(s) ? BigInt(s).toString() : null;
};

const loadTargets = async (): Promise<TargetChannel[]> => {
  const out: TargetChannel[] = [];
  const seen = new Set<string>();
  try {
    const users = new Map<string, string>();
    for (const u of await phoenix.stores.sql<{ k: string; u: string | null; g: string | null }>(
      "SELECT k, json_extract(CAST(v AS TEXT), '$.username') AS u, json_extract(CAST(v AS TEXT), '$.global_name') AS g FROM users",
    )) {
      const id = padId(u.k);
      if (id) users.set(id, u.g || (u.u ? `@${u.u}` : id));
    }

    const rows = await phoenix.stores.sql<{ k: string; t: number; n: string | null; r: string | null }>(
      "SELECT k, json_extract(CAST(v AS TEXT), '$.type') AS t, json_extract(CAST(v AS TEXT), '$.name') AS n, json_extract(CAST(v AS TEXT), '$.recipient_ids') AS r FROM channels LIMIT 200",
    );
    for (const row of rows) {
      const id = padId(row.k);
      if (!id || seen.has(id)) continue;
      const type = Number(row.t);
      if (type === 1 || type === 3) {
        let label = row.n || "";
        if (!label && row.r) {
          try {
            const ids = JSON.parse(row.r) as unknown[];
            label = ids.map((rid) => users.get(padId(rid) ?? "") ?? String(rid)).slice(0, 3).join(", ");
          } catch {}
        }
        seen.add(id);
        out.push({ id, label: `DM: ${label || id}` });
      } else if (type === 0 && row.n) {
        seen.add(id);
        out.push({ id, label: `#${row.n}` });
      }
      if (out.length >= 25) break;
    }
  } catch {}
  return out;
};

const forwardTo = async (msg: Phoenix.Message, destChannelId: string) => {
  const res = await phoenix.discord.post(`/channels/${destChannelId}/messages`, {
    content: "",
    message_reference: {
      type: 1,
      channel_id: msg.channel_id,
      message_id: msg.id,
    },
  });
  if (res.ok) {
    phoenix.ui.toast("Message forwarded");
    return;
  }
  if (!settings.resendOnFail) {
    phoenix.ui.toast(`Forward failed (${res.status})`);
    return;
  }
  const preface = settings.forwardPreface;
  const parts: string[] = [];
  if (msg.content.trim()) {
    parts.push(
      msg.content
        .trim()
        .split("\n")
        .map((line) => `${preface} ${line}`)
        .join("\n"),
    );
  }
  for (const att of msg.attachments ?? []) parts.push(att.url);
  const fallback = await phoenix.discord.post(`/channels/${destChannelId}/messages`, {
    content: parts.join("\n").slice(0, 2000) || "(empty message)",
  });
  phoenix.ui.toast(fallback.ok ? "Resent forwarded message" : `Forward failed (${fallback.status})`);
};

phoenix.ui.addMessageAction({
  label: "Forward anywhere...",
  icon: "res://ic_mana_arrow_right",
  visible: (ctx) => Boolean(ctx.message),
  async onPress(ctx) {
    const msg = ctx.message;
    if (!msg) return;
    const targets = await loadTargets();
    if (!targets.length) {
      phoenix.ui.toast("No cached channels found");
      return;
    }
    const idx = await phoenix.ui.choose({
      title: "Forward message to",
      options: targets.map((t) => t.label),
    });
    if (idx < 0) return;
    await forwardTo(msg, targets[idx].id).catch((err) => {
      phoenix.log.warn("forward-anywhere:", err);
      phoenix.ui.toast("Forward failed");
    });
  },
});
