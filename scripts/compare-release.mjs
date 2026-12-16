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

const engine=process.argv[2], browser=await chromium.launch({channel:engine});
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


let failed=0;
for(const {file,route} of routes.sort((a,b)=>a.route.localeCompare(b.route))){
 if(route!=="/contracts")continue;const p=await (file.includes("(dash)")||file.includes("(account)")?account:guest).newPage();
 const errors=[];p.on('pageerror',e=>errors.push(e.name));
 const gaps=[];
 try{
  const r=await p.goto(origin+resolve(route),{waitUntil:"networkidle",timeout:30000});
  for(const [width,height] of [[360,740],[640,450],[1366,768],[1280,720],[1152,864],[1536,900],[1366,768]]){
    await p.setViewportSize({width,height});
    const x=await p.evaluate(async()=>{await new Promise(a=>requestAnimationFrame(()=>requestAnimationFrame(a)));return document.documentElement.scrollWidth-window.innerWidth;});
    await p.waitForTimeout(650);
    const details=await p.evaluate(()=>[document.documentElement.scrollWidth-window.innerWidth,[...document.querySelectorAll('body *')].filter(el=>el.getBoundingClientRect().right>innerWidth+2&&el.clientWidth>0).slice(0,15).map(el=>[el.tagName,el.className?.toString().slice(0,140),el.getBoundingClientRect().x,el.clientWidth,el.scrollWidth,el.textContent.slice(0,38)]),[...document.querySelectorAll('body *')].filter(el=>el.scrollWidth>el.clientWidth+1&&el.clientWidth>0).slice(0,15).map(el=>[el.tagName,el.className?.toString().slice(0,75),el.clientWidth,el.scrollWidth,getComputedStyle(el).overflowX])]);console.log("DETAIL",JSON.stringify([width,x,details]));
  }
  const bad=r.status()>=400||errors.length||gaps.length||!await p.locator("body").innerText();
  if(bad)failed++;
  console.log("BRAND",JSON.stringify([route,r.status(),gaps,errors,!!bad]));
 }catch(e){console.log("INTERRUPTED",route,e.name);failed++}
 await p.close().catch(()=>{});
}
await browser.close();tls.close();
console.log("REVIEW",failed);
assert.equal(failed,0);