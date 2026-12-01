// Port of Equicord VoiceStats: tracks cumulative time spent in the same voice
// channel as each user, flushed to storage every 30 seconds.

const STORE_KEY = "VoiceStats_totals";
const SAVE_MS = 30_000;

const totalsByUser = new Map<string, number>(
  Object.entries(phoenix.storage.get<Record<string, number>>(STORE_KEY) ?? {}),
);
const sessionStarts = new Map<string, number>();
const userChannels = new Map<string, string>();
let selfId: string | null = null;
let myChannel: string | null = null;
let unloaded = false;

void phoenix.discord
  .me()
  .then((u) => {
    if (u?.id) selfId = u.id;
  })
  .catch(() => {});

phoenix.on(phoenix.gateway.ready, (ready) => {
  selfId = ready.user.id;
});

const flushSessions = () => {
  const now = Date.now();
  for (const [uid, startedAt] of sessionStarts) {
    const accrued = Math.floor((now - startedAt) / 1000);
    if (accrued > 0) {
      totalsByUser.set(uid, (totalsByUser.get(uid) ?? 0) + accrued);
      sessionStarts.set(uid, now);
    }
  }
  phoenix.storage.set(STORE_KEY, Object.fromEntries(totalsByUser));
};

const getLiveSeconds = (userId: string): number => {
  const stored = totalsByUser.get(userId) ?? 0;
  const startedAt = sessionStarts.get(userId);
  return startedAt ? stored + Math.floor((Date.now() - startedAt) / 1000) : stored;
};

const formatDuration = (seconds: number): string => {
  const h = Math.floor(seconds / 3600);
  const m = Math.floor((seconds % 3600) / 60);
  const s = seconds % 60;
  if (h > 0) return `${h}h ${m}m ${s}s`;
  if (m > 0) return `${m}m ${s}s`;
  return `${s}s`;
};

const voiceSig = phoenix.gateway.voiceStateUpdate;
if (voiceSig) {
  phoenix.on(voiceSig, (raw) => {
    const v = raw as { user_id?: string; channel_id?: string | null } | null;
    const uid = v?.user_id;
    if (!uid) return;
    const next = v.channel_id ?? null;
    if (next) userChannels.set(uid, next);
    else userChannels.delete(uid);

    if (uid === selfId) {
      if (myChannel !== next) {
        flushSessions();
        sessionStarts.clear();
        myChannel = next;
        if (myChannel) {
          const now = Date.now();
          for (const [otherId, ch] of userChannels) {
            if (otherId !== selfId && ch === myChannel) sessionStarts.set(otherId, now);
          }
        }
      }
      return;
    }

    if (!myChannel) return;
    if (next === myChannel) {
      if (!sessionStarts.has(uid)) sessionStarts.set(uid, Date.now());
    } else if (sessionStarts.has(uid)) {
      const startedAt = sessionStarts.get(uid)!;
      const accrued = Math.floor((Date.now() - startedAt) / 1000);
      if (accrued > 0) totalsByUser.set(uid, (totalsByUser.get(uid) ?? 0) + accrued);
      sessionStarts.delete(uid);
      phoenix.storage.set(STORE_KEY, Object.fromEntries(totalsByUser));
    }
  });
}

void (async () => {
  while (!unloaded) {
    await phoenix.sleep(SAVE_MS);
    if (unloaded) break;
    if (sessionStarts.size > 0) flushSessions();
  }
})();

phoenix.onUnload(() => {
  unloaded = true;
  if (sessionStarts.size > 0) flushSessions();
});

phoenix.ui.addProfileTab({
  title: "Voice Time",
  render({ userId }) {
    if (!userId) return [];
    const secs = getLiveSeconds(userId);
    return [
      {
        type: "text",
        title: "Voice Time Together",
        text: secs > 0 ? formatDuration(secs) : "No recorded voice time yet.",
      },
    ];
  },
});

phoenix.commands.register({
  name: "voicestats",
  description: "Show recorded voice time with a user ID or top users",
  execute(args) {
    const id = args.match(/\d{16,20}/)?.[0];
    if (id) {
      const secs = getLiveSeconds(id);
      phoenix.ui.toast(secs > 0 ? `Voice time: ${formatDuration(secs)}` : "No recorded voice time with this user");
      return;
    }
    const entries = [...new Set([...totalsByUser.keys(), ...sessionStarts.keys()])]
      .map((uid) => ({ uid, secs: getLiveSeconds(uid) }))
      .filter((e) => e.secs > 0)
      .sort((a, b) => b.secs - a.secs)
      .slice(0, 25);
    const text = entries.map((e, i) => `${i + 1}. <@${e.uid}> — ${formatDuration(e.secs)}`).join("\n");
    phoenix.ui.openPage({
      title: "Voice Stats",
      sections: [{ type: "text", text: text || "No voice call time recorded yet." }],
    });
  },
});
