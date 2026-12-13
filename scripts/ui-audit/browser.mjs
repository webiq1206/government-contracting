import { auditWorkflows, auditRoles, captureScrollFrames } from "./workflows.mjs";
import { auditMarketingExploration } from "./marketing-exploration.mjs";
import { auditProductVideos, auditHomepageVideos } from "./product-video-check.mjs";
import { auditSiteSpacing } from "./site-spacing.mjs";
import { auditHomepagePolish } from "./homepage-polish.mjs";
import { chromium } from "playwright";
import { readFileSync, readdirSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import assert from "node:assert/strict";
const base="http://127.0.0.1:3100";
const out="artifacts/ui-audit";
mkdirSync(out,{recursive:true});
const ids=JSON.parse(readFileSync('/tmp/ui-fixtures.json','utf8'));
function walk(dir) {return readdirSync(dir,{withFileTypes:true}).flatMap(e=>e.isDirectory()?walk(join(dir,e.name)):e.name==='page.tsx'?[join(dir,e.name)]:[]);}
const routes=walk('app').map(file=>({file,route:'/'+file.split('/').slice(1,-1).filter(s=>!s.startsWith('(')).join('/')})).filter(x=>!x.route.startsWith('/theme-qa'));
function resolve(route) {
  if (route === '/outreach/[id]') return `/outreach/${ids.evidenceMail}`;
  if (route === '/communications/compose') return `/communications/compose?sub=${ids.sub}&project=${ids.opportunity}&trade=Electrical`;
  return route.replace('/opportunity/[id]',`/opportunity/${ids.opportunity}`).replace('/subs/[id]',`/subs/${ids.sub}`).replace('/contracts/[id]',`/contracts/${ids.contract}`).replace('/admin/accounts/[id]',`/admin/accounts/${ids.org}`).replace('[token]',ids.vendorToken);
}
// Record the full source surface separately from the pages exercised below.
function inventory(dir) {
  for (const item of readdirSync(dir,{withFileTypes:true})) {
    const file=join(dir,item.name);
    if (item.isDirectory()) inventory(file);
    else if (/^(page|route|layout)\.[jt]sx?$/.test(item.name)) console.log('AUDIT_FILE '+file);
  }
}
inventory('app');
assert(routes.length>0,'No application pages discovered');
const browser=await chromium.launch();
const results=[];
const failures=[];
const diagnostics=[];
function checkpoint() {
 writeFileSync(join(out,'results.json'),JSON.stringify({scope:'Synthetic browser regression; live integrations and production performance are not verified.',results,failures},null,2));
 writeFileSync(join(out,'diagnostics.json'),JSON.stringify(diagnostics,null,2));
}
/** Keep every request on this origin; tolerate a route another handler already settled. */
const localOnly=async route=>{
  try { if(new URL(route.request().url()).origin===base) await route.continue(); else await route.abort(); }
  catch(error) { if(!/already handled/i.test(String(error?.message))) throw error; }
};
try {
 for(const [device,width,height] of [['mobile',390,844],['tablet',820,1180],['desktop',1440,1000]].filter(([name]) => !process.env.AUDIT_DEVICE || process.env.AUDIT_DEVICE === name)) {
  try {
  const ctx=await browser.newContext({viewport:{width,height},isMobile:device!=='desktop',hasTouch:device!=='desktop'});
  // Provider traffic is never part of this local UI regression.
  // A page-level handler (the stalled-navigation task on /agents holds and
  // then releases requests) can complete a route moments before this
  // context-level handler is invoked for the same request. Continuing it a
  // second time throws "Route is already handled", which surfaced as an
  // uncaught rejection and took the whole audit down after every workflow had
  // passed. The request was already dealt with, so that case is not an error.
  await ctx.route('**/*',localOnly);
  const page=await ctx.newPage();
  page.on('pageerror',e=>diagnostics.push({device,error:e.message}));
  page.on('console',m=>{if(m.type()==='error')diagnostics.push({device,error:m.text()});});
  await page.goto(base+'/login');
  await page.getByLabel('Email',{exact:true}).fill('ui-owner@example.test');
  await page.getByLabel('Password',{exact:true}).fill('DisposableUiAudit123!');
  await page.getByRole('button',{name:'Sign in',exact:true}).click();
  await page.waitForURL('**/today',{timeout:60000,waitUntil:'domcontentloaded'});
  if(device!=='desktop') {
    const trigger=page.getByRole('button',{name:'Open menu',exact:true});
    await trigger.click();
    const menu=page.getByRole('navigation',{name:'Main',exact:true});
    await menu.getByRole('button',{name:'Account',exact:true}).click();
    await menu.getByRole('link',{name:'Account settings',exact:true}).waitFor();
    assert(await page.locator('main').evaluate(n=>n.inert),'Menu must isolate background');
    await page.keyboard.press('Escape');
    await page.waitForFunction(()=>!document.querySelector('main')?.inert);
    assert(await trigger.evaluate(n=>n===document.activeElement),'Menu must restore focus');
  }
  for(const entry of routes) {
    const route=resolve(entry.route);
    const publicPage=!entry.file.includes('(dash)')&&!entry.file.includes('(account)');
    const target=publicPage?await ctx.browser().newContext({viewport:{width,height},isMobile:device!=='desktop',hasTouch:device!=='desktop'}):ctx;
    if(publicPage) await target.route('**/*',localOnly);
    const p=publicPage?await target.newPage():page;
    const errors=[]; const onError=e=>errors.push(e.message);p.on('pageerror',onError);
    const onConsole=m=>{if(m.type()==='error'&&/hydrati|cannot be a descendant|cannot contain|did not match/i.test(m.text())) errors.push(m.text());};
    p.on('console',onConsole);
    const record={route:entry.route,device,role:publicPage?'visitor':'owner',status:'not verified',errors};
    try {
      const response=await p.goto(base+route,{waitUntil:'networkidle',timeout:60000});
      if (entry.route === '/settings/profile') {
        await p.getByRole('heading', { name: 'Company', exact: true }).waitFor();
        await p.getByRole('button', { name: 'Save profile', exact: true }).waitFor();
      }
      record.http=response?.status();record.finalPath=new URL(p.url()).pathname;
      record.navigation=await p.evaluate(()=>{
        const nav=performance.getEntriesByType('navigation')[0];
        return nav?{responseMs:Math.round(nav.responseStart-nav.startTime),domMs:Math.round(nav.domContentLoadedEventEnd-nav.startTime),transferBytes:nav.transferSize}:null;
      });
      record.headings=await p.locator('h1').allTextContents();
      if(entry.route==='/communications/compose') {
        await p.getByRole('heading',{name:'New message about this opportunity',exact:true}).waitFor();
        assert(await p.getByRole('button',{name:'Send message',exact:true}).isDisabled(),'No live sender is configured in the synthetic audit');
        await p.getByLabel('Subject',{exact:true}).fill('Synthetic project question');
        await p.getByLabel('Message',{exact:true}).fill('Unsent synthetic draft for layout inspection.');
        await p.getByLabel('Message',{exact:true}).fill('');
      }
      if(entry.route==='/communications/history') {
        await p.getByRole('heading',{name:'Communication history',exact:true}).waitFor();
        await p.getByLabel('Search messages',{exact:true}).fill('Ledger Audit');
        await p.getByRole('button',{name:'Search',exact:true}).click();
        await p.getByText('Synthetic wording for the ledger regression.',{exact:true}).waitFor();
        assert(await p.getByText('Draft, not sent',{exact:true}).count()>0,'Draft history must remain explicitly unsent');
      }
      await auditSiteSpacing(p, { device, width, out, route: entry.route });
      if(entry.route==='/opportunity/[id]') {
        const heading=await p.locator('h1').boundingBox();
        assert(heading&&heading.y>=0&&heading.y+heading.height<height,'Opportunity title must remain visible on arrival');
      }
      if(entry.route.endsWith('/api-usage')) await p.getByRole('region',{name:'Account spending controls'}).waitFor();
      const name=`${device}-${entry.route.replace(/[^a-z0-9]/gi,'_')||'home'}.png`;
      await p.screenshot({path:join(out,name),fullPage:true});record.screenshot=name;
      if(entry.route==='/') {
        record.homepageHeight=await p.evaluate(()=>document.documentElement.scrollHeight);
        await p.screenshot({path:join(out,`${device}-homepage-refined-full.png`),fullPage:true});
      }
      record.controls=await p.evaluate(()=>Array.from(document.querySelectorAll('input,select,textarea,button')).filter(n=>n.getClientRects().length&&!n.closest('[inert]')).map(n=>({tag:n.tagName,name:n.getAttribute('aria-label')||(n.labels?Array.from(n.labels).map(l=>l.textContent).join(' '):'')||n.textContent||n.getAttribute('title')||'',width:Math.round(n.getBoundingClientRect().width),height:Math.round(n.getBoundingClientRect().height)})));
      const scrolled=await p.evaluate(()=>{
        const candidates=Array.from(document.querySelectorAll('main,main *')).filter(n=>n.scrollHeight>n.clientHeight+30&&n.clientHeight>100&&/auto|scroll/.test(getComputedStyle(n).overflowY));
        const area=candidates.sort((a,b)=>b.clientHeight-a.clientHeight)[0];
        if(!area)return false;area.scrollTop=area.scrollHeight;return true;
      });
      if(scrolled) {record.bottomScreenshot=name.replace('.png','-bottom.png');await p.screenshot({path:join(out,record.bottomScreenshot)});}
      record.overflow=await p.evaluate(()=>document.documentElement.scrollWidth>innerWidth+2);
      record.scrollFrames=await captureScrollFrames(p,out,name.replace('.png',''));
      record.disclosures=[];
      // Open secondary controls before inspecting their layout and tab contents.
      // Native summaries only; this never presses a save, send or run control.
      for(let disclosure=0;disclosure<await p.locator('details > summary').count();disclosure++) {
        assert(disclosure<150,'Unexpected disclosure count; inspect this page manually');
        const summary=p.locator('details > summary').nth(disclosure);
        if(!(await summary.isVisible())) continue;
        if(!(await summary.evaluate(el=>el.parentElement.open))) {
          record.disclosures.push(await summary.innerText());
          await summary.click();
        }
      }
      if(record.disclosures.length) {
        record.expandedScreenshot=name.replace('.png','-expanded.png');
        await p.screenshot({path:join(out,record.expandedScreenshot),fullPage:true});
        record.expandedScrollFrames=await captureScrollFrames(p,out,name.replace('.png','-expanded'));
      }
      if(entry.route==='/') {
        const industryTrack=p.locator('.bco-industry-track:not([aria-hidden])');
        await p.locator('.bco-industry-window').scrollIntoViewIfNeeded();
        assert.equal(await industryTrack.locator('li').count(),20,'All broad industry sectors should be browsable');
        await p.locator('.bco-industry-window').screenshot({path:join(out,`${device}-industry-slider.png`)});
        const search=p.getByLabel('Find your industry or service', {exact:true});
        await search.fill('HVAC');
        assert.equal(await p.locator('.bco-industry-directory-body li').count(),1);
        await search.fill('no-such-service-example');
        await p.getByText('No matching sector.',{exact:false}).waitFor();
        await p.getByRole('button',{name:'show all industries',exact:true}).click();
        assert.equal(await p.locator('.bco-industry-directory-body li').count(),20);
        await p.locator('.bco-industry-directory > summary').click();
        await p.locator('#proof').screenshot({path:join(out,`${device}-product-evidence.png`)});
        assert.equal(await p.locator('#proof blockquote').count(),0,'Product evidence must not imply customer endorsements');
        assert.equal(await p.locator('#proof .bco-evidence-grid article').count(),3);
        assert((await p.locator('#proof figcaption').innerText()).includes('sample records'),'Sample provenance must stay visible');
        record.industrySlider='Next, directory filter, empty state, recovery, and all sectors checked';
        const faqCopy=p.locator('#faq .bco-sticky-column');
        if(device==='desktop') {
          await p.waitForFunction(()=>document.querySelector('#faq .bco-sticky-column').dataset.stickyFit==='true');
          const faqTop=await p.locator('#faq').evaluate(el=>el.getBoundingClientRect().top+scrollY);
          await p.evaluate(top=>window.scrollTo(0,top+160),faqTop);
          await p.waitForFunction(()=>Math.abs(document.querySelector('#faq .bco-sticky-column').getBoundingClientRect().top-104)<3);
          assert.equal(await faqCopy.evaluate(el=>getComputedStyle(el).position),'sticky');
          await p.screenshot({path:join(out,`${device}-sticky-faq.png`)});
          await p.locator('#faq').evaluate(el=>window.scrollTo(0,el.getBoundingClientRect().bottom+scrollY-180));
          assert(await faqCopy.evaluate(el=>el.getBoundingClientRect().bottom<=el.closest('section').getBoundingClientRect().bottom+1),'Sticky text stays within its section');
          await p.setViewportSize({width,height:220});
          await p.waitForFunction(()=>document.querySelector('#faq .bco-sticky-column').dataset.stickyFit==='false');
          assert.equal(await faqCopy.evaluate(el=>getComputedStyle(el).position),'static');
          await p.setViewportSize({width,height});
        } else {
          assert.equal(await faqCopy.evaluate(el=>getComputedStyle(el).position),'static','Smaller screens use normal scrolling');
        }
        await p.evaluate(()=>window.scrollTo(0,0));
        await p.locator('.bco-hero-centered').screenshot({path:join(out,`${device}-centered-hero.png`)});
        assert.equal(await p.locator('.bco-hero-centered h1').count(),1);
        assert.equal(await p.locator('.bco-hero-centered .bco-button:not(.bco-button-secondary)').count(),1,'Hero has one primary action');
        assert.equal(await p.locator('.bco-hero-centered .bco-button-secondary[href="/demo#recordings"]').count(),1,'Hero provides the walkthrough as a secondary action');
        const heroCta=p.locator('.bco-hero-centered .bco-button:not(.bco-button-secondary)');
        const ctaBox=await heroCta.boundingBox();
        assert(ctaBox&&ctaBox.y>=0&&ctaBox.y+ctaBox.height<height,'Trial CTA is visible without scrolling');
        const contrast=await heroCta.evaluate(el=>{
          const style=getComputedStyle(el);
          const luminance=rgb=>rgb.match(/[\d.]+/g).slice(0,3).map(Number).map(v=>{const c=v/255;return c<=.04045?c/12.92:((c+.055)/1.055)**2.4;}).reduce((sum,v,i)=>sum+v*[.2126,.7152,.0722][i],0);
          const fg=luminance(style.color),bg=luminance(style.backgroundColor);
          return (Math.max(fg,bg)+.05)/(Math.min(fg,bg)+.05);
        });
        assert(contrast>=4.5,`Trial CTA contrast must pass AA; got ${contrast}`);
        if(device!=='desktop') {
          const menu=p.getByRole('button',{name:'Open navigation',exact:true});
          assert.equal(await menu.evaluate(el=>getComputedStyle(el).color),'rgb(245, 250, 248)','Dark-header menu stays legible');
          await menu.click();
          await p.getByRole('dialog').waitFor();
          await p.getByRole('navigation',{name:'Mobile navigation',exact:true}).getByRole('link',{name:'Start free trial',exact:true}).waitFor();
          await p.keyboard.press('Escape');
          await p.getByRole('dialog').waitFor({state:'hidden'});
          assert(await menu.evaluate(el=>el===document.activeElement),'Marketing menu restores focus');
          assert.notEqual(await p.evaluate(()=>document.body.style.overflow),'hidden','Marketing menu releases scroll lock');
        }
        record.marketingQuality='Above-fold trial, AA button contrast, product provenance, and mobile navigation checked';
        const film=p.locator('.bco-hero-background-film');
        if(width<=640) {
          assert.equal(await film.count(),0,'Phones do not download decorative background video');
        } else {
          await film.waitFor({state:'visible'});
          await p.waitForFunction(()=>document.querySelector('.bco-hero-background-film')?.videoWidth>0);
          assert(await film.evaluate(el=>el.muted&&el.loop&&el.playsInline&&el.preload==='none'),'Film loops silently without eager preloading');
          await film.evaluate(el=>{el.currentTime=7;});
          await p.waitForFunction(()=>{const v=document.querySelector('.bco-hero-background-film');return v.currentTime>7.2&&!v.paused;});
          await film.evaluate(el=>{el.currentTime=29.8;});
          await p.waitForFunction(()=>{const v=document.querySelector('.bco-hero-background-film');return v.currentTime<2&&!v.paused;});
          for(const time of [.5,5.5,10.5,15.5,20.5,25.5]) {
            await film.evaluate((el,t)=>{el.currentTime=t;},time);
            await p.waitForFunction(()=>!document.querySelector('.bco-hero-background-film').seeking);
            await p.screenshot({path:join(out,`${device}-hero-scene-${time}.png`)});
          }
          await p.locator('#proof').scrollIntoViewIfNeeded();
          await p.evaluate(()=>window.scrollTo(0,0));
          await p.waitForFunction(()=>!document.querySelector('.bco-hero-background-film').paused);
        }
        await p.locator('.bco-hero-centered').screenshot({path:join(out,`${device}-hero-scene-settled.png`),animations:'disabled'});
        record.heroFilm='Phone still frame, continuous desktop film, loop boundary, visibility resume, and reduced-motion fallback checked';
        assert.equal(await p.locator('.bco-hero-motion-toggle').count(),0,'No standalone hero pause control');
        await p.emulateMedia({reducedMotion:'reduce'});
        await p.waitForFunction(()=>!document.querySelector('.bco-hero-background-film'));
        assert(await p.locator('.bco-hero-backdrop img').isVisible(),'Reduced motion keeps the still frame');
        await p.emulateMedia({reducedMotion:'no-preference'});
        record.stickyCopy='Desktop pinning, section boundary, short viewport release, and small-screen normal flow checked';
        await auditMarketingExploration(p, { device, width, height, out });
        record.exploration='Source lightbox focus/escape, sticky step selection and boundaries, narrow/landscape widths, contextual CTA, ribbon motion, and first-week journey checked';
        await auditHomepageVideos(p,{device,width,out});
        await auditHomepagePolish(p,{device,width,height,out});
        record.homepageMedia='All eight tours present; six feature tours placed by topic, decoded with captions, phone sources selected, no early video requests, coordinated playback, keyboard tour selection, hidden-player pause, narrow and landscape fit, and keyboard preview open/close checked';

      }
      if(entry.route==='/demo') {
        await auditProductVideos(p,{device,width,out});
        record.recordedMedia='Native desktop/phone decode, captions, seeking, pause coordination, offscreen pause, failed request and retry checked';
      }
      record.tabs=[];
      const tablists=p.getByRole('tablist');
      for(let group=0;group<await tablists.count();group++) {
        const list=tablists.nth(group);
        const labels=await list.getByRole('tab').allTextContents();
        for(let tab=0;tab<labels.length;tab++) {
          const control=list.getByRole('tab').nth(tab);
          await control.click();
          await p.waitForLoadState('networkidle');
          assert.equal(await control.getAttribute('aria-selected'),'true','Selected tab must identify itself');
          const screenshot=name.replace('.png',`-tabs-${group}-${tab}.png`);
          await p.screenshot({path:join(out,screenshot)});
          const scrollFrames=await captureScrollFrames(p,out,screenshot.replace('.png',''));
          record.tabs.push({group,label:labels[tab],screenshot,scrollFrames,status:'tab opened'});
        }
      }
      record.overflow=record.overflow||await p.evaluate(()=>document.documentElement.scrollWidth>innerWidth+2);
      // A missing response or an HTTP error cannot demonstrate a working page.
      record.status=!response?.ok()||errors.length||record.overflow?'needs review':'render captured';
      if(!publicPage&&record.finalPath==='/login') record.status='authentication failed';
      if(record.status!=='render captured') failures.push(record);
    } catch(e) {record.status='blocked';record.error=String(e.message);failures.push(record);}
    results.push(record);checkpoint();console.log(JSON.stringify({device,route:entry.route,http:record.http,role:record.role,redirected:record.finalPath!==new URL(route,base).pathname,status:record.status}));p.removeListener('pageerror',onError);p.removeListener('console',onConsole);
    if(publicPage) await target.close();
  }
  try {
  await page.goto(base+'/admin/accounts',{waitUntil:'networkidle'});
  const quickLook=page.getByRole('link',{name:'Quick look',exact:true}).first();
  const quickHref=await quickLook.getAttribute('href');
  const quickEvents=[];
  const quickBodies=[];
  const quickStart=Date.now();
  const onNavigation=frame=>{if(frame===page.mainFrame())quickEvents.push({elapsedMs:Date.now()-quickStart,navigation:frame.url()});};
  const onRequest=request=>{if(request.url().includes('/admin/accounts'))quickEvents.push({elapsedMs:Date.now()-quickStart,request:request.url(),method:request.method()});};
  const onResponse=response=>{
    if(!response.url().includes('/admin/accounts'))return;
    const entry={elapsedMs:Date.now()-quickStart,response:response.url(),status:response.status(),type:response.headers()['content-type']};
    quickEvents.push(entry);
    if(entry.type?.includes('text/x-component'))quickBodies.push(response.text().then(body=>{
      const file=device+'-quick-flight-'+quickBodies.length+'.txt';
      writeFileSync(join(out,file),body);entry.bodyFile=file;
    }).catch(error=>{entry.bodyError=String(error.message);}));
  };
  const onFailed=request=>{if(request.url().includes('/admin/accounts'))quickEvents.push({elapsedMs:Date.now()-quickStart,failed:request.url(),reason:request.failure()});};
  const onFinished=request=>{if(request.url().includes('/admin/accounts'))quickEvents.push({elapsedMs:Date.now()-quickStart,finished:request.url()});};
  page.on('framenavigated',onNavigation);page.on('request',onRequest);
  page.on('response',onResponse);page.on('requestfailed',onFailed);page.on('requestfinished',onFinished);
  const accountDrawer=page.getByRole(device==='desktop'?'complementary':'dialog',{name:'Record details',exact:true});
  try {
    await quickLook.click();
    await accountDrawer.waitFor();
    await page.screenshot({path:join(out,device+'-account-quick-look.png')});
    await page.keyboard.press('Escape');
    await accountDrawer.waitFor({state:'hidden'});
    await page.goBack(); await accountDrawer.waitFor();
    await page.goForward(); await accountDrawer.waitFor({state:'hidden'});
    assert.equal(quickEvents.filter(entry=>entry.request).length,0,'Read-only account peeks should reuse loaded rows without a server request');
  } finally {
    page.removeListener('framenavigated',onNavigation);page.removeListener('request',onRequest);
    page.removeListener('response',onResponse);page.removeListener('requestfailed',onFailed);page.removeListener('requestfinished',onFinished);
    await Promise.race([Promise.allSettled(quickBodies), new Promise(resolve=>setTimeout(resolve,5000))]);
    writeFileSync(join(out,device+'-quick-look-navigation.json'),JSON.stringify({href:quickHref,final:page.url(),events:quickEvents},null,2));
  }
  results.push({device,role:'owner',route:'/admin/accounts',status:'quick look, Escape, Back/Forward and zero additional account requests checked',screenshot:device+'-account-quick-look.png'});
  } catch(error) {
    failures.push({device,route:'/admin/accounts',status:'quick look blocked',error:String(error.stack ?? error.message)});
    checkpoint();
  }
  // A shared quick-look URL must also hydrate directly, without depending
  // on a previously opened table or changing streamed siblings' attributes.
  try {
    await page.goto(base+'/admin/accounts?peek='+ids.org,{waitUntil:'networkidle'});
    const directDrawer=page.getByRole(device==='desktop'?'complementary':'dialog',{name:'Record details',exact:true});
    await directDrawer.waitFor();
    assert.equal(await directDrawer.evaluate(n=>n.matches(':modal')),device!=='desktop','Only smaller-screen drawers should isolate the background');
    const box=await directDrawer.boundingBox();
    assert(box&&box.x>=0&&box.y>=0&&box.x+box.width<=width+2&&box.y+box.height<=height+2,'Drawer must fit the viewport');
    await page.screenshot({path:join(out,device+'-direct-quick-look.png')});
    await page.keyboard.press('Escape');
    await directDrawer.waitFor({state:'hidden'});
    results.push({device,role:'owner',route:'/admin/accounts?peek',status:'direct quick-look URL, responsive isolation and Escape checked'});
  } catch(error) {
    failures.push({device,route:'/admin/accounts?peek',status:'direct quick look blocked',error:String(error.stack ?? error.message)});checkpoint();
  }
  // Repeat the formerly stuck query navigation with cold browser caches.
  try {
    await page.goto(base+'/admin/accounts?kind=test&q=Pagination+Audit&per=25&sort=name',{waitUntil:'networkidle'});
    await page.getByRole('link',{name:/^Pagination Audit 001(?:\s|$)/}).first().waitFor();
    await page.getByRole('link',{name:'Next →',exact:true}).click();
    await page.getByRole('link',{name:/^Pagination Audit 026(?:\s|$)/}).first().waitFor();
    assert.equal(await page.getByRole('link',{name:/^Pagination Audit 001(?:\s|$)/}).count(),0);
    if(device!=='desktop') {
      await page.getByRole('combobox',{name:/^Sort by(?:\s|$)/}).selectOption('-name');
    } else {
      await page.getByRole('columnheader').getByRole('link',{name:/^Account/}).click();
    }
    await page.waitForURL(url => url.searchParams.get('sort') === '-name' && (!url.searchParams.has('page') || url.searchParams.get('page') === '1'));
    await page.getByRole('link',{name:/^Pagination Audit 057(?:\s|$)/}).first().waitFor();
    assert(!await page.evaluate(()=>document.documentElement.scrollWidth>innerWidth+2),'Pagination must fit narrow screens');
    await page.screenshot({path:join(out,device+'-account-pagination.png')});
    results.push({device,route:'/admin/accounts',status:'57-account pagination, sort reset and viewport fit checked',screenshot:device+'-account-pagination.png'});
  } catch(error) {
    await page.screenshot({path:join(out,device+'-account-pagination-failure.png')}).catch(()=>{});
    failures.push({device,route:'/admin/accounts',status:'pagination or sorting failed',finalUrl:page.url(),error:String(error.stack??error.message)});checkpoint();
  }
  try {
    await page.goto(base+'/activity',{waitUntil:'networkidle'});
    const search=page.getByRole('textbox',{name:'Search messages, subjects, recipients or opportunities'});
    await search.fill('Ledger Audit Draft');
    await page.getByRole('heading',{name:'Email draft: Ledger Audit Draft',exact:true}).first().waitFor();
    await page.getByText('More filters',{exact:true}).click();
    await page.getByRole('combobox',{name:/^Status(?:\s|$)/}).selectOption('failed');
    await page.getByRole('heading',{name:'No matching activity',exact:true}).waitFor();
    await page.getByRole('button',{name:'Clear filters',exact:true}).click();
    assert.equal(await search.inputValue(),'');
    // The unfiltered first page may now contain newer unmatched mail.
    await search.fill('Ledger Audit Draft');
    await page.getByRole('heading',{name:'Email draft: Ledger Audit Draft',exact:true}).first().waitFor();
    await page.screenshot({path:join(out,device+'-activity-filters.png')});
    results.push({device,route:'/activity',status:'draft history search, status filtering, empty state and clear checked',screenshot:device+'-activity-filters.png'});
  } catch(error) {
    await page.screenshot({path:join(out,device+'-activity-filters-failure.png')}).catch(()=>{});
    failures.push({device,route:'/activity',status:'ledger filtering failed',error:String(error.stack??error.message)});checkpoint();
  }
  // Each context keeps only this disposable owner's session, not client data.
  try {
    const session=await ctx.storageState();
    for(let attempt=0;attempt<10;attempt++) {
      const cold=await browser.newContext({storageState:session,viewport:{width,height},isMobile:device!=='desktop',hasTouch:device!=='desktop'});
      try {
        await cold.route('**/*',r=>new URL(r.request().url()).origin===base?r.continue():r.abort());
        const probe=await cold.newPage();
        probe.on('pageerror',error=>diagnostics.push({device,error:error.message}));
        probe.on('console',message=>{if(message.type()==='error'&&/hydrati|did not match/i.test(message.text()))diagnostics.push({device,error:message.text()});});
        await probe.goto(base+'/agents?agent=scoring-engine&q=audit+check&level=error',{waitUntil:'domcontentloaded'});
        await probe.getByRole('link',{name:'Clear',exact:true}).click();
        await probe.waitForURL(url=>url.pathname==='/agents'&&!url.search,{timeout:10000});
        await probe.waitForFunction(()=>document.querySelector('select[name="agent"]')?.value==='',null,{timeout:10000});
      } finally {await cold.close();}
    }
    results.push({device,route:'/agents',status:'10 fresh-browser filter clearing checks passed'});
  } catch(error) {
    failures.push({device,route:'/agents',status:'cold navigation blocked',error:String(error.stack??error.message)});checkpoint();
  }
  // Fault injection remains inside the disposable browser: no key is saved
  // and no provider test is sent outside this app.
  try {
    await page.goto(base+'/settings/integrations',{waitUntil:'networkidle'});
    await page.getByRole('tab',{name:'Core',exact:true}).click();
    const card=page.locator('#sam');
    const field=card.locator('input').first();
    await field.fill('audit-placeholder-not-a-real-key');
    let saves=0, tests=0;
    await page.route('**/api/integrations',async route=>{
      if(route.request().method()!=='POST')return route.continue();
      saves++;
      await route.fulfill({status:503,contentType:'application/json',body:JSON.stringify({error:'SQLSTATE secret-value-do-not-display'})});
    });
    await page.route('**/api/integrations/test',async route=>{
      tests++;
      await route.fulfill({status:200,contentType:'application/json',body:JSON.stringify({ok:false,message:'401 API key sk-ant-do-not-display'})});
    });
    await card.getByRole('button',{name:'Save',exact:true}).evaluate(button=>{button.click();button.click();});
    await card.getByRole('alert').waitFor();
    assert.equal(saves,1,'Repeated save must send only one request');
    assert.equal(tests,0,'Saving must not start a provider test');
    assert.equal(await field.inputValue(),'audit-placeholder-not-a-real-key','Failed save preserves entries');
    assert(!/SQLSTATE|secret-value/.test(await card.innerText()),'Raw diagnostics must stay hidden');
    await card.getByRole('button',{name:'Test connection',exact:true}).click();
    await card.getByText('The service rejected the connection details.',{exact:false}).waitFor();
    assert.equal(tests,1);
    assert(!(await card.innerText()).includes('sk-ant-do-not-display'));
    await card.getByRole('button',{name:'Refresh status',exact:true}).waitFor();
    await page.screenshot({path:join(out,device+'-integration-recovery.png')});
    await page.unroute('**/api/integrations');await page.unroute('**/api/integrations/test');
    results.push({device,route:'/settings/integrations',status:'save failure, duplicate clicks, draft preservation and rejected connection recovery checked without provider traffic'});
  } catch(error) {
    failures.push({device,route:'/settings/integrations',status:'integration workflow blocked',error:String(error.stack??error.message)});checkpoint();
  }
  // A destructive spending-control click must stop at an explicit dialog.
  try {
    let safeguardWrites=0;
    await page.route('**/api/admin/api-usage*',async route=>{
      if(route.request().method()==='POST') {
        safeguardWrites++;
        return route.fulfill({status:503,contentType:'application/json',body:'{"error":"audit: no mutation"}'});
      }
      const response=await route.fetch();const data=await response.json();
      data.limits=[{id:'audit-safeguard',org_id:ids.org,tenant:'Audit workspace',provider:'*',feature:'*',monthly_limit:'25',daily_requests:10,warning_percent:80,paused:true,require_tenant_key:false}];
      await route.fulfill({response,json:data});
    });
    await page.goto(base+'/admin/api-usage',{waitUntil:'networkidle'});
    const advanced=page.getByText('Platform safeguards',{exact:true});
    await advanced.waitFor();
    assert.equal(await advanced.locator('..').getAttribute('open'),null,'Advanced safeguards start collapsed');
    if(device!=='desktop') {
      const box=await page.getByRole('button',{name:'More filters',exact:true}).boundingBox();
      assert(box&&box.height>=44,'Usage filter action must be large enough for touch');
    }
    await advanced.click();
    await page.getByRole('button',{name:'Remove restrictions',exact:true}).click();
    const confirmation=page.getByRole('dialog',{name:'Remove this spending safeguard?',exact:true});
    await confirmation.getByText('Paid work may resume.',{exact:false}).waitFor();
    await page.screenshot({path:join(out,device+'-remove-safeguard-dialog.png')});
    await confirmation.getByRole('button',{name:'Cancel',exact:true}).click();
    assert.equal(safeguardWrites,0,'Cancel must leave spending controls unchanged');
    await page.unroute('**/api/admin/api-usage*');
    results.push({device,route:'/admin/api-usage',status:'collapsed advanced controls, touch filter action and safeguard removal cancellation checked; no mutation performed'});
  } catch(error) {
    failures.push({device,route:'/admin/api-usage',status:'safeguard workflow blocked',error:String(error.stack??error.message)});checkpoint();
  }
  // Filtering the automation feed never starts an automation.
  let filtersPassed=false;
  try {
  await page.goto(base+'/agents',{waitUntil:'networkidle'});
  assert.equal(await page.getByRole('button',{name:'Run now',exact:true}).count(),0,'Manual runs should be collapsed by default');
  const automationFilter=page.getByLabel('Filter by automation',{exact:true});
  assert.equal(await automationFilter.inputValue(),'','All automations should be the default');
  await automationFilter.selectOption('scoring-engine');
  await page.getByLabel('Filter the log by severity').selectOption('error');
  await page.getByLabel('Search Automation Health').fill('audit check');
  await automationFilter.locator('..').getByRole('button',{name:'Filter',exact:true}).click();
  await page.waitForURL(url=>url.searchParams.get('agent')==='scoring-engine'&&url.searchParams.get('level')==='error'&&url.searchParams.get('q')==='audit check');
  await page.getByRole('link',{name:'Clear',exact:true}).click();
  await page.waitForURL(url=>url.pathname==='/agents'&&!url.search);
  assert.equal(await page.getByLabel('Filter by automation',{exact:true}).inputValue(),'');
  filtersPassed=true;
  } catch(error) {
    failures.push({device,route:'/agents',status:'automation filters blocked',error:String(error.stack??error.message)});checkpoint();
    await page.goto(base+'/agents',{waitUntil:'networkidle'});
  }
  await page.getByText('Automation schedules and manual controls',{exact:true}).click();
  let manualRequests=0;
  const noManualRun=request=>{if(/\/api\/agents\/[^/]+\/run$/.test(request.url()))manualRequests++;};
  page.on('request',noManualRun);
  await page.getByRole('button',{name:'Run now',exact:true}).first().click();
  const runConfirmation=page.getByRole('dialog',{name:/^Run .+ now\?$/});
  await runConfirmation.getByText('This starts an additional run and may use paid API credits.',{exact:false}).waitFor();
  assert(await runConfirmation.evaluate(el => el.matches(':modal')),'Confirmation uses native modal isolation');
  assert(await runConfirmation.getByRole('button',{name:'Cancel',exact:true}).evaluate(el => document.activeElement === el),'Focus starts on Cancel');
  await runConfirmation.getByRole('button',{name:'Cancel',exact:true}).click();
  assert.equal(manualRequests,0,'Cancel must not enqueue or spend API credits');
  page.removeListener('request',noManualRun);
  await page.getByText('Automation schedules and manual controls',{exact:true}).click();
  await page.getByLabel('Filter by automation',{exact:true}).scrollIntoViewIfNeeded();
  await page.screenshot({path:join(out,device+'-automation-filters.png')});
  results.push({device,role:'owner',route:'/agents',status:(filtersPassed?'automation filters, ':'')+'safe manual-run defaults and confirmation cancellation checked; no automation executed'});
  // Verify URL navigation and browser back preserve the selected destination.
  await page.goto(base+'/today');
  if(device!=='desktop') await page.getByRole('button',{name:'Open menu',exact:true}).click();
  await page.getByRole('navigation',{name:'Main',exact:true}).getByRole('link',{name:'Settings',exact:true}).click();
  await page.waitForURL('**/settings/profile');
  const settingsLinks=page.getByRole('navigation',{name:'Settings sections',exact:true});
  const settingsPicker=page.getByRole('combobox',{name:'Settings section',exact:true});
  const wideSettings=page.viewportSize().width >= 640;
  await (wideSettings ? settingsLinks : settingsPicker).waitFor({state:'visible'});
  assert.equal(await settingsLinks.isVisible(),wideSettings,'Settings links are visible only on wider screens');
  assert.equal(await settingsPicker.isVisible(),!wideSettings,'Settings picker is visible only on phones');
  const selectSettings=async(href,name)=>{
    if(wideSettings) await settingsLinks.getByRole('link',{name,exact:true}).click();
    else await settingsPicker.selectOption(href);
  };
  if (wideSettings) {
    for(const name of ['Company & NAICS codes','Rules & limits','Integrations & AI providers','AI usage & budget']) {
      await settingsLinks.getByRole('link',{name,exact:true}).waitFor({state:'visible'});
    }
  }
  await selectSettings('/settings/api-usage','AI usage & budget');
  await page.waitForURL('**/settings/api-usage');
  await selectSettings('/settings/profile','Company & NAICS codes');
  await page.waitForURL('**/settings/profile');await page.goBack();await page.waitForURL('**/settings/api-usage');
  await page.goto(base+'/settings/profile',{waitUntil:'networkidle'});
  assert.equal(await page.getByRole('navigation',{name:'Breadcrumb',exact:true}).getByRole('link',{name:'Settings',exact:true}).getAttribute('href'),'/settings');
  await page.getByLabel('Legal name',{exact:true}).fill('Audit Company '+device);
  await page.getByText('Unsaved changes. Save to update scoring.',{exact:true}).waitFor();
  assert(await page.getByRole('button',{name:'Save profile',exact:true}).evaluate(el=>{
    const rect=el.getBoundingClientRect();
    return rect.top>=0 && rect.bottom<=innerHeight && el.contains(document.elementFromPoint(rect.left+rect.width/2,rect.top+rect.height/2));
  }),'Profile save must stay visible and reachable after an edit');
  {
    await selectSettings('/settings/rules','Rules & limits');
    const settingsWarning=page.getByRole('dialog',{name:'Leave without saving?',exact:true});
    await settingsWarning.waitFor();
    await settingsWarning.getByRole('button',{name:'Stay here',exact:true}).click();
    assert.equal(new URL(page.url()).pathname,'/settings/profile','Settings selection must honor unsaved work');
    assert.equal(await page.getByLabel('Legal name',{exact:true}).inputValue(),'Audit Company '+device);
  }
  if(device!=='desktop') await page.getByRole('button',{name:'Open menu',exact:true}).click();
  await page.getByRole('navigation',{name:'Main',exact:true}).getByRole('link',{name:/^Today/}).click();
  const warning=page.getByRole('dialog',{name:'Leave without saving?',exact:true});
  await warning.waitFor();
  await page.screenshot({path:join(out,device+'-unsaved-dialog.png')});
  await warning.getByRole('button',{name:'Stay here',exact:true}).click();
  if(device!=='desktop') await page.keyboard.press('Escape');
  // A failed save must leave the form editable, with the entered data intact.
  await page.route('**/api/profile',r=>r.request().method()==='POST'?r.fulfill({status:503,contentType:'application/json',body:JSON.stringify({error:'internal audit failure'})}):r.continue());
  await page.getByRole('button',{name:'Save profile',exact:true}).click();
  await page.getByText('Your company profile could not be saved.',{exact:false}).waitFor();
  assert.equal(await page.getByLabel('Legal name',{exact:true}).inputValue(),'Audit Company '+device);
  await page.unroute('**/api/profile');
  const saved=page.waitForResponse(r=>r.url()===base+'/api/profile'&&r.request().method()==='POST');
  await page.getByRole('button',{name:'Save profile',exact:true}).click();
  assert.equal((await saved).status(),200,'Owner can complete profile setup');
  await page.reload({waitUntil:'networkidle'});
  assert.equal(await page.getByLabel('Legal name',{exact:true}).inputValue(),'Audit Company '+device);
  results.push({device,role:'owner',route:'/settings/profile',status:'setup save and unsaved navigation checked',screenshot:device+'-unsaved-dialog.png'});
  await page.goto(base+'/settings/api-usage',{waitUntil:'networkidle'});
  const spending=page.getByRole('region',{name:'Account spending controls'});
  await spending.getByRole('button',{name:'Change budget',exact:true}).click();
  await spending.getByLabel('Monthly budget in dollars').fill('125');
  const budgetSaved=page.waitForResponse(r=>r.url()===base+'/api/api-usage'&&r.request().method()==='POST');
  await spending.getByRole('button',{name:'Save budget',exact:true}).click();
  assert.equal((await budgetSaved).status(),200,'Owner can save spending limits');
  await spending.getByText('$125.00',{exact:true}).waitFor();
  for(const [button,status] of [['Pause API work','API work is paused'],['Resume API work','Spending protection is on']]) {
    await spending.getByRole('button',{name:button,exact:true}).click();
    await spending.getByRole('status').filter({hasText:status}).waitFor();
  }
  await page.route('**/api/api-usage?**',r=>r.fulfill({status:503,contentType:'text/plain',body:'upstream unavailable'}));
  await page.reload({waitUntil:'networkidle'});
  await page.getByRole('alert').filter({hasText:'Your latest usage could not be loaded'}).waitFor();
  await page.unroute('**/api/api-usage?**');
  await page.getByRole('button',{name:'Refresh usage',exact:true}).click();
  await page.getByRole('region',{name:'Account spending controls'}).waitFor();
  results.push({device,role:'owner',route:'/settings/api-usage',status:'budget save, pause/resume and outage recovery checked'});
  await auditWorkflows({page,device,ids,base,out,results,failures,checkpoint});
  await auditRoles({browser,device,width,height,base,out,results,failures,checkpoint});
  await ctx.close();
  const viewer=await browser.newContext({viewport:{width,height},isMobile:device!=="desktop",hasTouch:device!=="desktop"});
  await viewer.route('**/*',r=>new URL(r.request().url()).origin===base?r.continue():r.abort());
  const v=await viewer.newPage();
  // Next normalizes loopback redirects to localhost. Inspect the actual 307,
  // then open its path on the pinned fixture origin so assets and auth stay local.
  const gate=await viewer.request.get(base+'/communications/history?status=sent&q=private',{maxRedirects:0});
  assert.equal(gate.status(),307);
  const destination=new URL(gate.headers().location,base);
  assert([base,'http://localhost:3100'].includes(destination.origin));
  assert.equal(destination.pathname,'/login');
  assert.equal(destination.searchParams.get('next'), '/communications/history?status=sent');
  await v.goto(base+destination.pathname+destination.search,{waitUntil:'networkidle'});
  await v.getByLabel('Email',{exact:true}).fill('ui-viewer@example.test');
  await v.getByLabel('Password',{exact:true}).fill('DisposableUiAudit123!');
  await v.getByRole('button',{name:'Sign in',exact:true}).click();
  await v.waitForURL(base+'/communications/history?status=sent',{timeout:60000,waitUntil:'domcontentloaded'});
  assert.equal(await v.getByRole('combobox', {name:'Outcome',exact:true}).inputValue(), 'sent');
  assert.equal(await v.getByLabel('Search messages', {exact:true}).inputValue(), '');
  await v.goto(base+'/settings/api-usage',{waitUntil:'networkidle'});
  assert.equal(new URL(v.url()).pathname,'/settings/api-usage','Viewer session must be valid');
  await v.getByRole('region',{name:'Account spending controls'}).waitFor();
  assert.equal(await v.getByRole('button',{name:'Change budget',exact:true}).count(),0,'Viewer cannot edit budget');
  await v.screenshot({path:join(out,device+'-viewer-api-usage.png'),fullPage:true});
  const denied=await v.evaluate(async()=>{ const r=await fetch('/api/automation',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({paused:true})});return {status:r.status,url:r.url,body:await r.text()}; });
  writeFileSync(join(out,device+'-permission.json'),JSON.stringify(denied));
  assert.equal(denied.status,403,'Viewer cannot pause automation');
  await v.goto(base+'/settings/integrations',{waitUntil:'networkidle'});
  await v.getByRole('tab',{name:'Core',exact:true}).click();
  const readOnlyCard=v.locator('#sam');
  assert.equal(await readOnlyCard.locator('input').count(),0,'Viewer should not be offered credential entry');
  assert.equal(await readOnlyCard.getByRole('button',{name:/^(Save|Test connection|Remove)$/}).count(),0,'Viewer should not be offered blocked integration actions');
  const deniedIntegration=await v.evaluate(async()=>{const response=await fetch('/api/integrations',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({values:{}})});return response.status;});
  assert.equal(deniedIntegration,403,'Integration write permission must be enforced by the API');
  const deniedTest=await v.evaluate(async()=>{const response=await fetch('/api/integrations/test',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({integration:'audit-no-provider'})});return response.status;});
  assert.equal(deniedTest,403,'Viewer cannot initiate provider tests');
  await v.goto(base+'/settings/content',{waitUntil:'networkidle'});
  await v.getByRole('article',{name:'Read-only email template',exact:true}).waitFor();
  assert.equal(await v.getByRole('button',{name:/Save draft|Publish|Send test/i}).count(),0,'Viewer cannot edit, publish or send template tests');
  const templates=v.getByRole('navigation',{name:'Email templates',exact:true}).getByRole('button');
  if(await templates.count()>1) await templates.nth(1).click();
  await v.getByRole('article',{name:'Read-only email template',exact:true}).waitFor();
  await v.screenshot({path:join(out,device+'-viewer-content.png')});
  await v.getByRole('tab',{name:/^Saved proposal text/}).click();
  assert.equal(await v.getByRole('button',{name:/Add snippet|^Edit$|^Delete$/}).count(),0,'Viewer can read snippets without unusable mutation controls');
  await v.goto(base+'/agents',{waitUntil:'networkidle'});
  await v.getByText('Automation schedules and manual controls',{exact:true}).click();
  assert.equal(await v.getByRole('button',{name:'Run now',exact:true}).count(),0,'Viewer must not be offered manual execution');
  const deniedRun=await v.evaluate(async()=>{const response=await fetch('/api/agents/scoring-engine/run',{method:'POST',headers:{'Content-Type':'application/json'},body:'{}'});return response.status;});
  assert.equal(deniedRun,403,'Viewer must not enqueue a job');
  assert.equal(await v.getByRole('button',{name:/^(Pause|Resume) everything$/}).count(),0,'Viewer cannot operate automation controls');
  // Next can send HTTP 200 before a streamed notFound() finishes. The
  // rendered denial and absence of privileged content are the page contract.
  await v.goto(base+'/admin/accounts',{waitUntil:'networkidle'});
  await v.getByRole('heading',{name:'That page or record is unavailable',exact:true}).waitFor();
  assert.equal(await v.getByRole('heading',{name:'All accounts',exact:true}).count(),0,'Viewer cannot see platform account data');
  assert.equal(await v.getByRole('link',{name:'Quick look',exact:true}).count(),0,'Viewer cannot inspect platform accounts');
  results.push({device,role:'viewer',route:'/settings/api-usage',status:'permission checks passed',screenshot:device+'-viewer-api-usage.png'});
  await v.goto(base+'/more',{waitUntil:'networkidle'});
  if(device!=='desktop') await v.getByRole('button',{name:'Open menu',exact:true}).click();
  const viewerMenu=v.getByRole('navigation',{name:'Main',exact:true});
  await viewerMenu.getByRole('button',{name:'Account',exact:true}).click();
  await viewerMenu.getByRole('button',{name:'Sign out',exact:true}).click();
  await v.waitForURL('**/login',{waitUntil:'domcontentloaded'});
  await v.goto(base+'/today',{waitUntil:'domcontentloaded'});
  assert.equal(new URL(v.url()).pathname,'/login','Signing out removes authenticated access');
  results.push({device,role:'viewer',route:'/more',status:'sign-out checked'});
  await v.goto(base+'/signup',{waitUntil:'networkidle'});
  await v.route('**/api/auth/signup',r=>r.fulfill({status:503,contentType:'application/json',body:JSON.stringify({error:'SQLSTATE private diagnostic'})}));
  await v.getByLabel('Your name',{exact:true}).fill('Audit Applicant');
  await v.getByLabel('Company name',{exact:true}).fill('Audit Applicant Company');
  await v.getByRole('button',{name:'Continue',exact:true}).click();
  await v.getByLabel('Work email',{exact:true}).fill('ui-new@example.test');
  await v.getByRole('button',{name:'Edit company',exact:true}).click();
  assert.equal(await v.getByLabel('Company name',{exact:true}).inputValue(),'Audit Applicant Company');
  await v.getByRole('button',{name:'Continue',exact:true}).click();
  await v.reload({waitUntil:'networkidle'});
  assert.equal(await v.getByLabel('Work email',{exact:true}).inputValue(),'ui-new@example.test');
  await v.getByLabel('Password',{exact:true}).fill('DisposableUiAudit123!');
  await v.getByRole('button',{name:/Start.*7-day free trial/}).click();
  await v.locator('form').getByRole('alert').waitFor();
  assert(!(await v.locator('form').getByRole('alert').innerText()).includes('SQLSTATE'),'Signup must hide technical diagnostics');
  assert(await v.getByRole('button',{name:/Start.*7-day free trial/}).isEnabled(),'Failed signup remains retryable');
  results.push({device,role:'visitor',route:'/signup',status:'service failure recovery checked; account creation not attempted'});
  await v.goto(base+'/forgot-password',{waitUntil:'networkidle'});
  let resetRequests=0;
  await v.route('**/api/auth/forgot-password',r=>{resetRequests++;return r.fulfill({status:503,contentType:'application/json',body:JSON.stringify({error:'SQLSTATE private diagnostic'})});});
  await v.getByLabel('Email',{exact:true}).fill('ui-owner@example.test');
  await v.locator('form').evaluate(form=>{form.requestSubmit();form.requestSubmit();});
  await v.getByRole('alert').filter({hasText:'We could not confirm whether a reset link was sent'}).waitFor();
  assert.equal(resetRequests,1,'Repeated password-help submissions must send one request');
  assert.equal(await v.getByLabel('Email',{exact:true}).inputValue(),'ui-owner@example.test');
  assert(await v.getByRole('button',{name:'Try again',exact:true}).isEnabled());
  await v.unroute('**/api/auth/forgot-password');
  await v.route('**/api/auth/forgot-password',r=>r.fulfill({status:200,contentType:'application/json',body:JSON.stringify({ok:true,delivered:false})}));
  await v.getByRole('button',{name:'Try again',exact:true}).click();
  await v.getByRole('alert').filter({hasText:'A reset link was not sent'}).waitFor();
  await v.unroute('**/api/auth/forgot-password');
  await v.goto(base+'/reset-password?token=invalid-audit-token',{waitUntil:'networkidle'});
  await v.route('**/api/auth/reset-password',r=>r.fulfill({status:503,contentType:'application/json',body:JSON.stringify({error:'SQLSTATE private diagnostic'})}));
  await v.getByLabel('New password',{exact:true}).fill('DisposableUiAudit456!');
  await v.getByLabel('Confirm password',{exact:true}).fill('DisposableUiAudit456!');
  await v.getByRole('button',{name:'Update password',exact:true}).click();
  await v.getByRole('alert').filter({hasText:'We could not confirm your password change'}).waitFor();
  assert(!(await v.locator('form').getByRole('alert').innerText()).includes('SQLSTATE'));
  await v.getByRole('link',{name:'Request a new reset link',exact:true}).waitFor();
  assert(await v.getByRole('button',{name:'Update password',exact:true}).isEnabled());
  await v.unroute('**/api/auth/reset-password');
  results.push({device,role:'visitor',route:'/forgot-password and /reset-password',status:'duplicate submission, unavailable delivery and password failure recovery checked; no email or password change performed'});
  // Public footer links must land on an existing section, including from a
  // different page. No signup or other write is performed here.
  await v.unroute('**/api/auth/signup');
  await v.goto(base+'/privacy',{waitUntil:'networkidle'});
  await v.getByRole('navigation',{name:'Platform',exact:true}).getByRole('link',{name:'Platform overview',exact:true}).click();
  await v.waitForURL('**/platform');
  await v.getByRole('heading',{level:1,name:'Government bid management from discovery to review'}).waitFor();
  results.push({device,role:'visitor',route:'/privacy',status:'footer navigation to platform overview checked'});
  if(device!=='desktop') {
    for(const route of ['/', '/privacy']) {
      await v.goto(base+route,{waitUntil:'networkidle'});
      const trigger=v.getByRole('button',{name:'Open navigation',exact:true});
      await trigger.click();
      const menu=v.getByRole('dialog',{name:'Explore Brost Co',exact:true});
      await menu.waitFor();
      assert(await menu.evaluate(el=>el.matches(':modal')),'Public menu must isolate the page');
      const close=menu.getByRole('button',{name:'Close navigation',exact:true});
      assert(await close.evaluate(el=>document.activeElement===el));
      await v.keyboard.press('Shift+Tab');
      assert(await menu.getByRole('link',{name:'Start free trial',exact:true}).evaluate(el=>document.activeElement===el),'Keyboard focus stays inside the menu');
      await v.screenshot({path:join(out,`${device}-public-menu-${route==='/'?'home':'privacy'}.png`)});
      await v.keyboard.press('Escape');
      await menu.waitFor({state:'hidden'});
      assert(await trigger.evaluate(el=>document.activeElement===el));
      await trigger.click();
      await menu.getByRole('link',{name:'Pricing',exact:true}).click();
      await v.waitForURL('**/pricing-guide');
      await v.locator('#usage').waitFor();
      await menu.waitFor({state:'hidden'});
      await v.goBack({waitUntil:'networkidle'});
      assert.equal(new URL(v.url()).pathname,route);
      results.push({device,role:'visitor',route,status:'public menu, focus isolation, Escape, pricing link and Back checked'});
    }
  }
  await viewer.close();
  checkpoint();
  } catch(error) {
    failures.push({device,status:'workflow blocked',error:String(error.stack ?? error.message)});checkpoint();
    for(const [index,context] of browser.contexts().entries()) {
      for(const [tab,page] of context.pages().entries()) {
        await page.screenshot({path:join(out,`${device}-failure-${index}-${tab}.png`)}).catch(()=>{});
        writeFileSync(join(out,`${device}-failure-${index}-${tab}.json`),JSON.stringify({url:page.url(),text:await page.locator('body').innerText().catch(()=>'' )}));
      }
      await context.close();
    }
  }
 }
 } catch(error) {
 failures.push({status:'workflow blocked',error:String(error.stack ?? error.message)});
 for(const [index,context] of browser.contexts().entries()) {
  for(const [tab,page] of context.pages().entries()) {
   await page.screenshot({path:join(out,`failure-${index}-${tab}.png`)}).catch(()=>{});
   writeFileSync(join(out,`failure-${index}-${tab}.json`),JSON.stringify({url:page.url(),text:await page.locator('body').innerText().catch(()=>'' )}));
  }
 }
 process.exitCode=1;
} finally {
 const hydrationDiagnostics=diagnostics.filter(x=>/hydrati|Minified React error #41[89]|cannot be a descendant|did not match/i.test(x.error));
 if(hydrationDiagnostics.length) failures.push({status:'shell hydration errors',count:hydrationDiagnostics.length});
 writeFileSync(join(out,'diagnostics.json'),JSON.stringify(diagnostics,null,2));
 writeFileSync(join(out,'results.json'),JSON.stringify({scope:'Synthetic owner and visitor render checks. Not a production workflow sign-off.',results,failures},null,2));
 await browser.close();
}
console.log(JSON.stringify({captured:results.length,needsReview:failures.length}));
for (const failure of failures) {
  const error=String(failure.error??failure.errors?.join('; ')??'').replace(/\/vendor\/[^\s"']+/g,'/vendor/[token]').slice(0,3000);
  console.error(JSON.stringify({device:failure.device,route:failure.route,task:failure.task,status:failure.status,error}));
  // Keep a bounded, token-free diagnosis visible without downloading the screenshot archive.
  if(process.env.GITHUB_ACTIONS==='true') {
    const route=String(failure.route??'').split('?')[0].replace(/\/vendor\/.*/, '/vendor/[token]');
    const where=error.match(/(?:browser|[a-z-]*workflows)\.mjs:\d+(:\d+)?/)?.[0]??'';
    const label=[failure.device,route,failure.task,failure.status,failure.http,failure.overflow?'overflow':'',where].filter(Boolean).join(' ');
    console.error('::error::'+label.replace(/[^a-zA-Z0-9_ .:/[\]-]/g,' '));
  }
}
if(failures.length) process.exitCode=1;
