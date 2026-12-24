// Dark by default, and every panel in dark mode.
import {start} from './base.mjs';
const k=await start(8910,'/tmp/homed');const {p,ok,wait}=k;
const theme=()=>p.evaluate(()=>document.documentElement.dataset.theme);
// words that are too faint against what is behind them
const faint=()=>p.evaluate(()=>{const n=c=>{const m=c.match(/[\d.]+/g).map(Number);return m.length>3?m:[...m,1]},lum=c=>{const f=c.slice(0,3).map(v=>(v/=255)<=.03928?v/12.92:((v+.055)/1.055)**2.4);return .2126*f[0]+.7152*f[1]+.0722*f[2]},out=new Set();
 for(const e of document.querySelectorAll('body *')){if(![...e.childNodes].some(t=>t.nodeType===3&&t.data.trim())||!e.checkVisibility({opacityProperty:true})||e.closest('svg,option,.sr,.mirror'))continue;const r=e.getBoundingClientRect();if(!r.width)continue;let b=e,bg;while(b&&!(bg=n(getComputedStyle(b).backgroundColor),bg[3]>.9))b=b.parentElement;const a=lum(n(getComputedStyle(e).color)),z=lum(bg),c=(Math.max(a,z)+.05)/(Math.min(a,z)+.05);if(c<3.5)out.add(e.tagName+'.'+e.className+' '+e.textContent.trim().slice(0,20)+' '+c.toFixed(1))}return[...out].slice(0,6)});
try{
 ok('dark by default',await theme()==='dark');
 ok('title bar color',await p.$eval('meta[name=theme-color]',e=>e.content)==='#0b1211');
 await p.click('#homebtn');await wait(900);await k.shot('k-home');const homeFaint=await faint();ok('readable: home',!homeFaint.length,homeFaint.join('; '));await k.omni('John 3:16');await k.shot('k1');
 const see=async n=>{await wait(800);const f=await faint();ok('readable: '+n,!f.length,f.join('; '))};
 for(const t of ['Word','Verse','Guide','Notes']){await k.press(t,'#panel-a');await see(t)}
 for(const t of ['lexicon','fathers','confessions','spurgeon','sentence','ancient','xref','search','atlas','study','subjects','senses','sermons','books','courses','plans','speakers','quotes','manuscripts','gospels','diagram']){await p.select('#panel-a .tools select',t);await see(t);await k.shot('k-'+t)}
 for(const b of ['#place','#library','#settings']){await p.click(b);await see(b);await k.shot('k-'+b.slice(1));await p.keyboard.press('Escape');await wait(150)}
 const choose=async n=>{await p.click('#settings');await wait(300);await k.press(n,'dialog');await wait(700);await p.keyboard.press('Escape')};
 await choose('Light');ok('light can be chosen',await theme()==='light'&&k.state().settings.theme==='light');await p.reload();await wait(1000);await p.click('#homebtn');ok('and is kept',await theme()==='light');
 await choose('Match my computer');ok('or the computer decides',await theme()==='light'&&k.state().settings.theme==='auto');await p.emulateMediaFeatures([{name:'prefers-color-scheme',value:'dark'}]);await wait(300);ok('and follows it',await theme()==='dark');
}catch(e){console.log('THREW',e)}finally{await k.end()}
