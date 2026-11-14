/** Real-game WebGL plus isolated result-component portrait regression. */
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { chromium } from 'playwright';
const out = process.env.SAFE_ONLY ? 'shots/portrait-overlays/safe-area' : 'shots/portrait-overlays/after';
mkdirSync(out, { recursive: true });
const port = Number(process.env.OVERLAY_PORT || 5176);
const server = spawn(process.execPath, ['node_modules/vite/bin/vite.js', '--port', String(port), '--strictPort'], { stdio: 'ignore', windowsHide: true });
const results = { cases: [], limitations: ['Chromium emulation is not physical mobile hardware.', 'The extra honor fixture and retired screenshot preview are component-level; the real failure wall is tested separately.'] };
const executablePath = process.env.CHROME_PATH || [
 '/usr/bin/google-chrome',
 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
].find(existsSync);
let browser;
async function inspect(page, selector) {
 return page.locator(selector).evaluate(el => { const b=el.getBoundingClientRect(), s=getComputedStyle(el), hit=document.elementFromPoint(b.x+b.width/2,b.y+b.height/2);return {x:b.x,y:b.y,w:b.width,h:b.height,right:b.right,bottom:b.bottom,hit:hit===el||el.contains(hit),hitClass:hit?.outerHTML.slice(0,300),display:s.display,overflow:el.scrollWidth>el.clientWidth+1}; });
}
async function check(page, name, selectors, portrait) {
 const row={viewport:page.viewportSize(),name,targets:[]};
 for(const sel of selectors){const b=await inspect(page,sel);row.targets.push({sel,...b});assert(b.x>=-1&&b.y>=-1&&b.right<=row.viewport.width+1&&b.bottom<=row.viewport.height+1,JSON.stringify(row));assert(b.hit,JSON.stringify(row));if(portrait)assert(b.w>=44&&b.h>=44,JSON.stringify(row));}
 await page.screenshot({path:`${out}/${row.viewport.width}x${row.viewport.height}-${name}.png`});results.cases.push(row);console.log(`${row.viewport.width} ${name}`);
}
try {
 for(let n=0;n<80;n++){try{if((await fetch(`http://localhost:${port}`)).ok)break;}catch{}await new Promise(r=>setTimeout(r,250));}
 browser=await chromium.launch({...(executablePath ? { executablePath } : {}),headless:true,args:['--use-gl=angle','--use-angle=swiftshader','--enable-unsafe-swiftshader','--ignore-gpu-blocklist','--disable-gpu-sandbox']});results.browser=browser.version();
 for(const [width,height,safe=false] of (process.env.SAFE_ONLY?[[320,568,true]]:[[320,568],[390,844],[430,932],[844,390],[1440,900]])){
 const portrait=width<height;const ctx=await browser.newContext({viewport:{width,height},hasTouch:width<1000,isMobile:width<1000,deviceScaleFactor:1});const page=await ctx.newPage();page.setDefaultTimeout(30000);const errors=[];page.on('pageerror',e=>errors.push(e.message));
 try{
 await page.goto(`http://localhost:${port}/?harness=1${width<1000?'&mobile=1':''}`,{timeout:90000});await page.waitForFunction(()=>window.__harness?.ready,null,{timeout:90000});
 if(width<1000){await page.locator('.driver-select-go').click();await page.waitForFunction(()=>__harness.mobileStatus().activation==='ready');}
 if(safe){results.safeArea={top:44,bottom:34};await page.addStyleTag({content:await page.evaluate(async()=>{const names=['highlightVideo','honorHighlights','capturePreview','finaleOverlay'];return (await Promise.all(names.map(n=>fetch('/src/hud/'+n+'.css?direct').then(r=>r.text())))).join('\n').replace(/env\(safe-area-inset-top\)/g,'44px').replace(/env\(safe-area-inset-bottom\)/g,'34px').replace(/env\(safe-area-inset-(left|right)\)/g,'0px');})});}
 await page.evaluate(()=>{__harness.scenario('start');__harness.advance(3);__harness.playHighlightReplay();__harness.advance(.6);__harness.render();});await page.waitForTimeout(650);
 assert(await page.evaluate(()=>!!document.querySelector('#app > canvas').getContext('webgl2')),'WebGL2 unavailable');
 await check(page,'replay',['.highlight-btn-play','.highlight-btn-restart','.highlight-btn-continue','.highlight-scrubber-track'],portrait);
 await page.locator('.highlight-btn-play').click();await page.locator('.highlight-btn-restart').click();await page.locator('.highlight-scrubber-track').click();await page.locator('.highlight-btn-continue').click();assert.equal(await page.locator('.highlight-video-overlay').evaluate(e=>e.classList.contains('on')),false);
 await page.evaluate(()=>{__harness.scenario('finale-certificate');__harness.render();});await page.waitForTimeout(700);
 if(safe)assert.equal(await page.locator('.finale-skip').evaluate(el=>Math.round(el.getBoundingClientRect().top)),44);await check(page,'finale',['.finale-skip','.finale-primary','.finale-utilities [data-action="continue"]'],portrait);
 await page.locator('.finale-skip').click();assert.equal(await page.locator('.finale-overlay').evaluate(e=>e.classList.contains('on')),false);
 const actual=await page.evaluate(()=>{const r=__harness.singleHonorCase(true);__harness.advance(5);__harness.render();return r;});results.cases.push({viewport:{width,height},name:'real-failure-honor',actual});await page.waitForTimeout(500);
 await check(page,'honors-real',['#app .honor-review-retry','#app .honor-review-exit'],portrait);
 await page.locator('#app .honor-review-exit').click();assert.equal(await page.locator('#app .honor-review').evaluate(e=>e.classList.contains('on')),false);
 await page.evaluate(async()=>{__harness.scenario('start');__harness.render();const host=document.createElement('div');host.id='overlay-fixture';host.style.cssText='position:fixed;inset:0;z-index:200';document.body.append(host);window.fixtureCalls=[];const {HonorHighlights}=await import('/src/hud/honorHighlights.ts');window.hon=new HonorHighlights(host,()=>fixtureCalls.push('continue'),()=>fixtureCalls.push('retry'),()=>fixtureCalls.push('exit'));const names=['盛世狂龙','山姆奥特曼','双子女将','KK','克劳德','齐天大圣'];hon.show({mode:'independent',racers:names.map((name,id)=>({id,name,portraitUrl:'/src/assets/drivers/axle.webp',color:0x55e7ff,place:id+1,score:440-id*50})),highlights:Array.from({length:4},(_,i)=>({id:`test-${i}`,title:'精准穿门与破浪飞行',detail:'沿白雾航线穿过目标门，保持速度顺利落水。',racerId:i,count:3,score:120,rarity:'gold',badge:'黄金荣耀',icon:'★'})),summary:{score:480,counts:{flight:4},awards:[]},resultLabel:'本局已完成 · 赛后成就回顾',canContinue:true,autoEntered:false,historyHonorScore:1440});hon.update(2.7);hon.update(2.2);});await page.waitForTimeout(450);
 await check(page,'honors',['#overlay-fixture .honor-review-continue','#overlay-fixture .honor-review-retry','#overlay-fixture .honor-review-exit'],portrait);
 for(const key of ['continue','retry','exit'])await page.locator(`#overlay-fixture .honor-review-${key}`).click();assert.deepEqual(await page.evaluate(()=>fixtureCalls),['continue','retry','exit']);const cards=page.locator('#overlay-fixture .honor-review-cards');await cards.evaluate(el=>el.scrollTop=el.scrollHeight);await page.locator('#overlay-fixture .honor-review-card').last().click();
 await page.evaluate(async()=>{hon.hide();const {CapturePreview}=await import('/src/hud/capturePreview.ts');const host=document.querySelector('#overlay-fixture');window.cap=new CapturePreview(host,{supports(){return false}},()=>{},v=>fixtureCalls.push(v?'show':'hide'));const canvas=document.querySelector('#app > canvas');__harness.render();const blob=await new Promise(r=>canvas.toBlob(r));cap.show(blob,'portrait-test.png');});await page.waitForTimeout(250);
 await check(page,'capture-component',['#overlay-fixture .capture-preview-close','#overlay-fixture .capture-preview-primary','#overlay-fixture .capture-preview-return'],portrait);
 await page.locator('#overlay-fixture .capture-preview-return').click();assert.equal(await page.evaluate(()=>cap.visible()),false);
 assert.deepEqual(errors,[]);results.cases.push({viewport:{width,height},pageErrors:errors});
 }finally{await ctx.close();}
 }
}catch(e){results.error=e.stack;process.exitCode=1;console.error(e);}finally{if(browser)await browser.close();server.kill();results.finishedAt=new Date().toISOString();writeFileSync(`${out}/results.json`,JSON.stringify(results,null,2));console.log(`Stopped own Vite PID ${server.pid}; evidence ${out}`);}
