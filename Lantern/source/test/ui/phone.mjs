import puppeteer from 'puppeteer-core'; import {spawn} from 'node:child_process'; import fs from 'node:fs';
// Phone layout in Chrome with touch. DIR=unzipped data, RUN=folder with lantern, data and library, OUT=screenshots
const {DIR='/tmp/dd',RUN='/tmp/run',OUT='/tmp/npm',MOCK=new URL('../mock_esv.mjs',import.meta.url).pathname}=process.env,home=fs.mkdtempSync('/tmp/lanternhome');
const mock=spawn('node',[MOCK,'8861'],{env:{...process.env,DIR},stdio:'inherit'});
const srv=spawn(RUN+'/lantern',[],{env:{...process.env,LANTERN_PLATFORM:'ios',LANTERN_ROOT:RUN,LANTERN_HOME:home,LANTERN_PORT:'8860',LANTERN_NO_WINDOW:'1',LANTERN_ESV_BASE:'http://127.0.0.1:8861'}});
const url=await new Promise(r=>srv.stdout.on('data',d=>r(String(d).trim())));srv.stderr.on('data',d=>console.log('SRV',String(d)));
const b=await puppeteer.launch({executablePath:'/usr/bin/google-chrome',args:['--no-sandbox','--no-proxy-server']});
const p=await b.newPage();const errs=[];p.on('pageerror',e=>errs.push(e.message));p.on('console',m=>m.type()==='error'&&errs.push(m.text()));
const view=(w,h,m=true)=>p.setViewport({width:w,height:h,deviceScaleFactor:2,isMobile:m,hasTouch:true}),wait=ms=>new Promise(r=>setTimeout(r,ms)),shot=n=>p.screenshot({path:`${OUT}/p-${n}.png`});
let bad=0;const ok=(n,c,x='')=>{if(!c)bad++;console.log(c?'ok  ':'FAIL',n,c?'':x)},txt=s=>p.$eval(s,e=>e.textContent.normalize('NFC')).catch(()=>''),sheet=()=>p.$eval('#desk',e=>e.dataset.sheet);
const tapText=(t,root='body')=>p.evaluateHandle((t,root)=>[...document.querySelectorAll(`${root} button,${root} summary,${root} .w`)].find(e=>e.textContent.trim()===t||e.title===t),t,root).then(h=>h.asElement().tap());
const fits=async n=>{const o=await p.evaluate(()=>{const W=innerWidth,out=[];if(document.documentElement.scrollWidth>W)out.push('page '+document.documentElement.scrollWidth);for(const e of document.querySelectorAll('#bar *,.tabs>*,#versebar>*,dialog[open] button,dialog[open] input,.body button,.body input')){const r=e.getBoundingClientRect();if(r.width&&(r.right>W+1||r.left<-1)&&!e.closest('.seg,.time,.map'))out.push(e.tagName+'.'+e.className+' '+e.textContent.slice(0,20)+' '+Math.round(r.right))}return out.slice(0,5)});ok('fits: '+n,!o.length,o.join('; '))};
try{
 await view(390,844);await p.goto(url);await wait(900);await shot('0-home');await fits('home');ok('home first',(await txt('#home')).includes('Continue reading'));await (await p.$('#homebtn')).tap();await wait(300);await shot('1-first');await fits('first screen');ok('sheet starts shut',await sheet()==='shut');
 const w=await p.evaluateHandle(()=>[...document.querySelectorAll('.w')].filter(e=>e.textContent==='loved')[0]);await w.evaluate(e=>e.scrollIntoView({block:'end'}));await w.tap();await wait(800);await shot('2-word');
 ok('word opens sheet',await sheet()==='open'&&(await txt('#panel-a')).includes('ἀγαπάω'));await fits('word');
 ok('word still in view',await p.evaluate(()=>{const r=document.querySelector('.w.on').getBoundingClientRect(),b=document.querySelector('#reader').getBoundingClientRect();return r.top>=b.top&&r.bottom<=b.bottom}));
 for(const t of ['Verse','Commentary','Guide','Notes']){await tapText(t,'.tabs');await wait(500);await shot('3-'+t);await fits(t);ok(t+' has content',(await txt('.body')).length>40)}
 for(const t of ['xref','search','atlas','study','subjects','senses','sermons','books','courses','plans','lexicon','fathers','confessions','spurgeon','sentence','ancient','speakers','quotes','manuscripts','gospels','diagram']){await p.select('.tools select',t);await wait(900);await shot('4-'+t);await fits(t)}
 await tapText('Word','.tabs');await wait(300);await tapText('Word','.tabs');await wait(300);ok('same tab shuts it',await sheet()==='shut');
 await p.evaluate(()=>document.querySelector('.vn[data-v="16"]').scrollIntoView({block:'center'}));await (await p.$('.vn[data-v="16"]')).tap();await wait(300);await p.$eval('.vn[data-v="18"]',e=>e.scrollIntoView({block:'start'}));await (await p.$('.vn[data-v="18"]')).tap();await wait(300);await shot('5-range');await fits('verse bar');
 ok('range by tapping',(await txt('#place'))==='John 3:16–18',await txt('#place'));await p.$eval('.vn[data-v="16"]',e=>e.scrollIntoView({block:'start'}));await (await p.$('.vn[data-v="16"]')).tap();await wait(200);ok('range closes',await p.$eval('#versebar',e=>e.hidden));
 for(const s of ['#place','#library','#settings']){await (await p.$(s)).tap();await wait(400);await shot('6-'+s.slice(1));await fits(s);await p.keyboard.press('Escape');await wait(100)}
 // swipe
 const c=await p.createCDPSession(),sw=async(x1,x2)=>{await c.send('Input.dispatchTouchEvent',{type:'touchStart',touchPoints:[{x:x1,y:300}]});await c.send('Input.dispatchTouchEvent',{type:'touchMove',touchPoints:[{x:(x1+x2)/2,y:302}]});await c.send('Input.dispatchTouchEvent',{type:'touchMove',touchPoints:[{x:x2,y:302}]});await c.send('Input.dispatchTouchEvent',{type:'touchEnd',touchPoints:[]});await wait(700)};
 await sw(320,80);ok('swipe to next chapter',(await txt('.chapter-title'))==='John 4',await txt('.chapter-title'));await sw(80,320);ok('swipe back',(await txt('.chapter-title'))==='John 3');
 // sheet drag
 const g=await p.$eval('.grip',e=>{const r=e.getBoundingClientRect();return r.top+8});await p.mouse.move(195,g);await p.mouse.down();await p.mouse.move(195,300,{steps:4});await p.mouse.up();await wait(300);ok('drag opens sheet',await sheet()==='open',await sheet());await p.mouse.move(195,308);await p.mouse.down();await p.mouse.move(195,60,{steps:4});await p.mouse.up();await wait(300);ok('drag to full',await sheet()==='full',await sheet());
 // key and ESV stand-in
 await p.evaluate(()=>document.querySelector('.grip').dispatchEvent(new KeyboardEvent('keydown',{key:'Enter'})));await wait(300);await (await p.$('#notice .btn')).tap();await wait(300);await p.type('dialog input','good');await tapText('Turn on the ESV','dialog');await wait(1200);ok('ESV on',(await txt('#credit')).includes('Crossway'));await shot('7-esv');await fits('esv');
 await (await p.$('.fn')).tap();await wait(200);ok('footnote by tap',await p.$eval('#tip',e=>!e.hidden));
 // settings brought from a computer with two panels
 await p.evaluate(()=>{});await view(375,667);await wait(300);await shot('8-se');await fits('small phone');
 await view(320,568);await wait(300);await fits('smallest phone');
 await view(844,390);await wait(400);await shot('9-landscape');await fits('landscape');
 await view(1024,768,false);await wait(400);await shot('10-ipad');await fits('ipad');await view(1366,1024,false);await wait(400);await shot('11-ipad13');await view(820,1180,false);await wait(400);await shot('12-ipad-tall');await fits('ipad tall');
}catch(e){bad++;console.log(e)}
console.log(errs.length?'ERRORS '+errs.join('\n'):'no page errors');await b.close();mock.kill();srv.kill();fs.rmSync(home,{recursive:true,force:true});process.exit(bad?1:0);
