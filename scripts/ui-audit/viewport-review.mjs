// Run on the isolated browser fixture server only. The captures never use real accounts.
import { chromium, firefox, webkit } from "playwright";
import { readdirSync } from "node:fs";
import assert from "node:assert/strict";
const origin = "http://127.0.0.1:3100";
const widths = [[320,568],[360,640],[390,844],[430,932],[768,1024],[844,390],[1024,768],[1280,720],[1440,900],[1920,1080],[2560,1080]];
const pages = ["/","/signup","/today","/admin/health","/communications/history","/activity","/outreach","/communications"];
const issues = [];
for (const dir of ["app","components","lib","worker","tests"]) {
  const files = readdirSync(dir,{recursive:true}).filter(name => /\.[cm]?[jt]sx?$/.test(name));
  console.log("SOURCE",dir,files.length);
  for(let i=0; i<files.length; i+=100) console.log("FILES",dir,JSON.stringify(files.slice(i,i+100)));
}
for (const engine of [chromium, firefox, webkit]) {
  const browser = await engine.launch();
  console.log("BROWSER",engine.name(),browser.version());
  try {
    const context = await browser.newContext({ reducedMotion: "reduce" });
    await context.route("**/*",r => new URL(r.request().url()).origin === origin ? r.continue() : r.abort());
    const p = await context.newPage();
    p.setDefaultTimeout(12000);
    p.on("pageerror",err=>issues.push([engine.name(), "pageerror",err.message.slice(0,180)]));
    for (const path of pages) {
      try {
        if (path === "/today") {
          await p.goto(origin+"/login");
          await p.getByLabel("Email",{exact:true}).fill("ui-owner@example.test");
          await p.getByLabel("Password",{exact:true}).fill("DisposableUiAudit123!");
          await p.getByRole("button",{name:"Sign in",exact:true}).click();
          await p.waitForURL("**/today",{waitUntil:"domcontentloaded"});
        }
        const res = await p.goto(origin+path,{waitUntil:"networkidle"});
        assert.equal(res.status(),200);
        assert.equal(new URL(p.url()).pathname,path);
        const geometry=[];
        for(const [width,height] of widths) {
          await p.setViewportSize({width,height});
          await p.evaluate(async()=>{await document.fonts.ready;await new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r)));});
          const m=await p.evaluate(()=>{
            const box = document.querySelector(".bid-stage .bco-button")?.getBoundingClientRect();
            const nav = performance.getEntriesByType("navigation")[0];
            return [document.documentElement.scrollWidth-innerWidth,box?Math.ceil(box.bottom):null,
              Math.round(nav.responseStart),Math.round(nav.domContentLoadedEventEnd),nav.transferSize];
          });
          geometry.push([width,height,...m]);
          if (m[0]>1 || (path==="/" && height>=568 && (!m[1] || m[1]>height))) issues.push([engine.name(),path,width,height,m]);
          if(engine===chromium && [390,1440].includes(width)) {
            const image=await p.screenshot({type:"jpeg",quality:60,animations:"disabled"});
            const b64=image.toString("base64");
            for(let i=0;i<b64.length;i+=10000) console.log("VIEW",path,width,i,b64.slice(i,i+10000));
          }
        }
        console.log("GEOMETRY",engine.name(),path,JSON.stringify(geometry));
        if(path==="/"){
          const sample=p.locator(".bid-preview");
          for(const [stage,check] of [["Quotes","Flooring"],["Review","Final price"],["Match","Site visit available"]]) {
            await sample.getByRole("button",{name:stage,exact:true}).click();
            await sample.getByLabel(check).check();
            assert.match(await sample.innerText(),/3 of 3/);
            await sample.getByLabel(check).uncheck();
            assert.match(await sample.innerText(),/2 of 3/);
          }
        }
        if(path==="/today"){
          await p.locator(".focused-today a[href*='waiting_on_others']").click();
          await p.waitForURL("**/today?due=waiting_on_others#queue");
          await p.locator("[data-today-details][open] #queue").waitFor({state:"attached"});
        }
        if(path==="/communications/history"){
          await p.getByLabel("Outcome").selectOption("accepted");
          await p.getByRole("button",{name:"Search",exact:true}).click();
          await p.waitForURL(/status=accepted/);
          await p.getByText("Clear search filters",{exact:true}).click();
          await p.waitForURL(url=>!url.searchParams.has("status"));
        }
      } catch(error) {
        issues.push([engine.name(),path,String(error).slice(0,300)]);
      }
    }
  } finally {await browser.close();}
}
console.log("REVIEW",JSON.stringify(issues));
assert.equal(issues.length,0);
