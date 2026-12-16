// Run on the isolated browser fixture server only. The captures never use real accounts.
import { chromium, firefox, webkit } from "playwright";
import { readdirSync } from "node:fs";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import https from "node:https";
import http from "node:http";
// Exercise production Secure session cookies on WebKit using a disposable loopback TLS endpoint.
const origin = "https://127.0.0.1:3443";
const tls = https.createServer({key: readFileSync("/tmp/ui-fixture.key"), cert: readFileSync("/tmp/ui-fixture.crt")}, (req,res)=>{
  const upstream=http.request({host:"127.0.0.1",port:3100,path:req.url,method:req.method,
    headers:{...req.headers,"x-forwarded-proto":"https","x-forwarded-host":"127.0.0.1:3443"}}, reply=>{
    res.writeHead(reply.statusCode,reply.headers);
    reply.pipe(res);
  });
  upstream.on("error",()=>res.writeHead(502).end());
  req.pipe(upstream);
});
await new Promise(resolve=>tls.listen(3443,"127.0.0.1",resolve));
tls.unref();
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
    const context = await browser.newContext({ reducedMotion: "reduce", ignoreHTTPSErrors:true });
    await context.route("**/*",r => {
      const dest=new URL(r.request().url());
      if (dest.origin === origin) return r.continue();
      if (r.request().isNavigationRequest()) console.log("BLOCKED",dest.origin,dest.pathname);
      return r.abort();
    });
    const p = await context.newPage();
    p.setDefaultTimeout(20000);
    p.on("pageerror",err=>issues.push([engine.name(), "pageerror",err.message.slice(0,180)]));
    for (const path of pages) {
      try {
        let res;
        if (path === "/today") {
          await p.goto(origin+"/login",{waitUntil:"networkidle"});
          await p.getByLabel("Email",{exact:true}).fill("ui-owner@example.test");
          await p.getByLabel("Password",{exact:true}).fill("DisposableUiAudit123!");
          // Observe the real redirect without reloading a hydrating application.
          const landed=p.waitForResponse(r=>r.request().isNavigationRequest() && new URL(r.url()).pathname==="/today");
          await p.getByRole("button",{name:"Sign in",exact:true}).click();
          res=await landed;
          await p.waitForURL("**/today",{waitUntil:"networkidle"});
        } else {
          res=await p.goto(origin+path,{waitUntil:"networkidle"});
        }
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
        if(path==="/signup"){
          await p.setViewportSize({width:390,height:844});
          await p.getByLabel("Your name",{exact:true}).fill("Test Operator");
          await p.getByLabel("Company name",{exact:true}).fill("Sample Works");
          await p.getByRole("button",{name:"Continue",exact:true}).click();
          await p.getByText("Test Operator · Sample Works",{exact:true}).waitFor();
          const pw=p.locator("#password");
          await pw.fill("short");
          await pw.press("Tab");
          await p.getByText("Enter a password with at least 10 characters.").waitFor();
          await p.getByLabel("Work email",{exact:true}).fill("visitor@example.test");
          await p.locator("#email").press("Tab");
          await p.reload({waitUntil:"networkidle"});
          await p.getByText("Test Operator · Sample Works",{exact:true}).waitFor();
          assert.equal(await pw.inputValue(),"");
          assert.equal(await p.locator("#email").inputValue(),"visitor@example.test");
          await p.getByRole("button",{name:"Edit company"}).click();
          assert.equal(await p.locator('input[name="companyName"]').inputValue(),"Sample Works");
        }
        if(path==="/today"){
          await p.locator(".focused-today a[href*='waiting_on_others']").click();
          await p.waitForURL("**/today?due=waiting_on_others#queue",{waitUntil:"networkidle"});
          await p.locator("[data-today-details][open] #queue").waitFor({state:"attached"});
        }
        if(path==="/communications/history"){
          await p.getByLabel("Outcome").selectOption("accepted");
          assert.equal(await p.getByLabel("Outcome").inputValue(),"accepted");
          await p.getByRole("button",{name:"Search",exact:true}).click();
          await p.getByText("Clear search filters",{exact:true}).waitFor();
          await p.waitForLoadState("networkidle");
          assert.equal(new URL(p.url()).searchParams.get("status"),"accepted");
          await p.getByText("Clear search filters",{exact:true}).click();
          await p.waitForURL(url=>!url.searchParams.has("status"),{waitUntil:"networkidle"});
          await p.getByText("Clear search filters",{exact:true}).waitFor({state:"detached"});
        }
        await p.waitForLoadState("networkidle");
      } catch(error) {
        issues.push([engine.name(),path,p.url().slice(0,90),String(error).slice(0,300)]);
      }
    }
    // Keep the list and detail panes side by side on the first desktop
    // frame. A delayed measurement alone hides a transient full-width list.
    const contracts = await context.newPage();
    await contracts.setViewportSize({ width: 640, height: 450 });
    const response = await contracts.goto(origin + "/contracts", {waitUntil:"networkidle"});
    assert.equal(response.status(), 200);
    assert.equal(new URL(contracts.url()).pathname, "/contracts");
    await contracts.locator(".workspace-queue").waitFor({state:"visible"});
    await contracts.setViewportSize({ width: 1366, height: 768 });
    const frames = await contracts.evaluate(async () => {
      const samples = [];
      for (let i = 0; i < 6; i++) {
        await new Promise(resolve => requestAnimationFrame(resolve));
        const rail = document.querySelector(".workspace-queue");
        samples.push([document.documentElement.scrollWidth - innerWidth,
          rail.clientWidth, document.querySelector(".workspace-detail").clientWidth]);
      }
      return samples;
    });
    console.log("CONTRACT_RESIZE",engine.name(),JSON.stringify(frames));
    if (frames.some(([over,rail,detail])=>over>1 || rail<1 || rail>400 || detail<300))
      issues.push([engine.name(),"/contracts","resize",frames]);
    await contracts.close();
    // Use real Tab actions so native scroll and the sticky header or bottom
    // navigation settle before checking focus. Do not activate any controls.
    const demoIds = JSON.parse(readFileSync("/tmp/ui-fixtures.json", "utf8"));
    for (const [url, width, height] of [
      ["/sitemap",1440,900],
      ["/opportunity/"+demoIds.opportunity,390,844],
    ]) {
      const view = await context.newPage();
      await view.setViewportSize({width,height});
      const result = await view.goto(origin+url, {waitUntil:"networkidle"});
      assert.equal(result.status(),200);
      assert.equal(new URL(view.url()).pathname,url);
      const seen = new Set();
      const obscured = [];
      for (let i=0; i<110; i++) {
        await view.keyboard.press("Tab");
        const check = await view.evaluate(async () => {
          await new Promise(done=>requestAnimationFrame(()=>requestAnimationFrame(done)));
          const target = document.activeElement;
          if (!target || target===document.body) return null;
          const rect = target.getBoundingClientRect();
          const x = rect.left + rect.width/2, y = rect.top + rect.height/2;
          const cover = document.elementFromPoint(x,y);
          let hidden = false;
          if (cover && !target.contains(cover) && !cover.contains(target)) {
            for(let node = cover; node && !node.contains(target); node=node.parentElement) {
              if (["fixed","sticky"].includes(getComputedStyle(node).position)) {
                hidden = true;
                break;
              }
            }
          }
          return [Array.from(document.querySelectorAll("*")).indexOf(target), hidden,
            target.tagName, Math.round(y)];
        });
        if(!check || seen.has(check[0])) break;
        seen.add(check[0]);
        if(check[1])obscured.push(check.slice(2));
      }
      const key = width===390 ? "opportunity" : "sitemap";
      console.log("FOCUS_CHECK",engine.name(),key,seen.size,JSON.stringify(obscured));
      if (seen.size<2 || obscured.length) issues.push([engine.name(),key,"focus",seen.size,obscured]);
      await view.close();
    }

    for (const [from,to] of Object.entries({"/admin":"/admin/accounts","/automation":"/agents","/email-log":"/communications","/opportunities":"/pipeline","/settings":"/settings/profile"})) {
      const aliasPage=await context.newPage();
      aliasPage.on("pageerror",err=>issues.push([engine.name(),from,err.message.slice(0,150)]));
      aliasPage.on("request",request=>{
        const url=new URL(request.url());
        if(url.pathname==="/api/guide/pulse" && url.searchParams.get("path")===from)issues.push([engine.name(),from,"redundant guide request"]);
      });
      await aliasPage.goto(origin+from,{waitUntil:"networkidle"});
      await aliasPage.waitForURL(url=>url.pathname===to,{waitUntil:"networkidle"});
      console.log("ALIAS",engine.name(),from,to);
      await aliasPage.close();
    }
  } finally {await browser.close();}
}
tls.close();
console.log("REVIEW",JSON.stringify(issues));
assert.equal(issues.length,0);
