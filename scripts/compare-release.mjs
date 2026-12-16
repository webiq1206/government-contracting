import { chromium } from "playwright";
import { readdirSync,readFileSync } from "node:fs";
import assert from "node:assert/strict";
const base = "http://127.0.0.1:3100";
const browser = await chromium.launch();
console.log("CHROMIUM",browser.version());
const routes=["/","/signup","/today","/communications","/outreach","/communications/history","/admin/health","/activity"];
for(const [width,height] of [[390,844],[1440,900]]){
 const ctx=await browser.newContext({viewport:{width,height},reducedMotion:"reduce"});
 await ctx.route("**/*",r=>new URL(r.request().url()).origin===base?r.continue():r.abort());
 const page=await ctx.newPage();
 await page.addInitScript(()=>{
   window.measurements={lcp:0,cls:0};
   new PerformanceObserver(list=>{for(const e of list.getEntries())window.measurements.lcp=e.startTime}).observe({type:"largest-contentful-paint",buffered:true});
   new PerformanceObserver(list=>{for(const e of list.getEntries())if(!e.hadRecentInput)window.measurements.cls+=e.value}).observe({type:"layout-shift",buffered:true});
 });
 for(const path of routes){
   if(path==="/today"){
     await page.goto(base+"/login");
     await page.getByLabel("Email",{exact:true}).fill("ui-owner@example.test");
     await page.getByLabel("Password",{exact:true}).fill("DisposableUiAudit123!");
     await page.getByRole("button",{name:"Sign in",exact:true}).click();
     await page.waitForURL("**/today",{waitUntil:"domcontentloaded"});
   }
   for(let i=0;i<11;i++){
    const res=await page.goto(base+path,{waitUntil:"networkidle"});
    assert.equal(res.status(),200);
    assert.equal(new URL(page.url()).pathname,path);
    const data=await page.evaluate(()=>{
      const nav=performance.getEntriesByType("navigation")[0];
      const resources=performance.getEntriesByType("resource");
      const box=document.querySelector(".bid-stage .bco-button")?.getBoundingClientRect();
      return [nav.responseStart, nav.domContentLoadedEventEnd,window.measurements.lcp,window.measurements.cls*1000,
        resources.reduce((sum,x)=>sum+x.transferSize,nav.transferSize),resources.length,
        resources.filter(x=>x.name.includes("/api/today/pulse")).length,box?.bottom??0].map(Math.round);
    });
    if(i>0)console.log("TIME",JSON.stringify([width,path,i,...data]));
    if(i===1&&["/","/today","/communications","/outreach"].includes(path)){
      const b64=(await page.screenshot({type:"jpeg",quality:55,animations:"disabled"})).toString("base64");
      for(let j=0;j<b64.length;j+=10000) console.log("VIEW",path,width,j,b64.slice(j,j+10000));
    }
   }
 }
 await ctx.close();
}
await browser.close();
const lib=readdirSync("lib",{recursive:true}).filter(p=>/\.tsx?$/.test(p));
const specs=readdirSync("tests",{recursive:true}).filter(p=>/\.test\.tsx?$/.test(p)).map(p=>[p,readFileSync("tests/"+p,"utf8")]);
for (const f of lib) {
 const file=readFileSync("lib/"+f,"utf8");
 const key="lib/"+f.replace(/\.tsx?$/,"");
 const count=re=>[...file.matchAll(re)].length;
 console.log("MODULE", JSON.stringify([f,file.split("\n").length,count(/\bexport /g),count(/\b(?:query|transaction|execute)\s*[<(]/g),count(/\b(?:fetch|guardedFetch)\(/g),specs.filter(([,s])=>s.includes(key)).length]));
}