import assert from "node:assert/strict";
import fs from "node:fs";
import * as THREE from "../public/vendor/three/three.module.js";
import { GameRuntime } from "../public/js/game.js";
import { GamePlayerMoveState, GameQuaternion, GameRGBAColor, GameVector3, makeChannel, normalizeModelPivot } from "../public/js/gapi.js";
import { fromOfficialEnvironment, importProjectZip } from "../public/js/io.js";

globalThis.window = { devicePixelRatio: 1 };
globalThis.location = { href: "http://127.0.0.1/edit/model-pivot-test" };

const raw = new THREE.Group();
const mesh = new THREE.Mesh(new THREE.BoxGeometry(2, 4, 6));
mesh.position.set(10, 20, 30);
raw.add(mesh);

const byGeometry = normalizeModelPivot(raw);
const center = new THREE.Box3().setFromObject(byGeometry).getCenter(new THREE.Vector3());
assert.ok(center.distanceTo(new THREE.Vector3()) < 1e-6, "glTF pivot must use its transformed bounds center");
assert.equal(normalizeModelPivot(byGeometry), byGeometry, "normalization must be idempotent");

const bounded = new THREE.Mesh(new THREE.BoxGeometry(10, 20, 30));
bounded.position.set(5, 10, 15);
const byBounds = normalizeModelPivot(bounded, {
  bounds: [10, 20, 30], renderBoxOffset: [1, 2, 3],
});
const offsetCenter = new THREE.Box3().setFromObject(byBounds).getCenter(new THREE.Vector3());
assert.deepEqual(offsetCenter.toArray().map((v) => +v.toFixed(6)), [1, 2, 3]);

const rt = Object.create(GameRuntime.prototype);
rt.e = { renderer: { scene: new THREE.Scene() } };
rt.entities = [];
rt._entNetIndex = 0;
rt._channels = { EntityCreate: makeChannel() };
rt._topAt = () => [0, 0, 0];
rt._initParticles = () => {};
const ent = rt._makeEntity({});
assert.equal(ent.meshScale.x, 1 / 64, "runtime entities must use the official default mesh scale");

const directRoot = normalizeModelPivot(raw.clone(true));
const direct = rt._makeEntity({ obj: directRoot });
const childCount = directRoot.children.length;
direct.mesh = "已加载模型";
assert.equal(direct._meshDirect, true, "editor models already loaded must be reused without cloning");
assert.equal(directRoot.children.length, childCount, "direct mode must not add a second model tree");
direct.meshColor = new GameRGBAColor(0.5, 1, 1, 1);
assert.equal(direct._meshDirect, false, "appearance changes must switch to an isolated runtime clone");
assert.equal(direct._meshOffsetNode.children.length, 1);
const stopRoot = normalizeModelPivot(raw.clone(true));
const stopping = rt._makeEntity({ obj: stopRoot });
stopping._editorModel = { hidden: false };
stopping._editorHidden0 = false;
stopRoot.visible = false;
stopping._dispose();
assert.equal(stopRoot.visible, true, "stopping play must restore an unbatched editor model");
assert.equal(stopping._editorModel.hidden, false, "stopping play must restore editor model visibility");

const playerRuntime = Object.create(GameRuntime.prototype);
playerRuntime.e = { state: { meta: { player: {} } }, renderer: { scene: new THREE.Scene() }, world: { shape: [64, 64, 64] } };
playerRuntime.entities = [];
playerRuntime.assets = { meshes: {} };
playerRuntime._makeEntity = (cfg) => ({
  position: new GameVector3(...(cfg.position || [0, 0, 0])), velocity: new GameVector3(), _obj: new THREE.Group(),
});
playerRuntime._mountAvatar = () => {};
playerRuntime._createPlayer([1, 2, 3]);
const bodyAnchor = new THREE.Group();
playerRuntime.playerEntity._avatar = { userData: { parts: { body: bodyAnchor } } };
const wearable = playerRuntime.player.addWearable({
  bodyPart: "hips", mesh: "自行车", scale: new GameVector3(0.54, 0.5, 0.7),
});
assert.deepEqual(wearable._obj.scale.toArray(), [0.54 / 16, 0.5 / 16, 0.7 / 16],
  "wearable scale must use the official 1/16 unit");

const seated = playerRuntime.playerEntity;
seated.position.set(0, 10, 0);
Object.assign(playerRuntime, {
  _keys: {}, _joy: { x: 0, y: 0 }, _yaw: 0, _coyote: 0, _jumpBuf: 0,
  _doubleJumpButton: false, _grounded: true, _vy: 0,
  _inFluid: () => false, _headInFluid: () => false,
  _moveEntity: (target, dx, dy, dz) => {
    target.position.x += dx; target.position.y += dy; target.position.z += dz;
    return { grounded: false, blockedX: false, blockedY: false, blockedZ: false, footFx: null };
  },
});
playerRuntime.player.spectator = true;
playerRuntime.player.flying = false;
playerRuntime.player.flyAcceleration = 0;
playerRuntime._stepPlayer(playerRuntime.player, seated);
assert.equal(seated.position.y, 10, "spectator mode must disable gravity");
assert.equal(playerRuntime.player.moveState, GamePlayerMoveState.FLYING, "spectator mode must enter flying state");

const holder = new THREE.Group();
const offsetNode = new THREE.Group();
holder.add(offsetNode);
const moving = {
  _meshHolder: holder, _meshOffsetNode: offsetNode,
  meshScale: new GameVector3(0.5, 0.5, 0.5), meshOrientation: new GameQuaternion(),
  meshOffset: new GameVector3(2, 0, 0), meshColor: null,
};
rt._applyMeshTransform(moving);
holder.updateWorldMatrix(true, true);
assert.deepEqual(offsetNode.getWorldPosition(new THREE.Vector3()).toArray(), [1, 0, 0],
  "meshOffset must be scaled and rotated with the model");
const between = GameQuaternion.rotationBetween(new GameVector3(1, 0, 0), new GameVector3(0, 1, 0));
assert.ok(Math.abs(between.w - Math.SQRT1_2) < 1e-6 && Math.abs(between.z - Math.SQRT1_2) < 1e-6,
  "rotationBetween must use the official w,x,y,z constructor order");

const naturalSky = fromOfficialEnvironment({
  fog: { fogColor: { r: 0, g: 0, b: 0 } },
  sky: { skyType: 0, sunPhase: 0.75, sunColor: { r: 0, g: 0, b: 0 }, skyTop: { r: 0, g: 0, b: 0 } },
});
assert.equal(naturalSky.lightMode, "natural", "skyType 0 must use the natural sky");
assert.ok(!naturalSky.skyTopLight && !naturalSky.sunLight && !naturalSky.fogColor,
  "natural sky must ignore placeholder zero colors");
const manualSky = fromOfficialEnvironment({ sky: { skyType: 1, skyTop: { r: 0.2, g: 0.4, b: 0.8 } } });
assert.ok(manualSky.skyTopLight && manualSky.lightMode === "manual");

const packagePath = "/Users/zeroneil/Desktop/神岛地图/[恒光学院].zip";
if (fs.existsSync(packagePath)) {
  const imported = await importProjectZip(new Blob([fs.readFileSync(packagePath)]));
  const gltf = imported.meshAssetEntries.find((f) => f.ext === ".gltf");
  assert.ok(gltf, "official glTF meshes must remain available for lazy loading");
  assert.ok(imported.meshFiles.some((f) => f.ext === ".json" && f.name === gltf.name),
    "official companion model metadata must be persisted with the mesh");
}

console.log("model pivot: 18 assertions passed");
