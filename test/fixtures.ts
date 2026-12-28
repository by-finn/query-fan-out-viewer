/**
 * Conversations made up for the tests, in the shapes ChatGPT sends them (read on 27 Dec 2026, signed in, GPT-6.3 Astra; the
 * two older shapes from public projects' samples). No real person's question, no real site: only the structure is ChatGPT's.
 */
type Page = { url: string; title: string };
export type Turn = { question: string; steps?: { queries?: string[]; pages?: Page[]; opened?: string }[]; cited?: Page[]; answer?: string };

const host = (url: string) => new URL(url).hostname;
const id = (n: number) => `${String(n).padStart(8, "0")}-0000-4000-8000-000000000000`;

/** One turn as ChatGPT sends it since the end of 2026: the searches sit in the reasoning's display data; the pages a step with
 * `opened` brings are those ChatGPT opened, which only the answer's own list says. */
function turnMessages(turn: Turn, n: number, at: number) {
  const exchange = id(n * 100), meta = (k: number) => ({ turn_exchange_id: exchange, working_turn_id: exchange, turn_id: id(n * 100 + 50), parent_id: id(n * 100 + k) });
  const steps = turn.steps ?? [];
  return [
    { id: id(n * 100 + 1), author: { role: "user", name: null, metadata: {} }, create_time: at, content: { content_type: "text", parts: [turn.question] }, status: "finished_successfully", recipient: "all", channel: null, metadata: { system_hints: ["search"], ...meta(0) } },
    { id: id(n * 100 + 2), author: { role: "assistant", name: null, metadata: {} }, create_time: at + 1, content: { content_type: "thoughts", thoughts: [] }, status: "finished_successfully", end_turn: false, recipient: "all", channel: null, metadata: {
      ...(steps.length ? { dil_v2_reasoning: { code: "DIL.render(__dil.jsx(CoTToolGroup, {}));", appData: { version: 1, title: "Searched the web", isActive: false, tool_count: steps.length, items: steps.map((s, i) => ({
        id: `exec-${n}-${i}:web-search`, type: "web_search", label: `Searched ${s.pages?.length ?? 0} websites`, ...(s.queries ? { queries: s.queries } : {}), ...(s.opened ? { url: s.opened } : {}),
        resources: (s.pages ?? []).map((p) => ({ type: "web_search_source", url: p.url, title: p.title, attribution: host(p.url), siteDomain: host(p.url) })),
      })) } } } : {}),
      ...meta(1),
    } },
    { id: id(n * 100 + 3), author: { role: "assistant", name: null, metadata: {} }, create_time: at + 2, content: { content_type: "text", parts: [turn.answer ?? "The answer's own words, which the extension leaves in the page."] }, status: "finished_successfully", end_turn: true, recipient: "all", channel: "final", metadata: {
      model_slug: "gpt-test",
      search_result_groups: steps.flatMap((s, i) => (s.pages ?? []).map((p, k) => ({ type: "search_result_group", domain: host(p.url), entries: [{ type: "search_result", url: p.url, title: p.title, snippet: "", attribution: host(p.url), ref_id: { turn_index: 1000 + i, ref_type: s.opened ? "view" : "search", ref_index: k } }] }))),
      content_references: (turn.cited ?? []).map((p) => ({ type: "grouped_webpages", matched_text: "", items: [{ title: p.title, url: `${p.url}?utm_source=chatgpt.com`, attribution: host(p.url), supporting_websites: null }] })),
      ...meta(2),
    } },
  ];
}

export function conversation(turns: Turn[], more: { hasPrevious?: boolean; id?: string } = {}) {
  const messages = turns.flatMap((t, i) => turnMessages(t, i + 1, 1798000000 + i * 60));
  return { title: "A test", create_time: 1798000000, conversation_id: more.id ?? id(1), messages, current_node: messages.at(-1)?.id, page_info: { start_cursor: messages[0]?.id, end_cursor: messages.at(-1)?.id, has_previous_page: more.hasPrevious ?? false, has_next_page: false }, safe_urls: [] };
}

/**
 * One turn as it is written: the events ChatGPT sends one after the other, each message on its channel (`c`), an event saying
 * only what changes from the one before. The way they are written comes from public recordings of December 2026
 * (megamen32/agent-herder, chapter42/fanouts), the messages from `conversation` above: both must read the same.
 */
export function writing(turn: Turn, n: number, chat: string, more: { silent?: boolean } = {}): string[] {
  const [question, thinking, answer] = turnMessages(turn, n, 1798000000) as { id: string; metadata: Record<string, unknown>; content: { parts?: string[] } }[];
  const { dil_v2_reasoning, ...plain } = thinking.metadata as { dil_v2_reasoning?: { appData: { items: Record<string, unknown>[] } } };
  const { content_references, search_result_groups, ...rest } = answer.metadata;
  const items = "/message/metadata/dil_v2_reasoning/appData/items";
  const steps = dil_v2_reasoning?.appData.items ?? [];
  const step = ({ queries, resources, ...item }: Record<string, unknown>, i: number) => [
    { p: `${items}/${i}`, o: "add", v: { ...item, ...(queries ? { queries: (queries as string[]).slice(0, 1) } : {}), resources: [] } },
    ...(queries as string[] | undefined ?? []).slice(1).map((q) => ({ p: `${items}/${i}/queries`, o: "append", v: [q] })),
    { p: `${items}/${i}/resources`, o: "append", v: resources },
  ];
  const words = answer.content.parts![0].split(" ");
  const events: object[] = [
    { type: "resume_conversation_token", kind: "topic", token: "not-a-token", conversation_id: chat },
    ...(more.silent ? [] : [{ type: "input_message", conversation_id: chat, input_message: question }]),
    { p: "", o: "add", c: 0, v: { conversation_id: chat, message: { id: id(n * 100 + 10), author: { role: "user" }, content: { content_type: "user_editable_context", user_profile: "The person's own instructions." }, status: "finished_successfully", recipient: "all", metadata: { is_visually_hidden_from_conversation: true } } } },
    { c: 1, v: { conversation_id: chat, message: { ...thinking, status: "in_progress", end_turn: null, metadata: { ...plain, ...(steps.length ? { dil_v2_reasoning: { ...dil_v2_reasoning, appData: { ...dil_v2_reasoning!.appData, items: [] } } } : {}) } } } },
    ...(steps[0] ? step(steps[0], 0).map((change, i) => (i ? { v: [change] } : { o: "patch", v: [change] })) : []),
    { c: 2, v: { conversation_id: chat, message: { ...answer, content: { content_type: "text", parts: [""] }, status: "in_progress", end_turn: null, metadata: rest } } },
    { p: "/message/content/parts/0", o: "append", v: words[0] },
    ...words.slice(1).map((w) => ({ v: ` ${w}` })),
    // The thinking goes on while the answer is being written.
    ...steps.slice(1).map((s, i) => ({ o: "patch", c: 1, v: step(s, i + 1) })),
    { o: "patch", c: 2, v: [{ p: "/message/metadata/search_result_groups", o: "add", v: search_result_groups }, { p: "/message/metadata", o: "append", v: { content_references: [], is_complete: true } }] },
    { v: [...(content_references as object[]).map((r) => ({ p: "/message/metadata/content_references", o: "append", v: [r] })), { p: "/message/status", o: "replace", v: "finished_successfully" }, { p: "/message/end_turn", o: "replace", v: true }] },
    { type: "message_stream_complete", conversation_id: chat },
  ];
  return ['event: delta_encoding\ndata: "v1"\n\n', ...events.map((e) => `${"type" in e ? "" : "event: delta\n"}data: ${JSON.stringify(e)}\n\n`), "data: [DONE]\n\n"];
}

/** An answer whose end ChatGPT sends another way: what comes first, then the messages of the page's open line (a WebSocket). */
export function handedOver(turn: Turn, n: number, chat: string, at: number): { first: string[]; line: string[] } {
  const all = writing(turn, n, chat), topic = `conversation-turn-${id(n * 100 + 60)}`;
  const frame = (payload: object, name = topic) => ({ type: "message", topic_id: name, payload: { type: "conversation-turn-stream", payload: { conversation_id: chat, ...payload } } });
  const items = all.slice(at).map((encoded_item, i) => frame({ type: "stream-item", stream_item_id: `${n}-${i}`, encoded_item }));
  return {
    first: [...all.slice(0, at), `data: ${JSON.stringify({ type: "stream_handoff", conversation_id: chat, options: [{ type: "subscribe_ws_topic", topic_id: topic }] })}\n\n`, "data: [DONE]\n\n"],
    line: [
      JSON.stringify([{ type: "message", topic_id: "conversations", payload: { type: "conversation-update", payload: { conversation_id: chat } } }]),
      // What was already sent when the page asked for the rest comes in one go, and may come again.
      JSON.stringify([{ type: "reply", reply: { type: "subscribe", topic_id: topic, catchups: items.slice(0, 2) } }]),
      JSON.stringify([frame({ type: "stream-item", stream_item_id: "old", encoded_item: writing(MANY, 90, chat)[5] }, "conversation-turn-of-before")]),
      ...items.slice(1).map((i) => JSON.stringify([i])),
      JSON.stringify([frame({ type: "done" })]),
    ],
  };
}

/** The same turns as the tree ChatGPT sent until 2026, with the searches under `search_model_queries` and a branch left aside. */
export function treeConversation(turns: { question: string; searches: string[]; pages?: Page[] }[]) {
  const mapping: Record<string, { id: string; message: object | null; parent: string | null; children: string[] }> = { root: { id: "root", message: null, parent: null, children: [] } };
  let parent = "root", n = 0;
  const add = (message: object, at = parent) => { const key = id(++n); mapping[key] = { id: key, message: { id: key, ...message }, parent: at, children: [] }; mapping[at].children.push(key); return key; };
  for (const t of turns) {
    parent = add({ author: { role: "user" }, create_time: n, content: { content_type: "text", parts: [t.question] }, recipient: "all", metadata: {} });
    add({ author: { role: "assistant" }, create_time: n, content: { content_type: "text", parts: ["Another answer, not on screen."] }, recipient: "all", metadata: { search_model_queries: { type: "search_model_queries", queries: ["search of the branch left aside"] } } });
    parent = add({ author: { role: "assistant" }, create_time: n, content: { content_type: "code", text: JSON.stringify({ search_query: t.searches.map((q) => ({ q })) }) }, recipient: "web.run", metadata: {} });
    parent = add({ author: { role: "tool", name: "web.run" }, create_time: n, content: { content_type: "text", parts: [""] }, recipient: "all", metadata: { search_model_queries: { type: "search_model_queries", queries: t.searches }, search_result_groups: (t.pages ?? []).map((p) => ({ type: "search_result_group", domain: host(p.url), entries: [{ type: "search_result", ...p }] })) } });
    parent = add({ author: { role: "assistant" }, create_time: n, content: { content_type: "text", parts: ["The answer."] }, recipient: "all", metadata: {} });
  }
  return { title: "An older test", mapping, current_node: parent, conversation_id: id(9) };
}

const page = (site: string, path: string, title: string): Page => ({ url: `https://${site}/${path}`, title });
export const INVOICING: Turn = {
  question: "What is the best invoicing app for a freelance designer?",
  steps: [
    { queries: ["best invoicing app freelance designer 2026", "invoicing software freelancers comparison", "site:invoices.example pricing"], pages: [page("www.reviews.example", "invoicing-apps", "The best invoicing apps"), page("invoices.example", "pricing", "Pricing"), page("blog.studio.example", "tools", "Tools for a one-person studio")] },
    { opened: "https://invoices.example/pricing", pages: [page("invoices.example", "pricing", "Pricing"), page("blog.studio.example", "tools", "Tools for a one-person studio")] },
    { queries: ["invoicing app recurring invoices deposit designer", "Best invoicing app freelance designer 2026"], pages: [page("forum.example", "t/42", "Which app do you use?")] },
  ],
  cited: [page("invoices.example", "pricing", "Pricing"), page("www.reviews.example", "invoicing-apps", "The best invoicing apps")],
};
export const NO_SEARCH: Turn = { question: "Rewrite this sentence so it is shorter" };
export const SECOND: Turn = { question: "And one that is free?", steps: [{ queries: ["free invoicing app no watermark"], pages: [page("www.reviews.example", "free", "Free invoicing apps")] }] };
/** Signed out: the pages come, the searches don't. */
export const SIGNED_OUT: Turn = { question: "Who sells handmade lamps?", steps: [{ pages: [page("lamps.example", "", "Lamps")] }] };
/** As many searches as a real answer set off on 27 Dec 2026, some of them long. */
export const MANY: Turn = {
  question: "Which bookkeeping service should a small bakery with two shops and a seasonal market stall choose, and why that one?",
  steps: Array.from({ length: 13 }, (_, i) => ({
    queries: [i % 3 ? `bakery bookkeeping service comparison ${i + 1} seasonal staff two shops prices and reviews` : `site:books${i}.example bakery pricing`],
    pages: Array.from({ length: 4 }, (_, k) => page(`books${i}.example`, `p${k}`, `Bookkeeping for bakeries, page ${k + 1} of a site with a rather long title`)),
  })),
  cited: [page("books0.example", "p0", "Bookkeeping for bakeries")],
};
