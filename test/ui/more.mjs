// Subject pages, pronunciation and search by meaning.
import {start} from './base.mjs';
const k=await start(8870,'/tmp/homem');const {p,ok,wait,txt,press}=k;
const open=async n=>{await p.select('#panel-a .tools select',n);await wait(900)},body=()=>txt('#panel-a .body'),has=async(n,...x)=>{const t=await body()||'';ok(n,x.every(y=>t.includes(y)),x.filter(y=>!t.includes(y)).join('|')+' :: '+t.slice(0,300))};
try{
 // the voice is replaced by a list of what it was asked to say
 const voices=l=>p.evaluate(l=>{window.said=[];const v=l.map(([lang,name])=>({lang,name}));Object.defineProperty(speechSynthesis,'getVoices',{value:()=>v,configurable:true});Object.defineProperty(speechSynthesis,'speak',{value:u=>said.push([u.text,u.lang]),configurable:true});window.SpeechSynthesisUtterance=function(t){this.text=t}},l),said=()=>p.evaluate(()=>said.at(-1));
 await k.omni('Romans 5');await open('subjects');await has('home','Subjects','In Romans 5','Hope','Peace','Heart and mind');await k.shot('m1');
 await p.type('#panel-a .body input','grac');await wait(700);await has('finder','Grace','Salvation');await p.evaluate(()=>document.querySelector('#panel-a .found-row').click());await wait(1500);
 await has('theme page','Grace is favor that is given','Key passages','Ephesians 2:4','χάρις','Dictionary articles','Easton','Verses by topic','Nave','Related');await k.shot('m2');
 await p.evaluate(()=>[...document.querySelectorAll('#panel-a details.vol')].find(e=>e.textContent.includes('Easton')).querySelector('summary').click());await wait(600);ok('article opens',await p.evaluate(()=>[...document.querySelectorAll('#panel-a details.vol')].some(e=>e.open&&e.querySelector('.prose').textContent.length>200)));
 await press('Save as my topic','#panel-a');await wait(700);ok('saved as a topic',k.state().topics?.[0]?.items.length===6,JSON.stringify(k.state().topics));
 await press('Mercy','#panel-a');await wait(900);await has('related page','Hebrew word hesed');await press('← Back','#panel-a');await wait(900);await has('back','Grace is favor');
 await p.evaluate(()=>[...document.querySelectorAll('#panel-a .link')].find(b=>b.textContent==='← Back').click());await wait(700);await has('home again','Heart and mind');
 for(const [q,...w] of [['Moses','lawgiver'.slice(0,0),'Family','Aaron','speeches','Named in','Mountain'.slice(0,0)],['Mary','Others with this name','Magdalene'],['Bethlehem','Show on the map','Ephrath'],['Ephod','Dictionary articles']]){await p.$eval('#panel-a .body input',e=>e.value='');await p.type('#panel-a .body input',q);await wait(900);await p.evaluate(()=>document.querySelector('#panel-a .found-row').click());await wait(1500);await has(q,...w);await k.shot('m3-'+q)}
 // pronunciation
 await voices([['en-US','A'],['el-GR','G'],['he-IL','H']]);await k.omni('G26');await wait(900);await has('sounds written out','ah-GAH-pay','Classroom Greek');await k.shot('m4');
 await p.click('#panel-a .say');ok('Greek voice',(await said()).join()==='αγκάπεϊ,el-GR',await said());await press('Classroom Greek','#panel-a');await wait(900);await has('modern','ah-GHAH-pee');await p.click('#panel-a .say');ok('modern spelling',(await said())[0]==='αγάπη',await said());await press('Modern Greek','#panel-a');await wait(700);
 await k.omni('H2617');await wait(900);await has('Hebrew','KHEH-sehd');await p.click('#panel-a .say');ok('Hebrew voice',(await said())[1]==='he-IL',await said());await k.omni('H3068');await wait(900);await has('the name of God','ah-doh-NYE','Adonai');
 await voices([['en-US','A']]);await k.omni('G5485');await wait(900);await p.click('#panel-a .say');ok('no Greek voice',(await said()).join()==='khah rees,en-US',await said());ok('told so',(await txt('#toast')).includes('No Greek voice'));
 await k.omni('John 1:1');await press('Verse','#panel-a');await wait(900);await press('Hear it in Greek','#panel-a');ok('whole verse',(await said())[0].startsWith('ehn'),await said());await k.shot('m5');
 // meaning
 await open('search');await press('Meaning','#panel-a');await wait(600);await has('meaning start','Try one');await press('How do I forgive someone who hurt me?','#panel-a');await wait(1500);ok('answers',/Matthew 18|Matthew 6|Ephesians 4|Colossians 3|Luke 17/.test(await body()),(await body()).slice(0,500));await k.shot('m6');
 await k.omni('Psalm 23:1');await press('Verse','#panel-a');await wait(800);await press('Find passages like this','#panel-a');await wait(1200);await has('like a verse','Passages like Psalm 23:1');await k.shot('m7');
 await k.omni('hope');await wait(900);await has('subject from search','Subject page: Hope');
 // charts
 await k.omni('grace');await wait(900);await press('Chart by book','#panel-a');await wait(400);await has('chart','Most:','Letters','Share of each book');await k.shot('c1');
 await p.type('#panel-a .chart ~ form input','mercy');await p.keyboard.press('Enter');await wait(1200);ok('two rows on one scale',await p.evaluate(()=>document.querySelectorAll('#panel-a .plot').length===2));await press('Share of each book','#panel-a');await wait(300);await k.shot('c2');
 await p.evaluate(()=>document.querySelector('#panel-a [data-b="45"]').dispatchEvent(new PointerEvent('pointermove',{bubbles:true})));ok('says the book',(await body()).includes('Romans:'));
 await p.evaluate(()=>document.querySelector('#panel-a [data-b="45"]').dispatchEvent(new MouseEvent('click',{bubbles:true})));await wait(1200);ok('one book only',await p.evaluate(()=>[...document.querySelectorAll('#panel-a .hits .hit strong')].every(e=>e.textContent.startsWith('Romans'))));
 // meanings
 await k.omni('Psalm 23:6');await wait(700);await p.evaluate(()=>{const w=[...document.querySelectorAll('#text .w,#text span')].find(e=>/^(mercy|devotion|love)/i.test(e.textContent.trim())&&!e.children.length);w.click()});await wait(1200);await has('meaning here','In this verse','Loyalty','Related words: Faithful','United Bible Societies');await k.shot('s1');
 await p.evaluate(()=>[...document.querySelectorAll('#panel-a .link')].find(b=>/ uses?$/.test(b.textContent)).click());await wait(900);await has('uses of a meaning','Genesis 19:19');
 await press('Related words: Faithful','#panel-a');await wait(1000);await has('group','Hebrew words','Attitude','Faithful','the most used first');await k.shot('s2');
 await press('← Back','#panel-a');await wait(700);await has('all groups','Words by meaning','Greek groups');await p.type('#panel-a .body input','love');await wait(800);await has('finds a group','Love, Affection, Compassion');await k.shot('s3');
 await p.evaluate(()=>document.documentElement.dataset.theme='dark');await open('subjects');await k.shot('m8');
}catch(e){console.log('THREW',e);await k.shot('merr')}finally{await k.end()}
