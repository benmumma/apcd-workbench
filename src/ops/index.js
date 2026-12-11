// Every operation the page offers. To add one, write a module shaped like
// sharpness.js (id, label, help, knobs, plan) and list it here.
//
// plan(ctx, knobs, picks) returns a patch (see patch.js) and changes nothing
// itself; the page applies it, keeps it for undo, and saves.
// ctx = { terrain, types, holes, typesOf(ground) }.

import sharpness from './sharpness.js';
import slopeBunkers from './slopeBunkers.js';

export const OPERATIONS = [slopeBunkers, sharpness];
