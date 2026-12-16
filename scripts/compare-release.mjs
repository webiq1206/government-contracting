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

const engine="chromium", browser=await ({webkit,chromium,firefox})[engine].launch();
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

const slice=Number(process.argv[2]);
const all=routes.sort((a,b)=>a.route.localeCompare(b.route)).filter((_,i)=>i%3===slice);
const known=new Set(routes.filter(r=>!r.route.includes("[")).map(r=>r.route));
const checked=new Map();
const actions = /^(Open menu|Search everything|Open navigation|Page help|More actions for .+|Filters|Show password|Details|Show all fields|Switch to dark theme|Switch to light theme|Version history.*|View details|Quick look|Open filters|Clear filters|Close)$/i;
for(const {file,route} of all){
 const user=file.includes("(dash)")||file.includes("(account)");
 const which=user?account:guest;
 const p=await which.newPage();
 p.setDefaultTimeout(1400);
 let checks=[],links=[],missing=[],count=0;
 try{
  await p.goto(origin+resolve(route),{waitUntil:"networkidle",timeout:30000});
  const targets=await p.evaluate(()=>[...document.querySelectorAll('a[href]')].filter(el=>el.getClientRects().length&&!el.closest('[inert]')).map(el=>[el.href,el.hash]));
  for(const [href,hash] of targets){
    const u=new URL(href);
    if(u.origin!==origin||!known.has(u.pathname)||["/setup","/billing/success","/invite"].includes(u.pathname))continue;
    const key=String(user)+u.pathname;
    if(!checked.has(key)){
      try{
        const r=await which.request.get(origin+u.pathname,{maxRedirects:0,timeout:6000});
        checked.set(key,r.status());
        await r.dispose();
      }catch{checked.set(key,0)}
    }
    const code=checked.get(key);
    count++;
    if(code<200||code>=400)missing.push([u.pathname,code]);
    if(hash&&hash!=="#"&&u.pathname===new URL(p.url()).pathname){
      const ok=await p.evaluate(k=>!!document.getElementById(k),decodeURIComponent(hash.slice(1)));
      if(!ok)links.push(hash.slice(0,65));
    }
  }
  const els=await p.locator("summary,button,select").elementHandles();
  for(const el of els){
    try{
      if(!(await el.isVisible())||!(await el.isEnabled()))continue;
      const [tag,n]=await el.evaluate(e=>[e.tagName,(e.getAttribute("aria-label")||e.innerText||e.title||e.id||"").replace(/\s+/g," ").trim().slice(0,76)]);
      if(tag==="SUMMARY"){
        const get=()=>el.evaluate(e=>e.parentElement?.open);
        const was=await get();
        if(typeof was!=="boolean")continue;
        try{
          await el.click({timeout:1100});const opened=await get();
          await el.click({timeout:1100});const restored=await get();
          checks.push([tag,n,was!==opened&&was===restored?"Toggled and restored":"Check state"]);
        } catch{checks.push([tag,n,"Check click"])}
      }
      if(tag==="SELECT"){
        const nChoices=await el.evaluate(e=>e.options.length);
        checks.push([tag,n||await el.getAttribute("name")||"Choice",nChoices>0?"Options present":"No options"]);
      }
      if(tag==="BUTTON"&&actions.test(n)){
        const measure=()=>p.evaluate(()=>[document.body.innerText.length,document.querySelectorAll("[open],[aria-expanded=true],[role=dialog],[aria-pressed=true]").length,document.querySelectorAll('input[type=password]').length,document.documentElement.className,document.activeElement?.tagName].join("/"));
        try{
          const was=await measure();
          await el.click({timeout:1300});
          await p.evaluate(()=>new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r))));
          const now=await measure();
          checks.push([tag,n,was!==now?"UI changed":"No measured change"]);
          if(/^(Show password|Switch to dark|Switch to light|Details|Version history)/.test(n))await el.click({timeout:1000});else await p.keyboard.press("Escape");
        }catch{checks.push([tag,n,"Check click"])}
      }
    }catch{}
  }
 } catch(e){console.log("INTERRUPTED",route,e.name)}
 console.log("AUDIT",JSON.stringify([route,count,missing,[...new Set(links)],checks]));
 await p.close().catch(()=>{});
}
await browser.close();tls.close();
