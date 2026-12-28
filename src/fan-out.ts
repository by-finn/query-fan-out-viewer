/**
 * The web searches ChatGPT ran before it answered (its « query fan-out »), read from a conversation as ChatGPT sends it to
 * the browser. One reader for the Chrome extension, the tool's page and its agent, so the three always agree. Nothing here
 * touches the network: it reads the data it is given.
 *
 * ChatGPT moved these searches several times in 2026, so they are looked for by their shape anywhere in a message's
 * metadata, not at one address: `search_model_queries.queries` (until GPT-5.3, back under GPT-5.6), then
 * `dil_v2_reasoning.appData.items[].queries` (seen on 27 Dec 2026, GPT-6.3 Astra), and the call ChatGPT makes to its web tool.
 */

type Json = Record<string, unknown>;

/** The parts of a ChatGPT message the reader uses. */
export type ChatMessage = {
  id?: string;
  author?: { role?: string };
  recipient?: string | null;
  channel?: string | null;
  status?: string | null;
  end_turn?: boolean | null;
  create_time?: number | null;
  content?: Json | null;
  metadata?: Json | null;
};

/** A page ChatGPT's searches brought back, or that it went to. `cited`: the answer links to it; `opened`: ChatGPT opened it. */
export type FoundPage = { url: string; title: string; site: string; cited: boolean; opened?: true };
/** One question of the conversation, the searches it set off, in order, and the pages they brought back. */
export type Question = {
  text: string;
  searches: string[];
  pages: FoundPage[];
  /** ChatGPT's data says it used the web, but the words of its searches aren't in it. */
  unread?: boolean;
  /** The conversation starts here, in the middle: its question wasn't sent. */
  cut?: boolean;
  /** The last question, when the end of its answer isn't in the data: more searches may come. */
  unfinished?: boolean;
  /** Its answer is being written at this moment. */
  live?: boolean;
};
export type FanOut = {
  questions: Question[];
  /** ChatGPT sent only the end of a long conversation. */
  partial: boolean;
};

const isObject = (v: unknown): v is Json => typeof v === "object" && v !== null && !Array.isArray(v);
/** One line of text, without the half characters a cut emoji leaves (an address can't be made with one). */
const text = (v: unknown) => (typeof v === "string" ? v.replace(/[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/g, "").replace(/\s+/g, " ").trim() : "");

/** A site's name from a page's address: « www.example.com » is example.com. */
export function siteOf(url: string): string {
  try {
    return new URL(url).hostname.toLowerCase().replace(/^www\./, "");
  } catch {
    return "";
  }
}

/** The address without what ChatGPT adds to it (utm_source=chatgpt.com) nor its #part; null when it isn't a web page. */
function cleanUrl(value: unknown): string | null {
  if (typeof value !== "string" || !/^https?:\/\//i.test(value)) return null;
  try {
    const url = new URL(value);
    if (/^(chatgpt\.com|openai)$/i.test(url.searchParams.get("utm_source") ?? "")) url.searchParams.delete("utm_source");
    url.hash = "";
    return url.toString();
  } catch {
    return null;
  }
}
const sameUrl = (url: string) => url.replace(/^https?:\/\/(www\.)?/i, "").replace(/\/$/, "");

/** Lists that hold searches, wherever they sit. */
const SEARCH_LISTS = new Set(["queries", "search_queries"]);
/** What the answer shows rather than what was searched: its own lists (pictures, products) aren't web searches. */
const ANSWER_KEYS = new Set(["content_references", "citations"]);
/** The kinds of object that stand for a page a search brought back. */
const PAGE_TYPES = new Set(["web_search_source", "search_result", "webpage", "webpage_extended"]);

/** Another kind of search, with lists of the same name: in the person's files, among pictures. Any other name counts as the web. */
const ELSEWHERE = /^(file|image|photo|picture|product|shopping|memory)s?_?search/i;

/** Each page of a finished answer says where it comes from: « search », a search's results, or « view », a page ChatGPT opened. */
const isView = (ref: unknown) => isObject(ref) && ref.ref_type === "view";

function readMetadata(meta: Json, onSearch: (s: string) => void, onPage: (url: unknown, title: unknown, cited: boolean, opened: boolean) => void, onSign: () => void) {
  const walk = (value: unknown, depth: number) => {
    if (depth > 12) return;
    if (Array.isArray(value)) return value.forEach((v) => walk(v, depth + 1));
    if (!isObject(value)) return;
    if (typeof value.type === "string" && ELSEWHERE.test(value.type)) return;
    if (value.type === "web_search") onSign();
    if (PAGE_TYPES.has(String(value.type))) onPage(value.url, value.title, false, isView(value.ref_id));
    for (const [key, child] of Object.entries(value)) {
      if (ANSWER_KEYS.has(key)) continue;
      if (SEARCH_LISTS.has(key) && Array.isArray(child)) {
        for (const q of child) onSearch(text(isObject(q) ? (q.q ?? q.query) : q));
      } else walk(child, depth + 1);
    }
  };
  walk(meta, 0);
  // The links of the answer itself: each one names a page, and some name the pages behind it.
  for (const ref of Array.isArray(meta.content_references) ? meta.content_references : []) {
    if (!isObject(ref) || !/webpage|sources_footnote/.test(String(ref.type))) continue;
    onPage(ref.url, ref.title, true, false);
    for (const item of [ref.items, ref.sources].flatMap((l) => (Array.isArray(l) ? l : []))) {
      if (!isObject(item)) continue;
      onPage(item.url, item.title, true, Array.isArray(item.refs) && item.refs.some(isView));
      for (const s of Array.isArray(item.supporting_websites) ? item.supporting_websites : []) if (isObject(s)) onPage(s.url, s.title, true, false);
    }
  }
}

/** The searches in ChatGPT's own call to its web tool: {"search_query":[{"q":"…"}]}. */
function readToolCall(message: ChatMessage, onSearch: (s: string) => void, onSign: () => void) {
  if (!/^web(\.|$)/.test(message.recipient ?? "")) return;
  const parts = message.content?.parts;
  const raw = typeof message.content?.text === "string" ? message.content.text : Array.isArray(parts) ? parts.filter((p) => typeof p === "string").join("") : "";
  try {
    const call: unknown = JSON.parse(raw);
    if (isObject(call) && Array.isArray(call.search_query)) for (const q of call.search_query) if (isObject(q)) onSearch(text(q.q));
  } catch {
    // A call in another form: ChatGPT used the web, and what for can't be read.
    onSign();
  }
}

/** The question a person typed, or null when the message isn't one. */
function questionText(message: ChatMessage): string | null {
  if (message.author?.role !== "user" || message.metadata?.is_visually_hidden_from_conversation) return null;
  const type = message.content?.content_type;
  if (type !== undefined && type !== "text" && type !== "multimodal_text") return null;
  const parts = message.content?.parts;
  return text(Array.isArray(parts) ? parts.filter((p) => typeof p === "string").join(" ") : "");
}

/** Whether a message ends its answer: ChatGPT marks it so; without the mark, it is a finished text said to the person. */
function endsAnswer(message: ChatMessage): boolean {
  if (typeof message.end_turn === "boolean") return message.end_turn;
  return message.author?.role === "assistant" && (message.recipient ?? "all") === "all" && (message.channel ?? "final") === "final"
    && message.status !== "in_progress" && /^(multimodal_)?text$/.test(String(message.content?.content_type));
}

/** The searches of a conversation, question by question. */
export function readMessages(messages: ChatMessage[], partial = false): FanOut {
  const questions: (Question & { heard: Set<string>; byUrl: Map<string, FoundPage> })[] = [];
  let ended = false;
  const open = (q: string, cut = false) => questions.push({ text: q, searches: [], pages: [], cut, heard: new Set(), byUrl: new Map() });
  for (const message of messages) {
    const asked = questionText(message);
    if (asked !== null) { open(asked); ended = false; continue; }
    if (message.author?.role === "user") continue;
    // A conversation cut before its first question still has the searches of the answer it starts with.
    if (!questions.length) open("", true);
    ended ||= endsAnswer(message);
    const q = questions[questions.length - 1];
    const onSign = () => { q.unread = true; };
    const onSearch = (s: string) => {
      const key = s.toLowerCase();
      if (s && !q.heard.has(key)) { q.heard.add(key); q.searches.push(s); }
    };
    const onPage = (rawUrl: unknown, title: unknown, cited: boolean, opened: boolean) => {
      const url = cleanUrl(rawUrl);
      if (!url) return;
      const known = q.byUrl.get(sameUrl(url));
      if (known) { known.cited ||= cited; known.title ||= text(title); if (opened) known.opened = true; return; }
      const page: FoundPage = { url, title: text(title), site: siteOf(url), cited, ...(opened ? { opened } : {}) };
      q.byUrl.set(sameUrl(url), page);
      q.pages.push(page);
    };
    readToolCall(message, onSearch, onSign);
    if (isObject(message.metadata)) readMetadata(message.metadata, onSearch, onPage, onSign);
  }
  if (questions.length && !ended) questions[questions.length - 1].unfinished = true;
  return {
    partial,
    questions: questions
      .filter((q) => !q.cut || q.searches.length || q.pages.length || q.unread || q.unfinished)
      .map(({ text: t, searches, pages, unread, cut, unfinished }) => ({ text: t, searches, pages, ...(unread && !searches.length ? { unread } : {}), ...(cut ? { cut } : {}), ...(unfinished ? { unfinished } : {}) })),
  };
}

/** An answer read as ChatGPT was writing it: one question, and the messages that came for it. */
export type Heard = {
  /** The number of the question's message, "" when it isn't known. */
  question: string;
  /** The question as the page showed it, for an answer that came without it. */
  asked: string;
  messages: ChatMessage[];
  /** When the last of it came, in ms; null while it is being written. */
  endedAt: number | null;
};

/**
 * The conversation on screen: its file, and the answers heard since. Each question has one entry, its latest answer; two
 * answers to one question are never mixed.
 */
export function withHeard(file: { messages: ChatMessage[]; partial: boolean; at: number } | null, heard: Heard[]): FanOut {
  type Entry = { id: string; answers: Set<string>; whole: boolean; question: Question };
  const entry = (id: string, messages: ChatMessage[], question: Question): Entry =>
    ({ id, question, whole: !question.unfinished, answers: new Set(messages.flatMap((m) => (m.author?.role === "assistant" && m.id ? [m.id] : []))) });
  let entries: Entry[] = [];
  let part: ChatMessage[] = [];
  const close = () => {
    const question = readMessages(part, file?.partial).questions.at(-1);
    if (question) entries.push(entry(part[0].id ?? "", part, question));
    part = [];
  };
  for (const m of file?.messages ?? []) {
    if (questionText(m) !== null) close();
    part.push(m);
  }
  close();
  // Only the end of the file can be unfinished: an answer stopped by hand, with others after it, will bring nothing more.
  entries.slice(0, -1).forEach((e) => { delete e.question.unfinished; });

  for (const h of heard) {
    const said = h.messages.some((m) => questionText(m) !== null) ? h.messages : [{ id: h.question, author: { role: "user" }, content: { parts: [h.asked] } }, ...h.messages];
    const question = readMessages(said).questions.at(-1)!;
    if (h.endedAt === null) question.live = question.unfinished = true;
    const now = entry(h.question, h.messages, question);
    const known = h.question ? entries.find((e) => e.id === h.question) : undefined;
    if (known && file && h.endedAt !== null && h.endedAt <= file.at) {
      // The file came after this answer. The same answer: whichever holds more. Another one: it took this one's place.
      const same = [...now.answers].some((id) => known.answers.has(id));
      if (same ? known.question.searches.length >= question.searches.length && (known.whole || !now.whole) : known.whole || known.answers.size) continue;
    }
    entries = entries.filter((e) => e !== known);
    entries.push(now);
  }
  return { partial: file?.partial ?? false, questions: entries.map((e) => e.question) };
}

/** The messages of a conversation in the forms ChatGPT has sent it: a list, or a tree whose current branch is followed. */
export function messagesOf(data: unknown): { messages: ChatMessage[]; partial: boolean } | null {
  if (!isObject(data)) return null;
  if (Array.isArray(data.messages)) return { messages: data.messages.filter(isObject) as ChatMessage[], partial: isObject(data.page_info) && data.page_info.has_previous_page === true };
  if (!isObject(data.mapping)) return null;
  const nodes = data.mapping as Record<string, { message?: ChatMessage | null; parent?: string | null } | undefined>;
  const branch: ChatMessage[] = [];
  const seen = new Set<string>();
  for (let id = typeof data.current_node === "string" ? data.current_node : ""; id && nodes[id] && !seen.has(id); id = nodes[id]?.parent ?? "") {
    seen.add(id);
    const message = nodes[id]?.message;
    if (message) branch.unshift(message);
  }
  if (branch.length) return { messages: branch, partial: false };
  const all = Object.values(nodes).flatMap((n) => (n?.message ? [n.message] : []));
  return { messages: all.sort((a, b) => (a.create_time ?? 0) - (b.create_time ?? 0)), partial: false };
}

export type PasteProblem = "empty" | "stream" | "notData" | "notChat";

/** What a person copied from their browser's Network panel. */
export function readPaste(pasted: string): FanOut | { problem: PasteProblem } {
  const raw = pasted.replace(/^\uFEFF/, "").trim();
  if (!raw) return { problem: "empty" };
  let data: unknown;
  try {
    data = JSON.parse(raw);
  } catch {
    return { problem: /^(event|data):/m.test(raw) || /^\{[\s\S]*\}\s*\{/.test(raw) ? "stream" : "notData" };
  }
  const found = messagesOf(data);
  // A file without a single message isn't a conversation, and proves nothing.
  return found?.messages.some((m) => m.author?.role) ? readMessages(found.messages, found.partial) : { problem: "notChat" };
}

/** The question to show first: the last one that set off a search, else the last whose pages came through. */
export function firstToShow(fanOut: FanOut): number {
  const last = (test: (q: Question) => boolean) => fanOut.questions.findLastIndex(test);
  const searched = last((q) => q.searches.length > 0);
  return searched >= 0 ? searched : last((q) => q.pages.length > 0);
}

/** Why there is no search to list. "noSearch" is said only of a question whose whole answer is in the data, without a sign of one. */
export type Silence = "unfinished" | "hidden" | "noSearchEnd" | "noSearch";
export const silenceOf = (q: Question): Silence => (q.unfinished ? "unfinished" : q.unread || q.pages.length ? "hidden" : q.cut ? "noSearchEnd" : "noSearch");
/** The same for a whole conversation without a search. */
export function silence(fanOut: FanOut): Silence {
  const each = fanOut.questions.map(silenceOf);
  if (each.at(-1) === "unfinished") return "unfinished";
  if (each.includes("hidden")) return "hidden";
  return fanOut.partial || !each.length || each.includes("noSearchEnd") ? "noSearchEnd" : "noSearch";
}

/** The sites a search was limited to: « site:example.com pricing » looks inside example.com only. */
export const insideSites = (search: string) => [...new Set([...search.matchAll(/(?<![-\w])site:([^\s"'(),;]+)/gi)].map((m) => m[1].toLowerCase().replace(/^https?:\/\//, "").replace(/^www\./, "").replace(/\/.*$/, "")).filter(Boolean))];

export const googleUrl = (search: string) => `https://www.google.com/search?q=${encodeURIComponent(search)}`;
/** ChatGPT with the question typed and web search on */
export const askUrl = (question: string) => `https://chatgpt.com/?hints=search&q=${encodeURIComponent(text(question))}`;

/** « https://www.Example.com/page », « example.com »: the site it names, or "" when it names none. */
export function typedSite(typed: string): string {
  const site = siteOf(/^https?:\/\//i.test(typed.trim()) ? typed.trim() : `https://${typed.trim()}`);
  return /^[^\s.]+(\.[^\s.]+)+$/.test(site) ? site : "";
}

/** The pages the answer links to first, then those ChatGPT opened, then the others, each in the order they came. */
export const pagesInOrder = ({ pages }: Question) => [...pages.filter((p) => p.cited), ...pages.filter((p) => !p.cited && p.opened), ...pages.filter((p) => !p.cited && !p.opened)];
/** How many pages ChatGPT opened, and how many its answer links to; null when its data shows none opened, which proves nothing. */
export function pageCounts({ pages }: Question): { opened: number; cited: number } | null {
  const opened = pages.filter((p) => p.opened).length;
  return opened ? { opened, cited: pages.filter((p) => p.cited).length } : null;
}

export type Presence = "cited" | "opened" | "skipped" | "found" | "absent" | "unknown";
/**
 * How far a site, or one of its subdomains, went: linked in the answer, opened, or found. "skipped" is found while ChatGPT
 * opened others; "found" when the data shows no opened page at all; "unknown" when ChatGPT sent no page.
 */
export function presence(question: Question, site: string): Presence {
  if (!question.pages.length) return "unknown";
  const own = question.pages.filter((p) => p.site === site || p.site.endsWith(`.${site}`));
  if (!own.length) return "absent";
  return own.some((p) => p.cited) ? "cited" : own.some((p) => p.opened) ? "opened" : pageCounts(question) ? "skipped" : "found";
}

/** The searches as a list to paste, one a line. */
export const asLines = (question: Question) => question.searches.join("\n");
