// Direct port of Equicord SongLink (exact settings, country lookup, and markdown format).

const settings = phoenix.settings.define({
  userCountry: {
    type: "text",
    title: "Country code",
    description: "Two-letter country code used for SongLink lookup",
    default: "US",
  },
  includeMetadata: {
    type: "switch",
    title: "Include track title and artist",
    description: "Include the track title and artist name as a header when sending /songlink",
    default: true,
  },
});

const MUSIC_URL =
  /https?:\/\/(?:open\.spotify\.com\/(?:track|album)\/[^\s<>]+|music\.apple\.com\/[^\s<>]+|(?:music\.)?youtube\.com\/watch\?[^\s<>]+|youtu\.be\/[^\s<>]+|soundcloud\.com\/[^\s<>]+|tidal\.com\/browse\/[^\s<>]+|deezer\.com\/[^\s<>]+|music\.amazon\.com\/[^\s<>]+)/gi;

interface OdesliResponse {
  pageUrl?: string;
  entitiesByUniqueId?: Record<string, { title?: string; artistName?: string }>;
  entityUniqueId?: string;
  linksByPlatform?: Record<string, { url?: string }>;
}

const PROVIDERS: Record<string, string> = {
  spotify: "Spotify",
  appleMusic: "Apple Music",
  youtubeMusic: "YouTube Music",
  youtube: "YouTube",
  tidal: "Tidal",
  soundcloud: "SoundCloud",
  deezer: "Deezer",
  amazonMusic: "Amazon Music",
  bandcamp: "Bandcamp",
};

const fetchSongLink = async (rawUrl: string): Promise<OdesliResponse | null> => {
  const country = (settings.userCountry.trim() || "US").toUpperCase();
  const res = await phoenix.fetch(
    `https://api.song.link/v1-alpha.1/links?url=${encodeURIComponent(rawUrl)}&userCountry=${encodeURIComponent(country)}`,
  );
  if (!res.ok) return null;
  return res.json<OdesliResponse>();
};

const formatMarkdown = (data: OdesliResponse): string | null => {
  const lines: string[] = [];
  for (const [key, name] of Object.entries(PROVIDERS)) {
    const url = data.linksByPlatform?.[key]?.url;
    if (url) lines.push(`- [${name}](<${url}>)`);
  }
  if (!lines.length) return data.pageUrl ?? null;
  const parts: string[] = [];
  const entity = data.entityUniqueId ? data.entitiesByUniqueId?.[data.entityUniqueId] : undefined;
  if (settings.includeMetadata && entity?.title && entity?.artistName) {
    parts.push(`### **${entity.title}** — *${entity.artistName}*`);
  }
  parts.push(lines.join("\n"));
  return parts.join("\n");
};

const openViewer = (data: OdesliResponse) => {
  const entity = data.entityUniqueId ? data.entitiesByUniqueId?.[data.entityUniqueId] : undefined;
  const title = entity?.title
    ? entity.artistName
      ? `${entity.title} - ${entity.artistName}`
      : entity.title
    : "SongLink";

  const buttons: Phoenix.PageButton[] = [];
  if (data.pageUrl) {
    const pageUrl = data.pageUrl;
    buttons.push({
      label: "Copy SongLink page",
      icon: "message.actions.copy_link",
      onPress() {
        phoenix.ui.copy(pageUrl);
        phoenix.ui.toast("Copied SongLink URL");
      },
    });
  }
  const md = formatMarkdown(data);
  if (md) {
    buttons.push({
      label: "Copy formatted links",
      icon: "message.actions.copy_text",
      onPress() {
        phoenix.ui.copy(md);
        phoenix.ui.toast("Copied formatted links");
      },
    });
  }

  const lines: string[] = [];
  for (const [key, name] of Object.entries(PROVIDERS)) {
    const url = data.linksByPlatform?.[key]?.url;
    if (!url) continue;
    lines.push(`${name}: ${url}`);
    buttons.push({
      label: phoenix.ui.openUrl ? `Open ${name}` : `Copy ${name}`,
      onPress() {
        if (phoenix.ui.openUrl) phoenix.ui.openUrl(url);
        else {
          phoenix.ui.copy(url);
          phoenix.ui.toast(`Copied ${name} link`);
        }
      },
    });
  }

  phoenix.ui.openPage({
    title,
    sections: [
      { type: "buttons", title: "Platforms", buttons },
      { type: "text", title: "Links", text: lines.join("\n") || data.pageUrl || "No links found" },
    ],
  });
};

const extractLinks = (text: string | undefined): string[] =>
  text ? [...new Set([...text.matchAll(MUSIC_URL)].map((m) => m[0]))] : [];

phoenix.ui.addMessageAction({
  label: "SongLink",
  icon: "res://ic_mana_music",
  visible: (ctx) => extractLinks(ctx.message?.content).length > 0,
  async onPress(ctx) {
    const links = extractLinks(ctx.message?.content);
    if (!links.length) return;
    let url = links[0];
    if (links.length > 1) {
      const idx = await phoenix.ui.choose({ title: "Choose music link", options: links });
      if (idx < 0) return;
      url = links[idx];
    }
    const data = await fetchSongLink(url).catch(() => null);
    if (!data) {
      phoenix.ui.toast("SongLink lookup failed");
      return;
    }
    openViewer(data);
  },
});

phoenix.commands.register({
  name: "songlink",
  description: "Convert a music URL into cross-platform SongLink links and send them",
  async execute(args) {
    const url = args.trim();
    if (!/^https?:\/\//i.test(url)) {
      phoenix.ui.toast("Usage: /songlink <music URL>");
      return;
    }
    const data = await fetchSongLink(url).catch(() => null);
    const formatted = data ? formatMarkdown(data) : null;
    if (!formatted) {
      phoenix.ui.toast("No SongLink results found");
      return;
    }
    return { content: formatted };
  },
});
