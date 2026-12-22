"use strict";
// TEA Online: serve Render HTTP health checks without passing them to
// Godot's WebSocket-only server. WebSocket bytes are forwarded unchanged.
const http = require("http");
const net = require("net");
const {spawn} = require("child_process");

const port = Number(process.env.PORT || 10000);
if (!Number.isInteger(port) || port < 1 || port > 65535) {
  console.error("Invalid PORT");
  process.exit(1);
}
const gamePort = port === 24568 ? 24569 : 24568;
const gameBin = process.env.TEA_GODOT_BIN || "/usr/local/bin/godot";
const gamePack = process.env.TEA_GAME_PACK || "/app/TEA-Online.pck";
let game = null, ready = false, closing = false;
const sockets = new Set();
// Leave headroom for transient reconnects, but limit concurrent game sockets.
const gameSockets = new Set(), MAX_GAME_SOCKETS=16;
const server = http.createServer((req, res) => {
  // A normal GET/HEAD request is never sent to the WebSocket parser.
  const url = (req.url || "/").split("?")[0];
  const allowed = req.method === "GET" || req.method === "HEAD";
  const healthPath = url === "/" || url === "/health";
  const status = !allowed ? 405 : !healthPath ? 404 : ready ? 200 : 503;
  const body = status === 200 ? "TEA Online server ready\n"
    : status === 503 ? "TEA Online server starting\n"
    : status === 405 ? "Method not allowed\n" : "Not found\n";
  res.writeHead(status, {
    "Content-Type": "text/plain; charset=utf-8",
    "Content-Length": Buffer.byteLength(body),
    "Cache-Control": "no-store",
    "Connection": "close"
  });
  res.end(req.method === "HEAD" ? undefined : body);
});
server.on("connection", socket => {
  sockets.add(socket);
  socket.once("close", () => sockets.delete(socket));
});
function reject(socket, status, reason) {
  if (!socket.destroyed && socket.writable) {
    socket.end("HTTP/1.1 " + status + " " + reason +
      "\r\nConnection: close\r\nContent-Length: 0\r\n\r\n");
  } else socket.destroy();
}
server.on("upgrade", (req, socket, head) => {
  // Ignore malformed upgrades rather than creating noisy failed Godot peers.
  const h = req.headers;
  const key = h["sec-websocket-key"];
  const valid = req.method === "GET" &&
    String(h.upgrade || "").toLowerCase() === "websocket" &&
    String(h.connection || "").toLowerCase().split(",").map(s => s.trim()).includes("upgrade") &&
    h["sec-websocket-version"] === "13" &&
    typeof key === "string" && /^[A-Za-z0-9+/]{22}==$/.test(key) &&
    typeof h.host === "string" && h.host.length > 0;
  if (!valid) return reject(socket, 400, "Bad Request");
  if (!ready || closing) return reject(socket, 503, "Service Unavailable");
  if (gameSockets.size >= MAX_GAME_SOCKETS) return reject(socket, 503, "Room Busy");
  gameSockets.add(socket);
  socket.once("close", () => gameSockets.delete(socket));

  socket.pause();
  socket.setNoDelay(true);
  socket.setTimeout(0);
  const upstream = net.createConnection({host:"127.0.0.1", port:gamePort});
  upstream.setNoDelay(true);
  let connected = false;
  upstream.setTimeout(5000, () => upstream.destroy(new Error("Game connection timed out")));
  socket.once("error", () => upstream.destroy());
  socket.once("close", () => upstream.destroy());
  upstream.once("error", () => {
    if (!connected && !socket.destroyed) reject(socket, 502, "Bad Gateway");
    else socket.destroy();
  });
  upstream.once("close", () => {
    if (connected) socket.destroy();
  });
  upstream.once("connect", () => {
    connected = true;
    if (socket.destroyed) return upstream.destroy();
    upstream.setTimeout(0);
    // Reconstruct the original HTTP upgrade with all original headers,
    // including subprotocol and extension headers supplied by the client.
    let request = req.method + " " + req.url + " HTTP/" + req.httpVersion + "\r\n";
    for (let i=0; i<req.rawHeaders.length; i+=2) {
      request += req.rawHeaders[i] + ": " + req.rawHeaders[i+1] + "\r\n";
    }
    upstream.write(request + "\r\n");
    if (head.length) upstream.write(head);
    socket.pipe(upstream);
    upstream.pipe(socket);
    socket.resume();
  });
});
server.on("clientError", (err, socket) => {
  if (err.code === "ECONNRESET") socket.destroy();
  else reject(socket, 400, "Bad Request");
});
// Treat any Godot exit as a service failure; Render can restart the container.
function stop(code) {
  if (closing) return;
  closing = true;
  ready = false;
  server.close();
  for (const socket of sockets) socket.destroy();
  if (game && game.exitCode === null && game.signalCode === null) {
    game.kill("SIGTERM");
    const timer = setTimeout(() => {
      try { game.kill("SIGKILL"); } catch (_) {}
      process.exit(code);
    }, 5000);
    timer.unref();
    game.once("exit", () => process.exit(code));
  } else process.exit(code);
}
process.on("SIGTERM", () => stop(0));
process.on("SIGINT", () => stop(0));
server.on("error", err => {
  console.error("HTTP gateway:", err.message);
  stop(1);
});
server.listen(port, "0.0.0.0", () => {
  console.log("TEA_HTTP_LISTENING", port);
  game = spawn(gameBin, ["--headless", "--main-pack", gamePack, "--", "--ws-server"], {
    env: Object.assign({}, process.env, {PORT:String(gamePort)}),
    stdio:["ignore","pipe","pipe"],
    windowsHide:true
  });
  let tail = "";
  game.stdout.on("data", chunk => {
    process.stdout.write(chunk);
    if (ready) return;
    tail = (tail + chunk.toString("utf8")).slice(-4096);
    if (new RegExp("NET_DEDICATED_WS_READY\\s+" + gamePort + "(?:\\s|$)").test(tail)) {
      ready = true;
      console.log("TEA_HTTP_READY", port, "game backend", gamePort);
    }
  });
  game.stderr.on("data", chunk => process.stderr.write(chunk));
  game.once("error", err => {
    console.error("Unable to start Godot:", err.message);
    stop(1);
  });
  game.once("exit", (code, signal) => {
    ready = false;
    if (!closing) {
      console.error("Godot exited:", code, signal || "");
      stop(1);
    }
  });
});
