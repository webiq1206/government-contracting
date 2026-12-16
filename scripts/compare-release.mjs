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
const wide=engine==='chrome';
await privatePage.goto(origin+"/how-it-works",{waitUntil:"networkidle"});
const links=await privatePage.locator('a:visible').evaluateAll(els=>els.filter(a=>a.textContent.trim().startsWith("View ")&&a.pathname.startsWith("/settings/")&&a.origin===location.origin).map(a=>[a.pathname+a.search+a.hash,a.textContent.trim()]));
const match={"/settings/profile":"View company profile","/settings/rules#archive":"Archive","/settings/rules#lead-time":"Lead time","/settings/rules#calls":"Calls","/settings/rules#outreach":"Outreach","/settings/profile#scoring":"Scoring"};
const routeList=[...new Set(links.map(([u])=>u))];
console.log("WORKFLOW_LINKS",JSON.stringify(links));
const description=await privatePage.locator('body').innerText();
console.log("DECISION",description.includes("Overdue reviews stay in your queue"), description.includes("so the queue stays clean"));
assert.ok(description.includes("Overdue reviews stay in your queue")&&!description.includes("so the queue stays clean"));
let done={};for(const [href,visibleLabel] of links){
  const label=links.find(t=>t[0]===href)[1];
  const test=await account.newPage(); if(wide)await test.setViewportSize({width:1440,height:900});
  await test.goto(origin+"/how-it-works",{waitUntil:"networkidle"});
  const nth=done[href]||0;done[href]=nth+1;await test.getByRole("link",{name:visibleLabel,exact:true}).nth(nth).click();
  await test.waitForURL(url=>url.pathname===href.split('#')[0],{waitUntil:"networkidle"});
  if(href==="/settings/profile")await test.getByText("Legal name",{exact:false}).first().waitFor({state:"visible",timeout:8500}).catch(()=>{});
  if(href!=="/settings/profile"){
   await test.getByRole('tab',{name:match[href],exact:true,selected:true}).waitFor({state:"visible",timeout:8500}).catch(()=>{});
   await test.waitForFunction(t=>Array.from(document.querySelectorAll('[aria-selected="true"]')).some(el=>el.innerText.trim()===t),match[href],{timeout:4000}).catch(()=>{});
  }
  const evidence=await test.evaluate(()=>{
    const field=document.getElementById(decodeURIComponent(location.hash.slice(1)));
    return [location.pathname+location.hash,Array.from(document.querySelectorAll('[aria-selected="true"]')).map(e=>e.innerText.trim().slice(0,58)),!!field?.getClientRects()?.length,document.body.innerText.includes("No active profile"),document.body.innerText.includes("Legal name")];
  });
  console.log("HASH",JSON.stringify([href,links.filter(l=>l[0]===href).length,label,evidence]));
  if(href==="/settings/profile"?(!evidence[3]&&!evidence[4]):!evidence[1].includes(match[href]))failed++;
  await test.close();
}
assert.ok(routeList.length>=4);
await browser.close();tls.close();console.log("REVIEW",failed);assert.equal(failed,0);
