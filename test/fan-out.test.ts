import { describe, expect, it } from "vitest";
import { asLines, askUrl, firstToShow, googleUrl, insideSites, messagesOf, pageCounts, pagesInOrder, presence, readMessages, readPaste, silence, silenceOf, siteOf, typedSite, withHeard, type FanOut } from "../src/fan-out";
import { conversation, INVOICING, NO_SEARCH, SECOND, SIGNED_OUT, treeConversation, type Turn } from "./fixtures";

const read = (data: unknown): FanOut => {
  const r = readPaste(JSON.stringify(data));
  if ("problem" in r) throw new Error(r.problem);
  return r;
};

describe("the searches behind a ChatGPT answer", () => {
  it("lists them in order, once each, with the pages and what the answer links to", () => {
    const [q] = read(conversation([INVOICING])).questions;
    expect(q.text).toBe(INVOICING.question);
    expect(q.searches).toEqual(["best invoicing app freelance designer 2026", "invoicing software freelancers comparison", "site:invoices.example pricing", "invoicing app recurring invoices deposit designer"]);
    expect(q.pages.map((p) => [p.site, p.cited])).toEqual([["reviews.example", true], ["invoices.example", true], ["blog.studio.example", false], ["forum.example", false]]);
    // ChatGPT's own mark is off the address.
    expect(q.pages.every((p) => !p.url.includes("utm_source"))).toBe(true);
  });

  it("tells the pages ChatGPT opened from those its searches only brought back", () => {
    const [q, second] = read(conversation([INVOICING, SECOND])).questions;
    expect(q.pages.map((p) => [p.site, p.opened ?? false])).toEqual([["reviews.example", false], ["invoices.example", true], ["blog.studio.example", true], ["forum.example", false]]);
    expect(pageCounts(q)).toEqual({ opened: 2, cited: 2 });
    expect(pagesInOrder(q).map((p) => p.site)).toEqual(["reviews.example", "invoices.example", "blog.studio.example", "forum.example"]);
    // No page marked as opened: nothing is said of it.
    expect(pageCounts(second)).toBe(null);
    // A page it went to by itself, that no search brought back, and one known by the answer's link alone.
    const alone = readMessages([{ author: { role: "assistant" }, metadata: {
      search_result_groups: [{ type: "search_result_group", entries: [{ type: "search_result", url: "https://a.example/deep", title: "A", ref_id: { turn_index: 1, ref_type: "view", ref_index: 0 } }] }],
      content_references: [{ type: "grouped_webpages", items: [{ url: "https://b.example/?utm_source=chatgpt.com", title: "B", refs: [{ turn_index: 1, ref_type: "view", ref_index: 1 }] }, { url: "https://c.example/", title: "C", refs: [{ turn_index: 2, ref_type: "search", ref_index: 0 }] }] }],
    } }]).questions[0];
    expect(alone.pages.map((p) => [p.site, p.cited, p.opened ?? false])).toEqual([["a.example", false, true], ["b.example", true, true], ["c.example", true, false]]);
  });

  it("keeps each question's searches apart, and shows first the last question that set some off", () => {
    const all = read(conversation([INVOICING, SECOND, NO_SEARCH]));
    expect(all.questions.map((q) => q.searches.length)).toEqual([4, 1, 0]);
    expect(firstToShow(all)).toBe(1);
    expect(firstToShow(read(conversation([NO_SEARCH])))).toBe(-1);
    expect(firstToShow(read(conversation([SIGNED_OUT])))).toBe(0);
    expect(read(conversation([SIGNED_OUT])).questions[0]).toMatchObject({ searches: [], pages: [{ site: "lamps.example" }] });
  });

  it("reads the older tree, on the branch that is on screen only", () => {
    const all = read(treeConversation([{ question: "Best lamp?", searches: ["best lamp 2026", "desk lamp reviews"], pages: [{ url: "https://lamps.example/", title: "Lamps" }] }]));
    expect(all.questions).toEqual([{ text: "Best lamp?", searches: ["best lamp 2026", "desk lamp reviews"], pages: [{ url: "https://lamps.example/", title: "Lamps", site: "lamps.example", cited: false }] }]);
  });

  it("says when only the end of a long conversation came, and reads an answer whose question didn't", () => {
    const cut = conversation([INVOICING, SECOND], { hasPrevious: true });
    cut.messages.shift();
    const all = read(cut);
    expect(all.partial).toBe(true);
    expect(all.questions.map((q) => [q.text, q.searches.length])).toEqual([["", 4], [SECOND.question, 1]]);
  });

  it("doesn't take the pictures or products of an answer for web searches", () => {
    const q = readMessages([
      { author: { role: "user" }, content: { parts: ["Show me lamps"] }, metadata: {} },
      { author: { role: "assistant" }, metadata: { content_references: [{ type: "image_group", queries: ["lamp photo"] }, { type: "products", items: [{ url: "https://shop.example/lamp" }] }] } },
    ]).questions[0];
    expect(q).toMatchObject({ searches: [], pages: [] });
  });

  it("survives a shape it doesn't know, or a loop in it", () => {
    const loop: Record<string, unknown> = { queries: "not a list", n: null };
    loop.self = loop;
    expect(readMessages([{ author: { role: "assistant" }, metadata: { loop } }, {}]).questions).toEqual([{ text: "", searches: [], pages: [], cut: true, unfinished: true }]);
    expect(messagesOf({ mapping: { a: { message: null, parent: "a" } }, current_node: "a" })).toEqual({ messages: [], partial: false });
  });

  it("says what is wrong with a paste", () => {
    expect(readPaste("  ")).toEqual({ problem: "empty" });
    expect(readPaste("best invoicing app")).toEqual({ problem: "notData" });
    expect(readPaste('event: delta\ndata: {"v":1}')).toEqual({ problem: "stream" });
    expect(readPaste('{"items":[]}')).toEqual({ problem: "notChat" });
    expect(readPaste("[1,2]")).toEqual({ problem: "notChat" });
    // An empty conversation proves nothing: it is never « ChatGPT ran no search ».
    expect(readPaste('{"messages":[]}')).toEqual({ problem: "notChat" });
    expect(readPaste(`\uFEFF${JSON.stringify(conversation([SECOND]))}`)).toMatchObject({ questions: [{ searches: ["free invoicing app no watermark"] }] });
  });
});

describe("what it doesn't know, it doesn't guess", () => {
  const user = (text: string | null) => ({ id: "u", author: { role: "user" }, content: { content_type: text === null ? "multimodal_text" : "text", parts: text === null ? [{ asset: "photo" }] : [text] }, metadata: {} });
  const reply = (metadata: Record<string, unknown>) => ({ id: "a", author: { role: "assistant" }, content: { content_type: "text", parts: ["…"] }, metadata });

  it("tells a search whose words are missing from no search at all", () => {
    expect(readMessages([user("Q"), reply({ x: { type: "web_search", queries: [], resources: [] } })]).questions).toEqual([{ text: "Q", searches: [], pages: [], unread: true }]);
    expect(readMessages([user("Q"), reply({})]).questions).toEqual([{ text: "Q", searches: [], pages: [] }]);
  });

  it("leaves out the searches made elsewhere than on the web: in the person's files, among pictures", () => {
    const items = [{ type: "file_search", queries: ["salary letter 2026"] }, { type: "image_search", queries: ["red chair"] }, { type: "web_search", queries: ["best chair 2026"] }];
    expect(readMessages([user("Q"), reply({ items })]).questions[0].searches).toEqual(["best chair 2026"]);
  });

  it("counts as a web search any kind it doesn't know, wherever it sits", () => {
    const item = (type: string) => readMessages([user("Q"), reply({ x: { type: "deep_research", steps: [{ type, queries: ["a search"] }] } })]).questions[0].searches;
    for (const type of ["search", "news_search", "research", "web_search"]) expect(item(type), type).toEqual(["a search"]);
  });

  it("says why there is no search, and « none » only of a whole answer", () => {
    const why = (messages: Parameters<typeof readMessages>[0], partial = false) => silence(readMessages(messages, partial));
    const call = { id: "c", author: { role: "assistant" }, recipient: "web.run", content: { content_type: "code", text: "search('lamps')" }, metadata: {} };
    expect(why([user("Q"), reply({})])).toBe("noSearch");
    // The answer isn't there yet, or only its first words are.
    expect(why([user("Q")])).toBe("unfinished");
    expect(why([user("Q"), { ...reply({}), status: "in_progress" }])).toBe("unfinished");
    expect(why([user("Q"), { ...reply({}), end_turn: false, channel: "commentary" }])).toBe("unfinished");
    expect(why([user("Q"), reply({}), user("R")])).toBe("unfinished");
    // The web was used, for words the data doesn't hold.
    expect(why([user("Q"), reply({ x: { type: "web_search" } })])).toBe("hidden");
    expect(why([user("Q"), call, reply({})])).toBe("hidden");
    // Only the end of the conversation is there.
    expect(why([user("Q"), reply({})], true)).toBe("noSearchEnd");
    expect(why([reply({})])).toBe("noSearchEnd");
    expect(readPaste(JSON.stringify({ messages: [reply({})], page_info: { has_previous_page: true } }))).toEqual({ partial: true, questions: [] });
  });

  it("marks the last question while its answer is being written, whatever is listed already", () => {
    const { questions } = readMessages([user("Q"), reply({ queries: ["a"] }), user("R"), { ...reply({ queries: ["b"] }), end_turn: false }]);
    expect(questions).toEqual([{ text: "Q", searches: ["a"], pages: [] }, { text: "R", searches: ["b"], pages: [], unfinished: true }]);
    expect(silenceOf({ text: "S", searches: [], pages: [], unfinished: true })).toBe("unfinished");
  });

  it("knows a question without words from one that wasn't sent", () => {
    const searched = reply({ search_model_queries: { queries: ["a"] } });
    expect(readMessages([user(null), searched]).questions).toEqual([{ text: "", searches: ["a"], pages: [] }]);
    expect(readMessages([searched]).questions).toEqual([{ text: "", searches: ["a"], pages: [], cut: true }]);
  });

  it("can't say whether a site was found when ChatGPT sent no page", () => {
    expect(presence({ text: "Q", searches: ["a"], pages: [] }, "example.com")).toBe("unknown");
  });

  it("makes an address of a search that holds half an emoji", () => {
    const [q] = readMessages([user("Q \ud83d"), reply({ search_model_queries: { queries: ["chairs \ud83d", "sofas 🛋️"] } })]).questions;
    expect(q.searches).toEqual(["chairs", "sofas 🛋️"]);
    expect(() => [...q.searches.map(googleUrl), askUrl("chairs \ud83d")]).not.toThrow();
  });
});

describe("what is done with them", () => {
  it("finds a site among the pages, its subdomains with it, never one whose name merely ends the same", () => {
    const [q] = read(conversation([INVOICING])).questions;
    expect(presence(q, "invoices.example")).toBe("cited");
    expect(presence(q, "studio.example")).toBe("opened");
    expect(presence(q, "forum.example")).toBe("skipped");
    expect(presence(read(conversation([SECOND])).questions[0], "reviews.example")).toBe("found");
    expect(presence(q, "voices.example")).toBe("absent");
    expect([typedSite(" https://www.Example.com/a?b "), typedSite("shop.example.com"), typedSite("example"), typedSite("a b.com"), typedSite("")]).toEqual(["example.com", "shop.example.com", "", "", ""]);
    expect(siteOf("nonsense")).toBe("");
  });

  it("names the sites a search was limited to, not the ones it left out", () => {
    expect(insideSites('site:www.example.com "price" OR site:shop.example/en')).toEqual(["example.com", "shop.example"]);
    expect(insideSites("lamps -site:example.com website:x.com")).toEqual([]);
    expect(insideSites("site:example.com, price; site:b.example;")).toEqual(["example.com", "b.example"]);
  });

  it("opens each search in Google and each question in ChatGPT, whatever it holds", () => {
    expect(googleUrl("prix & délais #1")).toBe("https://www.google.com/search?q=prix%20%26%20d%C3%A9lais%20%231");
    expect(askUrl(" quel café ? ")).toBe("https://chatgpt.com/?hints=search&q=quel%20caf%C3%A9%20%3F");
  });

  describe("with what was heard while an answer was written", () => {
    const messages = (...turns: Turn[]) => messagesOf(conversation(turns))!.messages;
    /** The messages of the last of these questions alone. */
    const lastOf = (...turns: Turn[]) => messages(...turns).slice(messages(...turns.slice(0, -1)).length);
    const heard = (list: ReturnType<typeof messages>, endedAt: number | null) => ({ question: list[0].id ?? "", asked: "", messages: list, endedAt });
    const names = (f: FanOut) => f.questions.map((q) => [q.text, q.searches.length]);

    it("adds the new questions after the ones in the file", () => {
      const f = withHeard({ messages: messages(INVOICING), partial: false, at: 1 }, [heard(lastOf(INVOICING, SECOND), 5)]);
      expect(names(f)).toEqual([[INVOICING.question, 4], [SECOND.question, 1]]);
      expect(f.questions.some((q) => q.live || q.unfinished)).toBe(false);
    });
    it("keeps one answer to a question: the latest, never the two mixed", () => {
      const again = { ...SECOND, steps: [{ queries: ["a new search", "and another"], pages: SECOND.steps![0].pages }] };
      const old = lastOf(INVOICING, SECOND), fresh = lastOf(INVOICING, again).map((m, i) => (i ? { ...m, id: `again-${i}` } : m));
      expect(names(withHeard(null, [heard(old, 1), heard(fresh, 2)]))).toEqual([[SECOND.question, 2]]);
      // Heard after the file came; then before it, which means the file holds what replaced it.
      const file = { messages: messages(INVOICING, SECOND), partial: false, at: 10 };
      expect(names(withHeard(file, [heard(fresh, 20)]))).toEqual([[INVOICING.question, 4], [SECOND.question, 2]]);
      expect(names(withHeard(file, [heard(fresh, 5)]))).toEqual([[INVOICING.question, 4], [SECOND.question, 1]]);
    });
    it("takes the fuller of the two readings of one answer", () => {
      const all = messages(INVOICING), cut = all.slice(0, 1);
      expect(names(withHeard({ messages: cut, partial: false, at: 10 }, [heard(all, 5)]))).toEqual([[INVOICING.question, 4]]);
      expect(names(withHeard({ messages: all, partial: false, at: 10 }, [heard(cut, 5)]))).toEqual([[INVOICING.question, 4]]);
    });
    it("says which answer is being written, and which was cut", () => {
      const cut = messages(INVOICING).slice(0, 2);
      expect(withHeard(null, [heard(cut, null)]).questions[0]).toMatchObject({ live: true, unfinished: true });
      expect(withHeard(null, [heard(cut, 5)]).questions[0]).toMatchObject({ unfinished: true });
      expect(withHeard(null, [heard(cut, 5)]).questions[0].live).toBeUndefined();
      expect(withHeard(null, [heard(messages(NO_SEARCH), 5)]).questions[0].unfinished).toBeFalsy();
    });
    it("without the question in what was heard, takes its words from the screen", () => {
      expect(withHeard(null, [{ question: "", asked: "On screen?", endedAt: 5, messages: messages(SECOND).slice(1) }]).questions).toMatchObject([{ text: "On screen?", searches: ["free invoicing app no watermark"] }]);
    });
    it("is the file alone when nothing was heard, and nothing without either", () => {
      expect(withHeard({ messages: messages(INVOICING, SECOND), partial: true, at: 1 }, [])).toEqual({ ...readMessages(messages(INVOICING, SECOND), true) });
      expect(withHeard(null, [])).toEqual({ partial: false, questions: [] });
    });
  });

  it("copies one search a line", () => {
    expect(asLines({ text: "Q", searches: ["b, c", "d"], pages: [] })).toBe("b, c\nd");
  });
});
