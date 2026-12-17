import http from "node:http";
import net from "node:net";
import { Readable } from "node:stream";
import type { Express } from "express";

export interface WorkerAdapterOptions {
  app: Express;
}

/**
 * High-performance, zero-overhead Web Standard <-> Express Request/Response Adapter.
 * Converts Cloudflare Worker fetch requests into Express-compatible Node streams
 * and serializes Express responses directly into Web Standard Response objects.
 */
export async function dispatchToExpress(
  app: Express,
  request: Request
): Promise<Response> {
  const url = new URL(request.url);
  const clientIp = request.headers.get("cf-connecting-ip") || "127.0.0.1";

  // Let route body parsers read the stream and enforce their own byte limits.
  const reqStream = request.body
    ? Readable.fromWeb(request.body as import("node:stream/web").ReadableStream)
    : Readable.from([]);

  // Mock TCP Socket for Node HTTP compatibility
  const mockSocket: any = new net.Socket();
  Object.defineProperty(mockSocket, "remoteAddress", {
    value: clientIp,
    configurable: true,
    writable: true,
  });
  Object.defineProperty(mockSocket, "remotePort", {
    value: 443,
    configurable: true,
    writable: true,
  });
  Object.defineProperty(mockSocket, "localAddress", {
    value: "127.0.0.1",
    configurable: true,
    writable: true,
  });
  Object.defineProperty(mockSocket, "localPort", {
    value: 443,
    configurable: true,
    writable: true,
  });
  mockSocket.encrypted = url.protocol === "https:";
  mockSocket.destroy = () => {};

  const req: any = Object.assign(reqStream, {
    method: request.method,
    url: url.pathname + url.search,
    originalUrl: url.pathname + url.search,
    headers: {},
    rawHeaders: [],
    httpVersion: "1.1",
    httpVersionMajor: 1,
    httpVersionMinor: 1,
    socket: mockSocket,
    connection: mockSocket,
    ip: clientIp,
    ips: [clientIp],
    protocol: url.protocol.replace(":", ""),
    secure: url.protocol === "https:",
    hostname: url.hostname,
  });

  request.headers.forEach((val, key) => {
    const lowerKey = key.toLowerCase();
    req.headers[lowerKey] = val;
    req.rawHeaders.push(key, val);
  });
  req.headers.host = url.host;
  req.headers["x-forwarded-for"] = clientIp;
  req.headers["x-forwarded-host"] = url.host;
  req.headers["x-forwarded-proto"] = url.protocol.slice(0, -1);

  // Cloudflare Workers handles response compression at the edge; Express compression
  // corrupts mocked ServerResponse streams >1KB when Content-Encoding headers aren't flushed.
  req.headers["x-no-compression"] = "1";

  // Express body parsers use these headers to detect a streaming request body.
  if (request.body && !req.headers["content-length"]) {
    req.headers["transfer-encoding"] = "chunked";
  }

  return new Promise<Response>((resolve, reject) => {
    const res: any = new http.ServerResponse(req);
    const bodyChunks: Buffer[] = [];

    // Intercept written response body chunks
    res.write = function (chunk: any, encoding?: any, cb?: any): boolean {
      if (chunk) {
        bodyChunks.push(
          Buffer.isBuffer(chunk)
            ? chunk
            : Buffer.from(chunk, typeof encoding === "string" ? encoding : undefined)
        );
      }
      if (typeof encoding === "function") encoding();
      if (typeof cb === "function") cb();
      return true;
    };

    // Finalize response and construct Web Standard Response
    res.end = function (chunk?: any, encoding?: any, cb?: any) {
      if (this.finished) return this;
      if (chunk) {
        bodyChunks.push(
          Buffer.isBuffer(chunk)
            ? chunk
            : Buffer.from(chunk, typeof encoding === "string" ? encoding : undefined)
        );
      }
      if (typeof encoding === "function") encoding();
      if (typeof cb === "function") cb();

      this.finished = true;
      (this as any)._header = true;
      Object.defineProperty(this, "headersSent", {
        value: true,
        configurable: true,
        writable: true,
      });
      this.emit("finish");

      const responseHeaders = new Headers();
      const rawHeaders = res.getHeaders();
      for (const [k, v] of Object.entries(rawHeaders)) {
        if (Array.isArray(v)) {
          for (const item of v) {
            responseHeaders.append(k, String(item));
          }
        } else if (v !== undefined) {
          responseHeaders.set(k, String(v));
        }
      }

      const canSendBody = request.method !== "HEAD" && ![204, 205, 304].includes(res.statusCode);
      const body = canSendBody && bodyChunks.length > 0 ? Buffer.concat(bodyChunks) : null;
      resolve(
        new Response(body && body.length > 0 ? body : null, {
          status: res.statusCode || 200,
          statusText: res.statusMessage || "OK",
          headers: responseHeaders,
        })
      );
      return this;
    };

    res.on("error", (err: any) => {
      console.error("[WorkerAdapter] ServerResponse error:", err);
      reject(err);
    });

    try {
      (app as any)(req, res, (err: any) => {
        if (err) {
          reject(err);
        } else if (!res.finished) {
          res.statusCode = 404;
          res.end(JSON.stringify({ success: false, ok: false, error: "Not Found" }));
        }
      });
    } catch (err) {
      reject(err);
    }
  });
}
