// Port of Vencord/Equicord CallTimer (exact format options & settings).

const settings = phoenix.settings.define({
  format: {
    type: "select",
    title: "Timer format",
    options: [
      { value: "stopwatch", label: "30:23:00:42" },
      { value: "human", label: "30d 23h 00m 42s" },
    ],
    default: "stopwatch",
  },
  allCallTimers: {
    type: "switch",
    title: "Show timers for all voice users",
    description: "Show call durations next to users in the member list",
    default: false,
  },
  trackSelf: {
    type: "switch",
    title: "Show your own call timer",
    description: "Displays your current call timer above the user area",
    default: true,
  },
  showSeconds: {
    type: "switch",
    title: "Show seconds",
    default: true,
  },
});

interface VoiceEntry {
  channelId: string;
  joinedAt: number;
}

const active = new Map<string, VoiceEntry>();
let selfId: string | null = null;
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

const pad2 = (n: number) => String(n).padStart(2, "0");

const formatDuration = (ms: number): string => {
  const total = Math.max(0, Math.floor(ms / 1000));
  const d = Math.floor(total / 86400);
  const h = Math.floor((total % 86400) / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;

  if (settings.format === "human") {
    const parts: string[] = [];
    if (d > 0) parts.push(`${d}d`);
    if (h > 0 || d > 0) parts.push(`${h}h`);
    parts.push(`${pad2(m)}m`);
    if (settings.showSeconds) parts.push(`${pad2(s)}s`);
    return parts.join(" ");
  }

  const parts: string[] = [];
  if (d > 0) parts.push(String(d), pad2(h));
  else if (h > 0) parts.push(String(h));
  parts.push(h > 0 || d > 0 ? pad2(m) : String(m));
  if (settings.showSeconds) parts.push(pad2(s));
  return parts.join(":");
};

const panel = phoenix.ui.addUserPanel({ title: "" });
panel.update(null);

const memberDeco = phoenix.ui.addMemberDecoration?.({
  render({ userId }) {
    if (!settings.allCallTimers) return null;
    if (userId === selfId && !settings.trackSelf) return null;
    const entry = active.get(userId);
    if (!entry) return null;
    return { text: formatDuration(Date.now() - entry.joinedAt), color: 0xff23a55a };
  },
});

const syncPanel = () => {
  if (!settings.trackSelf || !selfId) {
    panel.update(null);
    return;
  }
  const mine = active.get(selfId);
  if (!mine) {
    panel.update(null);
    return;
  }
  panel.update({
    title: `Voice Connected · ${formatDuration(Date.now() - mine.joinedAt)}`,
  });
};

const voiceSig = phoenix.gateway.voiceStateUpdate;
if (voiceSig) {
  phoenix.on(voiceSig, (raw) => {
    const v = raw as { user_id?: string; channel_id?: string | null } | null;
    const uid = v?.user_id;
    if (!uid) return;
    if (v.channel_id) {
      const prev = active.get(uid);
      if (!prev || prev.channelId !== v.channel_id) {
        active.set(uid, { channelId: v.channel_id, joinedAt: Date.now() });
      }
    } else {
      active.delete(uid);
    }
    memberDeco?.update?.(uid);
    if (uid === selfId) syncPanel();
  });
}

void (async () => {
  while (!unloaded) {
    await phoenix.sleep(1000);
    if (unloaded) break;
    if (selfId && active.has(selfId)) syncPanel();
  }
})();

phoenix.onUnload(() => {
  unloaded = true;
  panel();
});
