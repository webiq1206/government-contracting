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
for (const wide of [true,false]) for(const variant of ["base","padding","margin","focus"]) {
for(const {file,route} of routes.filter(x=>["/sitemap","/opportunity/[id]"].includes(x.route))){
 const p=await (file.includes("(dash)")||file.includes("(account)")?account:guest).newPage();
 const errors=[];p.on('pageerror',e=>errors.push(e.name));
 const gaps=[];
 try{
  await p.setViewportSize(wide?{width:1440,height:900}:{width:390,height:844});
  const r=await p.goto(origin+resolve(route),{waitUntil:"networkidle",timeout:30000});
  if (variant!=="base") await p.addStyleTag({content: variant==="padding"?"html,body,main,[data-app-shell]{scroll-padding-block:108px 90px!important}":variant==="margin"?"a:focus-visible,button:focus-visible,summary:focus-visible,[tabindex]:focus-visible{scroll-margin-block:108px 90px!important}":""});
if(variant==="focus") await p.evaluate(()=>document.addEventListener("focusin",e=>requestAnimationFrame(()=>{
 const el=e.target;if(!el.matches(':focus-visible')||el!==document.activeElement)return;
 const b=el.getBoundingClientRect(), h=document.elementFromPoint(b.x+b.width/2,b.y+b.height/2);
 if(!h||el.contains(h)||h.contains(el))return;
 let x=h;while(x&&getComputedStyle(x).position!=='fixed'&&getComputedStyle(x).position!=='sticky')x=x.parentElement;
 if(x&&!x.contains(el))el.scrollIntoView({block:"center",inline:"nearest",behavior:"instant"});
})));
  const limit=await p.evaluate(()=>Math.min(400,15+document.querySelectorAll('a[href],button,input,textarea,select,summary,[tabindex],[contenteditable],video').length));
  const seen=new Set(), offscreen=[], dims=[], hidden=[];let reason="cap", turns=0;
  for (;turns<limit;turns++) {
   await p.keyboard.press('Tab');
   const result=await p.evaluate(async()=>{
     await new Promise(a=>requestAnimationFrame(()=>requestAnimationFrame(a)));
     const el=document.activeElement;
     if(!el||el===document.body)return null;
     const box=el.getBoundingClientRect(), css=getComputedStyle(el);
     const key=Array.prototype.indexOf.call(document.querySelectorAll("*"),el);
     const center=document.elementFromPoint(Math.min(window.innerWidth-1,Math.max(0,box.left+box.width/2)), Math.min(window.innerHeight-1,Math.max(0,box.top+box.height/2)));
     const label=(el.getAttribute('aria-label')||el.getAttribute("placeholder")||el.innerText||el.getAttribute('name')||'').replace(/\s+/g," ").trim().slice(0,60);
     let ancestor=center, blocker=null;
     while(ancestor){if(["fixed","sticky"].includes(getComputedStyle(ancestor).position)){blocker=[ancestor.tagName,String(ancestor.className).slice(0,75),Math.round(ancestor.getBoundingClientRect().height)];break;}ancestor=ancestor.parentElement;}
     return [key,el.tagName,label,box.right<=0||box.left>=innerWidth||box.bottom<=0||box.top>=innerHeight,box.width<1||box.height<1||css.opacity==="0",!!center&&!el.contains(center)&&!center.contains(el),Math.round(box.top),Math.round(box.height),center?.tagName, String(center?.className).slice(0,68),blocker]
   });
   if(!result){reason="body";break}
   if(seen.has(result[0])){reason="repeat";break}
   seen.add(result[0]);
   if(result[3])offscreen.push(result);
   if(result[4])dims.push(result);
   if(result[5]&&!result[3]&&!result[4]){
      hidden.push(result);
      const later=await p.evaluate(async()=>{await new Promise(a=>setTimeout(a,300));const e=document.activeElement,b=e.getBoundingClientRect(),h=document.elementFromPoint(b.x+b.width/2,b.y+b.height/2);return [Math.round(b.top),!!h&&!e.contains(h)&&!h.contains(e)]});
      console.log("DETAIL",JSON.stringify([route,wide,variant,result,later]));
    }
  }
  for(const [width,height] of wide?[[2560,1080],[1920,1080],[1024,768],[768,1024],[1280,800]]:[[412,915],[430,932],[932,430],[568,320],[320,568]]){
   await p.setViewportSize({width,height});
   const x=await p.evaluate(async()=>{await new Promise(a=>requestAnimationFrame(()=>requestAnimationFrame(a)));return document.documentElement.scrollWidth-window.innerWidth;});
   if(x>1)gaps.push([width,x]);
  }
  const zoom=await p.evaluate(async()=>{const html=document.documentElement;const font=parseFloat(getComputedStyle(html).fontSize);html.style.setProperty("font-size",font*2+"px","important");await new Promise(a=>requestAnimationFrame(()=>requestAnimationFrame(a)));return Math.max(0,html.scrollWidth-innerWidth);});
  console.log("KEY",JSON.stringify([wide,variant,route,r.status(),seen.size,reason,offscreen.length,dims.length,hidden.length,gaps,zoom,errors]));
  for(const [k,items] of [["out",offscreen],["dim",dims],["point",hidden]])if(items.length)console.log("CHECK",JSON.stringify([route,k,items.slice(0,6)]));
  if(errors.length||r.status()>=400)failed++;
 }catch(e){console.log("INTERRUPTED",route,e.name);failed++}
 await p.close().catch(()=>{});
}
}
await browser.close();tls.close();
console.log("REVIEW",failed);assert.equal(failed,0);
