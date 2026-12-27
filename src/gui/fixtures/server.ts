/**
 * Tiny static file server for the fixture site, so the GUI demo can drive a REAL browser
 * against a local, network-free page (and so the saved snapshots can be regenerated). No
 * dependencies — Node's built-in http + fs only.
 */
import { createServer, type Server } from "node:http";
import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { dirname, join, normalize } from "node:path";

const here = dirname(fileURLToPath(import.meta.url));
export const SITE_DIR = join(here, "site");

export interface FixtureSite {
  baseUrl: string;
  close(): Promise<void>;
}

export async function serveFixtureSite(port = 0): Promise<FixtureSite> {
  const server: Server = createServer(async (req, res) => {
    try {
      let path = (req.url ?? "/").split("?")[0];
      if (path === "/") path = "/home.html";
      const file = normalize(join(SITE_DIR, path));
      if (!file.startsWith(SITE_DIR)) {
        res.writeHead(403).end("forbidden");
        return;
      }
      const body = await readFile(file);
      res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
      res.end(body);
    } catch {
      res.writeHead(404).end("not found");
    }
  });
  await new Promise<void>((resolve) => server.listen(port, resolve));
  const addr = server.address();
  const actualPort = typeof addr === "object" && addr ? addr.port : port;
  return {
    baseUrl: `http://127.0.0.1:${actualPort}`,
    close: () => new Promise<void>((resolve) => server.close(() => resolve())),
  };
}
