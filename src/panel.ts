/**
 * The extension's panel, beside the ChatGPT tab it was opened on: lists the searches behind an answer while ChatGPT writes
 * it, and those of the answers already there after one reload of the page.
 */
import { asLines, firstToShow, googleUrl, insideSites, pageCounts, pagesInOrder, presence, silence, silenceOf, typedSite, withHeard, type FanOut, type Question, type Silence } from "./fan-out";
import { inPage, type PageAnswer } from "./page";

const say = (name: string, value?: string | string[]) => chrome.i18n.getMessage(name, value);
const main = document.getElementById("main")!;
const french = say("language") === "fr";
const wait = (ms: number) => new Promise((done) => setTimeout(done, ms));
/** The tab the icon was clicked on: the only one read. */
const tabId = Number(new URLSearchParams(location.search).get("tab"));

type Attributes = { class?: string; text?: string; on?: () => void; [name: string]: string | (() => void) | undefined };
function make<K extends keyof HTMLElementTagNameMap>(tag: K, { class: name, text, on, ...rest }: Attributes = {}, ...children: (Node | null)[]): HTMLElementTagNameMap[K] {
  const el = document.createElement(tag);
  if (name) el.className = name;
  // Always as text: what ChatGPT sends is never read as HTML.
  if (text !== undefined) el.textContent = text;
  for (const [key, value] of Object.entries(rest)) if (typeof value === "string") el.setAttribute(key, value);
  if (on) el.addEventListener("click", on);
  el.append(...children.filter((c) => c !== null));
  return el;
}
const ICONS = {
  copy: "M5.5 7a1.5 1.5 0 011.5-1.5h5A1.5 1.5 0 0113.5 7v5a1.5 1.5 0 01-1.5 1.5H7A1.5 1.5 0 015.5 12zM10.5 3.5V3A1.5 1.5 0 009 1.5H4A1.5 1.5 0 002.5 3v5A1.5 1.5 0 004 9.5h.5",
  done: "M3 8.5l3 3 7-7",
  search: "M7 12a5 5 0 100-10 5 5 0 000 10zM10.7 10.7L14 14",
};
function icon(name: keyof typeof ICONS) {
  const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
  svg.setAttribute("viewBox", "0 0 16 16");
  svg.setAttribute("aria-hidden", "true");
  const path = document.createElementNS("http://www.w3.org/2000/svg", "path");
  path.setAttribute("d", ICONS[name]);
  svg.append(path);
  return svg;
}
/** The chat on screen is one ChatGPT doesn't keep: said above everything else. */
let temporary = false;
/** Draws the panel again, leaving the person where they were: the field they type in, the place they scrolled to. */
function show(spoken: string, ...nodes: (Node | null)[]) {
  const at = document.activeElement, typed = at instanceof HTMLInputElement ? [at.selectionStart, at.selectionEnd] : null;
  const top = document.getElementById("panel")?.scrollTop ?? 0;
  const warning = temporary ? make("p", { class: "warning" }, make("strong", { text: say("temporary") }), document.createTextNode(` ${say("temporaryWhy")}`)) : null;
  main.replaceChildren(...[warning, ...nodes].filter((n) => n !== null));
  if (at?.id && !at.isConnected) {
    const same = document.getElementById(at.id);
    same?.focus();
    if (typed && same instanceof HTMLInputElement) same.setSelectionRange(typed[0], typed[1]);
  }
  const panel = document.getElementById("panel");
  if (panel) panel.scrollTop = top;
  const said = document.getElementById("spoken")!;
  if (said.textContent !== spoken) said.textContent = spoken;
}
/** Left alone when it is there already: drawn again, its wheel would jump. */
const waiting = (text: string) => { if (main.querySelector(":scope > .wait")?.textContent !== text || Boolean(main.querySelector(".warning")) !== temporary) show(text, make("p", { class: "wait", text })); };
type Action = { label: string; on: () => void };
const state = (title: string, text: string, action?: Action | null, or?: string) => show(title, make("section", { class: "state" },
  make("h2", { text: title }), make("p", { text }),
  action ? make("button", { class: "main-button", type: "button", text: action.label, on: action.on }) : null,
  or ? make("p", { class: "or", text: or }) : null));

async function copy(text: string, button: HTMLButtonElement, back: () => Node[]) {
  try {
    await navigator.clipboard.writeText(text);
  } catch {
    return;
  }
  button.classList.add("done");
  button.replaceChildren(...(button.classList.contains("act") ? [icon("done")] : [say("copied")]));
  setTimeout(() => { button.classList.remove("done"); button.replaceChildren(...back()); }, 1500);
}

function searchRow(search: string, n: number) {
  const inside = insideSites(search);
  const copyButton = make("button", { class: "act", type: "button", title: say("copy"), "aria-label": `${say("copy")}: ${search}` }, icon("copy"));
  copyButton.addEventListener("click", () => copy(search, copyButton, () => [icon("copy")]));
  const google = make("a", { class: "act", href: googleUrl(search), target: "_blank", rel: "noopener noreferrer", title: say("google"), "aria-label": `${say("google")}: ${search}` }, icon("search"));
  return make("li", {},
    make("span", { class: "number", text: String(n) }),
    make("div", { class: "what" }, make("span", { text: search }), inside.length ? make("br") : null, inside.length ? make("span", { class: "tag", text: say("inside", inside.join(", ")) }) : null),
    copyButton, google);
}

let site = localStorage.getItem("site") ?? "";
let tab: "searches" | "pages" = "searches";

/** The question the person picked in the list; none, and the panel follows the conversation. */
let picked: number | null = null;

/** The name of a question in the list, and under the count. */
const named = (q: Question) => q.text || say(q.cut ? "unnamed" : "wordless");

/** The words for each reason there is no search to list. */
const WHY: Record<Silence, [title: string, text: string]> = { unfinished: ["unfinishedTitle", "unfinishedText"], hidden: ["hiddenTitle", "hiddenText"], noSearchEnd: ["noneEndTitle", "noneEndText"], noSearch: ["noneTitle", "noneText"] };

const link = (action: Action | null) => action && make("button", { type: "button", class: "link", text: action.label, on: action.on });

/** `more`: how to read the page again, where it can be; `unread`: older answers on screen weren't. */
function result(fanOut: FanOut, chosen: number, more: Action | null, unread = false) {
  const q: Question = fanOut.questions[chosen];
  const count = q.searches.length;
  const last = fanOut.questions[fanOut.questions.length - 1];
  let picker: HTMLSelectElement | null = null;
  if (fanOut.questions.length > 1) {
    // Drawn by panel.css where Chrome lets it (from 135 on); by the computer, words alone, before.
    picker = make("select", { id: "question", "aria-label": say("question") }, make("button", {}, document.createElement("selectedcontent")), ...fanOut.questions.map((x, i) => {
      const count = make("span", { class: x.searches.length ? "many" : "many none" }, make("i", { text: "(" }), document.createTextNode(String(x.searches.length)), make("i", { text: ")" }));
      const option = make("option", { value: String(i) }, make("span", { class: "asking", text: named(x).length > 160 ? `${named(x).slice(0, 159)}…` : named(x) }), document.createTextNode(" "), count);
      option.selected = i === chosen;
      return option;
    }));
    picker.addEventListener("change", () => { picked = Number(picker!.value); result(fanOut, picked, more, unread); document.getElementById("panel")!.scrollTop = 0; document.getElementById("question")!.focus(); });
  }

  const panel = make("div", { id: "panel", role: "tabpanel", tabindex: "0" });
  const tabs = (["searches", "pages"] as const).map((name) => make("button", { type: "button", role: "tab", text: `${say(name === "searches" ? "tabSearches" : "tabPages")} (${name === "searches" ? count : q.pages.length})`, on: () => { tab = name; draw(); panel.scrollTop = 0; } }));
  // As tabs work everywhere: one stop for the Tab key, the arrows go from one to the other.
  tabs.forEach((b, i) => b.addEventListener("keydown", (e) => {
    if (e.key !== "ArrowLeft" && e.key !== "ArrowRight") return;
    e.preventDefault();
    tabs[1 - i].click();
    tabs[1 - i].focus();
  }));
  const pages = pagesInOrder(q), counts = pageCounts(q);
  const copyAll = make("button", { class: "main-button", type: "button" });
  const copyLabel = () => say(tab === "searches" ? "copyAll" : "copyPages");
  copyAll.addEventListener("click", () => copy(tab === "searches" ? asLines(q) : pages.map((p) => p.url).join("\n"), copyAll, () => [document.createTextNode(copyLabel())]));
  function draw() {
    copyAll.textContent = copyLabel();
    copyAll.disabled = !(tab === "searches" ? count : pages.length);
    tabs.forEach((b, i) => { const on = (i === 0) === (tab === "searches"); b.setAttribute("aria-selected", String(on)); b.tabIndex = on ? 0 : -1; });
    if (tab === "searches") return panel.replaceChildren(count ? make("ol", { class: "list" }, ...q.searches.map((s, i) => searchRow(s, i + 1))) : make("p", { class: "note", text: say(q.live ? "liveNone" : WHY[silenceOf(q)][1]) }));
    if (!pages.length) return panel.replaceChildren(make("p", { class: "note", text: say("noPages") }));
    panel.replaceChildren(...(counts ? [make("p", { class: "note counts", text: say("pageCounts", [String(counts.opened), String(counts.cited)]) })] : []), make("ul", { class: "list" }, ...pages.map((p) => make("li", {},
      make("div", { class: "what" }, make("a", { href: p.url, target: "_blank", rel: "noopener noreferrer", text: p.title || p.site }), make("small", { text: p.site }, p.opened ? make("span", { class: "tag", text: say("opened") }) : null)),
      p.cited ? make("span", { class: "tag yes", text: say("cited") }) : null))));
  }
  draw();

  const verdict = make("p", { class: "verdict", role: "status" });
  const input = make("input", { id: "site", type: "text", placeholder: say("sitePlaceholder"), autocomplete: "off", spellcheck: "false", inputmode: "url" });
  input.value = site;
  const judge = () => {
    site = input.value.trim();
    localStorage.setItem("site", site);
    const own = typedSite(site);
    const is = !site ? "" : !own ? "wrong" : presence(q, own);
    // While ChatGPT is at it, what isn't there yet may still come.
    const early = q.live && (is === "found" || is === "opened" || is === "skipped" ? "siteFoundLive" : is === "absent" || is === "unknown" ? "siteLive" : "");
    verdict.className = `verdict ${early ? "wrong" : is}`;
    verdict.textContent = is === "" ? "" : is === "wrong" ? say("siteWrong") : early ? say(early, own) : say({ cited: "siteCited", opened: "siteOpened", skipped: "siteSkipped", found: "siteFound", absent: "siteAbsent", unknown: "siteUnknown" }[is], own);
  };
  input.addEventListener("input", judge);
  judge();

  const counted = count > 1 ? say("manySearches", String(count)) : say(count ? "oneSearch" : "zeroSearches");
  show(counted, picker,
    make("h2", { class: "count", text: counted }),
    q.text && !picker ? make("p", { class: "asked", text: french ? `«\u00a0${q.text}\u00a0»` : `“${q.text}”` }) : null,
    q.live ? make("p", { class: "wait small", text: say("live") }) : null,
    fanOut.partial ? make("p", { class: "note", text: say("partial") }) : null,
    last.unfinished && !last.live ? make("p", { class: "note strong", text: `${say("lastUnfinished")} ` }, link(more)) : null,
    last !== q && silenceOf(last) === "hidden" && !last.searches.length ? make("p", { class: "note strong", text: say("lastHidden") }) : null,
    unread && !last.unfinished ? make("p", { class: "note", text: `${say("someUnread")} ` }, link(more)) : null,
    make("div", { class: "tabs", role: "tablist" }, ...tabs), panel,
    make("div", { class: "site" }, make("label", { for: "site", text: say("site") }), input), verdict,
    make("div", { class: "ends" }, copyAll));
}

let hiddenAt = 0;
const run = async (step: "listen" | "read"): Promise<PageAnswer | null> => {
  // Should the page not hear that the panel is closed, it stops by itself: it reads only while this keeps asking, three
  // times a second. Behind another tab, Chrome slows the
  // panel down to once a minute in the end, while an answer goes on being written. A panel being closed is hidden too, for
  // an instant: it doesn't get the longer time.
  hiddenAt = document.hidden ? hiddenAt || Date.now() : 0;
  const hold = hiddenAt && Date.now() - hiddenAt > 5_000 ? 120_000 : 30_000;
  try {
    const [answer] = await chrome.scripting.executeScript({ target: { tabId }, world: "MAIN", injectImmediately: true, func: inPage, args: [step, hold] });
    return answer?.result ?? null;
  } catch {
    // The page is between two loads, or it is one the extension may not read.
    return null;
  }
};

/** What the panel shows, from what was read and what the page is at. */
function draw(found: PageAnswer) {
  temporary = found.temporary;
  const again = found.conversation && !temporary ? { label: say("reload"), on: () => void reload() } : null;
  const fanOut = withHeard(found.file, found.heard);
  const last = fanOut.questions.at(-1);
  if (found.coming) return waiting(say(found.coming === "answer" ? "liveNone" : "reading"));
  if (!last && found.file) return state(say("failTitle"), say("failText"), again);
  if (!last || (!found.heard.length && found.unread === "last")) {
    if (!again) return state(say("readyTitle"), say("readyText"));
    return state(say("reloadTitle"), say("reloadText"), again, say("reloadOr"));
  }
  if (last.live && !last.searches.length && !last.pages.length && picked === null) return waiting(say("liveNone"));
  // What was just asked comes first; in a conversation only opened, the last question that set off a search.
  const at = picked ?? (found.heard.length ? fanOut.questions.length - 1 : firstToShow(fanOut));
  const q = fanOut.questions[at];
  if (q && (q.live || fanOut.questions.some((x) => x.searches.length))) return result(fanOut, at, again, found.unread !== "");
  const why = q ? silenceOf(q) : silence(fanOut);
  state(say(WHY[why][0]), say(WHY[why][1]), why === "unfinished" || found.unread ? again : null);
}

let drawn = "", asked = "", loadedAt = 0, lost = 0;
/** Set while the tab reloads: the page it leaves, and when to give up. */
let leaving = { page: 0, until: 0 };
/** The tab is on another site: Chrome says so while the click on the icon still counts there. */
const elsewhere = async () => { const { url } = await chrome.tabs.get(tabId).catch((): chrome.tabs.Tab => ({})); return url !== undefined && !url.startsWith("https://chatgpt.com/"); };

/** Looks at the page, and draws the panel again when something changed there. */
const stateOf = (a: PageAnswer) => JSON.stringify([a.loadedAt, a.conversation, a.temporary, a.version, a.unread, a.coming, a.heard.map((h) => h.endedAt === null)]);
async function look() {
  const now = await run("listen");
  if (now) loadedAt = now.loadedAt;
  if (!now || (leaving.until && (now.loadedAt === leaving.page || !now.file))) {
    if (leaving.until) {
      if (Date.now() < leaving.until) return;
      leaving.until = 0;
      // The message stays until something new is read.
      drawn = now ? stateOf(now) : "";
      return state(say("failTitle"), say("failText"), { label: say("retry"), on: () => void reload() });
    }
    // Between two pages, for a moment; for longer, the tab has left ChatGPT.
    if (++lost === 3 || (lost === 1 && (await elsewhere()))) {
      lost = 3;
      drawn = "";
      temporary = false;
      state(say("elsewhereTitle"), say("elsewhereText"), { label: say("openChat"), on: () => void chrome.tabs.create({ url: "https://chatgpt.com/" }) });
    }
    return;
  }
  leaving.until = lost = 0;
  const key = stateOf(now);
  // Never under the person's hand, while they choose a question in the open list.
  if (key === drawn || (CSS.supports("selector(select:open)") && document.querySelector("select:open"))) return;
  const found = await run("read");
  if (!found) return;
  drawn = key;
  // A new question, or another conversation: the panel goes to it, whatever was picked before.
  const turn = JSON.stringify([found.loadedAt, found.conversation, found.heard.length]);
  if (turn !== asked) picked = null;
  asked = turn;
  draw(found);
}

/** Reloads the tab: the page then asks for its conversation again, and the file is read as it comes in. */
async function reload() {
  leaving = { page: loadedAt, until: Date.now() + 25_000 };
  waiting(say("reloading"));
  await chrome.tabs.reload(tabId).catch(() => {});
  // The copy must be in place before the page asks for its file: sent every few milliseconds until the new page has it.
  let there = false;
  for (; !there && leaving.until; await wait(5)) void run("listen").then((a) => { if (a && a.loadedAt !== leaving.page) there = true; });
}
// The same, the moment Chrome says a new page has begun: a reload by hand is read too.
chrome.tabs.onUpdated.addListener((id, change) => { if (id === tabId && change.status === "loading") void run("listen"); });

/** Tells background.ts when this panel is closed. Chrome puts that part to sleep after a while: the line is then taken up again. */
const stay = () => { chrome.runtime.connect({ name: String(tabId) }).onDisconnect.addListener(stay); };

async function start() {
  stay();
  document.documentElement.lang = french ? "fr" : "en";
  for (const id of ["title", "private", "independent"]) document.getElementById(id)!.textContent = say(id);
  const home = document.getElementById("home") as HTMLAnchorElement;
  home.textContent = say("footer");
  home.href = french ? "https://finngarden.com/fr/tools" : "https://finngarden.com/tools";
  waiting(say("reading"));
  for (;; await wait(350)) await look();
}

void start();
