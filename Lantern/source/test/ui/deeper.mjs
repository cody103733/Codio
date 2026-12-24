// Who's speaking, the Old Testament in the New, manuscripts, the Gospels side by side and the passage diagram.
import {start} from './base.mjs';
const k=await start(8840,'/tmp/homed');const {p,ok,wait,txt,press}=k;
const open=async n=>{await p.select('#panel-a .tools select',n);await wait(900)},body=()=>txt('#panel-a .body'),has=async(n,...x)=>{const t=await body()||'';ok(n,x.every(y=>t.includes(y)),x.filter(y=>!t.includes(y)).join('|')+' :: '+t.slice(0,400))};
const drag=async(from,dx,to)=>{const a=await p.evaluate(i=>{const r=document.querySelectorAll('#panel-a .grab')[i].getBoundingClientRect();return [r.x+r.width/2,r.y+r.height/2]},from),y=to===undefined?a[1]+8:await p.evaluate(i=>{const r=document.querySelectorAll('#panel-a .dline')[i].getBoundingClientRect();return r.y+3},to);await p.mouse.move(...a);await p.mouse.down();await p.mouse.move(a[0]+dx/2,(a[1]+y)/2,{steps:4});await p.mouse.move(a[0]+dx,y,{steps:4});await p.mouse.up();await wait(500)};
try{
 // speakers
 await k.omni('Mark 2');await open('speakers');await has('speeches of a chapter','Who speaks in Mark 2','to the paralyzed man','Pharisees');await k.shot('d1');
 await p.click('#panel-a .check input');await wait(700);ok('names in the text',await p.evaluate(()=>document.querySelectorAll('.speaker').length)>8);
 ok('before a quotation mark',await p.evaluate(()=>[...document.querySelectorAll('.speaker')].every(e=>/^[“‘]/.test(e.nextSibling?.data||''))),await p.evaluate(()=>[...document.querySelectorAll('.speaker')].map(e=>(e.nextSibling?.textContent||'').slice(0,9)).join('|')));await k.shot('d2');
 await press('Jesus to the Pharisees');await wait(900);await has('search','speeches','Jesus to');await k.shot('d3');
 await p.type('#panel-a input[aria-label="Words in the speech"]','sabbath');await press('Search','#panel-a');await wait(1200);await has('words in a speech','Sabbath');console.log('   ',(await body()).match(/[\d,]+ speech(es)?/)?.[0]);
 await k.omni('Genesis 3');await wait(500);await press('Clear','#panel-a');await wait(600);await has('serpent','The serpent to Eve','God to Adam');
 // Old Testament in the New
 await k.omni('Hebrews 10:5');await open('quotes');await wait(600);await has('quotation','Psalm 40:6','a body You prepared for me.”','σῶμα','a body have you prepared me');ok('same words marked',await p.evaluate(()=>document.querySelectorAll('#panel-a .pairs mark').length)>10);await k.shot('d4');
 await k.omni('Isaiah 53:7');await wait(700);await has('from the old side','Isaiah 53 in the New Testament','Acts 8:32');
 await press('Whole Bible','#panel-a');await wait(700);await has('books','Psalms','Isaiah');await k.shot('d5');
 await p.evaluate(()=>[...document.querySelectorAll('#panel-a .bar')].find(e=>e.textContent.startsWith('Isaiah')).click());await wait(600);await has('one book','places in the New Testament');await press('This chapter','#panel-a');
 // the Verse tab
 await press('Verse','#panel-a');await wait(900);await has('verse tab: Greek Old Testament','Greek Old Testament','ὡς πρόβατον','In the New Testament');await k.shot('d6');
 await k.omni('Mark 16:9');await wait(700);await has('verse tab: other tools','Copies differ','The end of Mark');await p.evaluate(()=>[...document.querySelectorAll('.also')].find(e=>e.textContent.includes('Copies')).click());await wait(900);
 await has('manuscripts','The two oldest complete copies','What it changes','Small differences');await k.shot('d7');await p.evaluate(()=>[...document.querySelectorAll('#panel-a summary')].find(e=>e.textContent.startsWith('Small')).click());await wait(300);await p.evaluate(()=>document.querySelector('.smalls')?.scrollIntoView());await k.shot('d8');
 await press('Whole Bible','#panel-a');await wait(500);await has('major list','1 John'.replace('1 John','three witnesses'),'Goliath');await press('This chapter','#panel-a');
 // Gospels
 await k.omni('Mark 4:39');await open('gospels');await has('events here','The storm');await k.shot('d9');await p.evaluate(()=>[...document.querySelectorAll('#panel-a .found-row')].find(e=>e.textContent.startsWith('The storm')).click());await wait(900);await has('one event','Only Mark'.replace('Only Mark','Mark alone'),'Matthew','Luke');ok('marks',await p.evaluate(()=>document.querySelectorAll('.gospels mark').length)>5);
 await p.click('#panel-a [title="Open in a large window"]');await wait(1100);await k.shot('d10');ok('columns',await p.evaluate(()=>document.querySelectorAll('dialog .gospels section').length)===3);
 await press('In all 3','dialog');await wait(400);await k.shot('d11');await press('Greek','dialog');await wait(400);await p.keyboard.press('Escape');await wait(400);
 // diagram
 await k.omni('Romans 5:1');await open('diagram');await k.shot('d12');await press('Romans 5:1-5','#panel-a');await wait(900);await has('first layout','Main point','Reason','justified');await k.shot('d13');
 const lines=()=>k.state().diagrams?.[0]?.lines;await wait(500);const n=lines().length;ok('saved without text',n>6&&!JSON.stringify(k.state().diagrams).includes('faith'));
 const d0=lines()[3].d;await drag(3,60);await wait(500);ok('drag sideways',lines()[3].d>d0,JSON.stringify(lines().map(l=>l.d)));
 const f=lines()[7].f;await drag(7,0,2);await wait(500);ok('drag up',lines().findIndex(l=>l.f===f)===2,JSON.stringify(lines().map(l=>[l.f,l.d])));await press('Undo','#panel-a');await wait(600);ok('undo',lines()[7].f===f);
 await p.evaluate(()=>document.querySelectorAll('#panel-a .dline .dtext')[1].click());await wait(400);await press('Split','#panel-a');await wait(300);await k.shot('d14');await p.evaluate(()=>document.querySelectorAll('#panel-a .cutword')[2].click());await wait(700);ok('split',lines().length===n+1);
 await press('Join with the line above','#panel-a');await wait(700);ok('join',lines().length===n);
 await p.click('#panel-a [title="Open in a large window"]');await wait(700);await k.shot('d15');await p.keyboard.press('Escape');await wait(300);
 await press('Add to study','#panel-a');await wait(400);await open('study');await wait(700);await has('in a study','Diagram','Main point'.replace('Main point','justified'));await k.shot('d16');
 await press('Word','#panel-a .body');await wait(1500);ok('Word file',k.fs.readdirSync(k.dl).some(x=>x.endsWith('.docx')));
 // dark, and a phone
 await open('diagram');await p.evaluate(()=>document.documentElement.dataset.theme='dark');await k.shot('d17');await open('speakers');await k.shot('d18');await p.evaluate(()=>document.documentElement.dataset.theme='light');
}catch(e){console.log('THREW',e)}finally{await k.end()}
