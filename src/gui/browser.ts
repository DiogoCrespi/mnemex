/**
 * Cross-platform browser driver (Playwright / headless Chromium).
 *
 * This is the ONLY part of the GUI layer that touches a real browser, and it is kept
 * deliberately thin and optional: everything else (skeleton, affordance, transitions,
 * GuiMemory) works on a plain `DomNode` tree and never imports Playwright. So the whole
 * pipeline is testable offline with saved/synthetic snapshots; the browser is only needed
 * to PRODUCE those snapshots from a live page.
 *
 * We derive the tree ourselves from the live DOM (roles / accessible names / landmarks)
 * with one `page.evaluate` — a "normalized structural digest of the DOM", driver-agnostic
 * and not dependent on any one browser's internal accessibility API. The exact same
 * `{ role, name, children }` shape is what the saved fixtures hold, so the live path and
 * the offline path feed identical data into identical code.
 */

import type { DomNode } from "./skeleton.js";

/**
 * JS evaluated IN THE PAGE. Walks the DOM and emits a simplified ARIA tree: each element
 * becomes { role, name, children }, role mapped from the tag/role attribute and name from
 * the accessible name (aria-label / labelled control text / heading/link/button text).
 * Elements with no semantic role are kept as "generic" so structure is preserved; the
 * skeleton builder prunes them.
 *
 * Authored as a self-contained SOURCE STRING (not a TS function) on purpose: Playwright
 * serializes a passed function, and tsx/esbuild's name-keeping helper (`__name`) isn't
 * defined in the page, which breaks a serialized function. A string sidesteps the transform
 * entirely and runs verbatim in the browser.
 */
const EXTRACT_TREE_JS = `(() => {
  var tagRole = {
    NAV: "navigation", MAIN: "main", HEADER: "banner", FOOTER: "contentinfo",
    ASIDE: "complementary", FORM: "form", SECTION: "region", ARTICLE: "article",
    H1: "heading", H2: "heading", H3: "heading", H4: "heading", H5: "heading", H6: "heading",
    A: "link", BUTTON: "button", UL: "list", OL: "list", LI: "listitem",
    TABLE: "table", TR: "row", SELECT: "combobox"
  };
  function roleOf(el) {
    var explicit = el.getAttribute("role");
    if (explicit) return explicit.toLowerCase();
    var tag = el.tagName;
    if (tag === "A" && !el.getAttribute("href")) return "generic";
    if (tag === "INPUT") {
      var t = (el.getAttribute("type") || "text").toLowerCase();
      if (t === "search") return "searchbox";
      if (t === "checkbox") return "checkbox";
      if (t === "radio") return "radio";
      if (t === "button" || t === "submit" || t === "reset") return "button";
      return "textbox";
    }
    if (tag === "TEXTAREA") return "textbox";
    return tagRole[tag] || "generic";
  }
  function nameOf(el, role) {
    var aria = el.getAttribute("aria-label");
    if (aria) return aria.trim();
    var labelledby = el.getAttribute("aria-labelledby");
    if (labelledby) {
      var t = labelledby.split(/\\s+/).map(function (id) {
        var n = document.getElementById(id);
        return n ? n.textContent || "" : "";
      }).join(" ").trim();
      if (t) return t;
    }
    if (el.tagName === "INPUT" || el.tagName === "TEXTAREA") {
      return (el.getAttribute("placeholder") || el.value || "").trim();
    }
    var named = ["link", "button", "heading", "menuitem", "tab", "option", "listitem"];
    if (named.indexOf(role) !== -1) return (el.textContent || "").replace(/\\s+/g, " ").trim();
    return "";
  }
  function walk(el) {
    var role = roleOf(el);
    var node = { role: role, name: nameOf(el, role), children: [] };
    var kids = el.children;
    for (var i = 0; i < kids.length; i++) node.children.push(walk(kids[i]));
    return node;
  }
  return { role: "document", name: "", children: [walk(document.body)] };
})()`;

export async function isBrowserAvailable(): Promise<{ ok: boolean; reason?: string }> {
  try {
    const { chromium } = await import("playwright");
    const browser = await chromium.launch({ headless: true });
    await browser.close();
    return { ok: true };
  } catch (e) {
    return { ok: false, reason: e instanceof Error ? e.message : String(e) };
  }
}

export interface BrowserAgent {
  goto(url: string): Promise<void>;
  /** Capture the current screen's DOM-derived role/name tree (the text the agent "sees"). */
  tree(): Promise<DomNode>;
  /** Act on a control by role + accessible name (how the skeleton identifies it). */
  click(role: string, name: string): Promise<void>;
  url(): string;
  close(): Promise<void>;
}

/** Launch headless Chromium and return a tiny agent facade. Throws if unavailable. */
export async function launchBrowserAgent(): Promise<BrowserAgent> {
  const { chromium } = await import("playwright");
  const browser = await chromium.launch({ headless: true });
  const page = await browser.newPage();

  return {
    async goto(url) {
      await page.goto(url, { waitUntil: "load" });
    },
    async tree() {
      return (await page.evaluate(EXTRACT_TREE_JS)) as DomNode;
    },
    async click(role, name) {
      await page.getByRole(role as any, { name, exact: false }).first().click();
      await page.waitForLoadState("load").catch(() => {});
    },
    url() {
      return page.url();
    },
    async close() {
      await browser.close();
    },
  };
}
