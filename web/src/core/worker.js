// The engine's worker, with Codio's time limit on its requests installed first (see fetchTimeout.js).
import './fetchTimeout';
import '@stremio/stremio-core-web/worker.js';
