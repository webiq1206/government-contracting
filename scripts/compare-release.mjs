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



let failed=0;const targets=new Map(), sources=[];
for(const {file,route} of routes.sort((a,b)=>a.route.localeCompare(b.route))){
 const logged=file.includes("(dash)")||file.includes("(account)"), ctx=logged?account:guest;
 const p=await ctx.newPage();let errors=[];p.on('pageerror',e=>errors.push(e.name));
 try{
  const r=await p.goto(origin+resolve(route),{waitUntil:"networkidle",timeout:30000});
  const anchors=await p.locator('a[href]:visible').evaluateAll(els=>els.map(a=>[a.href,(a.getAttribute('aria-label')||a.innerText||'').replace(/\s+/g,' ').trim().slice(0,65),a.hasAttribute("download")]));
  const stat=[route,anchors.length,0,0,0,0,0,0,0,0,[],0,0,0,0,0];
  sources.push(stat);
  for (const [href,name,download] of anchors){
    let u;try{u=new URL(href)}catch{stat[4]++;continue}
    if(u.origin!==origin){stat[2]++;continue}
    if(download||/^\/(api|logout|signout|delete|unsubscribe|auth|_next)(\/|$)/.test(u.pathname)||/\.(pdf|zip|csv|json|xml|png|jpe?g|webp|mp4|txt)$/i.test(u.pathname)){stat[3]++;continue}
    const key=String(logged)+u.pathname+u.search;
    if(!targets.has(key))targets.set(key,{ctx,u,refs:[]});
    targets.get(key).refs.push([stat,u.hash,name]);
    if(u.search)stat[5]++;if(u.hash)stat[6]++;
  }
  await p.route('**/*',rt=>rt.request().method()==='GET'&&!rt.request().isNavigationRequest()?rt.continue():rt.abort());
  const fields=await p.locator('input:visible,textarea:visible,select:visible').all();
  for(const field of fields){
    stat[11]++;
    try {
     const details=await field.evaluate(e=>[e.type,e.disabled,e.readOnly,e.tagName,e.value]);
     if(details[1]||details[2]||!["text","search","email","url","tel","textarea"].includes(details[0])){stat[12]++;continue}
     const value=({email:"audit@example.test",url:"https://example.test/",tel:"2085550107"})[details[0]]||"test";
     const old=details[4];
     await field.fill(value,{timeout:1300});
     if(await field.inputValue({timeout:1300})===value)stat[13]++;else stat[14]++;
     await field.fill(old,{timeout:1300});
    }catch{stat[15]++}
  }
  if(errors.length)console.log('FIELDERROR',route,errors.length);
 }catch(e){console.log('INTERRUPTED',route,e.name);failed++}
 await p.close().catch(()=>{});
}
console.log("DESTS",targets.size);
const list=[...targets.values()];
async function visit(){
 while(list.length){
   const {ctx,u,refs}=list.shift();
   const page=await ctx.newPage();
   try{
    const r=await page.goto(u.origin+u.pathname+u.search,{waitUntil:"domcontentloaded",timeout:12000});
    const status=r?.status()??0;
    const result=new URL(page.url());
    const fragmentSet=new Set(await page.evaluate(()=>[...document.querySelectorAll("[id],a[name]")].flatMap(e=>[e.id,e.getAttribute("name")]).filter(Boolean)));
    for(const [stat,hash,name] of refs){
     if(status>=400||!status){stat[8]++;stat[10].push(["http",status,name]);continue}
     stat[7]++;
     if(hash&&!fragmentSet.has(decodeURIComponent(hash.slice(1)))){
       try{await page.waitForFunction(h=>document.getElementById(h)||document.getElementsByName(h).length,decodeURIComponent(hash.slice(1)),{timeout:1600});}
       catch{stat[9]++;stat[10].push(["anchor",hash,name]);}
     }
    }
   }catch(e){for(const [stat,hash,name] of refs){stat[8]++;stat[10].push(["load",e.name,name])}}
   await page.close().catch(()=>{});
 }
}
await Promise.all([visit(),visit(),visit()]);
for(const stat of sources){stat[10]=stat[10].slice(0,5);console.log('LINKS',JSON.stringify(stat))}
await browser.close();tls.close();console.log('REVIEW',failed);assert.equal(failed,0);
