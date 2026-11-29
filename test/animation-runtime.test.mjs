import assert from "node:assert/strict";
import { GameRuntime } from "../public/js/game.js";
import { GameAnimation, GameAnimationDirection, GameAnimationPlaybackState, GameVector3, GameRGBAColor } from "../public/js/gapi.js";

globalThis.window = { devicePixelRatio: 1 };

const rt = { currentTick: 0, animations: [] };
const target = {
  position: new GameVector3(0, 0, 0),
  meshColor: new GameRGBAColor(1, 0, 0, 1),
};
const anim = new GameAnimation(rt, target, [
  { position: [0, 0, 0], meshColor: [1, 0, 0, 1], duration: 1 },
  { position: [0, 10, 0], meshColor: [0, 1, 0, 1], duration: 1 },
], { duration: 100, iterations: 1, direction: GameAnimationDirection.NORMAL }, "entity");

for (let i = 0; i < 20; i++) anim._update();
assert.ok(target.position instanceof GameVector3, "position must stay a GameVector3");
assert.ok(Math.abs(target.position.y - 4) < 1e-6, `weighted position frame: ${target.position.y}`);
assert.ok(target.meshColor instanceof GameRGBAColor, "meshColor must stay a GameRGBAColor");
assert.ok(target.meshColor.green > 0.3 && target.meshColor.red < 0.7, "color must interpolate");
for (let i = 0; i < 79; i++) anim._update();
assert.ok(Math.abs(target.position.y - 10) < 1e-6, `end of cycle: ${target.position.y}`);
anim._update();
assert.equal(anim.playState, GameAnimationPlaybackState.FINISHED);
assert.equal(rt.animations.length, 0);

const solids = Object.create(GameRuntime.prototype);
solids.entities = [
  { destroyed: false, isPlayer: false, collides: true, position: new GameVector3(NaN, 5, 0), bounds: new GameVector3(1, 1, 1), anchorOffset: new GameVector3() },
  { destroyed: false, isPlayer: false, collides: true, position: new GameVector3(4, 5, 6), bounds: new GameVector3(1, 1, 1), anchorOffset: new GameVector3(0, 0, 0) },
];
solids._rebuildSolids();
assert.equal(solids._solids.length, 1, "non-finite solids must not enter collision set");
assert.equal(solids._solids[0].x, 4);
solids._solids.push({ x: NaN, y: 0, z: 0, bx: 1, by: 1, bz: 1, ent: {} });
assert.equal(solids._solidsNear(0, 0, 0, 0.3, 1.8, null).length, 0, "near query must also reject corrupt solids");

console.log("animation runtime: 10 assertions passed");