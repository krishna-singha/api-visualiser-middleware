# api-visualizer

[![NPM Version](https://img.shields.io/npm/v/api-visualizer?color=blue&label=npm&style=flat)](https://www.npmjs.com/package/api-visualizer)
[![License](https://img.shields.io/npm/l/api-visualizer?color=green&style=flat)](LICENSE)
[![Node Version](https://img.shields.io/node/v/api-visualizer?style=flat)](https://nodejs.org)
[![JavaScript](https://img.shields.io/badge/JavaScript-supported-blue?style=flat)](https://developer.mozilla.org/en-US/docs/Web/JavaScript/)
[![TypeScript](https://img.shields.io/badge/TypeScript-supported-blue?style=flat)](https://www.typescriptlang.org/)
[![Dashboard](https://img.shields.io/badge/Dashboard-Open%20Live-green?style=flat)](https://api-visualizer-nine.vercel.app)
[![Made With ❤️](https://img.shields.io/badge/Made%20with-%E2%9D%A4-red?style=flat)](https://github.com/krishna-singha)

**api-visualizer** is a lightweight middleware that captures live API traffic from your local JavaScript or TypeScript server and streams it to a real-time WebSocket-based dashboard for inspection, debugging, and monitoring.

🔗 **Live Dashboard**: [API Visualizer App](https://api-visualizer-nine.vercel.app)

---

## 📚 Table of Contents

- [Installation](#installation)
- [Usage (Express Example)](#usage-express-example)
- [Options](#options)
- [Real-Time Dashboard](#real-time-dashboard)
- [Captured Data Format](#captured-data-format)
- [Use Cases](#use-cases)
- [License](#license)
- [Author](#author)

---

## Installation

Install the middleware using npm:

```bash
npm install api-visualizer
```

---

## Usage (Express Example)

1. **Register** at the dashboard:  
   👉 [api-visualizer.vercel.app](https://api-visualizer-nine.vercel.app)

2. **Generate an API Key** after logging in.

3. **Add the middleware to your Express server:**

```ts
import express from "express";

//-------- IMPORT API COMPONENTS --------
import { connectToTunnel, tunnelMiddleware } from "api-visualizer";

// ------- CONNECT TO THE TUNNEL WITH YOUR API KEY ---------
// 🔑 Keep the key out of code, e.g. in a .env file
connectToTunnel(process.env.API_VISUALIZER_KEY);

const app = express();

// -------- ATTACH THE MIDDLEWARE (before body parsers) -------
app.use(tunnelMiddleware);

app.use(express.json());
app.use(express.urlencoded({ extended: true }));

app.post("/api", (req, res) => {
  res.json({ message: "Received", body: req.body });
});

app.listen(3000, () => {
  console.log("Server running at http://localhost:3000");
});
```

> **Multipart uploads:** the middleware doesn't parse `multipart/form-data` itself. Use a parser like [multer](https://www.npmjs.com/package/multer) on your routes and the logged body will show its fields and file names.

---

## Options

`connectToTunnel(key, options?)` accepts:

| Option | Default | Description |
|---|---|---|
| `url` | hosted server | Tunnel server URL, e.g. `http://localhost:8000` for a self-hosted server |
| `redactHeaders` | `authorization`, `proxy-authorization`, `cookie`, `set-cookie`, `x-api-key`, `x-auth-token`, `x-access-token` | Header values replaced with `[REDACTED]`. Replaces the defaults; `[]` disables |
| `redactKeys` | `password`, `passwd`, `secret`, `token`, `apikey`, `authorization`, `cardnumber`, `cvv` | Body keys containing these words (case, `-` and `_` ignored) are replaced with `[REDACTED]`. Replaces the defaults; `[]` disables |
| `maxBodySize` | `102400` (100 KB) | Max bytes captured per request/response body |

```ts
connectToTunnel(process.env.API_VISUALIZER_KEY, {
  redactKeys: ["password", "token", "ssn"],
  maxBodySize: 50 * 1024,
});
```

Bodies over `maxBodySize` are truncated (JSON is replaced with a size note, since cut JSON can't be redacted). Compressed and binary responses are logged as `[binary N bytes]`.

---

## Real-Time Dashboard

Visualize API traffic from your local server in real time:  
👉 [API Visualizer App](https://api-visualizer-nine.vercel.app)

---

## Captured Data Format

Sample structure of the captured API request and response data:

```json
{
  "method": "PATCH",
  "fullUrl": "http://localhost:3000/?key=value%2312",
  "route": "/",
  "queryParams": { "key": "value#12" },
  "duration": 7,
  "timestamp": 1751218377927,
  "size": { "request": 53, "response": 100, "total": 153 },
  "status": 200,
  "request": {
    "headers": {
      "authorization": "Basic [REDACTED]",
      "content-type": "application/javascript"
    },
    "body": "const a = 4, b = 3;\nconst c = a + b;\nconsole.log(c); ",
    "contentType": "javascript"
  },
  "response": {
    "statusCode": 200,
    "body": {
      "message": "Test PATCH successful",
      "data": "const a = 4, b = 3;\nconst c = a + b;\nconsole.log(c); "
    },
    "contentType": "json"
  },
  "authorization": {
    "hasAuthHeader": true,
    "authType": "basic",
    "parsed": null
  },
  "meta": {
    "ip": "127.0.0.1",
    "protocol": "http",
    "httpVersion": "1.1",
    "deviceType": "desktop"
  }
}
```

---

## Use Cases

- Inspect and debug API requests/responses live
- Monitor local backend traffic during development

---

## License

[MIT](LICENSE) © 2025 Krishna Singha

---

## Author

[Krishna Singha](https://github.com/krishna-singha) [(krishnasingha.dev@gmail.com)](mailto:krishnasingha.dev@gmail.com)
