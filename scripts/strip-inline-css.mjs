import fs from "fs";
const p = new URL("../index.html", import.meta.url);
let h = fs.readFileSync(p, "utf8");
h = h.replace(/<style>[\s\S]*?<\/style>\s*/i, "");
fs.writeFileSync(p, h);
console.log("Removed inline <style> from index.html");