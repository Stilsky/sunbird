const settings = phoenix.settings.define({
  showOwnTimezone: {
    type: "switch",
    title: "Show own timezone",
    description: "Show your own timezone on your messages.",
    default: false,
  },
  twentyFourHourFormat: {
    type: "switch",
    title: "24-hour time",
    description: "Display times in 24-hour format.",
    default: false,
  },
  showTimezoneInfo: {
    type: "switch",
    title: "Show timezone label",
    description: "Show the timezone name or offset next to the time.",
    default: false,
  },
  useDatabase: {
    type: "switch",
    title: "Use TimezoneDB",
    description: "Fetch timezones from the community database.",
    default: true,
  },
  databaseUrl: {
    type: "text",
    title: "Database URL",
    description: "Base URL for timezone lookups.",
    default: "https://timezone.creations.works",
  },
});

const STORE_KEY = "timezones.map";
const localMap: Record<string, string> = {};
const dbCache = new Map<string, string>();
let meId: string | null = null;

// Standard UTC offsets in minutes for common IANA timezones (QuickJS has no Intl).
const IANA_OFFSETS: Record<string, [number, boolean]> = {
  "UTC": [0, false],
  "Etc/UTC": [0, false],
  "GMT": [0, false],
  "Europe/London": [0, true],
  "Europe/Dublin": [0, true],
  "Europe/Lisbon": [0, true],
  "Europe/Paris": [60, true],
  "Europe/Berlin": [60, true],
  "Europe/Amsterdam": [60, true],
  "Europe/Brussels": [60, true],
  "Europe/Madrid": [60, true],
  "Europe/Rome": [60, true],
  "Europe/Vienna": [60, true],
  "Europe/Warsaw": [60, true],
  "Europe/Prague": [60, true],
  "Europe/Stockholm": [60, true],
  "Europe/Oslo": [60, true],
  "Europe/Copenhagen": [60, true],
  "Europe/Zurich": [60, true],
  "Europe/Athens": [120, true],
  "Europe/Bucharest": [120, true],
  "Europe/Helsinki": [120, true],
  "Europe/Kyiv": [120, true],
  "Europe/Kiev": [120, true],
  "Europe/Sofia": [120, true],
  "Europe/Istanbul": [180, false],
  "Asia/Istanbul": [180, false],
  "Europe/Moscow": [180, false],
  "Asia/Riyadh": [180, false],
  "Asia/Dubai": [240, false],
  "Asia/Karachi": [300, false],
  "Asia/Kolkata": [330, false],
  "Asia/Calcutta": [330, false],
  "Asia/Dhaka": [360, false],
  "Asia/Bangkok": [420, false],
  "Asia/Jakarta": [420, false],
  "Asia/Ho_Chi_Minh": [420, false],
  "Asia/Singapore": [480, false],
  "Asia/Hong_Kong": [480, false],
  "Asia/Shanghai": [480, false],
  "Asia/Taipei": [480, false],
  "Asia/Manila": [480, false],
  "Australia/Perth": [480, false],
  "Asia/Seoul": [540, false],
  "Asia/Tokyo": [540, false],
  "Australia/Adelaide": [570, false],
  "Australia/Brisbane": [600, false],
  "Australia/Sydney": [600, false],
  "Australia/Melbourne": [600, false],
  "Pacific/Auckland": [720, false],
  "America/St_Johns": [-210, true],
  "America/Halifax": [-240, true],
  "America/Sao_Paulo": [-180, false],
  "America/Argentina/Buenos_Aires": [-180, false],
  "America/Santiago": [-240, false],
  "America/New_York": [-300, true],
  "America/Toronto": [-300, true],
  "America/Detroit": [-300, true],
  "America/Indiana/Indianapolis": [-300, true],
  "America/Bogota": [-300, false],
  "America/Lima": [-300, false],
  "America/Chicago": [-360, true],
  "America/Winnipeg": [-360, true],
  "America/Mexico_City": [-360, false],
  "America/Denver": [-420, true],
  "America/Edmonton": [-420, true],
  "America/Phoenix": [-420, false],
  "America/Los_Angeles": [-480, true],
  "America/Vancouver": [-480, true],
  "America/Tijuana": [-480, true],
  "America/Anchorage": [-540, true],
  "Pacific/Honolulu": [-600, false],
  "Africa/Cairo": [120, false],
  "Africa/Johannesburg": [120, false],
  "Africa/Lagos": [60, false],
  "Africa/Nairobi": [180, false],
};

function isNorthernDst(now: Date): boolean {
  const m = now.getUTCMonth(); // 0-based
  if (m > 2 && m < 10) return true;
  if (m < 2 || m > 10) return false;
  const d = now.getUTCDate();
  return m === 2 ? d >= 15 : d < 1;
}

function parseOffsetMinutes(tz: string, now: Date): number | null {
  const known = IANA_OFFSETS[tz];
  if (known) {
    return known[0] + (known[1] && isNorthernDst(now) ? 60 : 0);
  }
  const match = tz.match(/^(?:UTC|GMT)?\s*([+-])\s*(\d{1,2})(?::?(\d{2}))?$/i);
  if (match) {
    const sign = match[1] === "-" ? -1 : 1;
    const h = parseInt(match[2], 10);
    const min = match[3] ? parseInt(match[3], 10) : 0;
    if (h <= 14 && min < 60) return sign * (h * 60 + min);
  }
  return null;
}

function formatTime(tz: string, timestamp?: string | number): string | null {
  const date = timestamp ? new Date(timestamp) : new Date();
  if (isNaN(date.getTime())) return null;
  const offsetMin = parseOffsetMinutes(tz, date);
  if (offsetMin === null) return null;
  const shifted = new Date(date.getTime() + offsetMin * 60_000);
  const h24 = shifted.getUTCHours();
  const m = String(shifted.getUTCMinutes()).padStart(2, "0");
  let clock: string;
  if (settings.twentyFourHourFormat) {
    clock = `${String(h24).padStart(2, "0")}:${m}`;
  } else {
    const ampm = h24 >= 12 ? "PM" : "AM";
    const h12 = h24 % 12 || 12;
    clock = `${h12}:${m} ${ampm}`;
  }
  if (!settings.showTimezoneInfo) return `(${clock})`;
  const sign = offsetMin >= 0 ? "+" : "-";
  const abs = Math.abs(offsetMin);
  const oh = Math.floor(abs / 60);
  const om = abs % 60;
  const abbr = om ? `GMT${sign}${oh}:${String(om).padStart(2, "0")}` : `GMT${sign}${oh}`;
  return `(${clock} ${abbr})`;
}

async function loadLocal() {
  try {
    const raw = phoenix.storage.get(STORE_KEY);
    if (typeof raw !== "string" || !raw) return;
    const parsed = JSON.parse(raw) as Record<string, string>;
    for (const [k, v] of Object.entries(parsed)) {
      if (typeof v === "string" && v) localMap[k] = v;
    }
  } catch {}
}

function saveLocal() {
  try {
    phoenix.storage.set(STORE_KEY, JSON.stringify(localMap));
  } catch {}
}

async function loadDatabaseTimezones() {
  if (!settings.useDatabase) return;
  const base = String(settings.databaseUrl || "").replace(/\/+$/, "");
  if (!base) return;
  try {
    const res = await phoenix.fetch(`${base}/list`, {
      headers: { Accept: "application/json" },
    });
    if (!res.ok) return;
    const json = res.json<Record<string, { timezone?: string | null }>>();
    if (!json || typeof json !== "object") return;
    dbCache.clear();
    for (const [id, entry] of Object.entries(json)) {
      if (entry && typeof entry.timezone === "string" && entry.timezone) {
        dbCache.set(id, entry.timezone);
      }
    }
    accessory.update?.();
  } catch {}
}

function resolveTimezone(userId: string): string | null {
  if (localMap[userId]) return localMap[userId];
  if (settings.useDatabase) {
    return dbCache.get(userId) ?? null;
  }
  return null;
}

const accessory = phoenix.ui.addMessageAccessory({
  placement: "header",
  priority: 10,
  render(ctx) {
    const authorId = ctx.message?.author?.id;
    if (!authorId) return null;
    if (!settings.showOwnTimezone && meId && authorId === meId) return null;
    const tz = resolveTimezone(authorId);
    if (!tz) return null;
    const formatted = formatTime(tz, ctx.message?.timestamp);
    if (!formatted) return null;
    return { text: formatted, color: 0xFF94_9BA4 };
  },
});

phoenix.commands.register({
  name: "tz",
  description: "Set or clear a user's timezone (usage: /tz <userId> <IANA or UTC+H | clear>)",
  async execute(args, ctx) {
    const parts = args.trim().split(/\s+/);
    if (parts.length < 2) {
      ctx.reply("Usage: `/tz <userId> <Europe/Istanbul | America/New_York | UTC+3 | clear>`");
      return;
    }
    const [userId, tz] = parts;
    if (tz.toLowerCase() === "clear" || tz.toLowerCase() === "remove") {
      delete localMap[userId];
      saveLocal();
      accessory.update?.();
      ctx.reply(`Cleared local timezone for \`${userId}\`.`);
      return;
    }
    if (parseOffsetMinutes(tz, new Date()) === null) {
      ctx.reply(`Unknown timezone \`${tz}\`. Use an IANA name like \`Europe/Istanbul\` or an offset like \`UTC+3\`.`);
      return;
    }
    localMap[userId] = tz;
    saveLocal();
    accessory.update?.();
    ctx.reply(`Set timezone for \`${userId}\` to \`${tz}\` (${formatTime(tz)}).`);
  },
});

void (async () => {
  await loadLocal();
  const me = await phoenix.discord.me();
  meId = me?.id ?? null;
  await loadDatabaseTimezones();
  accessory.update?.();
})();
