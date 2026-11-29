import assert from "node:assert/strict";
import { GameRuntime } from "../public/js/game.js";
import { GameVector3, makeChannel } from "../public/js/gapi.js";
import { extractEntityRefs } from "../public/js/io.js";

globalThis.window = { devicePixelRatio: 1 };

const bodyRuntime = Object.create(GameRuntime.prototype);
bodyRuntime.e = { world: { get: () => 0 } };
bodyRuntime.gravity = -0.1;
bodyRuntime.airFriction = 0;
bodyRuntime._footFx = () => null;
bodyRuntime._fluidOverlap = () => [];
let fluidSyncs = 0;
bodyRuntime._syncFluidContacts = () => { fluidSyncs++; };
let moves = 0;
bodyRuntime._moveEntity = () => { moves++; return {}; };
const body = {
  position: new GameVector3(1, 2, 3), velocity: new GameVector3(),
  bounds: new GameVector3(1, 1, 1), gravity: false, collides: true, restitution: 0,
};
bodyRuntime._stepBody(body);
assert.equal(moves, 0, "stationary non-gravity bodies must sleep");
assert.equal(fluidSyncs, 1, "sleeping bodies must still synchronize fluid contacts");
body.velocity.x = 1;
bodyRuntime._stepBody(body);
assert.equal(moves, 1, "velocity must wake a sleeping body");
body.velocity.set(0, 0, 0);
bodyRuntime._footFx = () => ({ x: 0.2, y: 0, z: 0 });
bodyRuntime._stepBody(body);
assert.equal(moves, 2, "block velocity effects must wake a sleeping body");

const nearRuntime = Object.create(GameRuntime.prototype);
nearRuntime._collisions = [["player", ".blocked"]];
let filterCalls = 0;
nearRuntime._collisionFiltered = () => { filterCalls++; return true; };
nearRuntime._solids = [
  { ent: {}, x: 100, y: 0, z: 0, bx: 1, by: 1, bz: 1 },
  { ent: {}, x: 0, y: 0, z: 0, bx: 1, by: 1, bz: 1 },
];
assert.equal(nearRuntime._solidsNear(0, 0, 0, 0.3, 1.8, {}).length, 0);
assert.equal(filterCalls, 1, "only spatially overlapping solids need selector filtering");
nearRuntime._solidsNear(200, 0, 0, 0.3, 1.8, {});
assert.equal(filterCalls, 1, "far solids must be rejected before collision filters");

const contactRuntime = Object.create(GameRuntime.prototype);
contactRuntime.currentTick = 1;
contactRuntime._channels = { EntityContact: makeChannel(), EntitySeparate: makeChannel() };
let enters = 0, separates = 0;
const entity = (id, position, bounds, extra = {}) => ({
  id, name: id, position: new GameVector3(...position), velocity: new GameVector3(),
  bounds: new GameVector3(...bounds), anchorOffset: new GameVector3(), destroyed: false,
  fixed: !extra.active, gravity: false, isPlayer: !!extra.player, _driven: false,
  _netIndex: extra.index, _entityContacts: [],
  _channels: { EntityContact: makeChannel(), EntitySeparate: makeChannel() },
  ...extra,
});
const player = entity("player", [0, 0, 0], [1, 1, 1], { active: true, player: true, index: 1 });
player._channels.EntityContact.on(() => enters++);
player._channels.EntitySeparate.on(() => separates++);
const nearby = entity("nearby", [0.5, 0, 0], [1, 1, 1], { index: 2 });
const far = entity("far", [100, 0, 0], [1, 1, 1], { index: 3 });
const giants = Array.from({ length: 40 }, (_, i) => entity("giant" + i, [1000 + i * 10, 0, 0], [500, 500, 500], { index: i + 4 }));
contactRuntime.entities = [player, nearby, far, ...giants];
contactRuntime._syncEntityContacts();
assert.equal(enters, 1, "overlapping pair must emit exactly one contact");
assert.ok(nearby._prevEntContacts.has(player));
assert.equal(far._prevEntContacts.size, 0);
assert.ok(giants.every((e) => e._prevEntContacts.size === 0), "static-static giant boxes must stay asleep");
player.position.set(200, 0, 0);
contactRuntime._syncEntityContacts();
assert.equal(separates, 1, "leaving contact must emit exactly one separate");

const refs = extractEntityRefs([
  { code: "const NPC = {\n Carrot: 'npc-carrot',\n Tree: 'npc-tree'\n};\nconst Tag = {\n Ghost: 'Ghost'\n};" },
  { code: "let NPC = {}; world.querySelectorAll('#door .indoor'); if (e.id.startsWith(NPC.Carrot)) {} if (e.hasTag(Tag.Ghost)) {}" },
]);
assert.ok(refs.ids.has("npc-carrot"));
assert.ok(refs.ids.has("door"));
assert.ok(refs.tags.has("indoor"));
assert.ok(refs.tags.has("Ghost"));

const ambient = Object.create(GameRuntime.prototype);
let ambientStarts = 0;
ambient._stopAmbient = () => { ambient._ambientAudio = null; };
ambient._startAmbient = () => { ambientStarts++; ambient._ambientAudio = {}; };
ambient.ambientSound = { sample: "audio/a.mp3" };
ambient._syncAmbient();
ambient._syncAmbient();
assert.equal(ambientStarts, 1, "unchanged ambient sample must not restart audio");
ambient.ambientSound.sample = "audio/b.mp3";
ambient._syncAmbient();
assert.equal(ambientStarts, 2, "scripted ambient sample changes must restart audio");

console.log("runtime performance: 16 assertions passed");
