// Stand-in for Google Drive's direct download host (files shared with "anyone
// with the link"). Start the app with FETCH_PDF_DRIVE_BASE=http://localhost:54330.
//   node tests/e2e/fake-drive.mjs <id>=<file.pdf> [<id>=<file.pdf> ...]
// An unknown id answers like a private file: an HTML sign-in page.
import { createServer } from "node:http";
import { readFileSync } from "node:fs";

const files = new Map(process.argv.slice(2).map((a) => a.split("=")));
const hits = [];
createServer((req, res) => {
  const url = new URL(req.url, "http://x");
  if (url.pathname === "/__hits") return res.end(JSON.stringify(hits));
  const id = url.searchParams.get("id");
  hits.push(`${url.pathname}?id=${id}&export=${url.searchParams.get("export")}`);
  const file = files.get(id);
  if (url.pathname !== "/download" || !file) {
    res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
    return res.end("<html><title>Sign in</title></html>");
  }
  const bytes = readFileSync(file);
  res.writeHead(200, { "content-type": "application/octet-stream", "content-length": bytes.length, "content-disposition": 'attachment; filename="paper.pdf"' });
  res.end(bytes);
}).listen(54330, () => console.log("fake drive on :54330"));
