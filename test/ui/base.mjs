import puppeteer from 'puppeteer-core'; import {spawn} from 'node:child_process'; import fs from 'node:fs';
export async function start(port=8810,home='/tmp/homeb',keep=false,more={}){
 if(!keep)fs.rmSync(home,{recursive:true,force:true});
 const mock=spawn('node',[process.env.MOCK||'/home/user/codio/test/mock_esv.mjs',String(port+1)],{env:{...process.env,DIR:'/tmp/dd',...more},stdio:'inherit'});
 const srv=spawn('/tmp/run/lantern',[],{env:{...process.env,LANTERN_ROOT:'/tmp/run',LANTERN_HOME:home,LANTERN_PORT:String(port),LANTERN_NO_WINDOW:'1',LANTERN_ESV_BASE:`http://127.0.0.1:${port+1}`,LANTERN_LISTEN_BASE:'http://127.0.0.1:1/',...more}});
 const url=await new Promise(r=>srv.stdout.on('data',d=>r(String(d).trim())));srv.stderr.on('data',d=>console.log('SRV',String(d)));
 const b=await puppeteer.launch({executablePath:'/usr/bin/google-chrome',args:['--no-sandbox','--no-proxy-server'],defaultViewport:{width:1500,height:940}});
 const p=await b.newPage();if(more.first)await p.evaluateOnNewDocument(more.first);const errs=[];p.on('pageerror',e=>errs.push(e.message+(e.stack||'').slice(0,400)));p.on('console',m=>m.type()==='error'&&errs.push(m.text()+' '+(m.location().url||'')));
 const wait=ms=>new Promise(r=>setTimeout(r,ms)),dl='/tmp/dl'+port;fs.rmSync(dl,{recursive:true,force:true});fs.mkdirSync(dl);
 const c=await b.target().createCDPSession();await c.send('Browser.setDownloadBehavior',{behavior:'allow',downloadPath:dl});
 const k={b,p,errs,wait,fs,home,dl,url,shot:n=>p.screenshot({path:`/tmp/npm/${n}.png`}),ok:(n,c,x='')=>console.log(c?'ok  ':'FAIL',n,c?'':x),txt:s=>p.$eval(s,e=>e.textContent.normalize('NFC')).catch(()=>null),
  press:(t,root='body')=>p.evaluate((t,root)=>{const e=[...document.querySelectorAll(root+' button,'+root+' summary')].find(b=>b.textContent.trim()===t||b.title===t);if(!e)return false;e.click();return true},t,root),
  state:()=>JSON.parse(fs.readFileSync(home+'/userdata.json','utf8')),
  notes:()=>p.evaluate(async()=>(await(await fetch('/api/start')).json()).state.notes||[]),
  omni:async q=>{await p.click('#q');await p.$eval('#q',e=>e.value='');await p.type('#q',q);await p.keyboard.press('Enter');await wait(900)},
  end:async()=>{console.log(errs.length?'ERRORS '+errs.join('\n'):'no page errors');await b.close();mock.kill();srv.kill()}};
 await p.goto(url);await wait(900);await p.click('#homebtn');await wait(100);return k}
