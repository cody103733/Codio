import {start} from './base.mjs';
const k=await start();const {p,ok,wait,txt,press,fs}=k;
try{
 await p.click('.vn[data-v="16"]');await wait(300);await p.click('.sw:nth-of-type(1)');await press('Note','#versebar');await wait(500);
 await p.type('.panel .ProseMirror','For God so loved');await wait(700);
 await p.click('#settings');await wait(200);await press('Back up or restore','dialog');await wait(500);await k.shot('b1');
 ok('summary',(await txt('dialog')).includes('1 note and 1 highlighted verse'),await txt('dialog'));
 await press('Save a backup','dialog');await wait(1200);const f=fs.readdirSync(k.dl);ok('downloaded',/^Lantern backup 20.*\.zip$/.test(f[0]),f);
 await p.keyboard.press('Escape');
 await p.click('.panel .ProseMirror');await p.keyboard.down('Control');await p.keyboard.press('KeyA');await p.keyboard.up('Control');await p.keyboard.type('Changed later');await wait(700);
 await p.click('#settings');await wait(200);await press('Back up or restore','dialog');await wait(500);
 const inp=await p.$('dialog input[type=file]');await inp.uploadFile(k.dl+'/'+f[0]);await wait(700);await k.shot('b2');ok('preview',(await txt('dialog .why')).includes('It holds 1 note'));
 await press('Add to what I have','dialog');await wait(2200);ok('both texts kept',/Changed later\n\nFor God so loved/.test((await k.notes())[0].text),JSON.stringify((await k.notes())));
 ok('told',(await txt('#toast')).includes('added to your work'));
 await p.click('#settings');await wait(200);await press('Back up or restore','dialog');await wait(500);ok('safety copy listed',(await txt('.copies'))?.includes('Before a restore'));
 await p.click('.copies button');await wait(500);await press('Replace everything','dialog');await press('Click again to replace everything','dialog');await wait(2200);ok('replaced',(await k.notes())[0].text==='Changed later',JSON.stringify((await k.notes())));
 await k.shot('b3');
}catch(e){console.log('THREW',e)}finally{await k.end()}
