// Sentence grammar, the Greek and Latin Bibles, newer study works, sources and citations.
import {start} from './base.mjs';
const k=await start(8985,'/tmp/homesch');const {p,ok,wait,txt,press}=k;
const click=(s,t)=>p.evaluate((s,t)=>{const e=[...document.querySelectorAll(s)].find(e=>!t||e.textContent.trim().startsWith(t));if(!e)throw Error('none '+s+' '+t);e.click()},s,t);
const tool=t=>p.evaluate(t=>{const s=document.querySelector('#panel-a .tools select');s.value=t;s.dispatchEvent(new Event('change',{bubbles:true}))},t),body=()=>txt('#panel-a .body'),has=async(n,...x)=>{const t=await body()||'';ok(n,x.every(y=>t.includes(y.normalize('NFC'))),x.filter(y=>!t.includes(y.normalize('NFC'))).join('|')+' :: '+t.slice(0,500))};
await p.evaluate(()=>{window.__c='';Object.defineProperty(navigator,'clipboard',{value:{writeText:async t=>{window.__c=t}}})});const copied=()=>p.evaluate(()=>window.__c);
try{
 await k.omni('John 3:16');await tool('sentence');await wait(700);await has('a sentence','John 3:16','gives the reason','gives the purpose','tells more about');await k.shot('g1');
 ok('clauses are set in',await p.$$eval('.gl',l=>l.length>3&&l.some(e=>e.style.getPropertyValue('--in')>1)));
 await p.click('#panel-a .check input');await wait(500);await has('every part named','Subject','Verb','Object','ἠγάπησεν');await k.shot('g2');
 await click('.gw','loved');await wait(900);await has('a word opens its study','ἀγαπάω','In the Greek Old Testament','AI-written','Copy citation');await k.shot('g3');
 await click('#panel-a .link.cite');await wait(200);ok('a citation is copied',/Liddell/.test(await copied()),await copied());
 await tool('sentence');await wait(500);await press('Next sentence →','#panel-a');await wait(700);ok('next sentence',(await txt('#place')).includes('John 3')&&(await body()).includes('John 3:17'),(await body()).slice(0,200));
 await press('Whole chapter','#panel-a');await wait(700);ok('whole chapter',await p.$$eval('.gs',l=>l.length>25));
 await k.omni('Psalm 23:2');await wait(500);await press('Verse 2','#panel-a');await wait(700);await has('Hebrew','he makes me lie down','(Yahweh)');await k.shot('g4');
 await tool('ancient');await wait(800);await has('Psalm 23 is Greek 22','Psalm 22','Psalm 23 is chapter 22','χλόης');ok('at the verse',await p.$eval('.av.on .num',e=>e.textContent)==='2');await click('.av.on .aw');await wait(500);ok('a Greek word',await p.$eval('.wordcard',e=>/Preposition|preposition|study/.test(e.textContent)),await txt('.wordcard'));await k.shot('g5');
 await press('Latin Vulgate','#panel-a');await wait(600);await has('Latin','Psalm 22','loco pascu');await k.shot('g6');
 await p.select('#panel-a select[aria-label=Book]','68');await wait(600);await has('a book outside our Bibles','Judith 1','Nabuchodonosor','Follow the text');
 await press('Greek Old Testament','#panel-a');await wait(500);await p.select('#panel-a select[aria-label=Book]','WIS');await wait(600);await has('Wisdom in Greek','Wisdom of Solomon 1','δικαιοσύνην');await press('Chapter 2 →','#panel-a');await wait(500);await has('next chapter','Wisdom of Solomon 2');
 await k.omni('Isaiah 7:14');await press('Verse','#panel-a');await wait(900);await has('Latin with the verse','Latin Vulgate','virgo concipiet','Greek Old Testament');await press('Read the whole chapter in Greek','#panel-a');await wait(700);await has('opens the chapter','Isaiah 7','παρθένος');
 await press('Verse','#panel-a');await wait(700);await click('.iw');await wait(900);await has('Hebrew word in the Greek Bible','How the Greek Old Testament translates it');
 await k.omni('Romans 5:1');await wait(400);await press('Commentary','#panel-a');await wait(900);await has('newer notes come first','Open Study Notes');await k.shot('g7');await click('#panel-a .link.cite');await wait(200);ok('citation of a note',/Open Study Notes \(Mission Mutual, 2026.*Romans 5/.test(await copied()),await copied());
 await tool('ancient');await wait(500);await has('New Testament','is in the New Testament');
 await k.omni('covenant');await wait(900);await click('#panel-a .chip','COVENANT');await wait(600);await has('new dictionary first','Open Bible Dictionary','Copy citation');await k.shot('g8');
 for(const q of ['Genesis 49:22','Esther 4:1','Daniel 3:24','Nehemiah 8:1','Jeremiah 31:31','Malachi 4:1','Joel 2:28','Exodus 40:14']){await tool('ancient');await k.omni(q);await wait(500);ok('Greek '+q,await p.$('.av.on')!==null,(await body()).slice(0,120));await press('Latin Vulgate','#panel-a');await wait(350);const l=await p.$('.av.on')!==null;ok('Latin '+q,l,(await body()).slice(0,120));await press('Greek Old Testament','#panel-a');await wait(200)}
}catch(e){console.log('THREW',e);await k.shot('gerr')}
await k.end();process.exit();
