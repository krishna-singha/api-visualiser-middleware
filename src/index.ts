import { io, Socket } from "socket.io-client";
import { Request, Response, NextFunction } from "express";
import crypto from "crypto";

// --- Types ---
interface LogPayload {
  ip: string;
  method: string;
  status: number;
  url: string;
  clientPort?: number;
  duration: number;
  timestamp: number;
  req: {
    headers: Record<string, any>;
    body: any;
  };
  res: {
    headers: Record<string, any>;
    body: string;
  };
}

// --- Socket Management ---
let socket: Socket | null = null;
let connected = false;
let apiKey = "";

const TUNNEL_URL = "https://api-visualizer-cdyu.onrender.com";

interface TunnelOptions {
  url?: string;
  redactHeaders?: string[];
  redactKeys?: string[];
  maxBodySize?: number;
}

const REDACTED = "[REDACTED]";
const normalizeKey = (k: string) => k.toLowerCase().replace(/[-_]/g, "");

const config = {
  redactHeaders: ["authorization", "proxy-authorization", "cookie", "set-cookie", "x-api-key", "x-auth-token", "x-access-token"],
  redactKeys: ["password", "passwd", "secret", "token", "apikey", "authorization", "cardnumber", "cvv"],
  maxBodySize: 100 * 1024,
};

export function connectToTunnel(key: string | undefined, options: TunnelOptions = {}) {
  if (!key) {
    console.error("API visualizer: no API key provided, logging disabled");
    return;
  }
  apiKey = key;
  if (options.redactHeaders) config.redactHeaders = options.redactHeaders.map((h) => h.toLowerCase());
  if (options.redactKeys) config.redactKeys = options.redactKeys.map(normalizeKey);
  if (options.maxBodySize) config.maxBodySize = options.maxBodySize;

  socket = io(options.url || TUNNEL_URL, {
    auth: { apiKey },
    query: { type: "agent" },
    transports: ["websocket"],
    reconnection: true,
    reconnectionDelay: 5000,
  });

  socket.on("connect", () => {
    connected = true;
    console.log("Connected to API visualizer");
  });

  socket.on("disconnect", () => {
    connected = false;
    console.warn("Disconnected from API visualizer");
  });

  // Key regenerated while connected; server disconnects right after
  socket.on("auth_error", ({ code }: { code: string }) => {
    console.error(`API visualizer: ${AUTH_MESSAGES[code] || code}`);
  });

  socket.on("connect_error", (err) => {
    const code = (err as Error & { data?: { code?: string } }).data?.code;
    console.error(`API visualizer: ${(code && AUTH_MESSAGES[code]) || `connection error: ${err.message}`}`);
  });
}

const AUTH_MESSAGES: Record<string, string> = {
  INVALID_KEY_FORMAT: "invalid API key format. Copy the full key (avz-...) from the dashboard.",
  KEY_NOT_FOUND: "API key not found. It's wrong or was regenerated; copy your current key from the dashboard.",
  KEY_REVOKED: "API key was regenerated. Update your key to the new one from the dashboard.",
};

// --- Encryption ---
function encryptJSON(data: any, secret: string): string {
  const iv = crypto.randomBytes(12);
  const key = crypto.createHash("sha256").update(secret).digest();
  const cipher = crypto.createCipheriv("aes-256-gcm", key, iv);

  const json = JSON.stringify(data);
  let encrypted = cipher.update(json, "utf8");
  encrypted = Buffer.concat([encrypted, cipher.final()]);
  const authTag = cipher.getAuthTag();

  return `${iv.toString("base64")}:${authTag.toString("base64")}:${encrypted.toString("base64")}`;
}

// --- Redaction / Size limits ---
function maskHeader(name: string, value: any): any {
  if (Array.isArray(value)) return value.map((v) => maskHeader(name, v));
  const str = String(value);
  if (name === "cookie") return str.split(";").map((c) => `${c.split("=")[0].trim()}=${REDACTED}`).join("; ");
  if (name === "set-cookie") return `${str.split("=")[0]}=${REDACTED}`;
  if (name.endsWith("authorization")) {
    const [scheme, credentials] = str.split(" ");
    return credentials ? `${scheme} ${REDACTED}` : REDACTED;
  }
  return REDACTED;
}

// Returns a copy, never mutates app's headers
function redactHeaders(headers: Record<string, any>) {
  const out: Record<string, any> = {};
  for (const [name, value] of Object.entries(headers)) {
    const lower = name.toLowerCase();
    out[name] = config.redactHeaders.includes(lower) ? maskHeader(lower, value) : value;
  }
  return out;
}

// Substring match, so "access_token", "newPassword" also match
function redactBody(value: any, depth = 0): any {
  if (Buffer.isBuffer(value)) return `[binary ${value.length} bytes]`;
  if (!value || typeof value !== "object") return value;
  if (depth > 10) return "[max depth]";
  if (Array.isArray(value)) return value.map((v) => redactBody(v, depth + 1));

  const out: Record<string, any> = {};
  for (const [k, v] of Object.entries(value)) {
    const key = normalizeKey(k);
    out[k] = config.redactKeys.some((r) => key.includes(r)) ? REDACTED : redactBody(v, depth + 1);
  }
  return out;
}

function capReqBody(body: any) {
  if (body == null) return body;
  const text = typeof body === "string" ? body : JSON.stringify(body);
  const size = Buffer.byteLength(text);
  if (size <= config.maxBodySize) return body;
  return `${text.slice(0, config.maxBodySize)}...[truncated, ${size} bytes total]`;
}

function getResBody(res: Response, chunks: Buffer[], total: number): string {
  if (total === 0) return "";
  const type = String(res.getHeader("content-type") || "");
  const encoding = String(res.getHeader("content-encoding") || "identity");

  // Compressed / binary bytes are unreadable as text
  if (encoding !== "identity" || /^(image|audio|video)\/|octet-stream|pdf|zip/.test(type)) {
    return `[binary ${total} bytes]`;
  }

  const isJson = type.includes("json");
  // Truncated JSON can't be parsed to redact, so don't send it
  if (total > config.maxBodySize) {
    return isJson ? `[JSON too large: ${total} bytes]` : `${Buffer.concat(chunks).toString()}...[truncated, ${total} bytes total]`;
  }

  const text = Buffer.concat(chunks).toString();
  if (isJson) {
    try {
      return JSON.stringify(redactBody(JSON.parse(text)));
    } catch {
      // invalid JSON, send as-is
    }
  }
  return text;
}

// --- Middleware ---
export const tunnelMiddleware = function (req: Request, res: Response, next: NextFunction) {
  attachLogger(req, res, next);
};

// Multipart: read what downstream parser (e.g. multer) put on req
function getReqBody(req: Request) {
  const r = req as any;
  const contentType = req.headers["content-type"] || "";
  if (!contentType.startsWith("multipart/form-data")) return r.body || null;

  const uploaded: any[] = r.file
    ? [r.file]
    : Array.isArray(r.files)
    ? r.files
    : Object.values(r.files || {}).flat();

  return {
    fields: r.body || {},
    files: uploaded.map((f) => ({ name: f.originalname, type: "file" })),
  };
}

// --- Internal Logging Attach ---
function attachLogger(req: Request, res: Response, next: NextFunction) {
  const start = Date.now();
  const chunks: Buffer[] = [];
  let captured = 0;
  let total = 0;

  const originalWrite = res.write.bind(res);
  const originalEnd = res.end.bind(res);

  // Keep at most maxBodySize bytes, count the rest
  const capture = (chunk: any, encoding?: any) => {
    if (!chunk || typeof chunk === "function") return; // res.end(cb)
    try {
      const buf = Buffer.isBuffer(chunk)
        ? chunk
        : typeof chunk === "string"
        ? Buffer.from(chunk, typeof encoding === "string" ? (encoding as BufferEncoding) : "utf8")
        : Buffer.from(chunk);
      total += buf.length;
      if (captured < config.maxBodySize) {
        const part = buf.subarray(0, config.maxBodySize - captured);
        chunks.push(part);
        captured += part.length;
      }
    } catch {
      // never break the app's response
    }
  };

  res.write = function (chunk: any, ...args: any[]) {
    capture(chunk, args[0]);
    return originalWrite(chunk, ...args);
  };

  res.end = function (chunk?: any, ...args: any[]) {
    capture(chunk, args[0]);
    return originalEnd(chunk, ...args);
  };

  res.on("finish", () => {
    if (!socket?.connected) return;

    // A throw here would crash the host app, so guard everything
    try {
      const duration = Date.now() - start;

      let ip = req.ip || req.socket.remoteAddress || "";
      if (ip === "::1" || ip === "::ffff:127.0.0.1") ip = "127.0.0.1";
      else if (ip.startsWith("::ffff:")) ip = ip.replace("::ffff:", "");

      const log: LogPayload = {
        ip,
        method: req.method,
        status: res.statusCode,
        url: req.originalUrl,
        clientPort: req.socket.remotePort,
        duration,
        timestamp: Date.now(),
        req: {
          headers: redactHeaders(req.headers),
          body: capReqBody(redactBody(getReqBody(req))),
        },
        res: {
          headers: redactHeaders(res.getHeaders()),
          body: getResBody(res, chunks, total),
        },
      };

      socket.emit("log", { data: encryptJSON(log, apiKey) });
    } catch (err) {
      console.error("Failed to emit encrypted log:", err);
    }
  });

  next();
}
