import assert from "node:assert/strict";
import * as THREE from "../public/vendor/three/three.module.js";
import { GameRuntime } from "../public/js/game.js";
import { GameButtonType, GameVector3, makeChannel } from "../public/js/gapi.js";

globalThis.window = { devicePixelRatio: 1 };
globalThis.location = { href: "http://127.0.0.1/edit/input-test" };

const rt = Object.create(GameRuntime.prototype);
rt.e = { state: { meta: { player: {} } }, world: { shape: [64, 64, 64] } };
rt.entities = [];
rt._makeEntity = (cfg) => ({
  position: new GameVector3(...(cfg.position || [0, 0, 0])),
  _obj: new THREE.Group(),
});
rt._mountAvatar = () => {};
rt._createPlayer([1, 2, 3]);

const buttonFields = ["walkButton", "runButton", "crouchButton", "jumpButton", "doubleJumpButton", "flyButton", "action0Button", "action1Button"];
for (const field of buttonFields) assert.equal(rt.player[field], false, `${field} must start unpressed`);

rt.currentTick = 10;
rt._channels = { Press: makeChannel(), Release: makeChannel(), ButtonPressed: makeChannel() };
rt.raycastFromEyes = () => ({ direction: new GameVector3(0, 0, -1), hit: false });
rt._playAt = () => {};
let observed = null;
rt.player.onPress((ev) => { observed = { button: ev.button, pressed: ev.pressed, action1: rt.player.action1Button, crouch: rt.player.crouchButton }; });
rt._firePress(GameButtonType.ACTION1, true);
assert.equal(rt.player.action1Button, true);
assert.equal(rt.player.crouchButton, false);
assert.deepEqual(observed, { button: GameButtonType.ACTION1, pressed: true, action1: true, crouch: false });
rt._firePress(GameButtonType.ACTION1, false);
assert.equal(rt.player.action1Button, false);

rt._keys = {};
rt._joy = { x: 0, y: 0 };
rt._setKey("keyw", true);
assert.equal(rt.player.walkButton, true);
rt._setKey("keyw", false);
assert.equal(rt.player.walkButton, false);
rt._setKey("shiftleft", true);
assert.equal(rt.player.runButton, true);
assert.equal(rt.player.crouchButton, true);
rt._setKey("shiftleft", false);
assert.equal(rt.player.runButton, false);
assert.equal(rt.player.crouchButton, false);
rt._setKey("controlleft", true);
assert.equal(rt.player.crouchButton, true);
rt._setKey("controlleft", false);
assert.equal(rt.player.crouchButton, false);
rt._setKey("space", true);
assert.equal(rt.player.jumpButton, true);
rt._setKey("space", false);
assert.equal(rt.player.jumpButton, false);
rt._setKey("keyf", true);
assert.equal(rt.player.flyButton, true);
rt._setKey("keyf", false);
assert.equal(rt.player.flyButton, false);

rt.player.canFly = true;
rt.player.flyButton = false;
rt._applyGamepadLayout = () => {};
rt._restoreFloatLayout = () => {};
rt._toggleFly();
assert.equal(rt.player.flying, true);

console.log("player input: 25 assertions passed");
