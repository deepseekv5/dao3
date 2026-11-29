import assert from "node:assert/strict";
import * as THREE from "../public/vendor/three/three.module.js";
import { GameRuntime } from "../public/js/game.js";
import { makeChannel, newParticle } from "../public/js/gapi.js";

globalThis.window = { devicePixelRatio: 1 };

const from = GameRuntime.particleFrom({
  rate: 3, rateSpread: 2, limit: 300, lifetime: 2, lifetimeSpread: 1,
  color0: { r: 10, g: 9, b: 2 }, color1: { r: 0, g: 0, b: 0 },
  color2: { r: 0, g: 0, b: 0 }, color3: { r: 0, g: 0, b: 0 }, color4: { r: 0, g: 0, b: 0 },
  size0: 5, size1: 1, size2: 0, size3: 0, size4: 0,
});
assert.equal(from.color.length, 5);
assert.equal(from.size.length, 5);
assert.equal(from.lifetime, 2);
assert.equal(from.color[0].red, 1);
assert.equal(from.color[0].green, 0.9);
assert.equal(from.color[1].red, 0);

const cfg = GameRuntime.particleConfigOf({
  particleRate: 4, particleRateSpread: 1, particleLimit: 200,
  particleLifetime: 3, particleLifetimeSpread: 2, particleSize: 4,
  particleColor: { r: 10, g: 2, b: 1 }, particleSizeSpread: 2,
  particleVelocity: { x: 1, y: 2, z: 3 }, particleVelocitySpread: [1, 1, 1],
  particleAcceleration: { x: 0, y: 1, z: 0 }, particleDamping: 0.2,
  particleNoise: 3, particleNoiseFrequency: 4, particleTarget: { x: 4, y: 5, z: 6 }, particleTargetWeight: 0.5,
});
assert.deepEqual(cfg.particleSize, [4]);
assert.equal(cfg.particleColor.length, 1);
assert.equal(cfg.particleVelocity.x, 1);
assert.equal(cfg.particleTargetWeight, 0.5);

const originEnt = { position: { x: 10, y: 20, z: 30 }, particleVelocity: { x: 0, y: 0, z: 0 }, particleVelocitySpread: {}, particleLifetime: 2, particleLifetimeSpread: 1, particleSizeSpread: 0 };
const samples = Array.from({ length: 200 }, () => newParticle(originEnt));
assert.ok(samples.every((p) => p.life >= 2 && p.life < 3));
assert.ok(samples.every((p) => Math.abs(p.x - 10) <= 0.21 && Math.abs(p.y - 20) <= 0.21 && Math.abs(p.z - 30) <= 0.21));

const rt = Object.create(GameRuntime.prototype);
rt.e = { renderer: { scene: new THREE.Scene(), renderer: { domElement: { clientHeight: 700 } } }, world: { shape: [64, 64, 64], get: () => 0 } };
rt.entities = [];
rt.zones = [];
rt._entNetIndex = 0;
rt._channels = { EntityCreate: makeChannel() };
rt.gravity = -0.1;
rt.airFriction = 0;
const mover = rt._makeEntity({ id: "mover", position: [1, 2, 3], velocity: [2, 0, 0], gravity: false, collides: false });
assert.equal(mover.fixed, false);
assert.equal(mover.gravity, false);
rt.player = null; rt.playerEntity = null;
rt._rebuildSolids = () => {}; rt._syncEntityContacts = () => {}; rt._footFx = () => null;
rt._simulate();
assert.equal(mover.position.x, 3);

Object.assign(mover, {
  particleRate: 100, particleRateSpread: 0, particleLimit: 20,
  particleLifetime: 10, particleLifetimeSpread: 0,
  particleVelocity: { x: 0, y: 0, z: 0 }, particleVelocitySpread: { x: 0, y: 0, z: 0 },
  particleAcceleration: { x: 0, y: 0, z: 0 }, particleColor: [[0, 0, 0]], particleSize: [1],
});
rt._initParticles(mover);
rt._stepParticles(mover, 0.1);
const first = { ...mover._pbuf[0] };
const attr = mover._points.geometry.attributes.position;
mover.position.x += 10;
rt._stepParticles(mover, 0.1);
assert.ok(Math.abs(mover._pbuf[0].x - first.x) < 0.001);
assert.equal(mover._points.geometry.attributes.position, attr);
assert.equal(mover._points.material.blending, THREE.NormalBlending);
const alive = mover._pbuf.length;
mover.particleRate = 0;
rt._stepParticles(mover, 0.1);
assert.equal(mover._pbuf.length, alive);
assert.equal(mover._points.visible, true);

console.log("particle runtime: 24 assertions passed");
