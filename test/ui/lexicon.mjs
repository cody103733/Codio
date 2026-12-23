// Lexicon mode: translation, word, definition and origin.
import {start} from './base.mjs';
const k=await start(8890,'/tmp/homel');const {p,ok,wait,txt,press}=k;
const body=()=>txt('#panel-a .body'),has=async(n,...x)=>{const t=await body()||'';ok(n,x.every(y=>t.includes(y)),x.filter(y=>!t.includes(y)).join('|')+' :: '+t.slice(0,400))},count=()=>p.evaluate(()=>document.querySelectorAll('#panel-a .lex').length);
const tap=w=>p.evaluate(w=>[...document.querySelectorAll('#text .w')].find(e=>e.textContent.trim().replace(/\W/g,'')===w).click(),w);
const lit=()=>p.evaluate(()=>{const e=document.querySelector('#panel-a .lex.on');if(!e)return'';const r=e.getBoundingClientRect(),b=document.querySelector('#panel-a .body').getBoundingClientRect();return e.dataset.strong+(r.top>=b.top&&r.top<b.bottom?' seen':' hidden')});
try{
 await k.omni('John 3:16');await press('Word','#panel-a');await wait(600);await press('Lexicon','#panel-a');await wait(1200);
 await has('verse','Lexicon for John 3:16','Translation','“loved”','ἀγαπάω','Definition','Word origin','English words from the same source');await k.shot('l1');
 const n=await count();await press('Hide small words','#panel-a');await wait(700);ok('hides small words',await count()<n&&await count()>8,`${await count()} of ${n}`);await press('Hide small words','#panel-a');await wait(700);
 await tap('world');await wait(1200);ok('goes to the word tapped',await lit()==='G2889 seen',await lit());await k.shot('l2');
 await press('Whole chapter','#panel-a');await wait(1800);await has('chapter','Lexicon for John 3','Νικόδημος');ok('still at the word',await lit()==='G2889 seen',await lit());ok('each word once',await p.evaluate(()=>{const a=[...document.querySelectorAll('#panel-a .lex')].map(e=>e.dataset.strong);return new Set(a).size===a.length&&a.length>150}));await k.shot('l3');
 await p.evaluate(()=>[...document.querySelector('#panel-a .lex.on').querySelectorAll('button')].find(b=>b.textContent==='Full word study').click());await wait(1200);await has('full study','← Chapter words','Where the word comes from','κόσμος');await k.shot('l4');
 await p.evaluate(()=>document.querySelector('#panel-a .origin button').click());await wait(1000);await has('root word opens','← Chapter words');
 await k.omni('Genesis 1:1');await wait(900);await press('Lexicon','#panel-a');await wait(1500);await press('This verse','#panel-a');await wait(1200);await has('Hebrew','Lexicon for Genesis 1:1','בָּרָא','“created”','Word origin');await k.shot('l5');
 await p.evaluate(()=>document.querySelector('#panel-a .lex .root').click());await wait(1000);await has('Hebrew root','One word','Where the word comes from');
 await p.evaluate(()=>{const s=document.querySelector('#panel-a .tools select');s.value='lexicon';s.dispatchEvent(new Event('change',{bubbles:true}))});await wait(1200);await has('from the tools list','Lexicon for Genesis 1:1');
 await k.omni('Psalm 119:105');await wait(900);const t0=Date.now();await press('Whole chapter','#panel-a');await p.waitForFunction(()=>document.querySelectorAll('#panel-a .lex').length>250,{timeout:20000});ok('longest chapter opens quickly',Date.now()-t0<6000,`${Date.now()-t0} ms`);await wait(500);await k.shot('l6');
 await p.evaluate(()=>document.documentElement.dataset.theme='dark');await k.shot('l7');
}catch(e){console.log('THREW',e);await k.shot('lerr')}finally{await k.end()}
