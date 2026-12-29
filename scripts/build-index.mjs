import fs from "fs";

const transcript =
  "C:/Users/Administrator/.grok/agent-host-daemon/projects/C-Users-Administrator-foodrun/agent-transcripts/ff0a889f-448a-4ace-b6fe-1cceecdb3cff/ff0a889f-448a-4ace-b6fe-1cceecdb3cff.jsonl";
const line = fs.readFileSync(transcript, "utf8").split("\n")[0];
const j = JSON.parse(line);
let html = j.message.content.find((c) => c.type === "text").text;
const cut = html.indexOf("<!doctype");
if (cut >= 0) html = html.slice(cut);
const end = html.indexOf("</html>");
if (end >= 0) html = html.slice(0, end + 7);

html = html.replace(
  "<title>FoodRun",
  '<meta name="description" content="Pickup, delivery, and curbside from restaurants near you.">' +
    '<link rel="icon" href="favicon.svg" type="image/svg+xml"><title>FoodRun'
);

const cssInsert = `
  :root{--safe-bottom:env(safe-area-inset-bottom,0px)}
  main{padding-bottom:calc(130px + var(--safe-bottom))}
  @media (max-width:720px){
    .steps{display:flex;font-size:11px}
    .items{grid-template-columns:1fr;gap:10px}
    .item{flex-direction:row;gap:12px;padding:12px}
    .item .img{width:84px;height:84px;border-radius:12px;flex-shrink:0}
    .item .body{padding:0}
  }
  .mobcart{display:none;position:fixed;left:0;right:0;bottom:0;z-index:40;padding:10px 16px calc(10px + var(--safe-bottom));
    background:linear-gradient(transparent,rgba(11,14,20,.92) 40%)}
  .mobcart.on{display:block}
  .mobcart-inner{display:flex;gap:10px;align-items:center;background:var(--panel);border:1px solid var(--line);
    border-radius:16px;padding:8px 10px 8px 14px;box-shadow:var(--shadow)}
  .mobcart-info{flex:1;display:flex;align-items:center;gap:10px;background:none;border:0;text-align:left;font-size:14px;font-weight:600;color:inherit;cursor:pointer}
  .mobcart-cnt{background:var(--grad);color:#1a0d05;min-width:24px;height:24px;border-radius:8px;display:grid;place-items:center;font-size:12px;font-weight:800}
  .mobcart-cta{flex-shrink:0;padding:12px 18px;border-radius:12px;width:auto}
  @media (min-width:921px){.mobcart{display:none!important}}
  @media (max-width:920px){#toast{bottom:calc(96px + var(--safe-bottom))}}
`;
html = html.replace("</style>", cssInsert + "</style>");

const mob = `<div class="mobcart" id="mobcart">
  <div class="mobcart-inner">
    <button type="button" class="mobcart-info" id="mobcarttap"><span class="mobcart-cnt" id="mobcartcnt">0</span><span>Cart · <strong id="mobcartamt">$0.00</strong></span></button>
    <button type="button" class="btn mobcart-cta" id="mobreview" disabled>Checkout</button>
  </div>
</div>
`;
html = html.replace('<div id="toast"', mob + '<div id="toast"');

html = html.replace(
  "window.scrollTo({top:0});",
  'const _mob=$("#mobcart");if(_mob&&n!==4)_mob.classList.remove("on");window.scrollTo({top:0});'
);

html = html.replace(
  'rb.textContent=!ok&&sub>0&&sub<floor?`Add ${money(floor-sub)} more (min)`:!ok&&sub>cap?`Over ${money(cap)} cap`:"Review order";',
  `rb.textContent=!ok&&sub>0&&sub<floor?\`Add \${money(floor-sub)} more (min)\`:!ok&&sub>cap?\`Over \${money(cap)} cap\`:"Review order";
  const _mc=$("#mobcart");if(_mc){_mc.classList.toggle("on",qtyTotal>0&&!$("#s-shop").classList.contains("hidden"));$("#mobcartcnt").textContent=qtyTotal;$("#mobcartamt").textContent=money(rtot);const _mr=$("#mobreview");_mr.disabled=!ok;_mr.textContent=ok?"Checkout":rb.textContent;}`
);

html = html.replace(
  '$("#cartpill").onclick=()=>{if(!$("#s-shop").classList.contains("hidden"))$("#cartpanel").scrollIntoView({behavior:"smooth",block:"start"})};',
  `$("#cartpill").onclick=()=>{if(!$("#s-shop").classList.contains("hidden"))$("#cartpanel").scrollIntoView({behavior:"smooth",block:"start"})};
$("#mobcarttap").onclick=()=>$("#cartpanel").scrollIntoView({behavior:"smooth",block:"center"});
$("#mobreview").onclick=()=>$("#reviewbtn").click();`
);

html = html.replace(
  "keynote();\nsetStep(1);",
  `const _sz=localStorage.getItem("fr_zip");if(_sz)$("#zipin").value=_sz;
$("#zipin").addEventListener("change",()=>{const v=$("#zipin").value.trim();if(/^\\d{5}$/.test(v))localStorage.setItem("fr_zip",v);});
keynote();
setStep(1);`
);

fs.writeFileSync("C:/Users/Administrator/foodrun/index.html", html);
console.log("Wrote index.html", html.length, "chars");