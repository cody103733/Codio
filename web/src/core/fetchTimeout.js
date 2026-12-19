// Codio: every request the engine makes (addon sources, catalogs, account sync) gives up after a while.
//
// The engine runs in this worker and fetches with no time limit. An addon or debrid service that accepts a request
// and never answers left that addon "loading" for good, so the movie page kept saying it was finding sources. Worse,
// the browser opens only a few connections to one server at a time, so a handful of hung requests made every later
// request to that addon queue behind them, and nothing loaded again until the app was restarted.
//
// Aborting a hung request ends it as an error (the addon shows as failed, the others go on) and frees its connection.
// This file is plain script on purpose: the Android and iPhone builds put it in front of an already built worker.js
// (web/codio-build/patch-bundle.py), and the web build loads it first (src/core/worker.js).
(function () {
    var scope = typeof self !== 'undefined' ? self : this;
    if (!scope || typeof scope.fetch !== 'function' || scope.__codioFetchTimeout || typeof AbortController !== 'function') return;
    var plainFetch = scope.fetch;
    var ADDON_SECONDS = 40; // addons and debrid services (slow ones answer well within this)
    var ACCOUNT_SECONDS = 90; // account sync can move a whole library
    function urlOf(input) {
        if (typeof input === 'string') return input;
        if (input && typeof input.url === 'string') return input.url;
        return String(input);
    }
    function sameOrigin(url) {
        try { return new URL(url, scope.location.href).origin === scope.location.origin; } catch (e) { return false; }
    }
    scope.__codioFetchTimeout = true;
    scope.fetch = function (input, init) {
        var url = urlOf(input);
        // The engine's own files (the .wasm) come from the app itself.
        if (sameOrigin(url) || (init && init.signal)) {
            return plainFetch.apply(scope, arguments);
        }
        var controller = new AbortController();
        var seconds = /^https?:\/\/(api\.strem\.io|api\.stremio\.com|link\.stremio\.com)\//i.test(url) ? ACCOUNT_SECONDS : ADDON_SECONDS;
        // The time limit covers the whole answer, body included: a server that sends headers and then stalls hangs too.
        var answered = false;
        setTimeout(function () {
            if (!answered) try { console.warn('codio: request gave up after ' + seconds + ' s: ' + url.split('?')[0]); } catch (e) { /* no console */ }
            controller.abort();
        }, seconds * 1000);
        var opts = {};
        if (init) for (var k in init) opts[k] = init[k];
        opts.signal = controller.signal;
        // An abort after the answer has been read does nothing, so the timer is simply left to run out.
        return plainFetch.call(scope, input, opts).then(function (response) {
            answered = true;
            return response;
        });
    };
})();
