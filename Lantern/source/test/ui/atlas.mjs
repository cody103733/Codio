import {start} from './base.mjs';
const k=await start(8820,'/tmp/homea');const {p,ok,wait,txt,press}=k;
try{
 await press('Guide');await wait(900);await k.shot('g1');ok('guide',(await txt('#panel-a')).includes('Nicodemus'));
 await p.evaluate(()=>document.querySelector('#panel-a .outline li:nth-child(2) button').click());await wait(800);await k.shot('g2');
 ok('section commentaries',(await txt('#panel-a')).includes('Commentaries on John 3:22'),(await txt('#panel-a')).slice(-500));
 await k.omni('Acts 13');await wait(500);await p.select('#panel-a .tools select','atlas');await wait(1500);await k.shot('m1');ok('places',(await txt('#panel-a')).includes('Paphos'));
 await p.evaluate(()=>[...document.querySelectorAll('.found-row')].find(e=>e.textContent.startsWith('Paphos')).click());await wait(900);await k.shot('m2');ok('card',(await txt('.card')).includes('Paphos'),await txt('.card'));
 await p.click('[title="Open in a large window"]');await wait(1200);await p.select('dialog select','r4');await wait(1000);await k.shot('m3');
 await press('People','dialog');await wait(500);await p.type('dialog input','David');await wait(300);await p.evaluate(()=>{const e=[...document.querySelectorAll('dialog .found-row')];console.log(e.slice(0,5).map(x=>x.textContent));e[0].click()});await wait(700);await k.shot('m4');ok('family',(await txt('dialog .tree')).includes('Bathsheba'));
 await press('See on the timeline','dialog');await wait(600);await k.shot('m5');ok('timeline',(await txt('.timeinfo')).includes('David'));
 await p.keyboard.press('Escape');await press('Timeline');await wait(500);await k.shot('m6');
 await k.omni('Genesis 13');await p.evaluate(()=>[...document.querySelectorAll('.w')].find(e=>e.textContent==='Bethel').click());await wait(900);ok('map chip',(await txt('#panel-a')).includes('Show on the map'));await press('Show on the map');await wait(900);ok('opens place',(await txt('.card')||'').includes('Bethel'));
 await p.evaluate(()=>document.documentElement.dataset.theme='dark');await wait(300);await k.shot('m7');
}catch(e){console.log('THREW',e)}finally{await k.end()}
