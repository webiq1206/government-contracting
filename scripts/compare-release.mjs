import {readFileSync as read} from 'node:fs';
const host='brostco.com',base='https://'+host;
const key=read('./lib/marketing/indexnow.ts','utf8').match(/export const INDEXNOW_KEY = "([a-z0-9]+)"/)[1];
const legacy=read('./scripts/submit-indexnow.mjs','utf8').match(/const INDEXNOW_KEY = "([a-z0-9]+)"/)[1];
const keyLocation=base+'/indexnow-key.txt';
async function verify(url,expected,tag) {
 const r=await fetch(url,{redirect:"manual",signal:AbortSignal.timeout(20000)});
 const text=await r.text(),ok=r.status===200&&text.trim()===expected;
 console.log('VERIFY',tag,r.status,r.headers.get('content-type'),text.length,ok);
 return ok;
}
await verify(base+'/'+legacy+'.txt',legacy,'legacy');
const valid=await verify(keyLocation,key,'app');
const r=await fetch(base+'/',{redirect:"error",signal:AbortSignal.timeout(20000)});
const live=r.ok&&(await r.text()).includes('BrostCo reads solicitations');
console.log('LIVE_RELEASE',live);
if(!live||!valid)throw Error("Expected release or ownership missing");
const urlList=[base+'/',base+'/privacy',base+'/signup'];
const map=await fetch(base+'/sitemap.xml',{redirect:"error",signal:AbortSignal.timeout(20000)}),data=await map.text();
const locs=[...data.matchAll(/<loc>\s*([^<]+)\s*<\/loc>/g)].map(m=>new URL(m[1]).href);
console.log('VERIFY sitemap',map.status,locs.length,urlList.map(u=>locs.includes(u)));
if(!map.ok||locs.length<1)throw Error('Sitemap missing');
const filtered=urlList.filter(u=>locs.includes(u));if(!filtered.length)throw Error('Expected canonical pages missing');
const res=await fetch("https://api.indexnow.org/IndexNow",{method:"POST",redirect:"error",signal:AbortSignal.timeout(20000),headers:{"content-type":"application/json; charset=utf-8"},body:JSON.stringify({host,key,keyLocation,urlList:filtered})});
console.log('NOTICE',filtered.length,res.status,(await res.text()).slice(0,190));
if(!res.ok)throw Error("Submission not accepted");