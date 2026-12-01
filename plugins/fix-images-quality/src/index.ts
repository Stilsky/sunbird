// Port of Vencord/Equicord FixImagesQuality (exact default: originalImagesInChat = false).

const settings = phoenix.settings.define({
  originalImagesInChat: {
    type: "switch",
    title: "Load original image in chat",
    description: "Rewrite /attachments/ image proxy URLs to cdn.discordapp.com (may increase RAM/bandwidth)",
    default: false,
  },
});

const LIMIT_PIXELS = 2000 * 1200;

const replaceQuery = (url: string, updates: Record<string, string | null>): string => {
  const q = url.indexOf("?");
  const hash = url.indexOf("#", q === -1 ? 0 : q);
  const base = q === -1 ? (hash === -1 ? url : url.slice(0, hash)) : url.slice(0, q);
  const tail = hash === -1 ? "" : url.slice(hash);
  const pairs: [string, string][] = [];
  if (q !== -1) {
    const raw = hash === -1 ? url.slice(q + 1) : url.slice(q + 1, hash);
    for (const part of raw.split("&")) {
      if (!part) continue;
      const eq = part.indexOf("=");
      const k = eq === -1 ? part : part.slice(0, eq);
      const v = eq === -1 ? "" : part.slice(eq + 1);
      if (k in updates) continue;
      pairs.push([k, v]);
    }
  }
  for (const [k, v] of Object.entries(updates)) {
    if (v !== null) pairs.push([k, v]);
  }
  return base + (pairs.length ? `?${pairs.map(([k, v]) => `${k}=${v}`).join("&")}` : "") + tail;
};

const improveProxyUrl = (att: Phoenix.Attachment): string | null => {
  if (!att.content_type?.startsWith("image/") || !att.proxy_url.includes("/attachments/")) return null;
  if (settings.originalImagesInChat) {
    return att.proxy_url.replace("://media.discordapp.net/", "://cdn.discordapp.com/");
  }
  const w = att.width ?? 0;
  const h = att.height ?? 0;
  if (w > 0 && h > 0 && w * h > LIMIT_PIXELS) {
    const scale = Math.sqrt((w * h) / LIMIT_PIXELS);
    return replaceQuery(att.proxy_url, {
      width: String(Math.round(w / scale)),
      height: String(Math.round(h / scale)),
    });
  }
  return replaceQuery(att.proxy_url, { width: null, height: null });
};

const rewriteMessage = (msg: Phoenix.Message): boolean => {
  let changed = false;
  for (const att of msg.attachments ?? []) {
    const next = improveProxyUrl(att);
    if (next && next !== att.proxy_url) {
      att.proxy_url = next;
      changed = true;
    }
  }
  return changed;
};

phoenix.hook(phoenix.gateway.messageCreate, { before: (msg) => { rewriteMessage(msg); } });
phoenix.hook(phoenix.gateway.messageUpdate, { before: (msg) => { rewriteMessage(msg); } });

phoenix.discord.onResponse({ method: "GET", pathPrefix: "/channels/", pathSuffix: "/messages" }, (res) => {
  if (res.status !== 200 || !res.body.includes("/attachments/")) return;
  const messages = res.json<Phoenix.Message[]>();
  if (!Array.isArray(messages)) return;
  let changed = false;
  for (const msg of messages) {
    if (rewriteMessage(msg)) changed = true;
  }
  if (changed) return { body: JSON.stringify(messages) };
});
