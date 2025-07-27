import { io, Socket } from "socket.io-client";
import { Request, Response, NextFunction } from "express";
import crypto from "crypto";
import getRawBody from "raw-body";
import * as Busboy from "busboy";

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
    raw?: string;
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

export function connectToTunnel(key: string) {
  apiKey = key;

  socket = io(TUNNEL_URL, {
    query: {
      apiKey,
      type: "agent",
    },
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

  socket.on("connect_error", (err) => {
    console.error("WebSocket connection error:", err.message);
  });
}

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

// --- Custom Body Parser ---
function customBodyParser(req: Request, res: Response, next: NextFunction) {
  const contentType = req.headers["content-type"] || "";

  if (contentType.startsWith("multipart/form-data")) {
    const busboy = new (Busboy as any)({ headers: req.headers });
    const fields: Record<string, string> = {};
    const files: { name: string; type: "file" }[] = [];

    busboy.on("field", (name: string, value: string) => {
      fields[name] = value;
    });

    busboy.on("file", (name: string, file: any, info: any) => {
      files.push({ name: info.filename, type: "file" });
      file.resume();
    });

    busboy.on("finish", () => {
      (req as any).body = { fields, files };
      next();
    });

    req.pipe(busboy);
  } else {
    getRawBody(req)
      .then((buf) => {
        const text = buf.toString("utf8");
        try {
          (req as any).body = JSON.parse(text);
        } catch {
          (req as any).body = text;
        }
        next();
      })
      .catch(next);
  }
}

// --- Middleware ---
export const tunnelMiddleware = function (req: Request, res: Response, outerNext: NextFunction) {
  customBodyParser(req, res, () => {
    const start = Date.now();
    const chunks: Buffer[] = [];

    const originalWrite = res.write.bind(res);
    const originalEnd = res.end.bind(res);

    res.write = function (chunk: any, ...args: any[]) {
      if (chunk) chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
      return originalWrite(chunk, ...args);
    };

    res.end = function (chunk?: any, ...args: any[]) {
      if (chunk) chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
      return originalEnd(chunk, ...args);
    };

    res.on("finish", () => {
      const duration = Date.now() - start;

      let ip = req.ip || req.socket.remoteAddress || "";
      if (ip === "::1" || ip === "::ffff:127.0.0.1") ip = "127.0.0.1";
      else if (ip.startsWith("::ffff:")) ip = ip.replace("::ffff:", "");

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
          raw: Buffer.from(JSON.stringify((req as any).body || null)).toString("base64"),
        },
        res: {
          headers: res.getHeaders(),
          body: Buffer.concat(chunks).toString(),
        },
      };

      if (socket?.connected) {
        try {
          const encrypted = encryptJSON(log, apiKey);
          socket.emit("log", { data: encrypted });
        } catch (err) {
          console.error("Failed to emit encrypted log:", err);
        }
      }
    });

    outerNext();
  });
};
