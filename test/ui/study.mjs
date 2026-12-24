import {start} from './base.mjs';import {execSync} from 'node:child_process';
const k=await start(8830,'/tmp/homes');const {p,ok,wait,txt,press,fs}=k;
const click=(s,t)=>p.evaluate((s,t)=>{const e=[...document.querySelectorAll(s)].find(e=>!t||e.textContent.trim().startsWith(t));if(!e)throw Error('none '+s+' '+t);e.click()},s,t);
const tool=v=>p.select('#panel-a .tools select',v);
try{
 await tool('search');await wait(400);await press('Original and grammar');await wait(500);await press('Agapē near God');await wait(1200);await k.shot('s1');ok('agape near God',/\d+ verses, /.test(await txt('#panel-a')),(await txt('#panel-a')).slice(0,400));
 ok('marks',(await p.$$eval('#panel-a .hit mark',e=>e.map(x=>x.textContent))).some(x=>/love/i.test(x)));
 await press('Clear');await wait(400);await press('Every command in Romans');await wait(900);await k.shot('s2');console.log((await txt('#panel-a')).match(/[\d,]+ verses?, [\d,]+ uses?/)?.[0]);
 await press('Clear');await wait(400);await p.type('.term input','grace');await wait(600);console.log(await p.$$eval('.term .found-row',e=>e.slice(0,5).map(x=>x.textContent)));await click('.term .found-row');await wait(400);await p.select('.term select','dative');await wait(400);await p.click('#panel-a .btn');await wait(800);ok('english to greek + case',/verses?,/.test(await txt('#panel-a')));
 await k.omni('shepherd');await wait(1500);ok('omnibox goes to english',(await txt('#panel-a')).includes('Original words behind'));
 await k.omni('Ephesians 2');await click('.vn','8');await wait(300);await k.shot('s3');await press('Tag');await wait(300);await press('+ Grace');await wait(300);await k.shot('s4');await p.keyboard.press('Escape');
 await click('#versebar .sw');await press('Notes','.tabs');await wait(500);await k.shot('s5');ok('topic chip',(await txt('#panel-a')).includes('Grace'));await press('Topics');await wait(400);await click('.found-row','Grace');await wait(600);await k.shot('s6');ok('topic lists verse',(await txt('#panel-a')).includes('Ephesians 2:8'));
 await press('Highlights');await wait(500);ok('highlights',(await txt('#panel-a')).includes('Gold (1)'));
 await tool('study');await wait(300);await press('Sermon');await wait(500);await click('.vn','8');await press('Study');await wait(300);
 await p.evaluate(()=>[...document.querySelectorAll('.w')].find(e=>e.textContent==='grace').click());await wait(900);await press('Add to study');await wait(300);await press('Guide');await wait(700);await press('Add to study');await tool('study');await wait(700);
 await p.type('#panel-a form input','Romans 5:1-5');await press('Add passage');await wait(500);await p.evaluate(()=>document.querySelector('#panel-a .body').scrollTop=0);await k.shot('s7');ok('blocks',(await p.$$('.block')).length===20,(await p.$$('.block')).length);
 await click('.blocks .block:last-child [title=Remove]');await wait(200);await press('Undo');await wait(300);ok('undo remove',(await p.$$('.block')).length===20);
 await press('Word','.panel .body');await wait(1500);const f=fs.readdirSync(k.dl)[0];ok('word file',/docx$/.test(f||''),f);if(f)fs.copyFileSync(k.dl+'/'+f,'/tmp/npm/study.docx');
 await p.evaluate(()=>{window.print=()=>{window.printed=1}});await press('Print');await wait(700);ok('print',await p.evaluate(()=>window.printed===1));await p.pdf({path:'/tmp/npm/print.pdf'});
 await wait(600);const st=k.state();ok('only references kept',st.studies[0].blocks.filter(b=>b.t==='verse').every(b=>!b.text&&b.a));
 await tool('plans');await wait(400);await k.shot('s8');await click('.found-row','Old and New');await wait(400);await k.shot('s9');await click('.reading input');await wait(200);await click('.reading:nth-child(2) input');await wait(200);ok('day read',(await txt('#panel-a')).includes('1 of 365'));
 await click('.vn','9');await wait(200);await press('Learn');await wait(500);ok('learn',(await txt('#panel-a')).includes('1 verse to review'),(await txt('#panel-a')));await press('Review');await wait(500);await k.shot('s10');ok('review text',(await txt('.stage')).length>20);await press('First letters');await wait(200);console.log(await txt('.stage'));await press('Missing words');await wait(200);await k.shot('s11');await press('From memory');await p.type('.stage textarea','not by works so that no one can boast');await press('Check');await wait(200);await k.shot('s12');await press('I knew it');await wait(300);ok('done',(await txt('.review')).includes('Done'));await press('Close','.review');await wait(600);ok('scheduled',k.state().memory[0].box===1);
}catch(e){console.log('THREW',e);await k.shot('err')}finally{await k.end()}
