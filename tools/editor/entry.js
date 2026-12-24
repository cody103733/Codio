// What web/editor.js uses of ProseMirror. See README.md for how to build the bundle.
export { Schema, Fragment, Slice, DOMParser as FromDOM, DOMSerializer } from 'prosemirror-model';
export { EditorState, Plugin, PluginKey, Selection, TextSelection, NodeSelection } from 'prosemirror-state';
export { EditorView, Decoration, DecorationSet } from 'prosemirror-view';
export { liftTarget } from 'prosemirror-transform';
export { history, undo, redo, undoDepth, redoDepth } from 'prosemirror-history';
export { keymap } from 'prosemirror-keymap';
export { baseKeymap, toggleMark, setBlockType, wrapIn, chainCommands } from 'prosemirror-commands';
export { inputRules, InputRule, undoInputRule } from 'prosemirror-inputrules';
export { wrapInList, splitListItem, liftListItem, sinkListItem } from 'prosemirror-schema-list';
export { dropCursor } from 'prosemirror-dropcursor';
export { gapCursor } from 'prosemirror-gapcursor';
