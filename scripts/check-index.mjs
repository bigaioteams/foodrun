import fs from "fs";
const h = fs.readFileSync("C:/Users/Administrator/foodrun/index.html", "utf8");
const blocks = [...h.matchAll(/<script>([\s\S]*?)<\/script>/g)].map((m) => m[1].trim()).filter(Boolean);
if (!blocks.length) throw new Error("no inline script");
const js = blocks.reduce((a, b) => (b.length > a.length ? b : a), "");
try {
  new Function(js);
  console.log("index.html script: OK");
} catch (e) {
  console.error("Syntax error:", e.message);
  process.exit(1);
}