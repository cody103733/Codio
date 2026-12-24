// Lexicon tool: translation, word, definition and origin.
import {start} from './base.mjs';
const k=await start(8890,'/tmp/homel');const {p,ok,wait,txt,press}=k;
const body=()=>txt('#panel-a .body'),has=async(n,...x)=>{const t=await body()||'';ok(n,x.every(y=>t.includes(y)),x.filter(y=>!t.includes(y)).join('|')+' :: '+t.slice(0,400))},count=()=>p.evaluate(()=>document.querySelectorAll('#panel-a .lex').length);
const tap=w=>p.evaluate(w=>[...document.querySelectorAll('#text .w')].find(e=>e.textContent.trim().replace(/\W/g,'')===w).click(),w);
const lit=()=>p.evaluate(()=>{const e=document.querySelector('#panel-a .lex.on');if(!e)return'';const r=e.getBoundingClientRect(),b=document.querySelector('#panel-a .body').getBoundingClientRect();return e.dataset.strong+(r.top>=b.top&&r.top<b.bottom?' seen':' hidden')});
const tool=()=>p.evaluate(()=>{const s=document.querySelector('#panel-a .tools select');s.value='lexicon';s.dispatchEvent(new Event('change',{bubbles:true}))});
try{
 await k.omni('John 3:16');await tool();await wait(1200);
 await has('verse','Lexicon for John 3','Verse 16','Definition','Origin','loved','ἠγάπησεν','world; order and adornment');await k.shot('l1');
 const n=await count();await press('Hide small words','#panel-a');await wait(700);ok('hides small words',await count()<n&&await count()>200,`${await count()} of ${n}`);await press('Hide small words','#panel-a');await wait(700);
 await tap('world');await wait(1200);await has('tapping a word opens its definition','κόσμος','Where the word comes from');ok('not the table',await count()===0);await k.shot('l0');await tool();await wait(1200);ok('goes to the word tapped',await lit()==='G2889 seen',await lit());await has('its details open','Philosophers used it','English words from the same source');await k.shot('l2');
 const place=()=>txt('#place'),scroll=y=>p.evaluate(y=>{const e=document.querySelector('#panel-a .body');e.scrollTop=y==='end'?e.scrollHeight:e.scrollTop+y},y);
 await wait(500);await scroll(4500);await wait(700);const at=+(await place()).split(':')[1];ok('scrolling goes to the next verses',at>16&&at<21,await place());ok('the text follows',await p.evaluate(v=>{const r=document.querySelector(`.vn[data-v="${v}"]`).getBoundingClientRect();return r.top>100&&r.top<900},at));await k.shot('l3');
 await scroll(-6000);await wait(700);ok('and back',+(await place()).split(':')[1]<16,await place());
 await tap('world');await wait(900);await tool();await wait(1200);ok('back at a word tapped',(await lit()).endsWith('seen'),await lit());
 await p.evaluate(()=>[...document.querySelector('#panel-a .lex.on+.more').querySelectorAll('button')].find(b=>b.textContent==='Full word study').click());await wait(1200);await has('full study','← Chapter words','Where the word comes from','κόσμος');await k.shot('l4');
 await p.evaluate(()=>document.querySelector('#panel-a .origin button').click());await wait(1000);await has('root word opens','← Chapter words');
 await k.omni('Genesis 1:1');await wait(900);await tool();await wait(1500);await has('Hebrew','Lexicon for Genesis 1','Go on to Genesis 2','created','Hebrew','to create, bring something new');await k.shot('l5');
 await p.evaluate(()=>document.querySelector('#panel-a .lex td:last-child .link').click());await wait(1000);await has('Hebrew root','← Chapter words','Where the word comes from');
 await tool();await wait(1200);await has('from the tools list','Lexicon for Genesis 1');await wait(500);await p.evaluate(()=>[...document.querySelectorAll('#panel-a .btn')].find(b=>b.textContent.startsWith('Go on')).click());await wait(1500);await has('next chapter','Lexicon for Genesis 2');
 await k.omni('Psalm 119:105');await p.waitForFunction(()=>document.querySelectorAll('#panel-a .lex').length>900,{timeout:20000});await wait(700);const t0=Date.now();await press('Hide small words','#panel-a');await p.waitForFunction(()=>document.querySelector('#panel-a .chip').getAttribute('aria-pressed')==='true');console.log('longest chapter',Date.now()-t0,'ms');ok('longest chapter opens quickly',Date.now()-t0<3000);await wait(800);ok('at its verse',(await place())==='Psalm 119:105',await place());await k.shot('l6');
 await p.evaluate(()=>document.documentElement.dataset.theme='dark');await k.shot('l7');
}catch(e){console.log('THREW',e);await k.shot('lerr')}finally{await k.end()}
