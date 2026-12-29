import { createServer as createHttpServer } from "node:http";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { FlacDownloader, UpstreamError, decodeTrackId } from "./flacdownloader.js";

const MANIFEST = Object.freeze({
  id: "com.safizadeh74.flacdownloader",
  name: "FlacDownloader",
  version: "1.0.0",
  description: "Search and stream music through FlacDownloader",
  resources: ["search", "stream"],
  types: ["track"],
  contentType: "music",
});

export function createServer({ env = process.env, fetchImpl = globalThis.fetch } = {}) {
  const downloader = new FlacDownloader({
    baseUrl: env.FLACDOWNLOADER_BASE_URL || "https://flacdownloader.com",
    pollIntervalMs: readInteger(env.POLL_INTERVAL_MS, 1000, "POLL_INTERVAL_MS", 0),
    maxPolls: readInteger(env.MAX_POLLS, 120, "MAX_POLLS", 1),
    fetchImpl,
  });
  const inFlightStreams = new Map();

  return createHttpServer(async (request, response) => {
    setCorsHeaders(response);
    if (request.method === "OPTIONS") {
      response.writeHead(204).end();
      return;
    }
    if (request.method !== "GET") {
      sendJson(response, 405, { error: "Method not allowed" });
      return;
    }

    let url;
    try {
      url = new URL(request.url, "http://localhost");
    } catch {
      sendJson(response, 400, { error: "Invalid request URL" });
      return;
    }

    try {
      if (url.pathname === "/") {
        sendJson(response, 200, { ok: true, service: "flacdownloader-eclipse-addon" });
        return;
      }
      if (url.pathname === "/health") {
        sendJson(response, 200, { ok: true });
        return;
      }
      if (url.pathname === "/manifest.json") {
        sendJson(response, 200, MANIFEST);
        return;
      }
      if (url.pathname === "/search") {
        const query = url.searchParams.get("q")?.trim();
        if (!query) {
          sendJson(response, 400, { error: "A non-empty q search parameter is required" });
          return;
        }
        sendJson(response, 200, { tracks: await downloader.search(query) });
        return;
      }

      const streamMatch = /^\/stream\/([^/]+)$/.exec(url.pathname);
      if (streamMatch) {
        const track = decodeTrackId(streamMatch[1]);
        if (!track) {
          sendJson(response, 400, { error: "Invalid track ID" });
          return;
        }
        const quality = url.searchParams.get("quality") || "flac_192";
        const key = `${streamMatch[1]}:${quality}`;
        let resolution = inFlightStreams.get(key);
        if (!resolution) {
          resolution = downloader.resolve(track, quality);
          inFlightStreams.set(key, resolution);
        }
        try {
          sendJson(response, 200, await resolution);
        } finally {
          if (inFlightStreams.get(key) === resolution) {
            inFlightStreams.delete(key);
          }
        }
        return;
      }

      sendJson(response, 404, { error: "Not found" });
    } catch (error) {
      if (error instanceof RangeError) {
        sendJson(response, 400, { error: error.message });
        return;
      }
      const status = error instanceof UpstreamError && error.timeout ? 504 : 502;
      sendJson(response, status, { error: error.message || "Upstream request failed" });
    }
  });
}

function readInteger(value, fallback, name, minimum) {
  if (value === undefined || value === "") return fallback;
  const parsed = Number(value);
  if (!Number.isInteger(parsed) || parsed < minimum) {
    throw new Error(`${name} must be an integer greater than or equal to ${minimum}`);
  }
  return parsed;
}

function setCorsHeaders(response) {
  response.setHeader("Access-Control-Allow-Origin", "*");
  response.setHeader("Access-Control-Allow-Methods", "GET, OPTIONS");
  response.setHeader("Access-Control-Allow-Headers", "Content-Type");
}

function sendJson(response, status, payload) {
  response.writeHead(status, { "Content-Type": "application/json; charset=utf-8" });
  response.end(JSON.stringify(payload));
}

function start() {
  const port = readInteger(process.env.PORT, 3000, "PORT", 1);
  const server = createServer();
  server.listen(port, "0.0.0.0", () => {
    console.log(`FlacDownloader Eclipse addon listening on port ${port}`);
  });
}

if (process.argv[1] && fileURLToPath(import.meta.url) === resolve(process.argv[1])) {
  start();
}
