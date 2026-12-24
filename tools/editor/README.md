# The editor bundle

`web/editor.js` stands on ProseMirror. The app itself has no build step, so ProseMirror is bundled once into `web/vendor/prosemirror.js` and that file is kept in the repository. Only build it again to update ProseMirror or to export something more from `entry.js`.

    cp -r tools/editor /tmp/editor && cd /tmp/editor
    npm install
    node build.mjs prosemirror.js
    cp prosemirror.js <repository>/web/vendor/

Build in a copy, so that `node_modules` stays out of the repository. Versions are fixed in `package.json`. Then run `node --test test/editor.test.mjs`.
