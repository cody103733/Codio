// Codio for Windows shares its engine and player code with ../web. This folder holds only what Windows changes or
// adds; this script lays ../web and then this folder over each other in .app, which is what gets built.
//
//   node windows/assemble.js        then, in windows/.app:  pnpm install --frozen-lockfile  &&  pnpm build
//
// To change a file that is not in this folder yet, copy it here from ../web (same path) and edit the copy.
const fs = require('fs');
const path = require('path');

const here = __dirname;
const app = path.join(here, '.app');
const WEB_SKIP = ['node_modules', 'build', 'codio-build', '.dockerignore', 'Dockerfile', 'CODE_OF_CONDUCT.md', 'CONTRIBUTING.md', path.join('assets', 'images', 'stremio_symbol.png'),
    path.join('assets', 'images', 'splash')]; // phone start-up pictures, not used on Windows
const OWN_SKIP = ['.app', 'node_modules', 'build', 'dist', 'desktop', 'assemble.js'];

// Entry by entry, because this folder cannot be copied into its own .app in one go.
const copy = (from, skip) => {
    for (const name of fs.readdirSync(from)) {
        if (skip.includes(name)) continue;
        fs.cpSync(path.join(from, name), path.join(app, name), {
            recursive: true,
            filter: (source) => !skip.includes(path.relative(from, source)),
        });
    }
};

// Start clean but keep installed packages, so a second run is quick.
fs.mkdirSync(app, { recursive: true });
for (const name of fs.readdirSync(app)) {
    if (name !== 'node_modules') fs.rmSync(path.join(app, name), { recursive: true, force: true });
}
copy(path.join(here, '..', 'web'), WEB_SKIP);
copy(here, OWN_SKIP);
// Codio's shared core (core/, Rust as WebAssembly), the same file the Android and iPhone apps load.
fs.copyFileSync(path.join(here, '..', 'android', 'assets', 'codio-core.js'), path.join(app, 'src', 'common', 'AutoPlay', 'codio-core.js'));
// First-launch access password (lock/README.md): the lock file when there is one, otherwise null (no lock).
const lockFile = path.join(here, '..', 'lock', 'access-lock.json');
fs.writeFileSync(path.join(app, 'src', 'routes', 'Codio', 'access-lock.json'), fs.existsSync(lockFile) ? fs.readFileSync(lockFile) : 'null\n');
// Windows file names ignore case, so an extensionless import of './foryou' can pick up ForYou.tsx there (it did in
// 1.19/1.20: For You and Music went blank). Code files in one folder must differ by more than case.
const clashes = [];
const scan = (dir) => {
    const seen = new Map();
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
        if (e.isDirectory()) { if (e.name !== 'node_modules') scan(path.join(dir, e.name)); continue; }
        const m = /^(.*)\.(tsx?|jsx?)$/.exec(e.name);
        if (!m) continue;
        const key = m[1].toLowerCase();
        const other = seen.get(key);
        if (other && other.replace(/\.(tsx?|jsx?)$/, '') !== m[1]) clashes.push(path.relative(app, path.join(dir, other)) + ' <-> ' + e.name);
        seen.set(key, e.name);
    }
};
scan(path.join(app, 'src'));
if (clashes.length > 0) {
    console.error('These code files differ only in case, which breaks the Windows build:\n  ' + clashes.join('\n  '));
    process.exit(1);
}
console.log('Codio for Windows assembled in ' + app);
