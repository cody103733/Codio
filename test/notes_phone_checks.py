# Temporary: adds checks of the notes page to the self-test of the simulator app. Used by lantern-notes-try.yml only.
CHECKS = r'''
        // Notes
        await js("await fetch('/api/state/notes',{method:'PUT',body:JSON.stringify([{ref:43003016,text:'An old note. See Romans 5:8.'},{id:'n1',title:'The love of God',text:'What does **love** do? See John 3:18',tags:[{k:'verse',a:43003018,z:43003018}],made:1,updated:Date.now()-1e8}])});setTimeout(()=>location.reload(),300);return 1")
        await wait(6)
        await check("page loads again", "return await until(()=>$('.dayverse blockquote')||$('.chapter-title'))")
        await check("notes page opens with old notes", "if($('#home').hidden)$('#homebtn').click();await until(()=>$('.homecard.both'));await wait(500);$$('.homecard.both button').find(b=>/^Open all/.test(b.textContent)).click();await until(()=>$$('.nitem').length===2);return document.documentElement.scrollWidth<=innerWidth")
        await shot("n1-notes"); await wait(9)
        await check("an old note opens", "$$('.nitem').find(e=>/Note on John/.test(e.textContent)).click();return await until(()=>/An old note/.test($('.written').textContent)&&$('.written a'))")
        await shot("n2-old"); await wait(9)
        await check("faint letters", "press('Edit','.nnote');await until(()=>$('#notes textarea.notetext'));await wait(400);const t=$('#notes textarea.notetext');t.focus();t.setSelectionRange(t.value.length,t.value.length);if(!document.execCommand('insertText',false,' And Rom'))throw new Error('cannot type');await wait(300);return $('#notes .faint')?.textContent.startsWith('ans')||'faint: '+$('#notes .faint')?.textContent")
        await check("copy lies on the writing", "const t=$('#notes textarea.notetext'),m=t.nextElementSibling,a=t.getBoundingClientRect(),b=m.getBoundingClientRect();return Math.abs(a.height-b.height)<2&&Math.abs(a.width-b.width)<2&&t.scrollHeight<=t.clientHeight+3||[a.height,b.height,t.scrollHeight,t.clientHeight].join()")
        await shot("n3-faint"); await wait(9)
        await check("taking them", "const f=$('#notes .faint');f.dispatchEvent(new PointerEvent('pointerdown',{bubbles:true,cancelable:true}));await wait(300);return $('#notes textarea.notetext').value.endsWith('And Romans ')||$('#notes textarea.notetext').value")
        await check("link button, a verse in the Bible", "$('#notes .linkbtn').click();await until(()=>$('.linkbar:not([hidden])'));press('Choose in the Bible','.linkbar:not([hidden])');await until(()=>!$('#picker').hidden&&$('#notes').hidden);await wait(900);return true")
        await shot("n4-choose"); await wait(9)
        await check("a verse links", "$('.vn[data-v=\"17\"]').click();await until(()=>/John 3:17/.test($('.panel textarea.notetext').value));await wait(900);const s=await(await fetch('/api/start')).json();return s.state.notes.some(n=>(n.id==='v43003016')&&/^An old note.*And Romans John 3:17/.test(n.text))||JSON.stringify(s.state.notes)")
        await shot("n5-linked"); await wait(9)
        await js("press('← All notes','.panel');await wait(500)")

'''
f = 'ios/SelfTest.swift'; s = open(f).read(); a = '        // typing: the page must end above the keyboard'
assert s.count(a) == 1; open(f, 'w').write(s.replace(a, CHECKS + a))
