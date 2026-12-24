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

    /// Asks again until the page says yes. The page may load again meanwhile.
    func later(_ n: String, _ code: String, tries: Int = 60) async {
        var r = ""
        for _ in 0..<tries { r = await js(code); if r == "true" { break }; await wait(0.5) }
        ok(n, r == "true", r)
    }
    static let css = "getComputedStyle($('#home')).getPropertyValue('--mark').trim()"

    /// New versions, which test/update_site.mjs offers in place of GitHub.
    func updates(_ mode: String) async -> Bool {
        let state = "const u=await(await fetch('/api/update')).json();"
        switch mode {
        case "update": // new pages are taken over at once, and the work is still there
            await later("a new version is fetched", state + "return u.state==='ready'")
            await later("the line says so", "return !$('#update').hidden&&/is ready\\.$/.test($('#update p').textContent)", tries: 60)
            await shot("8-ready")
            await js("press('Open it now','#update')"); await wait(1)
            await later("the new pages are in use", "return \(Self.css)==='one'&&$('.chapter-title')!==null")
            await later("it says so", "return /^Lantern is now 1\\.0\\./.test($('#toast').textContent)")
            await later("nothing else waits", state + "return u.state==='current'")
            await check("work was kept", "return $('.hl-gold')!==null")
            await shot("9-new")
        case "updated": // the next start has them too
            await later("new pages after a start", "return \(Self.css)==='one'&&$('.chapter-title')!==null")
            await check("work is still there", "return $('.hl-gold')!==null")
        case "core": // a version that only SideStore can install
            await later("a new core needs SideStore", state + "return u.state==='sidestore'&&u.app.startsWith('https://raw.githubusercontent.com/cody103733/Codio/lantern-app/Lantern-1.0.')")
            await later("with a link to it", "return $('#update a.btn')?.href.startsWith('sidestore://install?url=https%3A%2F%2Fraw.githubusercontent.com%2F')&&!$('#update').hidden")
            await check("the line fits the screen", "return document.documentElement.scrollWidth<=innerWidth&&$('#update').getBoundingClientRect().bottom<=innerHeight")
            await shot("10-sidestore")
        case "broken": // fetched now, opened at the next start
            await later("a broken version is fetched", state + "return u.state==='ready'", tries: 120)
        default: return false
        }
        return true
    }

    func run() async {
        if Self.mode == "blank" { await wait(10); await check("the broken version shows nothing", "return $('.chapter-title')===null"); return say("DONE") }
        for _ in 0..<1200 where web.url == nil || web.isLoading || web.url?.query != nil { await wait(0.1) } // the first address leads to another
        await check("page loads", "return await until(()=>$('.chapter-title'))")
        if let m = Self.mode, await updates(m) { return say("DONE") }
        if Self.mode == "again" { // second launch: what was saved, and a real answer over https
            await check("work was kept", "return $('.hl-gold')!==null && $('#version span').textContent==='BSB'")
            await check("https works", "const r=await fetch('/api/key',{method:'POST',body:JSON.stringify({key:'not-a-real-key'})});const b=await r.json();if(!/did not accept/.test(b.error))throw new Error(b.error);return true")
            return say("DONE")
        }
        await check("runs as the iOS app", "return document.documentElement.classList.contains('ios')")
        await check("nothing wider than the screen", "return document.documentElement.scrollWidth<=innerWidth")
        await check("safe area", "return getComputedStyle(document.body).paddingTop!=='0px'||innerWidth>700")
        await shot("1-first")
        await check("home page", "return await until(()=>$('.dayverse blockquote')&&$$('.toollist button').length>15)&&document.documentElement.scrollWidth<=innerWidth")
        await shot("0-home")
        await check("home closes", "$('#homebtn').click();return $('#home').hidden")
        await check("word study", "$$('.w').find(e=>e.textContent==='loved').click();return await until(()=>$('#panel-a').textContent.normalize('NFC').includes('ἀγαπάω')&&$('.why'))")
        await shot("2-word")
        for (t, has) in [("Verse", ".iw"), ("Commentary", ".vol"), ("Guide", ".outline"), ("Notes", "textarea")] {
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

        // typing: the page must end above the keyboard
        await js("press('Notes','.tabs');await until(()=>$('.body textarea'))")
        let full = web.frame.height
        NotificationCenter.default.post(name: UIResponder.keyboardWillChangeFrameNotification, object: nil, userInfo: [UIResponder.keyboardFrameEndUserInfoKey: NSValue(cgRect: CGRect(x: 0, y: c.view.bounds.height - 300, width: c.view.bounds.width, height: 300))])
        ok("makes room for the keyboard", web.frame.height == full - 300, "\(web.frame.height) of \(full)")
        NotificationCenter.default.post(name: UIResponder.keyboardWillChangeFrameNotification, object: nil, userInfo: [UIResponder.keyboardFrameEndUserInfoKey: NSValue(cgRect: CGRect(x: 0, y: c.view.bounds.height, width: c.view.bounds.width, height: 300))])
        ok("and takes it back", web.frame.height == full)

        // leaving the app with a note not saved yet, then coming back
        say("LEAVE"); await js("const t=$('.body textarea');t.value='Written just before leaving';t.dispatchEvent(new Event('input',{bubbles:true}))")
        await wait(12)
        await check("answers after coming back", "const s=await(await fetch('/api/start')).json();return JSON.stringify(s.state.notes||[]).includes('just before leaving')")
        await js("$$('.vn')[0].scrollIntoView()")
        await shot("7-back"); say("DONE")
    }
}
