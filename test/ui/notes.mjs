// Notes beside the Bible text: the marks in the text, the panel, tags from the verse, links to documents.
import {start} from './base.mjs';
const k=await start(8940,'/tmp/homeDn');const {p,ok,wait,txt,press,fs}=k;
const click=(s,t)=>p.evaluate((s,t)=>{const e=[...document.querySelectorAll(s)].find(e=>!t||e.textContent.trim().startsWith(t));if(!e)throw Error('none '+s+' '+t);e.click()},s,t);
const verse=async v=>{await click('.vn',String(v));await wait(350)},marks=()=>p.$$eval('#text .mk',l=>l.map(e=>`${e.dataset.id%1000}${e.matches('.own')?'own':'tag'}${e.dataset.n||''}`).join(' ')),ED='#panel-a .ProseMirror',ed=()=>txt(ED);
const type=async(s,t)=>{await p.click(s);await p.type(s,t)},PN='#panel-a ';
try{
 await k.omni('John 3:16');await verse(17);await verse(16);await press('Note','#versebar');await wait(500);
 await p.keyboard.type('God gives his Son. Compare Romans 5:8.');await wait(1000);
 ok('own mark',await marks()==='16own',await marks());ok('passage in the text becomes a tag',(await txt('.notetags')).includes('Romans 5:8'));
 await type('[aria-label="Add a passage or link"]','1 John 4:9');await wait(200);await p.keyboard.press('Enter');await wait(300);ok('tag by typing',(await txt('.notetags')).includes('1 John 4:9'));
 await press('← Notes');await wait(300);ok('inline note',(await ed()).startsWith('God gives'));await k.shot('n1');
 await press('New note','#panel-a');await wait(400);await type('[aria-label=Title]','The love of God');await p.keyboard.press('Enter');await p.keyboard.type('What does love do? See @John 3:18');await wait(300);await k.shot('n2');await p.keyboard.press('Enter');await wait(900);
 ok('@ writes the name',(await ed()).trim().endsWith('John 3:18'),await ed());ok('tag mark',(await marks()).includes('18tag'),await marks());
 await verse(16);await click('.chip.idea','+ John 3:16');await wait(600);ok('verse being read is one click away',(await marks()).startsWith('16own 16tag'),await marks());
 await press('Study','#versebar');await wait(700);ok('study counts too',(await marks()).startsWith('16own 16tag2'),await marks());
 await click('.mk.tagged');await wait(300);await k.shot('n3');ok('list of places',/The love of God/.test(await txt('#pop'))&&/My first study/.test(await txt('#pop')),await txt('#pop'));
 await click('#pop .tagrow','The love of God');await wait(500);ok('opens the note',await p.$eval(PN+'.titlefield',e=>e.value)==='The love of God');
 await click('.mk.own');await wait(500);ok('own mark opens its note',(await txt('#panel-a')).includes('On John 3:16'));
 await verse(19);await press('Tag','#versebar');await wait(300);await click('#dialog .tagrow','The love of God');await wait(200);ok('tag from the verse',await p.$$eval('#dialog .tagrow[aria-pressed=true]',l=>l.length===1&&l[0].textContent.startsWith('The love')));await p.keyboard.press('Escape');await wait(500);ok('19 marked',(await marks()).includes('19tag'),await marks());
 fs.writeFileSync('/tmp/Lesson.md','# Light\nJohn 3:20 is about light. See John 3 as well.\n');await p.select('#panel-a .tools select','books');await wait(500);const [ch]=await Promise.all([p.waitForFileChooser(),press('Add a document','#panel-a')]);await ch.accept(['/tmp/Lesson.md']);await wait(1500);
 await k.omni('John 4');await k.omni('John 3:16');ok('documents are marked',(await marks()).includes('20tag'),await marks());
 await p.evaluate(()=>[...document.querySelectorAll('.mk.tagged')].find(e=>e.dataset.id==='43003020').click());await wait(200);await click('#pop .tagrow','Lesson');await wait(700);ok('opens the document',(await txt('#panel-a')).includes('is about light'));
 await press('Tag this in one of your notes','#panel-a');await wait(300);await click('#dialog .tagrow','The love of God');await p.keyboard.press('Escape');await wait(600);
 await press('← Lesson');await wait(400);ok('document shows its notes',(await txt('#panel-a')).includes('The love of God'));
 await press('Notes','#panel-a .tabs');await wait(500);if(await p.evaluate(()=>[...document.querySelectorAll('#panel-a button')].some(b=>b.textContent==='← Notes')))await press('← Notes');await wait(400);await k.shot('n6');
 ok('list',(await txt('#panel-a')).includes('See all 2 notes'),await txt('#panel-a'));await type('[aria-label="Find in my notes"]','lesson');await wait(200);ok('finds by tag',(await p.$$('.noterow')).length===1);
 await click('.noterow');await wait(300);await press('Move this note to the trash');await wait(600);ok('deleted',!(await marks()).includes('18tag'),await marks());await press('Undo');await wait(600);ok('undo',(await marks()).includes('18tag'),await marks());
 await wait(500);const st=await p.evaluate(async()=>(await(await fetch('/api/start')).json()).state);ok('only references are kept',st.notes.length===2&&st.notes.every(n=>!n.gone&&n.tags.every(t=>!t.text)),JSON.stringify(st.notes));
 await p.reload();await wait(1300);await p.click('#homebtn');await wait(300);ok('kept',(await marks()).includes('16own 16tag2'),await marks());
 const sel=await p.evaluate(()=>document.querySelector('.vmk').textContent);ok('marks add no text',sel==='');
}catch(e){console.log('THREW',e.message,(e.stack||'').split('\n').find(l=>l.includes('notes.mjs')));await k.shot('err')}finally{await k.end()}
