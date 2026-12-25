import SwiftUI

struct SearchView: View {
    @EnvironmentObject var store: Store
    @State private var query = ""
    @State private var results: [Meta] = []
    @State private var searching = false
    @State private var searchTask: Task<Void, Never>?
    /// Movies / Shows / Both filter for search (and the titles shown before typing). Starts on Both.
    @State private var kind = "both"
    @State private var browse: [Meta] = []
    /// Popular titles of both kinds, for the spelling fix.
    @State private var popular: [Meta] = []
    /// The spelling fix searched for instead ("Showing results for …"), and the query it came from.
    @State private var fixed: String?
    @State private var exact = false
    /// The words are a topic, but there is no TMDB key to look it up with: what to tell the viewer.
    @State private var note: String?
    /// Recent searches (newest first), listed while nothing is typed. A search is kept once it found something.
    @State private var recent: [String] = UserDefaults.standard.stringArray(forKey: "recent_searches") ?? []

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 14) {
                Picker("", selection: $kind) {
                    ForEach(Menus.searchKinds) { Text($0.label).tag($0.id) }
                }
                .pickerStyle(.segmented)
                .padding(.horizontal, 16)
                if let n = note, !query.trimmingCharacters(in: .whitespaces).isEmpty {
                    Text(n).font(.subheadline).foregroundColor(Theme.dim).padding(.horizontal, 16)
                }
                if query.trimmingCharacters(in: .whitespaces).isEmpty {
                    if !recent.isEmpty { recentList }
                    PosterGrid(items: browse)
                } else if searching && results.isEmpty {
                    HStack { Spacer(); ProgressView().tint(Theme.red); Spacer() }.padding(.top, 40)
                } else if results.isEmpty {
                    Text("Nothing found for \u{201C}\(query)\u{201D}").foregroundColor(Theme.dim).frame(maxWidth: .infinity).padding(.top, 40)
                } else {
                    if let f = fixed {
                        VStack(alignment: .leading, spacing: 2) {
                            Text("Showing results for \u{201C}\(f)\u{201D}").foregroundColor(.white)
                            Button("Search instead for \u{201C}\(query.trimmingCharacters(in: .whitespaces))\u{201D}") {
                                exact = true
                                scheduleSearch(now: true)
                            }.font(.footnote).foregroundColor(Theme.dim)
                        }.padding(.horizontal, 16)
                    }
                    PosterGrid(items: results)
                }
            }
            .padding(.vertical, 10)
        }
        .background(Theme.bg.ignoresSafeArea())
        .navigationTitle("Search")
        .profileToolbar()
        .searchable(text: $query, placement: .navigationBarDrawer(displayMode: .always), prompt: Menus.label(Menus.searchHint, "field"))
        .onSubmit(of: .search) { remember() }
        .onDisappear { remember() }
        .onChange(of: query) { _ in exact = false; scheduleSearch() }
        .onChange(of: kind) { _ in scheduleSearch(now: true) }
        .task(id: kind + "\(store.generation)") { await loadBrowse() }
    }

    private var recentList: some View {
        VStack(alignment: .leading, spacing: 0) {
            Text(Menus.label(Menus.searchHint, "recent")).font(.headline).padding(.horizontal, 16).padding(.bottom, 6)
            ForEach(recent, id: \.self) { q in
                Button { query = q } label: { recentRow(q, .white) }
            }
            Button { saveRecent([]) } label: { recentRow(Menus.label(Menus.searchHint, "clearRecent"), Theme.dim) }
        }
    }

    private func recentRow(_ text: String, _ color: Color) -> some View {
        Text(text).foregroundColor(color).lineLimit(1)
            .frame(maxWidth: .infinity, alignment: .leading)
            .padding(.horizontal, 16).padding(.vertical, 10)
    }

    private func saveRecent(_ list: [String]) {
        recent = list
        UserDefaults.standard.set(list, forKey: "recent_searches")
    }

    private func remember() {
        let q = query.trimmingCharacters(in: .whitespaces)
        guard !q.isEmpty, !results.isEmpty else { return }
        saveRecent(Array(([q] + recent.filter { $0.caseInsensitiveCompare(q) != .orderedSame }).prefix(8)))
    }

    private func wanted(_ type: String) -> Bool { kind == "both" || type == kind }

    private func loadBrowse() async {
        let types = kind == "both" ? ["movie", "series"] : [kind]
        var lists: [[Meta]] = []
        var both: [Meta] = []
        for t in ["movie", "series"] {
            guard let cat = store.discoverCatalogs(t).first else { continue }
            let l = await store.load(cat)
            both += l
            if types.contains(t) { lists.append(l) }
        }
        popular = both
        // Both: alternate movies and series so neither fills the top.
        var mixed: [Meta] = []
        for i in 0..<(lists.map(\.count).max() ?? 0) {
            for l in lists where i < l.count { mixed.append(l[i]) }
        }
        browse = mixed
    }

    private func scheduleSearch(now: Bool = false) {
        searchTask?.cancel()
        let q = query.trimmingCharacters(in: .whitespaces)
        guard !q.isEmpty else {
            results = []
            return
        }
        searchTask = Task {
            if !now { try? await Task.sleep(nanoseconds: 400_000_000) }
            if Task.isCancelled { return }
            searching = true
            results = []
            fixed = nil
            note = nil
            // Each catalog's list as it came (Cinemeta: most popular first); the shared core (core/src/search.rs)
            // makes one list of them: best match first, then by popularity, movies and shows taking turns.
            let cats = Array(store.searchCatalogs().filter({ wanted($0.type) }).prefix(6))
            var lists: [[Meta]] = []
            // The words are a topic ("christmas movies"): TMDB's titles about it as well (core/src/topic.rs). When
            // those come first, they are shown first, so nothing moves.
            var topic: [Meta] = []
            var place = 2
            if let first = topicStep(q, [:]) {
                if first["needsKey"] as? Bool == true {
                    note = Menus.label(Menus.searchHint, "topicKey")
                } else {
                    place = jint(first, "place") ?? 2
                    if place < 2 {
                        topic = await topicTitles(q, first) { results = $0 }
                        if Task.isCancelled { return }
                    }
                }
                if place == 2, first["needsKey"] as? Bool != true {
                    async let about = topicTitles(q, first) { _ in }
                    for cat in cats {
                        let found = await store.load(cat, query: q).filter { wanted($0.type) }
                        if Task.isCancelled { return }
                        lists.append(found)
                        results = merged(q, lists).items
                    }
                    topic = await about
                    if Task.isCancelled { return }
                    results = merged(q, lists, topic, place).items
                }
            }
            if lists.isEmpty {
                for cat in cats {
                    let found = await store.load(cat, query: q).filter { wanted($0.type) }
                    if Task.isCancelled { return }
                    lists.append(found)
                    results = merged(q, lists, topic, place).items
                }
            }
            // Nothing close: fix the spelling from titles Codio knows (popular ones, the library) and search that.
            if !exact, topic.isEmpty, merged(q, lists).best >= 3 {
                let titles = popular.map(\.name) + store.library.values.map(\.meta.name)
                if let s = Core.call("searchSuggest", ["query": q, "titles": titles]) as? String {
                    var more: [[Meta]] = []
                    for cat in cats {
                        more.append(await store.load(cat, query: s).filter { wanted($0.type) })
                        if Task.isCancelled { return }
                    }
                    let r = merged(s, more + lists)
                    if r.best < 3 {
                        fixed = s
                        results = r.items
                    }
                }
            }
            searching = false
        }
    }

    /// One step of the core's topic search: what to ask TMDB next and the titles so far; nil when `q` is no topic.
    private func topicStep(_ q: String, _ answers: JSON) -> JSON? {
        Core.call("topicSearch", ["query": q, "kind": kind, "day": ForYou.today(), "hasKey": TMDB.key != nil, "answers": answers]) as? JSON
    }

    /// Follows the core's steps: the keywords, the titles, then their IMDb ids in two goes (`found`: the first ones).
    @MainActor
    private func topicTitles(_ q: String, _ first: JSON, found: ([Meta]) -> Void) async -> [Meta] {
        var answers: JSON = [:]
        var step = first
        var items: [Meta] = []
        for _ in 0..<8 {
            guard let need = step["need"] as? [String], !need.isEmpty, !Task.isCancelled else { break }
            let got = await ForYou.shared.parallel(need) { await ForYou.shared.get($0) }
            for (path, answer) in zip(need, got) { answers[path] = answer ?? NSNull() }
            guard !Task.isCancelled, let next = topicStep(q, answers) else { break }
            step = next
            items = (step["items"] as? [JSON] ?? []).map { Meta.parse($0) }
            if !items.isEmpty { found(items) }
        }
        return items
    }

    private func merged(_ q: String, _ lists: [[Meta]], _ topic: [Meta] = [], _ place: Int = 2) -> (items: [Meta], best: Int) {
        var byId: [String: Meta] = [:]
        let json: [[JSON]] = lists.map { l -> [JSON] in l.map { m -> JSON in byId[m.id] = byId[m.id] ?? m; return ["id": m.id, "name": m.name] } }
        let about: [JSON] = topic.map { m -> JSON in byId[m.id] = byId[m.id] ?? m; return ["id": m.id] }
        guard let r = Core.call("searchMerge", ["query": q, "lists": json, "topic": about, "topicPlace": place]) as? JSON else {
            return (topic + lists.flatMap { $0 }, 4)
        }
        let items = ((r["items"] as? [JSON]) ?? []).compactMap { jstr($0, "id").flatMap { byId[$0] } }
        return (items, jint(r, "best") ?? 4)
    }
}

struct LibraryView: View {
    @EnvironmentObject var store: Store
    @State private var type: String? = nil

    var body: some View {
        let items = store.libraryItems(type)
        ScrollView {
            VStack(alignment: .leading, spacing: 14) {
                Picker("", selection: $type) {
                    // All is no type filter; an id this app can't filter by is skipped.
                    ForEach(Menus.libraryFilters.filter { ["all", "movie", "series", "downloads"].contains($0.id) }) { f in
                        Text(f.label).tag(f.id == "all" ? String?.none : f.id)
                    }
                }
                .pickerStyle(.segmented)
                .padding(.horizontal, 16)
                if type != "downloads", store.profileLoaded { CalendarLink() }
                if type == "downloads" {
                    DownloadsListView()
                } else if !store.profileLoaded {
                    HStack { Spacer(); ProgressView().tint(Theme.red); Spacer() }.padding(.top, 40)
                } else if items.isEmpty {
                    Text("Titles you add to your Library show up here.")
                        .foregroundColor(Theme.dim).frame(maxWidth: .infinity).padding(.top, 40)
                } else {
                    PosterGrid(items: items, showProgress: true)
                }
            }
            .padding(.vertical, 10)
        }
        .background(Theme.bg.ignoresSafeArea())
        .navigationTitle("Library")
        .profileToolbar()
    }
}
