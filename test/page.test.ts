/** What the extension runs inside ChatGPT's page (page.ts), on answers that come bit by bit. */
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { inPage } from "../src/page";
import { messagesOf, readMessages, withHeard } from "../src/fan-out";
import { conversation, handedOver, INVOICING, NO_SEARCH, SECOND, writing } from "./fixtures";

const CHAT = "6b2b8f1c-0000-4000-8000-000000000000";
const NAMES = ["body", "json", "text", "arrayBuffer", "blob", "clone"] as const;
const originals = NAMES.map((n) => [n, Object.getOwnPropertyDescriptor(Response.prototype, n)!] as const);
class Line extends EventTarget {
  constructor(readonly url: string) { super(); }
  send(data: string) { void data; }
  receive(data: unknown) { this.dispatchEvent(new MessageEvent("message", { data })); }
}
let screen: { role: string; id: string; text: string }[] = [];
let place: { hostname: string; origin: string; pathname: string; search: string };

beforeEach(() => {
  screen = [];
  place = { hostname: "chatgpt.com", origin: "https://chatgpt.com", pathname: `/c/${CHAT}`, search: "" };
  vi.stubGlobal("window", globalThis);
  vi.stubGlobal("location", place);
  vi.stubGlobal("WebSocket", class extends Line {});
  vi.stubGlobal("document", { querySelectorAll: () => screen.map((m) => ({ dataset: { messageAuthorRole: m.role, messageId: m.id }, textContent: m.text, querySelector: () => null })) });
});
afterEach(() => {
  for (const [n, d] of originals) Object.defineProperty(Response.prototype, n, d);
  delete (globalThis as { __queryFanOut?: unknown }).__queryFanOut;
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

/** An answer the page receives, written by hand. */
function answer(path = "/backend-api/f/conversation", type = "text/event-stream; charset=utf-8") {
  let to!: ReadableStreamDefaultController<Uint8Array>;
  const response = new Response(new ReadableStream<Uint8Array>({ start(c) { to = c; } }), { headers: { "content-type": type } });
  Object.defineProperty(response, "url", { value: `https://chatgpt.com${path}` });
  const write = async (...texts: string[]) => { for (const t of texts) to.enqueue(new TextEncoder().encode(t)); await settle(); };
  return { response, write, end: async () => { to.close(); await settle(); }, cut: async () => { to.error(new DOMException("cut", "AbortError")); await settle(); } };
}
const settle = async () => { for (let i = 0; i < 60; i++) await Promise.resolve(); await new Promise((r) => setImmediate(r)); };
/** The page reads an answer to its end, as ChatGPT's does. */
const pageReads = (r: Response) => { const reader = r.body!.getReader(); let got = ""; const all = (async () => { const d = new TextDecoder(); try { for (;;) { const { value, done } = await reader.read(); if (done) return got; got += d.decode(value, { stream: true }); } } catch { return got; } })(); return all; };
const now = () => { const found = inPage("read", 30_000)!; return { found, ...withHeard(found.file, found.heard) }; };
const whole = (turn: typeof INVOICING) => readMessages(messagesOf(conversation([turn]))!.messages).questions[0];

test("lists the searches while the answer is written, then reads the same as the conversation's file", async () => {
  inPage("listen", 30_000);
  const { response, write, end } = answer(), events = writing(INVOICING, 1, CHAT);
  const page = pageReads(response);
  await write(...events.slice(0, 4));
  expect(now().questions).toEqual([{ text: INVOICING.question, searches: [], pages: [], unfinished: true, live: true }]);
  await write(...events.slice(4, 7));
  expect(now().questions[0]).toMatchObject({ searches: ["best invoicing app freelance designer 2026", "invoicing software freelancers comparison"], live: true });
  await write(...events.slice(7));
  await end();
  expect(now().questions).toEqual([whole(INVOICING)]);
  expect(await page).toBe(events.join(""));
});

test("reads an answer cut anywhere, letters included, and gives none of its words", async () => {
  inPage("listen", 30_000);
  const turn = { ...INVOICING, question: "Quel logiciel pour une facture à l'étranger\u00a0? 🧾", answer: "Secret words of the answer." };
  const bytes = new TextEncoder().encode(writing(turn, 1, CHAT).join(""));
  const chunked = new Response(new ReadableStream<Uint8Array>({ start(c) { for (let i = 0; i < bytes.length; i += 97) c.enqueue(bytes.slice(i, i + 97)); c.close(); } }), { headers: { "content-type": "text/event-stream" } });
  Object.defineProperty(chunked, "url", { value: "https://chatgpt.com/backend-api/f/conversation" });
  await pageReads(chunked);
  await settle();
  const { questions, found } = now();
  expect(questions).toEqual([whole(turn)]);
  expect(JSON.stringify(found)).not.toMatch(/Secret|person's own instructions|not-a-token/);
});

test("follows an answer whose end comes on the page's open line, each piece once, and no other answer's", async () => {
  // The line is open, and used, before the icon is clicked.
  const line = new (WebSocket as unknown as typeof Line)("wss://ws.chatgpt.com/p1/ws/user/1");
  line.send("hello");
  inPage("listen", 30_000);
  for (const at of [4, 6, 9]) {
    const { first, line: rest } = handedOver(INVOICING, at, CHAT, at), { response, write, end } = answer();
    void pageReads(response);
    await write(...first);
    await end();
    expect(now().questions.at(-1)).toMatchObject({ text: INVOICING.question, live: true });
    line.send(JSON.stringify([{ id: 9, command: { type: "subscribe" } }]));
    for (const message of rest) line.receive(message);
    expect(now().questions.at(-1)).toEqual(whole(INVOICING));
  }
  expect(now().questions).toHaveLength(3);
});

test("an answer it didn't see begin is never listed: its first searches would be missing", async () => {
  const line = new (WebSocket as unknown as typeof Line)("wss://ws.chatgpt.com/p1/ws/user/1");
  inPage("listen", 30_000);
  line.send("ping");
  for (const message of handedOver(INVOICING, 1, CHAT, 6).line) line.receive(message);
  const { response, write, end } = answer("/backend-api/f/conversation/resume");
  void pageReads(response);
  await write(...writing(INVOICING, 1, CHAT).slice(6));
  await end();
  expect(now().found).toMatchObject({ heard: [], file: null });
});

test("goes on with an answer the page asks again for, and says when the end never came", async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  inPage("listen", 30_000);
  const events = writing(INVOICING, 1, CHAT), cutOff = answer();
  void pageReads(cutOff.response);
  await cutOff.write(...events.slice(0, 7));
  await cutOff.cut();
  expect(now().questions[0]).toMatchObject({ live: true });
  vi.advanceTimersByTime(11_000);
  now();
  expect(now().questions[0]).toEqual({ text: INVOICING.question, searches: ["best invoicing app freelance designer 2026", "invoicing software freelancers comparison"], pages: [], unfinished: true });
  const rest = answer("/backend-api/f/conversation/resume");
  void pageReads(rest.response);
  await rest.write(...events.slice(7));
  await rest.end();
  expect(now().questions).toEqual([whole(INVOICING)]);
});

test("an answer asked for again takes the first one's place", async () => {
  inPage("listen", 30_000);
  for (const [turn, more] of [[INVOICING, {}], [{ ...SECOND, question: INVOICING.question }, { silent: true }]] as const) {
    const { response, write, end } = answer();
    screen = [{ role: "user", id: "00000100-0000-4000-8000-000000000000".replace("100", "101"), text: INVOICING.question }];
    void pageReads(response);
    await write(...writing(turn, 1, CHAT, more));
    await end();
  }
  expect(now().questions).toEqual([{ ...whole(SECOND), text: INVOICING.question }]);
});

test("in a chat without an address, shows what is on screen, and nothing on a blank page", async () => {
  place.pathname = "/";
  inPage("listen", 30_000);
  const { response, write, end } = answer();
  screen = [{ role: "user", id: "", text: SECOND.question }];
  void pageReads(response);
  await write(...writing(SECOND, 1, CHAT, { silent: true }));
  await end();
  expect(now().questions).toEqual([whole(SECOND)]);
  screen = [];
  expect(now().questions).toEqual([]);
  place.pathname = `/c/${CHAT}`;
  expect(now().questions).toEqual([whole(SECOND)]);
  place.pathname = "/c/another-conversation";
  expect(now().questions).toEqual([]);
});

test("reads the file of each conversation the page opens, and knows which answers weren't read", async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  inPage("listen", 30_000);
  const file = conversation([SECOND, NO_SEARCH], { id: CHAT }), { response, write, end } = answer(`/backend-api/conversations/${CHAT}?include_has_versions=true&num_turns=10`, "application/json");
  const page = response.json();
  await write(JSON.stringify(file));
  await end();
  expect(await page).toEqual(JSON.parse(JSON.stringify(file)));
  screen = file.messages.filter((m) => "parts" in m.content).map((m) => ({ role: m.author.role, id: m.id, text: "" }));
  expect(now()).toMatchObject({ found: { unread: "" }, questions: [{ text: SECOND.question }, { text: NO_SEARCH.question }] });
  screen.push({ role: "user", id: "new", text: "" }, { role: "assistant", id: "newer", text: "" });
  // For a moment the screen may be ahead of what comes in.
  expect(now().found.unread).toBe("");
  vi.advanceTimersByTime(5_001);
  expect(now().found.unread).toBe("last");
  screen.unshift(screen.pop()!);
  expect(now().found.unread).toBe("some");
  // Where the page names its messages another way, nothing can be told: the reading stands.
  screen = [{ role: "assistant", id: "other-name", text: "" }];
  expect(now().found.unread).toBe("");
});

test("once the panel no longer asks, or on another site, reads nothing", async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  inPage("listen", 30_000);
  vi.advanceTimersByTime(30_001);
  const { response, write, end } = answer();
  const page = pageReads(response);
  await write(...writing(SECOND, 1, CHAT));
  await end();
  expect((await page).length).toBeGreaterThan(100);
  expect(now().found.heard).toEqual([]);
  place.hostname = "elsewhere.example";
  expect(inPage("listen", 30_000)).toBeNull();
});

test("a change that names an object's own machinery is left out", async () => {
  inPage("listen", 30_000);
  const { response, write } = answer();
  void pageReads(response);
  await write(...writing(SECOND, 1, CHAT).slice(0, 4), `data: ${JSON.stringify({ o: "patch", v: [{ p: "/message/__proto__/caught", o: "add", v: 1 }, { p: "/message/metadata/constructor/prototype/caught", o: "add", v: 1 }] })}\n\n`);
  expect(({} as { caught?: number }).caught).toBeUndefined();
});

/** The panel is closed, then opened again: `meanwhile` happens unseen. */
async function away(meanwhile: () => Promise<unknown> | void) {
  (globalThis as unknown as { __queryFanOut: { until: number } }).__queryFanOut.until = 0;
  await meanwhile();
  inPage("listen", 30_000);
}

test("closed and opened again in the middle of an answer, gives that answer up: part of it is missing", async () => {
  inPage("listen", 30_000);
  const events = writing(INVOICING, 1, CHAT), one = answer();
  void pageReads(one.response);
  await one.write(...events.slice(0, 7));
  await away(() => one.write(...events.slice(7, 9)));
  await one.write(...events.slice(9));
  await one.end();
  expect(now().found.heard).toEqual([]);
  // The same when the end comes on the open line, and when the page asks for it again.
  const line = new (WebSocket as unknown as typeof Line)("wss://ws.chatgpt.com/p1/ws/user/1");
  line.send("hello");
  const { first, line: rest } = handedOver(INVOICING, 2, CHAT, 6), two = answer();
  void pageReads(two.response);
  await two.write(...first);
  await two.end();
  line.send("subscribe");
  await away(() => rest.slice(0, 5).forEach((m) => line.receive(m)));
  rest.slice(5).forEach((m) => line.receive(m));
  const again = answer("/backend-api/f/conversation/resume");
  void pageReads(again.response);
  await again.write(...events.slice(9));
  await again.end();
  expect(now().found.heard).toEqual([]);
});

test("the rest of an answer goes to its own conversation, whichever asked last", async () => {
  inPage("listen", 30_000);
  const OTHER = "7c3c9f2d-0000-4000-8000-000000000000", a = answer(), b = answer(), rest = answer("/backend-api/f/conversation/resume");
  const ofA = writing(SECOND, 1, CHAT), ofB = writing(INVOICING, 2, OTHER);
  void pageReads(a.response);
  await a.write(...ofA.slice(0, 6));
  await a.cut();
  place.pathname = `/c/${OTHER}`;
  void pageReads(b.response);
  await b.write(...ofB.slice(0, 7));
  await b.cut();
  void pageReads(rest.response);
  await rest.write(...ofA.slice(6));
  await rest.end();
  expect(now().questions).toMatchObject([{ text: INVOICING.question, unfinished: true }]);
  expect(now().questions[0].searches).toHaveLength(2);
  place.pathname = `/c/${CHAT}`;
  expect(now().questions).toEqual([whole(SECOND)]);
});

test("an answer stopped by hand takes nothing of the next one", async () => {
  const line = new (WebSocket as unknown as typeof Line)("wss://ws.chatgpt.com/p1/ws/user/1");
  line.send("hello");
  inPage("listen", 30_000);
  const stopped = answer(), next = answer(), { first, line: rest } = handedOver(INVOICING, 2, CHAT, 6);
  void pageReads(stopped.response);
  await stopped.write(...writing(SECOND, 1, CHAT).slice(0, 5));
  await stopped.cut();
  void pageReads(next.response);
  await next.write(...first);
  await next.end();
  line.send("subscribe");
  rest.forEach((m) => line.receive(m));
  const { questions } = now();
  expect(questions.map((q) => q.text)).toEqual([SECOND.question, INVOICING.question]);
  expect(questions[0].searches.every((s) => SECOND.steps![0].queries!.includes(s))).toBe(true);
  expect(questions[0].live).toBeUndefined();
  expect(questions[1]).toEqual(whole(INVOICING));
});

test("opened again, shows nothing it read before: « Try again », another chat or another question may have come meanwhile", async () => {
  for (const at of ["/", `/c/${CHAT}`]) {
    place.pathname = at;
    inPage("listen", 30_000);
    const file = answer(`/backend-api/conversations/${CHAT}?include_has_versions=true&num_turns=10`, "application/json"), one = answer(), page = file.response.json();
    await file.write(JSON.stringify(conversation([INVOICING], { id: CHAT })));
    await file.end();
    await page;
    void pageReads(one.response);
    await one.write(...writing(SECOND, 2, CHAT));
    await one.end();
    screen = [{ role: "user", id: "", text: SECOND.question }];
    expect(now().questions.at(-1)).toEqual(whole(SECOND));
    const { version } = now().found;
    await away(() => {});
    expect(now()).toMatchObject({ questions: [], found: { file: null, heard: [], unread: "" } });
    expect(now().found.version).toBeGreaterThan(version);
  }
});

test("the earlier messages the page loads as the person goes up never pass for the end of the conversation", async () => {
  inPage("listen", 30_000);
  const file = conversation([INVOICING, SECOND, NO_SEARCH], { id: CHAT }), at = file.messages.findIndex((m) => "parts" in m.content && m.content.parts?.[0] === NO_SEARCH.question);
  const load = async (messages: unknown[], page_info: object) => {
    const { response, write, end } = answer(`/backend-api/conversations/${CHAT}?include_has_versions=true&num_turns=10`, "application/json"), page = response.json();
    await write(JSON.stringify({ messages, current_node: file.current_node, page_info }));
    await end();
    await page;
  };
  const older = file.messages.slice(0, at), end = file.messages.slice(at);
  await load(older, { has_previous_page: false, has_next_page: true });
  expect(now().found.file).toBeNull();
  await load(end, { has_previous_page: true, has_next_page: false });
  for (const more of [{ has_next_page: true }, {}]) {
    await load(older, more);
    expect(now()).toMatchObject({ partial: true, questions: [{ text: NO_SEARCH.question }] });
  }
});

test("knows a chat that a reload would lose", () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  const lost = () => inPage("listen", 30_000)!.temporary;
  expect(lost()).toBe(false);
  place.search = "?temporary-chat=true";
  expect(lost()).toBe(true);
  [place.pathname, place.search] = ["/", ""];
  expect(lost()).toBe(false);
  screen = [{ role: "user", id: "", text: "Hello?" }, { role: "assistant", id: "a", text: "Hello" }];
  // Not in the instant it comes on screen: a new chat looks the same until ChatGPT names it.
  expect(lost()).toBe(false);
  vi.advanceTimersByTime(16_000);
  expect(lost()).toBe(true);
});

test("tells what is on its way from what it missed", async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  const coming = () => inPage("listen", 30_000)!.coming;
  // There before the listening began: missed.
  screen = [{ role: "user", id: "u0", text: "Hello?" }, { role: "assistant", id: "a0", text: "Hello" }];
  expect(coming()).toBe("");
  // A new chat, then a question: neither a temporary chat nor an answer that was missed, whatever the address says.
  [place.pathname, screen] = ["/", []];
  expect(coming()).toBe("");
  for (const path of ["/", "/c/WEB:1b2c", `/c/${CHAT.replace("6", "7")}`]) for (const answer of [[], [{ role: "assistant", id: "request-1", text: "" }]]) {
    place.pathname = path;
    screen = [{ role: "user", id: "u1", text: "Which app?" }, ...answer];
    expect(inPage("listen", 30_000)).toMatchObject({ coming: "answer", temporary: false, unread: "" });
  }
  // It never came: said.
  vi.advanceTimersByTime(16_000);
  expect(coming()).toBe("");
  // Another conversation is opened from the list.
  place.pathname = `/c/${CHAT.replace("6", "8")}`;
  screen = [{ role: "user", id: "u2", text: "Hi?" }, { role: "assistant", id: "a2", text: "Hi" }];
  expect(coming()).toBe("page");
  vi.advanceTimersByTime(16_000);
  expect(coming()).toBe("");
});

test("a new chat never shows the one before it", async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  place.pathname = "/";
  inPage("listen", 30_000);
  screen = [{ role: "user", id: "u1", text: INVOICING.question }];
  const { response, write, end } = answer();
  void pageReads(response);
  await write(...writing(INVOICING, 1, CHAT));
  await end();
  expect(now().questions).toHaveLength(1);
  vi.advanceTimersByTime(1_000);
  // The page empties its screen for an instant while it draws itself again: that isn't a new chat.
  const before = screen;
  screen = [];
  now();
  screen = before;
  expect(now().questions).toHaveLength(1);
  screen = [];
  now();
  vi.advanceTimersByTime(400);
  now();
  screen = [{ role: "user", id: "u2", text: SECOND.question }];
  expect(now()).toMatchObject({ questions: [], found: { coming: "answer" } });
});

test("an answer without a body doesn't stay open for ever", async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  inPage("listen", 30_000);
  const empty = new Response(null, { headers: { "content-type": "text/event-stream" } });
  Object.defineProperty(empty, "url", { value: "https://chatgpt.com/backend-api/f/conversation" });
  void empty.body;
  await settle();
  vi.advanceTimersByTime(11_000);
  place.pathname = "/";
  screen = [{ role: "user", id: "", text: "Hello?" }];
  expect(now().found.heard.every((h) => h.endedAt !== null)).toBe(true);
});
