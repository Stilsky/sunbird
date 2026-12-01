// Direct port of Equicord PolishWording (exact settings, defaults, and word maps).

const settings = phoenix.settings.define({
  quickDisable: {
    type: "switch",
    title: "Quick disable",
    description: "Turns off message modifying without requiring a reload",
    default: false,
  },
  blockedWords: {
    type: "text",
    title: "Blocked words",
    description: "Words that will not be capitalized (comma separated)",
    default: "",
  },
  fixApostrophes: {
    type: "switch",
    title: "Fix apostrophes",
    description: "Ensure contractions contain apostrophes",
    default: true,
  },
  expandContractions: {
    type: "switch",
    title: "Expand contractions",
    description: "Expand contractions like don't -> do not",
    default: false,
  },
  fixCapitalization: {
    type: "switch",
    title: "Fix capitalization",
    description: "Capitalize sentences",
    default: false,
  },
  fixPunctuation: {
    type: "switch",
    title: "Fix punctuation",
    description: "Punctate sentences",
    default: false,
  },
  fixPunctuationFrequency: {
    type: "number",
    title: "Period frequency (%)",
    description: "Percent period frequency (0-100)",
    default: 100,
  },
});

const CONTRACTIONS: Record<string, string> = {
  "wasn't": "was not",
  "can't": "cannot",
  "don't": "do not",
  "won't": "will not",
  "isn't": "is not",
  "aren't": "are not",
  "haven't": "have not",
  "hasn't": "has not",
  "hadn't": "had not",
  "doesn't": "does not",
  "didn't": "did not",
  "shouldn't": "should not",
  "wouldn't": "would not",
  "couldn't": "could not",
  "that's": "that is",
  "what's": "what is",
  "there's": "there is",
  "how's": "how is",
  "where's": "where is",
  "when's": "when is",
  "who's": "who is",
  "why's": "why is",
  "you'll": "you will",
  "i'll": "I will",
  "they'll": "they will",
  "it'll": "it will",
  "i'm": "I am",
  "you're": "you are",
  "they're": "they are",
  "he's": "he is",
  "she's": "she is",
  "i've": "I have",
  "you've": "you have",
  "we've": "we have",
  "they've": "they have",
  "you'd": "you would",
  "he'd": "he would",
  "she'd": "she would",
  "it'd": "it would",
  "we'd": "we would",
  "they'd": "they would",
  "y'all": "you all",
  "here's": "here is",
};

const MISSING_APOSTROPHE: Record<string, string> = {};
for (const key of Object.keys(CONTRACTIONS)) {
  MISSING_APOSTROPHE[key.replace(/'/g, "").toLowerCase()] = key;
}

const MISSING_RE = new RegExp(`\\b(${Object.keys(MISSING_APOSTROPHE).join("|")})\\b`, "gi");
const EXPAND_RE = new RegExp(`\\b(${Object.keys(CONTRACTIONS).join("|")})\\b`, "gi");
const CODE_BLOCK_RE = /```[\s\S]*?```|`[\s\S]*?`/g;

const getCapData = (str: string): boolean[] => {
  const out: boolean[] = [];
  for (const ch of str) {
    if (/[a-zA-Z]/.test(ch)) out.push(ch === ch.toUpperCase());
  }
  return out;
};

const restoreCap = (str: string, data: boolean[]): string => {
  let out = "";
  let idx = 0;
  for (let i = 0; i < str.length; i++) {
    const ch = str[i];
    if (!/[a-zA-Z]/.test(ch)) {
      out += ch;
      continue;
    }
    out += data[idx] ? ch.toUpperCase() : ch.toLowerCase();
    if (idx < data.length - 1) idx++;
  }
  return out;
};

const ensureApostrophe = (text: string) =>
  text.replace(MISSING_RE, (match) => {
    const repl = MISSING_APOSTROPHE[match.toLowerCase()];
    return repl ? restoreCap(repl, getCapData(match)) : match;
  });

const expandContractions = (text: string) =>
  text.replace(EXPAND_RE, (match) => {
    const repl = CONTRACTIONS[match.toLowerCase()];
    return repl ? restoreCap(repl, getCapData(match)) : match;
  });

const capitalize = (text: string): string => {
  const sentenceSplit = /((?<!\w\.\w.)(?<!\b[A-Z][a-z]\.)(?<![A-Z]\.)(?<!\.)(?<=[.?!])\s+|\n+)/;
  const parts = text.split(sentenceSplit).filter((p) => p !== undefined && p !== null);
  const blocked = (settings.blockedWords || "")
    .split(/,\s?/)
    .filter(Boolean)
    .map((w) => w.toLowerCase());

  let result = "";
  for (const el of parts) {
    if (!el) continue;
    if (sentenceSplit.test(el) || el.trim() === "") {
      result += el;
      continue;
    }
    const firstWord = el.match(/^\s*([\w'-]+)/)?.[1]?.toLowerCase() ?? "";
    if (!blocked.includes(firstWord) && !el.trimStart().startsWith("http")) {
      result += el.replace(/^(\s*)(\S)/, (_, ws: string, ch: string) => ws + ch.toUpperCase());
    } else {
      result += el;
    }
  }
  return result.replace(/\bi\b(?!\s+is\b)(?=['\s]|$)/g, "I");
};

const addPeriods = (text: string): string => {
  const lines = text.split("\n");
  const out: string[] = [];
  const urlEnd = /https?:\/\/\S+$|www\.\S+$/;
  for (let i = 0; i < lines.length; i++) {
    const stripped = lines[i].trimEnd();
    if (!stripped) {
      if (i < lines.length - 1) out.push("");
    } else if (/[A-Za-z0-9]$/.test(stripped) && !urlEnd.test(stripped)) {
      out.push(`${stripped}.`);
    } else {
      out.push(stripped);
    }
  }
  return out.join("\n");
};

phoenix.messages.onSend((input) => {
  if (settings.quickDisable) return;
  const codeBlocks: string[] = [];
  let text = input.replace(CODE_BLOCK_RE, (match) => {
    codeBlocks.push(match);
    return `__CODE_BLOCK_${codeBlocks.length - 1}__`;
  });

  if (settings.fixApostrophes || settings.expandContractions) text = ensureApostrophe(text);
  if (settings.fixCapitalization) text = capitalize(text);
  if (settings.fixPunctuation && Math.random() * 100 < settings.fixPunctuationFrequency) text = addPeriods(text);
  if (settings.expandContractions) text = expandContractions(text);

  text = text.replace(/__CODE_BLOCK_(\d+)__/g, (_, i: string) => codeBlocks[parseInt(i, 10)]);
  return text === input ? undefined : text;
});
