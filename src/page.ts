/**
 * What runs inside the ChatGPT tab, only once the extension's icon was clicked there. The browser copies this one function
 * into the page, so it stands alone: nothing outside it exists there.
 *
 * It reads copies of what ChatGPT's page receives by itself: a conversation's file, when the page loads one, and an answer
 * while it is being written. It sends no request, reads no cookie, no sign-in token and nothing of the page's memory, and
 * gives the panel the questions and what ChatGPT notes beside its messages, its searches among it: the text of its answers is
 * left out. Once the panel is closed, it
 * reads nothing new (background.ts).
 */

export type PageMessage = {
  id: string;
  author: { role: string };
  recipient: string | null;
  channel: string | null;
  status: string | null;
  end_turn: boolean | null;
  content: { content_type?: unknown; text?: unknown; parts?: string[] };
  metadata: Record<string, unknown>;
};
export type PageAnswer = {
  /** When this page was loaded: tells the page from the one it replaced. */
  loadedAt: number;
  /** The conversation the address names, "" when it names none (a temporary chat, the home page). */
  conversation: string;
  /** A reload would lose the conversation: ChatGPT doesn't keep it. */
  temporary: boolean;
  /** Goes up each time something was read. */
  version: number;
  /** The answers on screen that weren't read: none, the last one, or older ones only. */
  unread: "" | "last" | "some";
  /** Nothing of what just came on screen was read yet, and it is on its way: the answer to a question just sent, or the file of a
   * conversation just opened. */
  coming: "" | "answer" | "page";
  /** The conversation's file, when the page loaded it since the listening began. Its messages come with « read » only. */
  file: { messages: PageMessage[]; partial: boolean; at: number } | null;
  /** The answers of this conversation read while they were written, oldest first. Their messages come with « read » only. */
  heard: { question: string; asked: string; endedAt: number | null; messages: PageMessage[] }[];
};

/** `hold`: for how long to go on reading, in ms, unless asked again before. */
export function inPage(step: "listen" | "read", hold: number): PageAnswer | null {
  type Bag = Record<string, unknown>;
  type Held = { messages: PageMessage[]; partial: boolean; at: number };
  /** Several messages are written at once, each on its channel (`c`). What an event leaves out is what the one before it said. */
  type Stream = { channels: Map<number, { message: Bag }>; channel: number; path: string; how: string };
  type Turn = {
    conversation: string; question: string; asked: string;
    /** Asked where the address names no conversation: a new chat, or a temporary one. */
    fromHome: boolean;
    /** The person began a new chat since. */
    left: boolean; begun: number;
    messages: Map<string, Bag>; stream: Stream;
    /** ChatGPT said the rest comes on the page's open line (a WebSocket): under which names, and what came there already. */
    handed: boolean; topics: Set<string>; items: Set<string>; line: Stream | null;
    reading: number; over: boolean; last: number;
  };
  type State = { version: number; until: number; files: Map<string, Held>; turns: Turn[]; /** Since when answers on screen seem unread. */ missing: number;
    /** What is on screen (which conversation, how many questions), and since when. */ scene: string; since: number };
  if (location.hostname !== "chatgpt.com") return null;
  const page = window as unknown as { __queryFanOut?: State };
  const isBag = (v: unknown): v is Bag => typeof v === "object" && v !== null && !Array.isArray(v);
  const word = (v: unknown) => (typeof v === "string" ? v : null);

  const isMessage = (v: unknown): v is Bag => isBag(v) && typeof v.id === "string" && isBag(v.author) && typeof v.author.role === "string";
  const slim = (m: Bag): PageMessage => {
    const role = (m.author as Bag).role as string, recipient = word(m.recipient);
    const content = isBag(m.content) ? m.content : {};
    const wanted = role === "user" || /^web(\.|$)/.test(recipient ?? "");
    return {
      id: m.id as string,
      author: { role },
      recipient,
      channel: word(m.channel),
      status: word(m.status),
      end_turn: typeof m.end_turn === "boolean" ? m.end_turn : null,
      content: { content_type: content.content_type, ...(wanted ? { text: content.text, parts: Array.isArray(content.parts) ? content.parts.filter((p): p is string => typeof p === "string") : [] } : {}) },
      // ChatGPT keeps a second copy of its answer under this name.
      metadata: isBag(m.metadata) ? { ...m.metadata, model_dil_v2: undefined } : {},
    };
  };
  const isQuestion = (m: Bag) => (m.author as Bag).role === "user" && !(isBag(m.metadata) && m.metadata.is_visually_hidden_from_conversation) && /^(undefined|(multimodal_)?text)$/.test(String(isBag(m.content) ? m.content.content_type : undefined));

  const conversation = /\/c\/([\w-]{8,})/.exec(location.pathname)?.[1] ?? "";
  /** The messages on screen, in the two layouts ChatGPT serves. An id may be missing. */
  const marks = "[data-message-author-role], [data-content-search-unit-key], [data-chatgpt-search-unit-key]";
  const onScreen = () => [...document.querySelectorAll<HTMLElement>(marks)].filter((e) => !e.parentElement?.closest(marks)).map((e) => ({
    role: e.dataset.messageAuthorRole ?? (e.dataset.contentSearchUnitKey ?? e.dataset.chatgptSearchUnitKey ?? "").split(":").at(-1),
    id: e.dataset.messageId ?? e.querySelector<HTMLElement>("[data-chatgpt-selection-message-id]")?.dataset.chatgptSelectionMessageId ?? "",
    text: e.textContent ?? "",
  }));

  if (step === "listen" && !page.__queryFanOut) {
    const state: State = (page.__queryFanOut = { version: 0, until: 0, files: new Map(), turns: [], missing: 0, scene: "", since: 0 });
    const { clone } = Response.prototype, { send } = WebSocket.prototype;
    const body = Object.getOwnPropertyDescriptor(Response.prototype, "body")!;
    const listening = () => Date.now() < state.until;

    const readFile = async (id: string, copy: Response) => {
      const file: unknown = await copy.json();
      if (!isBag(file)) return;
      let messages: PageMessage[] = [];
      if (Array.isArray(file.messages)) messages = file.messages.filter(isMessage).map(slim);
      else if (isBag(file.mapping)) {
        // The older form, a tree: the branch on screen, from its last message up.
        const nodes = file.mapping as Record<string, { message?: unknown; parent?: string | null } | undefined>;
        const seen = new Set<string>();
        for (let at = String(file.current_node ?? ""); at && nodes[at] && !seen.has(at); at = nodes[at]?.parent ?? "") {
          seen.add(at);
          const m = nodes[at]?.message;
          if (isMessage(m)) messages.unshift(slim(m));
        }
      } else return;
      const part = isBag(file.page_info) ? file.page_info : {};
      // The earlier messages of a long conversation, loaded as the person goes up: they would pass for its end.
      if (part.has_next_page === true || (state.files.has(id) && typeof file.current_node === "string" && !messages.some((m) => m.id === file.current_node))) return;
      state.files.set(id, { messages, partial: part.has_previous_page === true, at: Date.now() });
      state.version++;
    };

    /** One change to a message: { p: "/message/metadata/…", o: "append", v: … }. */
    const change = (root: Bag, path: string, how: string, value: unknown) => {
      const keys = path.split("/").slice(1).map((k) => k.replace(/~1/g, "/").replace(/~0/g, "~"));
      const last = keys.pop();
      if (last === undefined || [...keys, last].some((k) => /^(__proto__|constructor|prototype)$/.test(k))) return;
      let at = root as Record<string, unknown>;
      keys.forEach((k, i) => {
        if (typeof at[k] !== "object" || at[k] === null) at[k] = /^(\d+|-)$/.test(keys[i + 1] ?? last) ? [] : {};
        at = at[k] as Record<string, unknown>;
      });
      const old = at[last];
      if (how === "remove") { if (Array.isArray(at)) at.splice(Number(last), 1); else delete at[last]; }
      else if (how === "truncate") { if (typeof old === "string" || Array.isArray(old)) at[last] = old.slice(0, Number(value)); }
      else if (Array.isArray(at) && last === "-") at.push(value);
      else if (Array.isArray(at) && how === "add") at.splice(Number(last), 0, value);
      else if (how === "append" && typeof old === "string" && typeof value === "string") at[last] = old + value;
      else if (how === "append" && Array.isArray(old)) at[last] = old.concat(value);
      else if (how === "append" && isBag(old) && isBag(value)) at[last] = { ...old, ...value };
      else at[last] = value;
    };

    /** One event of an answer being written. */
    const hear = (turn: Turn, stream: Stream, e: Bag) => {
      turn.last = Date.now();
      turn.conversation ||= word(e.conversation_id) ?? (isBag(e.v) ? word(e.v.conversation_id) : null) ?? "";
      if (typeof e.c === "number") stream.channel = e.c;
      const take = (m: Bag) => { turn.messages.set(m.id as string, m); if (isQuestion(m)) turn.question = m.id as string; state.version++; };
      if (e.type === "input_message" && isMessage(e.input_message)) return take(e.input_message);
      if (e.type === "message_stream_complete") { turn.over = true; return; }
      if (e.type === "stream_handoff") {
        turn.handed = true;
        turn.over = false;
        for (const o of Array.isArray(e.options) ? e.options : []) if (isBag(o) && typeof o.topic_id === "string") turn.topics.add(o.topic_id);
        return;
      }
      const root = isBag(e.v) && isMessage(e.v.message) ? (e.v as { message: Bag }) : isMessage(e.message) ? (e as { message: Bag }) : null;
      if (root) {
        stream.channels.set(stream.channel, root);
        [stream.path, stream.how] = ["", "add"];
        return take(root.message);
      }
      if (e.v === undefined || (e.type !== undefined && e.type !== "delta")) return;
      const several = Array.isArray(e.v) && (e.o === "patch" || (e.o === undefined && e.p === undefined && stream.how === "patch"));
      stream.how = several ? "patch" : (word(e.o) ?? (e.p !== undefined || stream.how === "patch" ? "append" : stream.how));
      const target = stream.channels.get(stream.channel);
      for (const one of several ? (e.v as unknown[]).filter(isBag) : [{ p: e.p, o: stream.how, v: e.v }]) {
        stream.path = word(one.p) ?? stream.path;
        // The answer's own words come by the hundred and say nothing of the searches.
        if (!target || (/^\/message\/(content\/parts|metadata\/model_dil_v2)/.test(stream.path) && !/^web/.test(word(target.message.recipient) ?? ""))) continue;
        change(target, stream.path, word(one.o) ?? "append", one.v);
        state.version++;
      }
    };
    const hearLine = (turn: Turn, stream: Stream, line: string, ending: boolean) => {
      if (ending && /^data: ?\[DONE\]/.test(line)) turn.over = true;
      // One event that can't be read must not lose the others.
      if (/^data: ?\{/.test(line)) try { hear(turn, stream, JSON.parse(line.slice(5)) as Bag); } catch {}
    };
    const goingOn = (s: Stream): Stream => ({ ...s, channels: new Map(s.channels) });

    /** The lines of an answer, as they come. Stops when nobody listens any more, or when `take` says so. */
    const eachLine = async (copy: Response, take: (line: string) => boolean) => {
      let reader: ReadableStreamDefaultReader<Uint8Array> | undefined;
      const text = new TextDecoder();
      try {
        reader = (body.get!.call(copy) as ReadableStream<Uint8Array>).getReader();
        for (let left = ""; ; ) {
          const { value, done } = await reader.read();
          if (!listening()) break;
          const lines = (left + (done ? `${text.decode()}\n` : text.decode(value, { stream: true }))).split("\n");
          left = lines.pop()!;
          if (!lines.every(take) || done) break;
        }
      } catch {
        // ChatGPT's page cuts its own answers off, once over or when the rest comes another way: what came is kept.
      }
      void reader?.cancel().catch(() => {});
    };
    /** Given up: what came while nobody listened is missing from it. */
    const kept = (turn: Turn) => state.turns.includes(turn);
    const start = (turn: Turn) => { turn.reading++; state.version++; };
    const stop = (turn: Turn) => { turn.reading--; turn.last = Date.now(); state.version++; };
    const readAnswer = async (copy: Response, turn: Turn) => {
      start(turn);
      await eachLine(copy, (line) => { hearLine(turn, turn.stream, line, !turn.handed); return kept(turn); });
      stop(turn);
    };
    /** The rest of an answer that was cut, asked for again by the page. Nothing is taken until it names its conversation. */
    const readRest = async (copy: Response) => {
      const before: string[] = [];
      let turn: Turn | undefined, stream: Stream | undefined;
      await eachLine(copy, (line) => {
        if (!turn) {
          before.push(line);
          const id = /"conversation_id": ?"([\w-]{8,})"/.exec(line)?.[1];
          if (!id) return true;
          // An answer whose beginning wasn't read stays out: a list without its first searches would be a wrong one.
          const found = state.turns.findLast((t) => t.conversation === id);
          if (!found || found.over || found.reading) return false;
          [turn, stream] = [found, goingOn(found.stream)];
          start(turn);
          for (const l of before) hearLine(turn, stream, l, !turn.handed);
        } else hearLine(turn, stream!, line, !turn.handed);
        return kept(turn);
      });
      if (turn) stop(turn);
    };

    /** What comes on the page's open line: the rest of an answer whose beginning was read. Any other is left alone. */
    const readLine = (data: unknown) => {
      if (!listening() || typeof data !== "string" || !data.includes("conversation-turn-stream")) return;
      const frames: unknown = JSON.parse(data);
      for (const frame of Array.isArray(frames) ? frames : [frames]) {
        const late = isBag(frame) && isBag(frame.reply) && Array.isArray(frame.reply.catchups) ? frame.reply.catchups : [];
        for (const f of [frame, ...late]) {
          if (!isBag(f) || !isBag(f.payload) || f.payload.type !== "conversation-turn-stream" || !isBag(f.payload.payload)) continue;
          const item = f.payload.payload, topic = word(f.topic_id) ?? "";
          const turn = state.turns.findLast((t) => t.topics.has(topic)) ?? state.turns.findLast((t) => Boolean(t.conversation) && t.conversation === item.conversation_id);
          // Only what ChatGPT said would come here, under the name it gave: the line also repeats answers that come the first
          // way, and brings those of other questions.
          if (!turn || turn.over || !turn.handed || (topic && turn.topics.size && !turn.topics.has(topic))) continue;
          const id = word(item.stream_item_id) ?? "";
          if (id && turn.items.has(id)) continue;
          turn.items.add(id);
          turn.last = Date.now();
          if (item.type === "done") { turn.over = true; state.version++; }
          turn.line ??= goingOn(turn.stream);
          for (const line of (word(item.encoded_item) ?? "").split("\n")) hearLine(turn, turn.line, line, true);
        }
      }
    };

    // The page reads each answer it receives through these: that is the moment to take a copy, before it does. They serve
    // whichever way the request was made, and whatever the page had loaded when the icon was clicked.
    const known = new WeakSet<Response>();
    const pass = (r: Response) => {
      if (known.has(r)) return;
      known.add(r);
      if (!listening() || !r.ok || r.bodyUsed || !r.url) return;
      const { origin, pathname } = new URL(r.url);
      const id = /^\/backend-(?:api|anon)\/conversations?\/([\w-]{8,})\/?$/.exec(pathname)?.[1];
      const writing = /^\/backend-(?:api|anon)\/(?:f\/)?conversation(\/resume)?\/?$/.exec(pathname);
      if (origin !== location.origin || !(id || (writing && /event-stream/.test(r.headers.get("content-type") ?? "")))) return;
      const copy = clone.call(r);
      known.add(copy);
      if (id) return void readFile(id, copy).catch(() => {});
      if (writing![1]) return void readRest(copy);
      const asked = onScreen().filter((m) => m.role === "user").at(-1);
      const turn: Turn = { conversation: "", question: asked?.id ?? "", asked: asked?.text ?? "", fromHome: !/\/c\/[\w-]{8,}/.test(location.pathname), left: false, begun: Date.now(), messages: new Map(), stream: { channels: new Map(), channel: 0, path: "", how: "add" }, handed: false, topics: new Set(), items: new Set(), line: null, reading: 0, over: false, last: Date.now() };
      state.turns.push(turn);
      void readAnswer(copy, turn);
    };
    const safely = (r: Response) => { try { pass(r); } catch {} };
    Object.defineProperty(Response.prototype, "body", { ...body, get(this: Response) { safely(this); return body.get!.call(this) as unknown; } });
    for (const name of ["json", "text", "arrayBuffer", "blob", "clone"] as const) {
      const original = Response.prototype[name] as (this: Response) => unknown;
      Object.defineProperty(Response.prototype, name, { configurable: true, enumerable: true, writable: true, value: function (this: Response) {
        safely(this);
        const got = original.call(this);
        if (got instanceof Response) known.add(got);
        return got;
      } });
    }
    // To have the rest of an answer, the page first asks for it on its line, open since it loaded: from then on it is read.
    const lines = new WeakSet<WebSocket>();
    WebSocket.prototype.send = function (data) {
      if (!lines.has(this) && /^wss:\/\/([\w-]+\.)*(chatgpt|openai)\.com[/:]/.test(this.url)) {
        lines.add(this);
        this.addEventListener("message", (e) => { try { readLine(e.data); } catch {} });
      }
      return send.call(this, data);
    };
  }

  const state = page.__queryFanOut;
  const screen = onScreen();
  // What is on screen now came while somebody listened; so did the rest of a page that is only beginning to load.
  const scene = `${conversation} ${screen.filter((m) => m.role === "user").length}`;
  if (state && state.scene !== scene) [state.scene, state.since] = [scene, Date.now() < state.until || document.readyState === "loading" ? Date.now() : 0];
  // Nobody was listening for a while: the panel was closed. An answer may have gone on, been asked again, or been followed by
  // others meanwhile, so nothing read before is shown again.
  if (state && Date.now() > state.until && (state.turns.length || state.files.size)) {
    state.turns = [];
    state.files.clear();
    state.version++;
  }
  if (state) state.until = Date.now() + hold;
  const file = state?.files.get(conversation) ?? null;
  const all = state?.turns ?? [], latest = all.at(-1);
  // A new chat: its screen is empty for a while, not only between two drawings of the page.
  if (state && !conversation && !screen.length && Date.now() - state.since > 300) for (const t of all) if (t.begun < state.since) t.left = true;
  // Once the next question is asked, nothing more comes for the one before.
  const isOpen = (t: Turn) => !t.over && (t.reading > 0 || Date.now() - t.last < (t.handed ? 90_000 : 10_000)) && t === all.findLast((x) => x.conversation === t.conversation);
  // An answer belongs to the conversation it names. Where the address names none, it is the one on screen, if there is one.
  const turns = conversation ? all.filter((t) => (t.conversation ? t.conversation === conversation : t === latest && isOpen(t)))
    : latest?.fromHome && !latest.left && screen.some((m) => m.role === "user") ? all.filter((t) => t === latest || (t.conversation && t.conversation === latest.conversation)) : [];

  const read = new Set([...(file?.messages ?? []).map((m) => m.id), ...turns.flatMap((t) => [...t.messages.keys()])]);
  const answers = screen.filter((m) => m.role === "assistant" && m.id);
  // Known only where the screen and what was read name messages the same way, and between two answers.
  const sure = screen.some((m) => m.id && read.has(m.id)) && !turns.some(isOpen) && !turns.some((t) => t.fromHome);
  let unread: PageAnswer["unread"] = !sure || answers.every((m) => read.has(m.id)) ? "" : read.has(answers.at(-1)!.id) ? "some" : "last";
  // Between a question sent and the first word of its answer, the screen is ahead of what comes in: that isn't a gap.
  if (state) state.missing = unread ? state.missing || Date.now() : 0;
  if (state && Date.now() - state.missing < 5_000) unread = "";
  // Nothing read yet of what just came on screen. After a question, or an answer still without a word, ChatGPT is at work;
  // else a conversation was opened, and its file is on its way: longer when the page itself is loading.
  const tail = screen.at(-1), young = Date.now() - (state?.since ?? 0);
  let coming: PageAnswer["coming"] = "";
  if (state && !file && !turns.length && tail && (tail.role === "user" || !tail.text.trim())) coming = young < 15_000 ? "answer" : "";
  else if (state && !file && !turns.length && (conversation || tail)) coming = young < (performance.now() < 15_000 ? 15_000 : 4_000) ? "page" : "";
  return {
    loadedAt: performance.timeOrigin,
    conversation,
    // A new chat has no address either until its first answer has begun.
    temporary: /[?&]temporary-chat=true/.test(location.search) || (!conversation && !coming && screen.some((m) => m.role === "assistant") && !turns.some(isOpen)),
    version: state?.version ?? 0,
    unread,
    coming,
    file: file && { ...file, messages: step === "read" ? file.messages : [] },
    heard: turns.map((t) => ({ question: t.question, asked: t.asked, endedAt: isOpen(t) ? null : t.last, messages: step === "read" ? [...t.messages.values()].map(slim) : [] })),
  };
}
