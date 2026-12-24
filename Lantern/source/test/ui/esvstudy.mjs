import {start} from './base.mjs';
const k=await start(8850,'/tmp/homee');const {p,ok,wait,txt,press,fs}=k;
try{
 await press('Turn on the ESV');await wait(300);await p.$eval('dialog input',e=>e.value='good');await p.click('dialog form .btn');await wait(1800);
 await k.omni('Psalm 23:1');console.log(await p.$eval('#version span',e=>e.textContent));
 await p.evaluate(()=>document.querySelectorAll('.vn')[1].click());await wait(300);await k.shot('e1');await press('Study');await p.select('#panel-a .tools select','study');await wait(900);
 console.log('V2:',await txt('.vtext'));ok('esv chosen',await p.$eval('.block .mini',e=>e.value)==='ESV');
 await p.type('#panel-a form input','John 3:16-18');await press('Add passage');await wait(900);console.log((await p.$$eval('.vtext',e=>e.map(x=>x.textContent))));
 await p.evaluate(()=>{window.print=()=>{window.printed=1}});await press('Print');await wait(900);const t=await p.$eval('#paper',e=>e.textContent);ok('credit',t.includes('© 2001 by Crossway')&&t.includes('(ESV)'));
 await p.type('#panel-a form input','Jude 1:1-20');await press('Add passage');await wait(700);await press('Print');await wait(600);ok('refuses too much',(await txt('#dialog')).includes('more than half of Jude'),await txt('#dialog'));await p.keyboard.press('Escape');
 await wait(500);ok('no text saved',!JSON.stringify(k.state().studies).match(/shepherd|God so/i));
 await press('Learn')||0;await k.omni('John 3:16');await p.evaluate(()=>document.querySelector('.vn[data-v="16"]').click());await press('Learn');await wait(400);await press('Review');await wait(700);ok('memory esv',(await txt('.stage')).length>40&&(await txt('.review')).includes('© Crossway'),await txt('.review'));
 await p.keyboard.press('Escape');await k.omni('John 3');await p.select('#panel-a .tools select','speakers');await wait(900);await p.click('#panel-a .check input');await wait(700);ok('speaker names in the ESV',await p.evaluate(()=>document.querySelectorAll('.speaker').length)>4,await p.evaluate(()=>document.querySelectorAll('.speaker').length));await k.shot('e3');await p.click('#settings');await wait(300);await p.evaluate(()=>{const d=[...document.querySelectorAll('dialog details')].pop();d.open=true;d.scrollIntoView()});await k.shot('e2');
}catch(e){console.log('THREW',e);await k.shot('err')}finally{await k.end()}
