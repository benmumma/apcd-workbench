// The workflows the sidebar offers, each opened from its icon. To add an
// operation, write a module shaped like sharpness.js (id, label, help, knobs,
// plan) and list it here with an icon.
//
// plan(ctx, knobs, picks) returns a patch (see patch.js) and changes nothing
// itself; the page applies it, keeps it for undo, and saves.
// ctx = { terrain, types, holes, selection, clipboard, typesOf, isLaidStrip, isWater }.

import sharpness from './sharpness.js';
import slopeBunkers from './slopeBunkers.js';
import refineMesh from './refineMesh.js';
import paste from './paste.js';

export const OPERATIONS = [slopeBunkers, sharpness, refineMesh];
export { paste };

export const WORKFLOWS = [
  { id: 'copy', icon: '⧉', label: 'Copy & paste ground', kind: 'copy' },
  { id: 'refine', icon: '△', label: 'Refine mesh', kind: 'op', op: refineMesh },
  { id: 'slope-bunkers', icon: '◒', label: 'Sloping bunkers', kind: 'op', op: slopeBunkers },
  { id: 'sharpness', icon: '◇', label: 'Edge sharpness', kind: 'op', op: sharpness },
  { id: 'greens', icon: '⛳', label: 'Green shaping', kind: 'greens' },
  { id: 'pins', icon: '⚑', label: 'Pins & green slopes', kind: 'pins' },
];
