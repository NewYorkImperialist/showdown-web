/**
 * Loaded by our index.html in place of the SockJS library. The Showdown client opens its
 * server connection with `new SockJS(url)`; this stand-in starts the in-browser server
 * (server-worker.ts) instead and relays text both ways, so the client is unmodified.
 *
 * It also answers the client's login-server calls (`action.php`, made through jQuery) locally:
 * any name is accepted, and the last name used is remembered in localStorage.
 */
declare const $: any;

const NAME_KEY = "showdownrl_name";
const scriptBase = (document.currentScript as HTMLScriptElement | null)?.src ?? location.href;

class LocalSockJS {
  static CONNECTING = 0;
  static OPEN = 1;
  static CLOSING = 2;
  static CLOSED = 3;

  readyState = LocalSockJS.CONNECTING;
  onopen: (() => void) | null = null;
  onmessage: ((e: { data: string }) => void) | null = null;
  onclose: (() => void) | null = null;
  private worker: Worker;

  constructor() {
    this.worker = new Worker(new URL("server-worker.js", scriptBase));
    this.worker.onmessage = (e: MessageEvent) => {
      if (e.data?.type === "msg") this.onmessage?.({ data: e.data.data });
    };
    this.worker.onerror = (e) => console.error("local server crashed:", e.message);
    setTimeout(() => {
      this.readyState = LocalSockJS.OPEN;
      this.onopen?.();
      this.worker.postMessage({ type: "open" });
    }, 0);
  }

  send(data: string) {
    if (this.readyState === LocalSockJS.OPEN) this.worker.postMessage({ type: "send", data });
  }

  close() {
    if (this.readyState === LocalSockJS.CLOSED) return;
    this.readyState = LocalSockJS.CLOSED;
    this.worker.terminate();
    this.onclose?.();
  }
}

(window as any).SockJS = LocalSockJS;

// ---- "Battle showdown-rl" button ------------------------------------------------------------
// The main menu's big search button already starts a game against the bot here; relabel it so that
// is obvious. The client rewrites the button's text whenever a search ends, so watch for its
// default label and replace it each time (our label doesn't contain it, so this can't loop).

const DEFAULT_LABEL = "Find a random opponent";
const BOT_LABEL = "<strong>Battle showdown-rl</strong><br /><small>The bot runs in your browser</small>";

function relabel(root: ParentNode) {
  root.querySelectorAll<HTMLButtonElement>('button.big[name="search"]').forEach((b) => {
    if (b.textContent?.includes(DEFAULT_LABEL)) b.innerHTML = BOT_LABEL;
  });
}

new MutationObserver(() => relabel(document)).observe(document.documentElement, {
  childList: true,
  subtree: true,
  characterData: true,
});

// ---- login server stand-in -----------------------------------------------------------------

function loginReply(params: URLSearchParams): string {
  const act = params.get("act");
  if (act === "upkeep") {
    const name = localStorage.getItem(NAME_KEY);
    return "]" + JSON.stringify(name ? { loggedin: false, username: name, assertion: "local" } : {});
  }
  if (act === "getassertion") {
    // finishRename() sends "/trn name,0,local"; remember the name for next visit.
    const userid = params.get("userid") || "";
    if (userid) localStorage.setItem(NAME_KEY, userid);
    return "local";
  }
  if (act === "getteams") return "]" + JSON.stringify({ teams: [] }); // no uploaded teams
  return "]{}"; // logout, team uploads, etc.: nothing to do without accounts
}

if (typeof $ !== "undefined" && $.ajaxTransport) {
  $.ajaxTransport("+*", (options: any) => {
    if (!/\/action\.php/.test(options.url || "")) return undefined;
    return {
      send(_headers: unknown, done: (status: number, text: string, body: { text: string }) => void) {
        const params = new URLSearchParams(typeof options.data === "string" ? options.data : "");
        const query = (options.url || "").split("?")[1];
        if (query) new URLSearchParams(query).forEach((v, k) => params.set(k, v));
        setTimeout(() => done(200, "success", { text: loginReply(params) }), 0);
      },
      abort() {},
    };
  });
}
