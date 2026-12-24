# Temporary: adds checks of guided study and the AI switch to the self-test of the simulator app. Used by lantern-study-try.yml only.
import sys
SET = "const set=n=>{const s=$$('#dialog .set>span').find(e=>e.textContent==='Notes written by AI');[...s.nextElementSibling.querySelectorAll('button')].find(b=>b.textContent===n).click()};"
CHECKS = r'''
        // Guided study, hard passages and the switch for what an AI wrote
        await js("if($('#home').hidden)$('#homebtn').click();return 1")
        await check("guided study opens", "await until(()=>$$('.toollist button').find(b=>/^Guided study/.test(b.textContent)));$$('.toollist button').find(b=>/^Guided study/.test(b.textContent)).click();await until(()=>$('.panel input[aria-label=Passage]'));const i=$('.panel input[aria-label=Passage]');i.value='John 3:16-18';i.dispatchEvent(new Event('input',{bubbles:true}));press('Begin','.panel');return await until(()=>$$('.gm').length>20)")
        await wait(2); await shot("g1-says"); await wait(9)
        await check("a word is marked", "const w=$$('.gm').find(e=>e.textContent==='world');w.click();await wait(300);return !!$$('.gm').find(e=>e.textContent==='world').dataset.k")
        await check("an answer is kept", "const t=$('.gask textarea');t.focus();if(!document.execCommand('insertText',false,'Jesus speaks'))throw new Error('cannot type');await wait(1500);const s=await(await fetch('/api/start')).json();t.blur();return s.state.notes.some(n=>n.guided&&/Jesus speaks/.test(n.text)&&n.guided.marks.length)||JSON.stringify(s.state.notes)")
        await check("the second step", "press('Next: what it means','.panel');await until(()=>/What is the main point/.test($('.panel .body').textContent));await wait(500);return document.documentElement.scrollWidth<=innerWidth")
        await shot("g2-means"); await wait(9)
        await check("what others say opens", "const d=$$('.helps>details').find(e=>/Commentaries/.test(e.textContent));d.querySelector('summary').click();d.scrollIntoView();return await until(()=>/Matthew Henry/.test(d.textContent))")
        await shot("g3-others"); await wait(9)
        await js("SETTINGS$('#settings').click();await wait(500);setTimeout(()=>set('Hide'),300);return 1")
        await wait(8)
        await check("the switch hides what an AI wrote", "await until(()=>$('.dayverse blockquote'));if(!$('#home').hidden)$('#homebtn').click();await wait(500);$$('.tab').find(b=>b.textContent==='Guide').click();return await until(()=>/notes are hidden, because an AI wrote them/.test($('.panel .body').textContent))&&!$('.panel .badge')")
        await shot("g4-hidden"); await wait(9)
        await js("SETTINGS$('#settings').click();await wait(500);setTimeout(()=>set('Show'),300);return 1")
        await wait(8)
        await check("and it comes back", "await until(()=>$('.dayverse blockquote')||$('.chapter-title'));if(!$('#home').hidden)$('#homebtn').click();await wait(500);$$('.tab').find(b=>b.textContent==='Guide').click();return await until(()=>/AI-written/i.test($('.panel .body').textContent))")

'''.replace('SETTINGS', SET)
f = 'ios/SelfTest.swift'; out = sys.argv[1] if len(sys.argv) > 1 else f; s = open(f).read(); a = '        // typing: the page must end above the keyboard'
assert s.count(a) == 1; open(out, 'w').write(s.replace(a, CHECKS + a))
