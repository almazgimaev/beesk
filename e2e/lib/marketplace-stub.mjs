// Empty community-marketplace catalog on loopback, so the isolated host never reaches the real catalog over HTTPS.
import { createServer } from "node:http";
const port = Number(process.argv[2]);
createServer((_req, res) => {
  res.writeHead(200, { "content-type": "application/json" });
  res.end(JSON.stringify({ schemaVersion: 2, name: "bb-community", displayName: "Scratch catalog", plugins: [] }));
}).listen(port, "127.0.0.1");
