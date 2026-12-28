/** The few parts of Chrome's extension API the extension uses (https://developer.chrome.com/docs/extensions/reference/api). */
declare namespace chrome {
  namespace i18n {
    function getMessage(name: string, substitutions?: string | string[]): string;
  }
  namespace runtime {
    type Port = { name: string; onDisconnect: { addListener(f: () => void): void } };
    function connect(o: { name: string }): Port;
    const onConnect: { addListener(f: (line: Port) => void): void };
  }
  namespace action {
    const onClicked: { addListener(f: (tab: tabs.Tab) => void): void };
  }
  namespace sidePanel {
    function setOptions(o: { tabId: number; path: string; enabled: boolean }): Promise<void>;
    function open(o: { tabId: number }): Promise<void>;
  }
  namespace tabs {
    type Tab = { id?: number; url?: string };
    function get(tabId: number): Promise<Tab>;
    function create(p: { url: string }): Promise<Tab>;
    function reload(tabId: number): Promise<void>;
    const onUpdated: { addListener(f: (tabId: number, change: { status?: string }) => void): void };
  }
  namespace scripting {
    function executeScript<A extends unknown[], R>(p: { target: { tabId: number }; world: "MAIN" | "ISOLATED"; injectImmediately?: boolean; func: (...args: A) => R; args: A }): Promise<{ result?: R }[]>;
  }
}
