// Creeds and confessions: what cites a verse, which tradition comes first, reading, and hiding the tool.
import {start} from './base.mjs';
const k=await start(8990,'/tmp/homec');const {p,wait,ok,press,shot}=k;
const body=()=>k.txt('#panel-a .body'),has=async(n,...x)=>{const t=await body()||'';ok(n,x.every(y=>t.includes(y)),x.filter(y=>!t.includes(y)).join('|')+' :: '+t.slice(0,400))};
const tool=v=>p.evaluate(v=>{const s=document.querySelector('#panel-a .tools select');s.value=v;s.dispatchEvent(new Event('change',{bubbles:true}))},v);
const options=()=>p.$$eval('#panel-a .tools select option',l=>l.map(o=>o.value));
try{
 await k.omni('Ephesians 2:8');await tool('confessions');await wait(1200);
 await has('asks once which tradition comes first','Which tradition should come first?','Baptist','Presbyterian','No preference');await shot('c1');
 await p.evaluate(()=>[...document.querySelectorAll('.pickfirst .chip')].find(e=>e.textContent==='Presbyterian').click());await wait(700);
 ok('the choice comes first',(await p.$eval('.tradition summary b',e=>e.textContent))==='Presbyterian');ok('and is kept',k.state().settings?.tradition==='Presbyterian'||JSON.stringify(k.state()).includes('"tradition":"Presbyterian"'));
 ok('asks no more',!(await body()).includes('Which tradition should'));await has('from Baptist to Lutheran','1689 Baptist Confession','Heidelberg Catechism','Lutheran','Westminster Confession');
 ok('marks the words that cite it',(await p.$$eval('.tradition mark.cited',l=>l.map(e=>e.textContent).join(' '))).includes('faith'));await shot('c2');
 for(const s of await p.$$('.tradition:not([open])>summary')){await s.click();await wait(400)}ok('the others open',await p.$$eval('.tradition',l=>l.every(d=>d.open&&d.querySelector('.creed'))));await shot('c3');
 await p.evaluate(()=>[...document.querySelectorAll('.creed h3 button')].find(e=>e.textContent==='Heidelberg Catechism').click());await wait(800);
 await has('opens the document there','All documents','Heidelberg Catechism','1563','Reformed Dutch Church');ok('at the question',await p.$('.unit.found')!==null||(await p.$$('.unit')).length===1);await shot('c4');
 await press('Next','#panel-a');await wait(400);await press('← All documents','#panel-a');await wait(400);await has('every document','Apostles’ Creed','Athanasian Creed','Augsburg Confession','Canons of Dort','Keach’s Catechism','New Hampshire Confession','Luther’s Small Catechism','Abstract of Principles');await shot('c5');
 const n=await p.$$eval('.found-row',l=>l.length);ok('twenty-one of them',n===21,n);
 for(let i=0;i<n;i++){await p.evaluate(i=>document.querySelectorAll('.found-row')[i].click(),i);await wait(250);const [name,sum]=await p.evaluate(()=>[document.querySelector('.gloss.big')?.textContent,[...document.querySelectorAll('.unit')].reduce((a,e)=>a+e.textContent.length,0)]);if(!name||sum<150)ok('reads '+i,false,name+' '+sum);await press('← All documents','#panel-a');await wait(200)}ok('all can be read',true);
 await press('This verse','#panel-a');await k.omni('Exodus 20:8');await wait(700);await has('Luther on the commandment','Large Catechism','Small Catechism');
 await k.omni('Psalm 51:1');await wait(700);await k.omni('Leviticus 13:3');await wait(700);await has('says when nothing cites a verse','None of these documents');
 await k.omni('Romans 9:11');await wait(500);await press('Verse','#panel-a');await wait(1000);await has('named with the verse','Creeds and confessions','more');await p.evaluate(()=>[...document.querySelectorAll('.also')].find(e=>e.textContent.startsWith('Creeds')).click());await wait(800);await has('opens from there','Canons of Dort');
 await p.evaluate(()=>{for(const d of document.querySelectorAll('.tradition'))d.open=true});await wait(500);await p.evaluate(()=>document.querySelector('.creed [title^="Add to study"]').click());await wait(600);ok('can be added to a study',k.state().studies?.length===1||await p.$('dialog[open]')!==null);await p.keyboard.press('Escape');
 await press('Hide this tool','#panel-a');await wait(700);ok('hidden from the menu',!(await options()).includes('confessions'));ok('and the Verse tab',!(await body()).includes('Creeds and confessions'));
 await p.click('#homebtn');await wait(700);ok('and the home page',!(await k.txt('#home')).includes('Creeds and confessions'));await p.click('#homebtn');
 await p.click('#settings');await wait(400);await shot('c6');await p.evaluate(()=>{const s=[...document.querySelectorAll('#dialog .set>span')].find(e=>e.textContent==='Creeds and confessions');[...s.nextElementSibling.querySelectorAll('button')].find(b=>b.textContent==='Show').click()});await wait(500);await p.keyboard.press('Escape');ok('Settings brings it back',(await options()).includes('confessions'));
}catch(e){console.log('THREW',e);await shot('cerr')}finally{await k.end()}
process.exit();
