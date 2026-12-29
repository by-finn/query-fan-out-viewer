# Query Fan-Out Viewer

A free browser extension that shows the web searches ChatGPT ran before it answered you, word for word, and the pages they found.

ChatGPT doesn't search the web with your question. It writes its own searches, a dozen at times, then answers from what they find. SEO people call this the query fan-out. This extension lists those searches beside the conversation.

![The panel beside a conversation: the searches ChatGPT ran, one per line](docs/panel.png)

- **Get it:** [Chrome Web Store](https://chromewebstore.google.com/detail/query-fan-out-viewer-by-f/eebbmfhdeafbdoefkolnifaojapmbkgf) (Chrome, Edge, Brave)
- **Read about it:** [query-fan-out.finngarden.com](https://query-fan-out.finngarden.com) · [en français](https://query-fan-out.finngarden.com/fr)

## Use it

1. Open ChatGPT, signed in, and click the extension's icon. A panel opens beside the chat.
2. Ask your question with web search on. The searches show up while ChatGPT answers, then the pages: those the answer links to first, then those ChatGPT opened, then the others.
3. For an answer you already have, open the conversation, click the icon, then **Reload and read**.

Type your site's address to see whether ChatGPT found it, opened it or linked to it in its answer. You can copy the searches or the pages, and open any search in Google.

The panel is in English or in French, after your browser's language.

## What it reads, and what it doesn't

Everything stays in your browser. The code is short, so you can check it:

- It reads the ChatGPT tab where you clicked the icon, and only while the panel is open.
- It takes a copy of what ChatGPT's page receives by itself. It sends no request, to ChatGPT or to anyone else.
- It never touches your sign-in token or your cookies, and leaves the text of the answers in the page.
- It keeps one thing: the site's address you typed in its panel, in the extension's own storage.

It asks Chrome for three permissions: `activeTab` (read that one tab after your click), `scripting` (run the reading function in it) and `sidePanel` (show the panel).

## Limits

- ChatGPT doesn't always search. With nothing searched, there is nothing to show.
- A temporary chat can only be read live: open the panel before you ask.
- Signed out, ChatGPT sends the pages it found, not the words of its searches.
- ChatGPT changes how it sends its searches a few times a year. When the panel says it couldn't read an answer, please open an issue. Don't paste a conversation in it: say what you saw.

## Build it yourself

Node 22 or later.

```sh
npm install
npm test
npm run build
```

Then, in `chrome://extensions`, turn on **Developer mode**, click **Load unpacked** and pick the `dist` folder. The code is bundled, never minified.

| File | What it does |
|---|---|
| `src/page.ts` | Runs in the ChatGPT tab, takes the copies |
| `src/fan-out.ts` | Finds the searches and the pages in them |
| `src/panel.ts` | Draws the panel |
| `src/background.ts` | Opens the panel, and stops the reading when it closes |

## Licence

[MIT](LICENSE). The font in `extension/lexend.woff2` is Lexend, under the SIL Open Font License (`extension/lexend-licence.txt`).

Made by finn, of [Finn Garden](https://finngarden.com). Independent, not affiliated with OpenAI. ChatGPT is a trademark of OpenAI.
