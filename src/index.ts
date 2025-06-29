import WebSocket from "ws";
import { Request, Response, NextFunction } from "express";
import crypto from "crypto";
import getRawBody from "raw-body";
import Busboy from "busboy";

let ws: WebSocket | null = null;
let connected = false;
let tunnelUrl = "";
let apiKey = "";

export function connectToTunnel(key: string, url: string) {
  apiKey = key;
  tunnelUrl = url;

  const fullUrl = `${tunnelUrl}?apiKey=${apiKey}`;
  ws = new WebSocket(fullUrl);

  ws.on("open", () => {
    connected = true;
    console.log(`[live-api-agent] Connected to ${fullUrl}`);
  });

  ws.on("close", () => {
    connected = false;
    console.warn("[live-api-agent] Disconnected. Retrying in 5s...");
    setTimeout(() => connectToTunnel(apiKey, tunnelUrl), 5000);
  });

  ws.on("error", (err) => {
    console.error("[live-api-agent] WebSocket error:", err.message);
  });
}

// AES-256 encryption helper
function encryptJSON(data: any, secret: string): string {
  const iv = crypto.randomBytes(12); // 12 bytes for GCM
  const key = crypto.createHash("sha256").update(secret).digest(); // 32 bytes
  const cipher = crypto.createCipheriv("aes-256-gcm", key, iv);

  const json = JSON.stringify(data);
  let encrypted = cipher.update(json, "utf8");
  encrypted = Buffer.concat([encrypted, cipher.final()]);

  const authTag = cipher.getAuthTag();

  return `${iv.toString("base64")}:${authTag.toString(
    "base64"
  )}:${encrypted.toString("base64")}`;
}

// Body parser for raw, JSON, and multipart
function customBodyParser(req: Request, res: Response, next: NextFunction) {
  const contentType = req.headers["content-type"] || "";

  if (contentType.startsWith("multipart/form-data")) {
    const busboy = Busboy({ headers: req.headers });
    const fields: Record<string, string> = {};
    const files: { name: string; type: "file" }[] = [];

    busboy.on("field", (name, value) => {
      fields[name] = value;
    });

    busboy.on("file", (name, file, info) => {
      const { filename } = info;
      files.push({ name: filename, type: "file" });
      file.resume();
    });

    busboy.on("finish", () => {
      req.body = { fields, files };
      next();
    });

    req.pipe(busboy);
  } else if (
    contentType.includes("application/json") ||
    contentType.startsWith("text/")
  ) {
    getRawBody(req)
      .then((buf) => {
        const text = buf.toString("utf8");
        try {
          req.body = JSON.parse(text);
        } catch {
          req.body = text;
        }
        next();
      })
      .catch(next);
  } else {
    getRawBody(req)
      .then((buf) => {
        req.body = buf.toString("utf8");
        next();
      })
      .catch(next);
  }
}

export function tunnelMiddleware() {
  return function (req: Request, res: Response, outerNext: NextFunction) {
    customBodyParser(req, res, () => {
      const start = Date.now();
      const chunks: Buffer[] = [];

      const oldWrite = res.write;
      const oldEnd = res.end;

      res.write = function (chunk: any) {
        if (chunk) chunks.push(Buffer.from(chunk));
        return oldWrite.apply(res, arguments as any);
      };

      res.end = function (chunk?: any) {
        if (chunk) chunks.push(Buffer.from(chunk));
        return oldEnd.apply(res, arguments as any);
      };

      res.on("finish", () => {
        const duration = Date.now() - start;

        let ip = req.ip || req.socket.remoteAddress || "";
        if (ip === "::1" || ip === "::ffff:127.0.0.1") ip = "127.0.0.1";
        else if (ip.startsWith("::ffff:")) ip = ip.replace("::ffff:", "");

        const responseBody = Buffer.concat(chunks).toString();
        const requestBodyString = JSON.stringify((req as any).body || null);
        const requestBodyBase64 = Buffer.from(requestBodyString).toString("base64");

        const log = {
          ip,
          method: req.method,
          status: res.statusCode,
          url: req.originalUrl,
          clientPort: req.socket.remotePort,
          duration,
          timestamp: Date.now(),
          req: {
            headers: req.headers,
            body: (req as any).body || null,
            raw: requestBodyBase64,
          },
          res: {
            headers: res.getHeaders(),
            body: responseBody,
          },
        };

        if (ws && ws.readyState === WebSocket.OPEN) {
          try {
            const encrypted = encryptJSON(log, apiKey);
            ws.send(JSON.stringify({ data: encrypted }));
            console.log(
              `[live-api-agent] 🔐 Encrypted log sent: ${req.method} ${req.originalUrl} (${duration}ms)`
            );
          } catch (err) {
            console.error(
              "[live-api-agent] ❌ Failed to send encrypted log:",
              err
            );
          }
        }
      });

      outerNext();
    });
  };
}
