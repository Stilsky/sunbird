// Direct port of Vencord/Equicord FakeProfileThemes: decodes 3y3 invisible
// Unicode tag colors from bios and adds /fpt-encode to generate your own.

const settings = phoenix.settings.define({
  nitroFirst: {
    type: "switch",
    title: "Prefer real Nitro colors",
    description: "Use Nitro colors when both Nitro and FakeProfileThemes colors are present",
    default: true,
  },
});

const DECODE_RE = /\[#([a-fA-F0-9]{1,6}),#([a-fA-F0-9]{1,6})\]/;

const encode3y3 = (primaryHex: string, accentHex: string): string => {
  const msg = `[#${primaryHex.padStart(6, "0")},#${accentHex.padStart(6, "0")}]`;
  let out = "";
  for (const ch of msg) {
    const cp = ch.codePointAt(0) ?? 0;
    if (cp >= 0x20 && cp <= 0x7f) out += String.fromCodePoint(cp + 0xe0000);
  }
  return ` ${out}`;
};

const decode3y3 = (bio: string | null | undefined): [number, number] | null => {
  if (!bio) return null;
  let ascii = "";
  for (const ch of bio) {
    const cp = ch.codePointAt(0) ?? 0;
    if (cp >= 0xe0000 && cp <= 0xe007f) ascii += String.fromCodePoint(cp - 0xe0000);
  }
  const match = ascii.match(DECODE_RE);
  return match ? [parseInt(match[1], 16), parseInt(match[2], 16)] : null;
};

interface ProfileBody {
  user_profile?: { bio?: string | null; theme_colors?: number[] | null };
  guild_member_profile?: { bio?: string | null; theme_colors?: number[] | null };
}

phoenix.discord.onResponse({ method: "GET", pathPrefix: "/users/", pathIncludes: "/profile" }, (res) => {
  if (res.status !== 200) return;
  const data = res.json<ProfileBody>();
  if (!data || typeof data !== "object") return;
  let changed = false;

  for (const profile of [data.user_profile, data.guild_member_profile]) {
    if (!profile) continue;
    if (settings.nitroFirst && Array.isArray(profile.theme_colors) && profile.theme_colors.length >= 2) {
      continue;
    }
    const parsed = decode3y3(profile.bio);
    if (parsed) {
      profile.theme_colors = parsed;
      changed = true;
    }
  }

  if (changed) return { body: JSON.stringify(data) };
});

phoenix.commands.register({
  name: "fpt-encode",
  description: "Encode two hex colors into an invisible FakeProfileThemes bio tag and copy it",
  execute(args) {
    const hexes = [...args.matchAll(/#?([0-9a-fA-F]{6})\b/g)].map((m) => m[1].toLowerCase());
    if (hexes.length < 2) {
      phoenix.ui.toast("Usage: /fpt-encode #primary #accent (6-digit hex codes)");
      return;
    }
    phoenix.ui.copy(encode3y3(hexes[0], hexes[1]));
    phoenix.ui.toast(`Copied invisible 3y3 tag for #${hexes[0]} / #${hexes[1]}`);
  },
});
