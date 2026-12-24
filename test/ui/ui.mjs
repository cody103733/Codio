import puppeteer from 'puppeteer-core'; import {spawn} from 'node:child_process'; import fs from 'node:fs';
fs.rmSync('/tmp/home',{recursive:true,force:true});
const mock=spawn('node',[process.env.MOCK||'/home/user/codio/test/mock_esv.mjs','8801'],{env:{...process.env,DIR:'/tmp/dd'},stdio:'inherit'});
const srv=spawn('/tmp/run/lantern',[],{env:{...process.env,LANTERN_ROOT:'/tmp/run',LANTERN_HOME:'/tmp/home',LANTERN_PORT:'8800',LANTERN_NO_WINDOW:'1',LANTERN_ESV_BASE:'http://127.0.0.1:8801'}});
const url=await new Promise(r=>srv.stdout.on('data',d=>r(String(d).trim())));srv.stderr.on('data',d=>console.log('SRV',String(d)));
const b=await puppeteer.launch({executablePath:'/usr/bin/google-chrome',args:['--no-sandbox','--no-proxy-server'],defaultViewport:{width:1500,height:940}});
const p=await b.newPage();const errs=[];p.on('pageerror',e=>errs.push(e.message+(e.stack||'').slice(0,300)));p.on('console',m=>m.type()==='error'&&errs.push(m.text()+' '+(m.location().url||'')));
const shot=n=>p.screenshot({path:`/tmp/npm/${n}.png`}),wait=ms=>new Promise(r=>setTimeout(r,ms));
const ok=(n,c,x='')=>console.log(c?'ok  ':'FAIL',n,x);
const txt=s=>p.$eval(s,e=>e.textContent.normalize('NFC')).catch(()=>null);
const click=(v,w)=>p.evaluate((v,w)=>{const e=[...document.querySelectorAll('.w')].find((e,i,l)=>e.textContent===w&&(()=>{let k=l.indexOf(e);const vn=[...document.querySelectorAll('.vn')].filter(x=>x.compareDocumentPosition(e)&4).pop();return vn&&+vn.dataset.v===v})());if(!e)return false;e.click();return true},v,w);
try{
 await p.goto(url);await wait(900);await p.click('#homebtn');await wait(100);await shot('1-first');
 ok('BSB loads without key',(await txt('#text')).includes('Nicodemus'));ok('notice',(await txt('#notice')).includes('free key'));
 await click(16,'loved');await wait(700);await shot('2-word');
 ok('word study',(await txt('#panel-a')).includes('ἀγαπάω'));ok('why',(await txt('.why'))?.includes('loved'),await txt('.why'));
 ok('commentary follows',(await txt('#panel-b')).includes('John 3:16'));
 await p.evaluate(()=>[...document.querySelectorAll('.w')].find(e=>e.textContent==='only').click());await wait(400);console.log(await txt('.why'));
 // key
 await p.click('#notice .btn');await wait(200);await shot('3-key');await p.type('dialog input','bad');await p.click('dialog form .btn');await wait(500);ok('bad key refused',(await txt('dialog .bad')).includes('not accept'));
 await p.$eval('dialog input',e=>e.value='good');await p.click('dialog form .btn');await wait(1500);
 ok('ESV on',(await txt('#credit')).includes('Crossway')&&(await txt('#notice'))==='');ok('no script',await p.evaluate(()=>!window.BAD&&!document.querySelector('#text script')));
 ok('esv footnote',await p.$('.fn')!==null);await shot('4-esv');
 await click(16,'world');await wait(500);ok('esv word',(await txt('#panel-a')).includes('κόσμος'),(await txt('.lemma')));
 // search & nav
 const omni=async q=>{await p.click('#q');await p.$eval('#q',e=>e.value='');await p.type('#q',q);await p.keyboard.press('Enter');await wait(900)};
 await omni('ps 23:1');ok('go to psalm',(await txt('.chapter-title'))==='Psalm 23');await click(1,'shepherd');await wait(600);await shot('5-psalm');ok('hebrew word',(await txt('#panel-a')).includes('רָעָה'),await txt('.why'));
 await omni('love');await shot('6-search');ok('search',(await txt('#panel-a')).includes('Original words behind')&&(await txt('#panel-a')).includes('MOCK'));
 await p.click('.tabs button:nth-child(2)');await wait(600);await shot('7-verse');ok('interlinear',(await p.$$('.iw')).length>3);
 await p.select('#panel-a .tools select','xref');await wait(600);ok('xref',(await p.$$('.hit')).length>5);await shot('8-links');
 await p.click('.tabs button:nth-child(5)');await wait(300);await p.type('.panel .ProseMirror','My shepherd note');await wait(700);ok('note saved',['json','journal'].some(x=>fs.existsSync('/tmp/home/notes.'+x)&&fs.readFileSync('/tmp/home/notes.'+x,'utf8').includes('My shepherd note')));
 await p.click('.vn[data-v="2"]');await wait(300);await p.click('.sw:nth-of-type(1)');await wait(500);ok('highlight',JSON.parse(fs.readFileSync('/tmp/home/userdata.json')).marks['19023002']==='gold');await shot('9-notes');
 await p.keyboard.press('Escape');await p.click('#place');await wait(300);await shot('10-place');await p.keyboard.press('Escape');
 // import
 fs.writeFileSync('/tmp/npm/My Pastor.txt','Psalm 23:1-3\nHe *leads* me. See John 10:11.\n\nSecond para <script>x</script>\n\nJohn 3:16: God gave\n');
 await p.click('#library');await wait(300);const f=await p.$('dialog input[type=file]');await f.uploadFile('/tmp/npm/My Pastor.txt');await wait(900);await shot('11-library');ok('import text',(await txt('dialog')).includes('Added My Pastor'));
 await f.uploadFile('/tmp/npm/Wesley.zip');await wait(2500);ok('import SWORD zip',(await txt('dialog')).includes("Added John Wesley's Notes"));
 await f.uploadFile('/tmp/npm/package.json');await wait(500);ok('bad import explained',await txt('dialog .bad'),await txt('dialog .bad'));
 await p.keyboard.press('Escape');await wait(400);ok('own commentary shows',(await txt('#desk')).includes('He leads me'));
 await p.evaluate(()=>{document.documentElement.dataset.theme='dark'});await wait(200);await shot('12-dark');
 await omni('John 21:15');await click(15,'love');await wait(600);console.log(await txt('.why'));
 await omni('Isaiah 53:5');await click(5,'transgressions');await wait(600);console.log(await txt('.why'));
 await p.keyboard.down('Alt');await p.keyboard.press('ArrowLeft');await p.keyboard.up('Alt');await wait(600);ok('back',(await txt('.chapter-title'))==='John 21');
 await omni('faith');ok('faith is a search',(await txt('#panel-a')).includes('πίστις'));
 await omni('G26');ok('strongs lookup',(await txt('#panel-a')).includes('ἀγάπη'));
 await p.setViewport({width:760,height:900});await wait(300);await shot('13-narrow');
 await p.setViewport({width:1500,height:940});await omni('John 3:18');await wait(500);await shot('14-john');
 // bibles
 const lib=async(k,f)=>{await p.click('#library');await wait(300);const [c]=await Promise.all([p.waitForFileChooser(),p.evaluate(k=>[...document.querySelectorAll('dialog .btn')].find(b=>b.textContent===k).click(),k)]);await c.accept([f]);for(let i=0;i<60&&!/Added|bad/.test(await p.$eval('dialog [role=status]',e=>e.textContent+e.className));i++)await wait(250);await wait(600)};
 const ver=async v=>{await p.select('#version select',v);await wait(900)};
 await ver('KJV');ok('KJV readable',(await txt('#credit')).includes('King James'));await click(16,'loved');await wait(500);ok('KJV word',(await txt('.lemma')).includes('ἀγαπάω'),await txt('.why'));
 await lib('Add a Bible','/tmp/bib/kjv-es.bblx');ok('import e-Sword',(await txt('dialog [role=status]')).includes('Added King James e-Sword'),await txt('dialog [role=status]'));await shot('15-bibles');
 await p.keyboard.press('Escape');ok('now reading it',(await txt('#version span'))==='KJV+');
 await omni('Ps 23:1');await wait(300);ok('title split',(await txt('h4.title'))==='A Psalm of David.');await click(1,'shepherd');await wait(600);ok('own bible word',(await txt('.lemma')).includes('רָעָה'));await shot('16-own');
 await omni('charity');ok('search own bible',(await txt('#panel-a')).includes('KJV+: 2'));
 await lib('Add a Bible','/tmp/bib/locked-kjv.bblx');ok('locked explained',(await txt('dialog [role=status]')).includes('locked'));await p.keyboard.press('Escape');
 await lib('Add a Bible','/home/user/seven1m/open-bibles/spa-rv1909.usfx.xml');ok('spanish',(await txt('#text')).includes('Jehová'));
 await p.evaluate(()=>{const r=[...document.querySelectorAll('dialog .work')].find(e=>e.textContent.includes('spa'));[...r.querySelectorAll('button')].find(b=>b.textContent==='Rename').click()});await p.$eval('.work-edit input',e=>e.value='ESV test');await p.click('.work-edit .btn');await wait(700);ok('rename',(await txt('#version span'))==='ESV test');
 await p.evaluate(()=>{for(let i=0;i<2;i++){const r=[...document.querySelectorAll('dialog .work')].find(e=>e.textContent.includes('ESV test'));[...r.querySelectorAll('button')].find(b=>/emove/.test(b.textContent)).click()}});await wait(1200);ok('remove',(await txt('#version span'))==='ESV'&&!fs.readdirSync('/tmp/home/library').some(f=>f.includes('spa')),fs.readdirSync('/tmp/home/library').join());
 await p.keyboard.press('Escape');
 // the stand-in ESV text, added as a file, must link through the ESV tags like the online one
 const book=JSON.parse(fs.readFileSync('/tmp/dd/bsb/43/3.json'));fs.writeFileSync('/tmp/bib/fake.txt',Object.entries(book).map(([v,t])=>`John 3:${v} `+t.map(k=>k[0]+k[1]).join(' ')).join('\n'));fs.renameSync('/tmp/bib/fake.txt','/tmp/bib/ESV.txt');
 await lib('Add a Bible','/tmp/bib/ESV.txt');await p.keyboard.press('Escape');await omni('John 3:16');await click(16,'world');await wait(600);ok('added ESV uses ESV tags',(await txt('.lemma')).includes('κόσμος')&&!(await txt('.why')).includes('matched through')&&(await txt('#credit')).includes('Crossway'));
 await p.click('.tabs button:nth-child(2)');await wait(500);ok('compare own',(await txt('.versions')).includes('KJV+'));
 await omni('Gen 1');ok('missing chapter',(await txt('#text')).includes('does not include this chapter'));
 // security
 const r=await fetch('http://127.0.0.1:8800/api/start');ok('no cookie refused',r.status===403);
 ok('scroll ok',await p.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
}catch(e){console.log('CRASH',e.message);await shot('crash')}
console.log('errors',errs);await b.close();srv.kill();mock.kill();process.exit();
