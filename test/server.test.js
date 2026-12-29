import assert from "node:assert/strict";
import { once } from "node:events";
import { createServer } from "node:http";
import { after, before, test } from "node:test";
import { createServer as createAddonServer } from "../src/server.js";

let upstream;
let addon;
let addonBaseUrl;
let upstreamBaseUrl;
let upstreamRequests;
let jobStatus;
let queuedFormatId;
let searchStatus;

before(async () => {
  upstreamRequests = { prepare: 0, queue: 0, jobs: 0, search: 0 };
  jobStatus = "done";
  queuedFormatId = 27;
  searchStatus = 200;
  upstream = createServer(async (request, response) => {
    const url = new URL(request.url, "http://localhost");
    response.setHeader("content-type", "application/json");

    if (url.pathname === "/api/qobuz/search") {
      upstreamRequests.search += 1;
      assert.equal(url.searchParams.get("q"), "test song");
      assert.equal(url.searchParams.get("limit"), "100");
      if (searchStatus !== 200) {
        response.writeHead(searchStatus).end(JSON.stringify({ error: "upstream error" }));
        return;
      }
      response.end(JSON.stringify({
        tracks: [{
          url: "https://play.qobuz.com/track/12345",
          title: "Test Song",
          artist: "Test Artist",
          album: "Test Album",
          durationMs: 201000,
          cover: "https://images.example/cover.jpg",
          isrc: "TEST123",
        }],
      }));
      return;
    }
    if (url.pathname === "/prepare") {
      upstreamRequests.prepare += 1;
      response.end(JSON.stringify({ t: "test-token" }));
      return;
    }
    if (url.pathname === "/api/qobuz/queue") {
      upstreamRequests.queue += 1;
      assert.equal(request.headers["x-dl-token"], "test-token");
      let body = "";
      for await (const chunk of request) body += chunk;
      const queuedTrack = JSON.parse(body);
      assert.equal(queuedTrack.url, "https://play.qobuz.com/track/12345");
      queuedFormatId = queuedTrack.formatId;
      response.end(JSON.stringify({ id: "job-1" }));
      return;
    }
    if (url.pathname === "/api/qobuz/jobs/job-1") {
      upstreamRequests.jobs += 1;
      response.end(jobStatus === "done"
        ? JSON.stringify({
          status: "done",
          file: queuedFormatId === 5 ? "track-123.mp3" : "track-123.flac",
          pretty_name: queuedFormatId === 5 ? "Test Song.mp3" : "Test Song.flac",
        })
        : JSON.stringify({ status: jobStatus }));
      return;
    }
    if (url.pathname === "/qobuz/files/track-123.flac") {
      response.setHeader("content-type", "audio/flac");
      response.end(Buffer.from("fake-flac-audio"));
      return;
    }
    if (url.pathname === "/qobuz/files/track-123.mp3") {
      response.setHeader("content-type", "audio/mpeg");
      response.end(Buffer.from("fake-mp3-audio"));
      return;
    }
    response.writeHead(404).end(JSON.stringify({ error: "not found" }));
  });
  upstream.listen(0, "127.0.0.1");
  await once(upstream, "listening");
  const upstreamPort = upstream.address().port;
  upstreamBaseUrl = `http://127.0.0.1:${upstreamPort}`;

  addon = createAddonServer({
    env: {
      FLACDOWNLOADER_BASE_URL: upstreamBaseUrl,
      POLL_INTERVAL_MS: "0",
      MAX_POLLS: "2",
      PORT: "0",
    },
  });
  addon.listen(0, "127.0.0.1");
  await once(addon, "listening");
  addonBaseUrl = `http://127.0.0.1:${addon.address().port}`;
});

after(async () => {
  addon.close();
  upstream.close();
  await Promise.all([once(addon, "close"), once(upstream, "close")]);
});

test("serves health and an Eclipse-compatible manifest", async () => {
  const root = await fetch(`${addonBaseUrl}/`);
  assert.equal(root.status, 200);
  assert.deepEqual(await root.json(), {
    ok: true,
    service: "flacdownloader-eclipse-addon",
  });

  const health = await fetch(`${addonBaseUrl}/health`);
  assert.equal(health.status, 200);
  assert.deepEqual(await health.json(), { ok: true });

  const manifest = await fetch(`${addonBaseUrl}/manifest.json`);
  assert.equal(manifest.status, 200);
  assert.deepEqual(await manifest.json(), {
    id: "com.safizadeh74.flacdownloader",
    name: "FlacDownloader",
    version: "1.0.0",
    description: "Search and stream music through FlacDownloader",
    resources: ["search", "stream"],
    types: ["track"],
    contentType: "music",
  });
});

test("searches tracks and resolves a real upstream job link", async () => {
  const searchResponse = await fetch(`${addonBaseUrl}/search?q=test%20song`);
  assert.equal(searchResponse.status, 200);
  const { tracks } = await searchResponse.json();
  assert.equal(tracks.length, 1);
  assert.equal(tracks[0].title, "Test Song");
  assert.equal(tracks[0].artist, "Test Artist");
  assert.equal(tracks[0].duration, 201);
  assert.equal(upstreamRequests.search, 1);

  const streamPath = `${addonBaseUrl}/stream/${encodeURIComponent(tracks[0].id)}?quality=flac_192`;
  const [streamResponse, concurrentResponse] = await Promise.all([
    fetch(streamPath),
    fetch(streamPath),
  ]);
  assert.equal(streamResponse.status, 200);
  const stream = await streamResponse.json();
  assert.deepEqual(stream, {
    url: `${upstreamBaseUrl}/qobuz/files/track-123.flac?name=Test+Song.flac`,
    format: "flac",
    quality: "24-bit / 192 kHz",
  });
  assert.deepEqual(await concurrentResponse.json(), stream);
  const audio = await fetch(stream.url);
  assert.equal(audio.headers.get("content-type"), "audio/flac");
  assert.equal(await audio.text(), "fake-flac-audio");
  assert.equal(upstreamRequests.prepare, 1);
  assert.equal(upstreamRequests.queue, 1);
  assert.equal(upstreamRequests.jobs, 1);
});

test("supports MP3 quality with the corresponding upstream format", async () => {
  const tracks = (await (await fetch(`${addonBaseUrl}/search?q=test%20song`)).json()).tracks;
  const response = await fetch(`${addonBaseUrl}/stream/${tracks[0].id}?quality=mp3_320`);
  assert.equal(response.status, 200);
  const stream = await response.json();
  assert.equal(stream.format, "mp3");
  assert.equal(stream.quality, "320 kbps");
  assert.equal(new URL(stream.url).pathname, "/qobuz/files/track-123.mp3");
  assert.equal(queuedFormatId, 5);
});

test("rejects missing queries and invalid stream inputs", async () => {
  assert.equal((await fetch(`${addonBaseUrl}/search`)).status, 400);
  assert.equal((await fetch(`${addonBaseUrl}/stream/not-a-track`)).status, 400);
  const tracks = (await (await fetch(`${addonBaseUrl}/search?q=test%20song`)).json()).tracks;
  assert.equal(
    (await fetch(`${addonBaseUrl}/stream/${tracks[0].id}?quality=unknown`)).status,
    400,
  );
});

test("surfaces upstream search failures as gateway errors", async () => {
  searchStatus = 503;
  const response = await fetch(`${addonBaseUrl}/search?q=test%20song`);
  assert.equal(response.status, 502);
  assert.deepEqual(await response.json(), {
    error: "FlacDownloader returned HTTP 503",
  });
  searchStatus = 200;
});

test("stops polling after MAX_POLLS", async () => {
  const tracks = (await (await fetch(`${addonBaseUrl}/search?q=test%20song`)).json()).tracks;
  jobStatus = "processing";
  const previousPolls = upstreamRequests.jobs;
  const response = await fetch(`${addonBaseUrl}/stream/${tracks[0].id}`);
  assert.equal(response.status, 504);
  assert.equal((await response.json()).error, "Timed out waiting for the FlacDownloader job");
  assert.equal(upstreamRequests.jobs - previousPolls, 2);
  jobStatus = "done";
});
