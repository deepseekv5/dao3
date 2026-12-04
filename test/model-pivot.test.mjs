import assert from "node:assert/strict";
import fs from "node:fs";
import * as THREE from "../public/vendor/three/three.module.js";
import { GameRuntime } from "../public/js/game.js";
import { GameQuaternion, GameVector3, makeChannel, normalizeModelPivot } from "../public/js/gapi.js";
import { importProjectZip } from "../public/js/io.js";

globalThis.window = { devicePixelRatio: 1 };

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

const packagePath = "/Users/zeroneil/Desktop/神岛地图/[恒光学院].zip";
if (fs.existsSync(packagePath)) {
  const imported = await importProjectZip(new Blob([fs.readFileSync(packagePath)]));
  const gltf = imported.meshAssetEntries.find((f) => f.ext === ".gltf");
  assert.ok(gltf, "official glTF meshes must remain available for lazy loading");
  assert.ok(imported.meshFiles.some((f) => f.ext === ".json" && f.name === gltf.name),
    "official companion model metadata must be persisted with the mesh");
}

console.log("model pivot: 8 assertions passed");
