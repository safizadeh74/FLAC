const QUALITY_PRESETS = Object.freeze({
  flac_192: { formatId: 27, format: "flac", quality: "24-bit / 192 kHz" },
  flac_96: { formatId: 7, format: "flac", quality: "24-bit / 96 kHz" },
  flac_44: { formatId: 6, format: "flac", quality: "16-bit / 44.1 kHz" },
  mp3_320: { formatId: 5, format: "mp3", quality: "320 kbps" },
});

const REQUEST_TIMEOUT_MS = 15_000;
const QOBUZ_HOST = /(^|\.)qobuz\.com$/i;

export class UpstreamError extends Error {
  constructor(message, { timeout = false } = {}) {
    super(message);
    this.name = "UpstreamError";
    this.timeout = timeout;
  }
}

export class FlacDownloader {
  constructor({
    baseUrl = "https://flacdownloader.com",
    pollIntervalMs = 1000,
    maxPolls = 120,
    fetchImpl = globalThis.fetch,
    requestTimeoutMs = REQUEST_TIMEOUT_MS,
  } = {}) {
    const parsedBaseUrl = new URL(baseUrl);
    if (!["http:", "https:"].includes(parsedBaseUrl.protocol)) {
      throw new Error("FLACDOWNLOADER_BASE_URL must use HTTP or HTTPS");
    }
    if (!Number.isInteger(pollIntervalMs) || pollIntervalMs < 0) {
      throw new Error("POLL_INTERVAL_MS must be a non-negative integer");
    }
    if (!Number.isInteger(maxPolls) || maxPolls < 1) {
      throw new Error("MAX_POLLS must be a positive integer");
    }
    if (typeof fetchImpl !== "function") {
      throw new Error("This Node.js version must provide global fetch");
    }

    this.baseUrl = parsedBaseUrl.origin;
    this.pollIntervalMs = pollIntervalMs;
    this.maxPolls = maxPolls;
    this.fetchImpl = fetchImpl;
    this.requestTimeoutMs = requestTimeoutMs;
  }

  async search(query) {
    const url = new URL("/api/qobuz/search", this.baseUrl);
    url.search = new URLSearchParams({ q: query, offset: "0", limit: "100" });
    const response = await this.#requestJson(url);
    if (!Array.isArray(response.tracks)) {
      throw new UpstreamError("Search response did not contain a tracks array");
    }

    return response.tracks.flatMap((track) => {
      const sourceUrl = validQobuzUrl(track?.url);
      if (!sourceUrl || typeof track.title !== "string" || !track.title.trim()) {
        return [];
      }
      const artist = typeof track.artist === "string"
        ? track.artist
        : track.artist?.name;
      const duration = Number.isFinite(track.durationMs)
        ? Math.max(0, Math.round(track.durationMs / 1000))
        : Number.isFinite(track.duration) ? Math.max(0, track.duration) : 0;

      return [{
        id: encodeTrackId({ url: sourceUrl, title: track.title, artist: artist || "" }),
        title: track.title,
        artist: artist || "",
        album: typeof track.album === "string" ? track.album : track.album?.title || "",
        duration,
        artworkURL: track.cover || track.album?.cover || undefined,
        isrc: typeof track.isrc === "string" ? track.isrc : undefined,
        format: "flac",
      }];
    });
  }

  async resolve(track, quality) {
    const preset = QUALITY_PRESETS[quality];
    if (!preset) {
      throw new RangeError(`Unsupported quality preset: ${quality}`);
    }

    const prepared = await this.#requestJson(new URL("/prepare", this.baseUrl));
    if (typeof prepared.t !== "string" || !prepared.t) {
      throw new UpstreamError("Prepare response did not contain a download token");
    }

    const queued = await this.#requestJson(
      new URL("/api/qobuz/queue", this.baseUrl),
      {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "X-DL-Token": prepared.t,
        },
        body: JSON.stringify({
          url: track.url,
          title: track.title,
          artist: track.artist,
          formatId: preset.formatId,
        }),
      },
    );
    if (typeof queued.id !== "string" && typeof queued.id !== "number") {
      throw new UpstreamError("Queue response did not contain a job ID");
    }

    const jobId = String(queued.id);
    for (let poll = 0; poll < this.maxPolls; poll += 1) {
      if (poll > 0 && this.pollIntervalMs > 0) {
        await delay(this.pollIntervalMs);
      }
      const jobUrl = new URL(
        `/api/qobuz/jobs/${encodeURIComponent(jobId)}`,
        this.baseUrl,
      );
      const job = await this.#requestJson(jobUrl);

      if (job.status === "done") {
        if (
          typeof job.file !== "string" ||
          !job.file ||
          job.file === "." ||
          job.file === ".." ||
          /[/\\]/.test(job.file)
        ) {
          throw new UpstreamError("Completed job did not contain a valid file name");
        }
        const fileUrl = new URL(
          `/qobuz/files/${encodeURIComponent(job.file)}`,
          this.baseUrl,
        );
        if (typeof job.pretty_name === "string" && job.pretty_name) {
          fileUrl.searchParams.set("name", job.pretty_name);
        }
        return {
          url: fileUrl.toString(),
          format: preset.format,
          quality: preset.quality,
        };
      }
      if (job.status === "error") {
        throw new UpstreamError("FlacDownloader reported that the download job failed");
      }
    }

    throw new UpstreamError("Timed out waiting for the FlacDownloader job", {
      timeout: true,
    });
  }

  async #requestJson(url, options = {}) {
    let response;
    try {
      response = await this.fetchImpl(url, {
        ...options,
        headers: {
          referer: `${this.baseUrl}/`,
          ...options.headers,
        },
        signal: AbortSignal.timeout(this.requestTimeoutMs),
      });
    } catch (error) {
      throw new UpstreamError(
        error?.name === "TimeoutError" || error?.name === "AbortError"
          ? "FlacDownloader request timed out"
          : "Could not connect to FlacDownloader",
        { timeout: error?.name === "TimeoutError" || error?.name === "AbortError" },
      );
    }

    if (!response.ok) {
      throw new UpstreamError(`FlacDownloader returned HTTP ${response.status}`);
    }
    try {
      const data = await response.json();
      if (!data || typeof data !== "object" || Array.isArray(data)) {
        throw new Error("JSON response was not an object");
      }
      return data;
    } catch {
      throw new UpstreamError("FlacDownloader returned invalid JSON");
    }
  }
}

export function decodeTrackId(id) {
  if (typeof id !== "string" || !/^[A-Za-z0-9_-]+$/.test(id)) {
    return null;
  }
  try {
    const track = JSON.parse(Buffer.from(id, "base64url").toString("utf8"));
    const url = validQobuzUrl(track?.url);
    if (!url || typeof track.title !== "string" || typeof track.artist !== "string") {
      return null;
    }
    return { url, title: track.title, artist: track.artist };
  } catch {
    return null;
  }
}

function encodeTrackId(track) {
  return Buffer.from(JSON.stringify(track)).toString("base64url");
}

function validQobuzUrl(value) {
  if (typeof value !== "string") return null;
  try {
    const url = new URL(value);
    return url.protocol === "https:" && QOBUZ_HOST.test(url.hostname)
      ? url.toString()
      : null;
  } catch {
    return null;
  }
}

function delay(milliseconds) {
  return new Promise((resolve) => setTimeout(resolve, milliseconds));
}

export { QUALITY_PRESETS };
