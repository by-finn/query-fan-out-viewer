/** A click on the icon opens the panel beside that tab. The click is also what lets the extension read the tab, and only it. */
chrome.action.onClicked.addListener((tab) => {
  if (tab.id === undefined) return;
  // Without waiting between the two: Chrome opens a panel only while it still counts the click.
  void chrome.sidePanel.setOptions({ tabId: tab.id, path: `panel.html?tab=${tab.id}`, enabled: true });
  void chrome.sidePanel.open({ tabId: tab.id });
});

/** The panel holds this line open; closed with it, and the page stops being read at once. */
chrome.runtime.onConnect.addListener((line) => line.onDisconnect.addListener(() => {
  const stop = () => { const state = (window as unknown as { __queryFanOut?: { until: number } }).__queryFanOut; if (state) state.until = 0; };
  void chrome.scripting.executeScript({ target: { tabId: Number(line.name) }, world: "MAIN", func: stop, args: [] }).catch(() => {});
}));
