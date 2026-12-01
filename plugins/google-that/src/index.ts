// Direct port of Equicord GoogleThat (exact command name, engines, and defaults).

const ENGINES: Record<string, string> = {
  Google: "https://www.google.com/search?q=",
  Bing: "https://www.bing.com/search?q=",
  Yahoo: "https://search.yahoo.com/search?p=",
  DuckDuckGo: "https://duckduckgo.com/?q=",
  Baidu: "https://www.baidu.com/s?wd=",
  Yandex: "https://yandex.com/search/?text=",
  Ecosia: "https://www.ecosia.org/search?q=",
  Ask: "https://www.ask.com/web?q=",
  AOL: "https://search.aol.com/aol/search?q=",
  LetMeGoogleThatForYou: "https://letmegooglethat.com/?q=",
};

const settings = phoenix.settings.define({
  hyperlink: {
    type: "switch",
    title: "Hyperlink query",
    description: "If the sent link should hyperlink with the query as the label",
    default: false,
  },
  embed: {
    type: "switch",
    title: "Render embed",
    description: "If the sent link should render an embed",
    default: true,
  },
  defaultEngine: {
    type: "select",
    title: "Search engine",
    options: Object.keys(ENGINES).map((value) => ({ value, label: value })),
    default: "Google",
  },
  customEngineURL: {
    type: "text",
    title: "Custom engine URL",
    description: "Optional custom search URL prefix (query is appended)",
    default: "",
  },
});

phoenix.commands.register({
  name: "googlethat",
  description: "Send a search engine link",
  execute(args) {
    const input = args.trim();
    if (!input) {
      phoenix.ui.toast("Usage: /googlethat <search query>");
      return;
    }
    const base = settings.customEngineURL.trim() || ENGINES[settings.defaultEngine] || ENGINES.Google;
    const url = base + encodeURIComponent(input);
    if (settings.hyperlink && !settings.embed) return `[${input}](<${url}>)`;
    if (settings.hyperlink) return `[${input}](${url})`;
    if (!settings.embed) return `<${url}>`;
    return url;
  },
});
