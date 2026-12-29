import fs from "fs";
const h = fs.readFileSync("C:/Users/Administrator/foodrun/index.html", "utf8");
const m = h.match(/<script>\s*[\s\S]*?<\/script>/);
if (!m) throw new Error("no script");
const js = m[0].replace(/<\/?script>/g, "");
try {
  new Function(js);
  console.log("index.html script: OK");
} catch (e) {
  console.error("Syntax error:", e.message);
  process.exit(1);
}