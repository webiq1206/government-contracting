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


const p=await account.newPage();
p.setDefaultTimeout(8000);
for(const [k,css] of Object.entries({base:"",size:"@media(min-width:1024px){.workspace-queue{flex-basis:340px;max-width:340px}}",disableMotion:"*,*:before,*:after{transition:none!important;animation:none!important}",structural:"@media(min-width:1024px){[data-workspace-selected]{display:grid;grid-template-columns:340px minmax(0,1fr)} .workspace-queue{width:auto}}",constraint:"[data-workspace-selected]{min-width:0;max-width:100%;contain:inline-size;}"})){
 await p.setViewportSize({width:360,height:740});
 await p.goto(origin+"/contracts",{waitUntil:"networkidle"});
 if(css)await p.addStyleTag({content:css});
 await p.setViewportSize({width:640,height:450});
 await p.waitForTimeout(150);
 await p.setViewportSize({width:1366,height:768});
 const trace=await p.evaluate(async()=>{
  const start=performance.now(),a=[];let prev="";
  const layers=['[data-app-shell]','.page-main','.page-shell','[data-workspace-selected]','.workspace-queue','.workspace-detail'];
  for(let i=0;i<25;i++){
   await new Promise(r=>requestAnimationFrame(r));
   const v=[document.documentElement.scrollWidth-innerWidth,...layers.map(selector=>{const el=document.querySelector(selector),s=getComputedStyle(el);return [el.offsetLeft,el.clientWidth,s.flexBasis,s.overflowX,s.transitionProperty,s.transitionDuration]})];
   if(JSON.stringify(v)!==prev)a.push([i,performance.now()-start,v]);prev=JSON.stringify(v);
  }return a;
 });
 console.log("TRACE",k,JSON.stringify(trace));
}
await browser.close();tls.close();