import UIKit
import WebKit

/// Built into the simulator app only. With LANTERN_SELFTEST set it uses the app through the page
/// and prints "ok" or "FAIL" lines, and "SHOT name" when ios/test.sh should take a picture.
@MainActor
final class SelfTest {
    let c: ReaderController
    var web: WKWebView { c.web }
    init(_ c: ReaderController) { self.c = c }

    static let mode = ProcessInfo.processInfo.environment["LANTERN_SELFTEST"]
    func say(_ s: String) { print(s); fflush(stdout) }
    func ok(_ n: String, _ good: Bool, _ more: String = "") { say((good ? "ok   " : "FAIL ") + n + (good ? "" : " " + more)) }
    func wait(_ s: Double) async { try? await Task.sleep(nanoseconds: UInt64(s * 1e9)) }
    func shot(_ n: String) async { say("SHOT " + n); await wait(4) }
    @discardableResult func js(_ code: String) async -> String {
        let helpers = "const $=s=>document.querySelector(s),$$=s=>[...document.querySelectorAll(s)],wait=ms=>new Promise(r=>setTimeout(r,ms)),press=(t,root='body')=>{const e=$$(root+' button').find(e=>e.textContent.trim()===t||e.title===t);if(!e)throw new Error('no button '+t);e.click()},until=async(f,ms=60000)=>{for(const t=Date.now();Date.now()-t<ms;await wait(60)){try{if(f())return true}catch{}}throw new Error('waited for '+f)};"
        turn += 1
        let start = "window.__\(turn)=null;(async()=>{\(helpers)\(code)\n})().then(r=>{window.__\(turn)=String(r)},e=>{window.__\(turn)='error: '+e.message});0"
        if let e = await eval(start).1 { return "error: \((e as NSError).userInfo["WKJavaScriptExceptionMessage"] ?? e)" }
        for _ in 0..<900 {
            if let r = await eval("window.__\(turn)").0 as? String { return r }
            await wait(0.1)
        }
        return "error: no answer"
    }
    private var turn = 0
    private func eval(_ s: String) async -> (Any?, Error?) {
        await withCheckedContinuation { k in web.evaluateJavaScript(s) { k.resume(returning: ($0, $1)) } }
    }
    func check(_ n: String, _ code: String) async { let r = await js(code); ok(n, r == "1" || r == "true", r) }
    /// Waits for the share sheet, which a busy test machine can take a while to open.
    func sheet() async { for _ in 0..<200 where !(c.presentedViewController is UIActivityViewController) { await wait(0.1) }; await wait(1) }
    func dismiss() async { if c.presentedViewController != nil { await withCheckedContinuation { k in c.dismiss(animated: false) { k.resume() } } } }

    func run() async {
        for _ in 0..<1200 where web.url == nil || web.isLoading || web.url?.query != nil { await wait(0.1) } // the first address leads to another
        await check("page loads", "return await until(()=>$('.chapter-title'))")
        if Self.mode == "again" { // second launch: what was saved, and a real answer over https
            await check("work was kept", "return $('.hl-gold')!==null && $('#version span').textContent==='BSB'")
            await check("https works", "const r=await fetch('/api/key',{method:'POST',body:JSON.stringify({key:'not-a-real-key'})});const b=await r.json();if(!/did not accept/.test(b.error))throw new Error(b.error);return true")
            return say("DONE")
        }
        await check("runs as the iOS app", "return document.documentElement.classList.contains('ios')")
        await check("nothing wider than the screen", "return document.documentElement.scrollWidth<=innerWidth")
        await check("safe area", "return await until(()=>getComputedStyle(document.body).paddingTop!=='0px'||innerWidth>700)")
        await shot("1-first")
        await check("home page", "return await until(()=>$('.dayverse blockquote')&&$$('.toollist button').length>15)&&document.documentElement.scrollWidth<=innerWidth")
        await shot("0-home")
        await check("home closes", "$('#homebtn').click();return $('#home').hidden")
        await check("word study", "$$('.w').find(e=>e.textContent==='loved').click();return await until(()=>$('#panel-a').textContent.normalize('NFC').includes('ἀγαπάω')&&$('.why'))")
        await shot("2-word")
        for (t, has) in [("Verse", ".iw"), ("Commentary", ".vol"), ("Guide", ".outline"), ("Notes", ".ProseMirror")] {
            await check(t, "press('\(t)','.tabs');return await until(()=>$('.body \(has)'))")
        }
        await check("map draws", "const s=$('.tools select');s.value='atlas';s.dispatchEvent(new Event('change',{bubbles:true}));await until(()=>$('.map canvas'));const drawn=()=>{const m=$('.map canvas'),d=m.getContext('2d').getImageData(0,0,m.width,m.height).data,k=new Set();for(let i=0;i<d.length;i+=4004)k.add(d[i]+','+d[i+1]);return k.size>20};return await until(drawn)")
        await shot("3-map")
        await check("highlight is saved", "$('.vn[data-v=\"16\"]').click();await until(()=>$('#versebar .sw'));$('#versebar .sw').click();await wait(900);const s=await(await fetch('/api/start')).json();return s.state.marks['43003016']==='gold'")
        await js("press('Copy','#versebar')"); await wait(0.6)
        ok("copy", UIPasteboard.general.string?.contains("(John 3:16 BSB)") == true, UIPasteboard.general.string ?? "nothing")
        await shot("4-verse")
        await check("add a Bible", "const f=new File(['Genesis 1:1 In the start God made it all.\\nJohn 3:16 For God so loved.\\nJohn 3:17 For God did not send.'],'My Test Bible.txt');const r=await fetch('/api/library?kind=bible&name=My%20Test%20Bible.txt',{method:'POST',body:f});const b=await r.json();if(!r.ok)throw new Error(b.error);await fetch('/api/library/'+b.added[0],{method:'DELETE'});return b.added.length===1")

        for (t, has) in [("lexicon", "Origin"), ("fathers", "You need the internet once"), ("confessions", "Which tradition should come first?"), ("spurgeon", "You need the internet once"), ("sentence", "You need the internet once"), ("ancient", "You need the internet once"), ("subjects", "Heart and mind"), ("senses", "Greek groups"), ("sermons", "Plan a series"), ("courses", "The life of Jesus"), ("books", "Your own documents")] {
            await check("tool: \(t)", "const s=$('.tools select');s.value='\(t)';s.dispatchEvent(new Event('change',{bubbles:true}));return await until(()=>$('.body').textContent.includes('\(has)'))&&document.documentElement.scrollWidth<=innerWidth")
        }
        await check("search by meaning", "const r=await fetch('/api/meaning?v=BSB&q='+encodeURIComponent('Jesus calms a storm'));const b=await r.json();return JSON.stringify(b).length>200")
        await shot("4-tools")

        // files that leave the app
        await js("$('#settings').click();await until(()=>$('dialog .btn'));press('Back up or restore','dialog');await until(()=>$('dialog h2').textContent==='Backup');press('Save a backup','dialog')")
        await sheet()
        ok("backup opens the share sheet", c.presentedViewController is UIActivityViewController, String(describing: c.presentedViewController))
        await shot("5-share"); await dismiss()
        await js("$('#dialog').close();const s=$('.tools select');s.value='study';s.dispatchEvent(new Event('change',{bubbles:true}));await wait(500);press('Lesson','.body');await until(()=>$('.block textarea'))")
        await js("press('Word','.body')"); await sheet()
        ok("Word file opens the share sheet", c.presentedViewController is UIActivityViewController, String(describing: c.presentedViewController)); await dismiss()
        await js("window.print=()=>{};press('Print','.body');await wait(800)")
        let r = UIPrintPageRenderer(); r.addPrintFormatter(web.viewPrintFormatter(), startingAtPageAt: 0)
        r.setValue(CGRect(x: 0, y: 0, width: 612, height: 792), forKey: "paperRect"); r.setValue(CGRect(x: 36, y: 36, width: 540, height: 720), forKey: "printableRect")
        let pages = r.numberOfPages, pdf = NSMutableData()
        UIGraphicsBeginPDFContextToData(pdf, CGRect(x: 0, y: 0, width: 612, height: 792), nil)
        for i in 0..<min(pages, 3) { UIGraphicsBeginPDFPage(); r.drawPage(at: i, in: UIGraphicsGetPDFContextBounds()) }
        UIGraphicsEndPDFContext()
        pdf.write(to: FileManager.default.temporaryDirectory.appendingPathComponent("print.pdf"), atomically: true)
        ok("study prints", pages >= 1 && pages < 6, "\(pages) pages"); say("PDF " + FileManager.default.temporaryDirectory.path)

        // the ESV, from the stand-in server
        await check("ESV key", "$('#version select').value='ESV';$('#version select').dispatchEvent(new Event('change'));await until(()=>$('dialog input'));$('dialog input').value='good';press('Turn on the ESV','dialog');return await until(()=>$('#credit').textContent.includes('Crossway')&&$('.fn'))")
        await shot("6-esv")
        await check("back to the BSB", "$('#version select').value='BSB';$('#version select').dispatchEvent(new Event('change'));await until(()=>$('#version span').textContent==='BSB'&&$('.hl-gold'));await wait(700);return true")

        // the notes page
        await check("notes page opens from home", "$('#homebtn').click();await until(()=>$('.notescard .btn'));press('Open notes','.notescard');return await until(()=>!$('#notespace').hidden)&&document.documentElement.scrollWidth<=innerWidth")
        await wait(25); await shot("6-notes-empty"); await wait(15) // the pictures come late on a slow machine
        await check("writes a note", "$('.newnote .btn').click();await until(()=>$('.ns-note .titlefield'));const t=$('.ns-note .titlefield');t.value='Born again';t.dispatchEvent(new Event('input',{bubbles:true}));const e=$('.ns-note .ProseMirror');e.focus();document.execCommand('insertText',false,'Jesus explains it in John 3:16 to Nicodemus.');return await until(()=>$('.ns-note .ProseMirror .ref')&&$('.ns-note .notetags').textContent.includes('John 3:16'))&&document.documentElement.scrollWidth<=innerWidth")
        await wait(3); await shot("6-notes-page"); await wait(15)
        await check("the note is kept", "await wait(900);const s=await(await fetch('/api/start')).json();return (s.state.notes||[]).some(n=>n.title==='Born again'&&n.text.includes('Nicodemus'))")
        await check("a picture is kept", "const b=await new Promise(ok=>{const c=document.createElement('canvas');c.width=c.height=8;c.getContext('2d').fillRect(0,0,8,8);c.toBlob(ok)});const r=await(await fetch('/api/files',{method:'POST',body:b})).json();const i=new Image();i.src=r.url;await i.decode();return i.naturalWidth===8")
        await check("back to the text", "$('#notesbtn').click();return await until(()=>$('#notespace').hidden)")

        // typing: the page must end above the keyboard
        await js("press('Notes','.tabs');await until(()=>$('.body .ProseMirror'))")
        let full = web.frame.height
        NotificationCenter.default.post(name: UIResponder.keyboardWillChangeFrameNotification, object: nil, userInfo: [UIResponder.keyboardFrameEndUserInfoKey: NSValue(cgRect: CGRect(x: 0, y: c.view.bounds.height - 300, width: c.view.bounds.width, height: 300))])
        ok("makes room for the keyboard", web.frame.height == full - 300, "\(web.frame.height) of \(full)")
        NotificationCenter.default.post(name: UIResponder.keyboardWillChangeFrameNotification, object: nil, userInfo: [UIResponder.keyboardFrameEndUserInfoKey: NSValue(cgRect: CGRect(x: 0, y: c.view.bounds.height, width: c.view.bounds.width, height: 300))])
        ok("and takes it back", web.frame.height == full)

        // leaving the app with a note not saved yet, then coming back
        say("LEAVE"); await js("$('.body .ProseMirror').focus();document.execCommand('insertText',false,'Written just before leaving')")
        await wait(12)
        await check("answers after coming back", "const s=await(await fetch('/api/start')).json();return JSON.stringify(s.state.notes||[]).includes('just before leaving')")
        await js("$$('.vn')[0].scrollIntoView()")
        await shot("7-back"); say("DONE")
    }
}
