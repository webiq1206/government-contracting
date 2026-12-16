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
import { join } from "node:path";
const ids=JSON.parse(readFileSync('/tmp/ui-fixtures.json','utf8'));
function walk(dir) {return readdirSync(dir,{withFileTypes:true}).flatMap(e=>e.isDirectory()?walk(join(dir,e.name)):e.name==='page.tsx'?[join(dir,e.name)]:[]);}
const routes=walk('app').map(file=>({file,route:'/'+file.split('/').slice(1,-1).filter(s=>!s.startsWith('(')).join('/')})).filter(x=>!x.route.startsWith('/theme-qa'));
function resolve(route) {
  if (route === '/outreach/[id]') return `/outreach/${ids.evidenceMail}`;
  if (route === '/communications/compose') return `/communications/compose?sub=${ids.sub}&project=${ids.opportunity}&trade=Electrical`;
  return route.replace('/opportunity/[id]',`/opportunity/${ids.opportunity}`).replace('/subs/[id]',`/subs/${ids.sub}`).replace('/contracts/[id]',`/contracts/${ids.contract}`).replace('/admin/accounts/[id]',`/admin/accounts/${ids.org}`).replace('[token]',ids.vendorToken);
}

const engine=process.argv[2], browser=await ({webkit,chromium,firefox})[engine].launch();
console.log("ENGINE",engine,browser.version());
const settings={ignoreHTTPSErrors:true,viewport:{width:390,height:844},reducedMotion:"reduce"};
const account=await browser.newContext(settings),guest=await browser.newContext(settings);
for (const c of [account,guest]) await c.route("**/*",r=>new URL(r.request().url()).origin===origin?r.continue():r.abort());
const privatePage=await account.newPage(),publicPage=await guest.newPage();
await privatePage.goto(origin+"/login",{waitUntil:"networkidle"});
await privatePage.getByLabel("Email",{exact:true}).fill("ui-owner@example.test");
await privatePage.getByLabel("Password",{exact:true}).fill("DisposableUiAudit123!");
await privatePage.getByRole("button",{name:"Sign in",exact:true}).click();
await privatePage.waitForURL("**/today",{waitUntil:"networkidle"});
let failures=0;
for (const {route,file} of routes.sort((a,b)=>a.route.localeCompare(b.route))){
 const reserved=file.includes("(dash)")||file.includes("(account)");
 const p=await (reserved?account:guest).newPage();
 let errors=0;
 const onError=(e)=>{errors++;console.log("PAGE_NOTE",route,e.name,String(e.message).slice(0,160))};
 p.on("pageerror",onError);
 try{
  const response=await p.goto(origin+resolve(route),{waitUntil:"networkidle",timeout:45000});
  const sizes=[];
  for(const [width,height] of [[1440,900],[1024,768],[820,1180],[844,390],[360,640],[320,568],[390,844]]){
   await p.setViewportSize({width,height});
   await p.evaluate(async()=>{await document.fonts.ready;await new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r)))});
   sizes.push(await p.evaluate(()=>document.documentElement.scrollWidth-innerWidth));
  }
  const data=await p.evaluate(()=>[...document.querySelectorAll("input,textarea,select,button,summary,a[href],[role=button],[role=tab]")].filter(el=>el.getClientRects().length&&!el.closest("[inert]")&&getComputedStyle(el).visibility!=="hidden").map(el=>{
   const b=el.getBoundingClientRect();
   const n=el.getAttribute("aria-label")||el.title||el.textContent?.trim()?.slice(0,74)||el.labels?.[0]?.innerText||el.innerText||el.title||el.getAttribute("placeholder")||el.id||el.getAttribute("name")||el.querySelector("img")?.alt||"";
   return [el.tagName,n.trim().replace(/\s+/g," ").slice(0,74),Math.round(b.width),Math.round(b.height),!!el.disabled];
  }));
  let issues=[];
  if(engine==="chromium"){
    await p.addScriptTag({path:"node_modules/axe-core/axe.min.js"});
    issues=await p.evaluate(async()=> (await axe.run(document,{runOnly:{type:"tag",values:["wcag2a","wcag2aa","wcag21a","wcag21aa","wcag22aa"]}})).violations.map(v=>[v.id,v.nodes.length,v.nodes[0].target.join(" ").slice(0,100)]));
    for(let i=0;i<data.length;i+=45)console.log("CONTROLS",JSON.stringify([route,data.slice(i,i+45)]));
  }
  if(["/admin","/automation","/email-log","/opportunities","/settings"].includes(route))console.log("ALIAS",route,new URL(p.url()).pathname);
  const bounced=reserved&&new URL(p.url()).pathname==="/login";
  console.log("RENDER",JSON.stringify([route,response.status(),sizes,data.length,errors,bounced,issues]));
  if(response.status()>=400||Math.max(...sizes)>1||errors||bounced)failures++;
 }catch(e){failures++;console.log("INTERRUPTED",route,e.name,String(e.message).slice(0,94))}
 p.off("pageerror",onError);
 await p.close().catch(()=>{});
}
await browser.close();
tls.close();
console.log("FINDINGS",failures);
assert.equal(failures,0);
