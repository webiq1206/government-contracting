// Public, read-only smoke test. No cookies or secrets from users. Do not send events.
import {chromium} from "playwright";
import assert from "node:assert/strict";
const phase="tab";
const origin="https://brostco.com";
const paths=["/","/about","/ai","/compare","/contact","/contract-opportunities","/contract-opportunities/cleaning","/contract-opportunities/construction","/contract-opportunities/it-services","/demo","/get-started","/platform","/pricing-guide","/privacy","/resources","/resources/boise-government-bids","/resources/government-bid-no-bid-checklist","/resources/idaho-government-construction-bids","/resources/idaho-government-contracts","/resources/idaho-janitorial-government-contracts","/resources/idaho-procurement-sources","/resources/proposal-compliance-matrix","/resources/sam-gov-opportunity-search","/resources/subcontractor-quote-request-checklist","/security","/signup","/sitemap","/subcontractors","/terms","/tools","/tools/bid-no-bid","/tools/capability-statement","/tools/compliance-matrix","/login","/forgot-password","/reset-password","/invite"];
const browser=await chromium.launch();
const context=await browser.newContext({viewport:{width:390,height:844},reducedMotion:"reduce"});
const p=await context.newPage();
p.setDefaultTimeout(15000);
let clarity=0,ga=0,errors=0,bad=0;
await context.route("**/*",async r=>{
 const u=new URL(r.request().url());
 if(u.hostname.endsWith(".clarity.ms"))clarity++;
 if(u.hostname.includes("googletagmanager"))ga++;
 if(u.origin===origin && ["GET","HEAD"].includes(r.request().method()) && r.request().resourceType()!=="media")return r.continue();
 return r.abort();
});
p.on("pageerror",()=>errors++);
console.log("SMOKE",phase,browser.version(),paths.length);
for(const path of paths) {
  assert(path.startsWith("/") && !path.startsWith("//"));
  try {
    clarity=ga=errors=0;
    const res=await p.goto(origin+path,{waitUntil:"networkidle",timeout:35000});
    const data=await p.evaluate(()=>{
      const n=performance.getEntriesByType("navigation")[0];
      const a=Array.from(document.querySelectorAll("a[href]"));
      const g=document.querySelector(".bid-stage .bco-button")?.getBoundingClientRect();
      return [location.pathname,document.title,document.querySelectorAll("h1").length,
        document.querySelector("link[rel=canonical]")?.href||"",document.querySelector("meta[name=robots]")?.content||"",
        a.length,document.querySelectorAll("img:not([alt])").length,
        document.documentElement.scrollWidth-innerWidth,Math.round(n.responseStart),Math.round(n.domContentLoadedEventEnd),
        Math.round(g?.bottom||0), document.body.innerText.includes("BrostCo reads solicitations"),document.querySelectorAll('script[src*="clarity.ms/tag/"]').length,
        document.querySelectorAll("script[type='application/ld+json']").length];
    });
    let overflow=[];
    for(const [width,height] of [[320,568],[820,1180],[1440,900],[844,390],[2560,1080]]) {
      await p.setViewportSize({width,height});
      await p.evaluate(()=>new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r))));
      if(await p.evaluate(()=>document.documentElement.scrollWidth>innerWidth+1))overflow.push(width);
    }
    console.log("LIVE",JSON.stringify([path,res.status(),...data,clarity,ga,errors,overflow]));
    if(res.status()>=400 || errors || data[7]>1 || overflow.length)bad++;
    if([403,429].includes(res.status()))break;
    await p.setViewportSize({width:390,height:844});
  } catch(e) { bad++;console.log("INTERRUPTED",path,e.name); }
}
for(const path of ["/today","/admin/health","/communications/history","/settings/integrations"]){
  const res=await p.goto(origin+path,{waitUntil:"domcontentloaded"});
  const target=new URL(p.url());
  console.log("ACCESS",path,res.status(),target.pathname,target.searchParams.get("next")===path);
  if(target.pathname!=="/login")bad++;
}
await p.goto(origin+"/",{waitUntil:"networkidle"});
const newCopy=await p.getByText("BrostCo reads solicitations",{exact:false}).first().isVisible();
console.log("NEW_COPY",newCopy); const style=await p.evaluate(()=>getComputedStyle(document.querySelector("main")||document.body).transitionProperty); console.log("PRIVACY reduced-motion transition",style); if(style!=="none")bad++;
if(!newCopy)bad++;
const panel=p.locator('[aria-label="Optional analytics"]');
await panel.getByRole("button",{name:"Decline",exact:true}).click();
await p.reload({waitUntil:"networkidle"});
assert.equal(await p.locator('script[src*="clarity.ms/tag/"]').count(),0);
console.log("PRIVACY declined and reloaded");
await p.getByRole("button",{name:"Analytics preferences",exact:true}).first().click();
await panel.getByRole("button",{name:"Allow analytics",exact:true}).click();
await p.locator("script#microsoft-clarity").waitFor({state:"attached"});
assert.equal(await p.locator("script#microsoft-clarity").count(),1);
console.log("PRIVACY single grant");
for(const path of ["/signup","/contact","/login","/tools/capability-statement","/today"]){
 await p.goto(origin+path,{waitUntil:"networkidle"});
 assert.equal(await p.locator('script[src*="clarity.ms/tag/"]').count(),0);
 console.log("PRIVACY excluded",path);
}
await p.goto(origin+"/",{waitUntil:"networkidle"});
const b=await p.getByRole("button",{name:"Analytics preferences",exact:true}).first();
await b.click();
await panel.getByRole("button",{name:"Decline",exact:true}).click();
await p.waitForLoadState("networkidle");
await p.locator('script[src*="clarity.ms/tag/"]').waitFor({state:"detached"});
console.log("PRIVACY withdrawal");
await p.setViewportSize({width:1440,height:900});
await p.goto(origin+"/sitemap",{waitUntil:"networkidle"});
const seen=new Set();
let found=false,blocked=0,styled=0;
for(let i=0;i<115;i++){
 await p.keyboard.press("Tab");
 const result=await p.evaluate(async()=>{
   await new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r)));
   const e=document.activeElement;
   if(!e||e===document.body)return null;
   const rect=e.getBoundingClientRect();
   const hit=document.elementFromPoint(rect.left+rect.width/2,rect.top+rect.height/2);
   const style=getComputedStyle(e);
   return [Array.from(document.querySelectorAll('*')).indexOf(e),e.innerText?.includes("Getting started"),!!hit&&!hit.contains(e)&&!e.contains(hit),style.scrollMarginTop,style.scrollMarginBottom];
 });
 if(!result||seen.has(result[0]))break;
 seen.add(result[0]);
 if(result[1])found=true;
 if(result[2])blocked++;
 if(result[3]==="108px"&&result[4]==="90px")styled++;
}
console.log("PRIVACY Sitemap keyboard",seen.size,found,blocked,styled);
if(!found||blocked>0||styled===0)bad++;
await browser.close();
console.log("LIVE_FAILURES",bad);
assert.equal(bad,0);
