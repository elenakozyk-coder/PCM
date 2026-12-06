import * as THREE from 'https://cdn.jsdelivr.net/npm/three@0.180.0/build/three.module.js';

const canvas = document.getElementById('worldCanvas');
const scene = new THREE.Scene();
const skyColor = new THREE.Color('#cbded7');
scene.background = skyColor;
scene.fog = new THREE.Fog(skyColor, 48, 110);

const renderer = new THREE.WebGLRenderer({ canvas, antialias: true, powerPreference: 'high-performance' });
renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 1.8));
renderer.setSize(window.innerWidth, window.innerHeight, false);
renderer.shadowMap.enabled = true;
renderer.shadowMap.type = THREE.PCFSoftShadowMap;
renderer.outputColorSpace = THREE.SRGBColorSpace;
renderer.toneMapping = THREE.ACESFilmicToneMapping;
renderer.toneMappingExposure = 1.1;

const camera = new THREE.PerspectiveCamera(38, window.innerWidth / window.innerHeight, 0.1, 180);
const target = new THREE.Vector3(0, 5.1, -6.2);
const widePosition = new THREE.Vector3(13.5, 12.4, 21.5);
const narrowPosition = new THREE.Vector3(9.4, 11.3, 19.5);
const cameraHome = window.innerWidth / window.innerHeight < 0.82 ? narrowPosition : widePosition;
camera.position.copy(cameraHome);
camera.lookAt(target);

scene.add(new THREE.HemisphereLight('#edf5df', '#796858', 2.0));
const sunlight = new THREE.DirectionalLight('#ffe0a5', 3.1);
sunlight.position.set(-9, 20, 11);
sunlight.castShadow = true;
sunlight.shadow.mapSize.set(2048, 2048);
sunlight.shadow.camera.left = -25;
sunlight.shadow.camera.right = 25;
sunlight.shadow.camera.top = 25;
sunlight.shadow.camera.bottom = -18;
sunlight.shadow.bias = -0.0003;
sunlight.shadow.normalBias = 0.025;
scene.add(sunlight);
const fill = new THREE.DirectionalLight('#d9e9df', 0.85);
fill.position.set(16, 10, -5);
scene.add(fill);

const random = (() => {
  let seed = 317;
  return () => {
    seed = (seed * 1664525 + 1013904223) >>> 0;
    return seed / 4294967296;
  };
})();

function canvasTexture(paint, width = 512, height = 512) {
  const image = document.createElement('canvas');
  image.width = width;
  image.height = height;
  paint(image.getContext('2d'), width, height);
  const texture = new THREE.CanvasTexture(image);
  texture.colorSpace = THREE.SRGBColorSpace;
  texture.wrapS = THREE.RepeatWrapping;
  texture.wrapT = THREE.RepeatWrapping;
  texture.anisotropy = renderer.capabilities.getMaxAnisotropy();
  return texture;
}

const plasterMap = canvasTexture((ctx, w, h) => {
  ctx.fillStyle = '#ded1b6';
  ctx.fillRect(0, 0, w, h);
  const patches = ['#f0e5cf', '#cbbd9f', '#e6d9c0', '#bcb094'];
  for (let i = 0; i < 230; i += 1) {
    ctx.globalAlpha = 0.035 + random() * 0.07;
    ctx.fillStyle = patches[Math.floor(random() * patches.length)];
    ctx.beginPath();
    ctx.ellipse(random() * w, random() * h, 6 + random() * 35, 4 + random() * 18, random() * 3, 0, Math.PI * 2);
    ctx.fill();
  }
  for (let i = 0; i < 24000; i += 1) {
    const shade = random() > 0.5 ? 255 : 45;
    ctx.globalAlpha = 0.02 + random() * 0.045;
    ctx.fillStyle = `rgb(${shade},${shade},${shade})`;
    ctx.fillRect(random() * w, random() * h, 1 + random() * 2, 1 + random() * 2);
  }
  ctx.globalAlpha = 1;
});

const brickMap = canvasTexture((ctx, w, h) => {
  ctx.fillStyle = '#b7a88d';
  ctx.fillRect(0, 0, w, h);
  const palette = ['#b86f59', '#c27c5f', '#a9614f', '#c78967', '#b46b55', '#ca8c68'];
  for (let row = 0; row < 20; row += 1) {
    const offset = row % 2 ? 40 : 0;
    for (let x = -80; x < w + 80; x += 80) {
      ctx.fillStyle = palette[Math.floor(random() * palette.length)];
      ctx.fillRect(x + offset + 3, row * 26 + 2, 74, 22);
      ctx.globalAlpha = 0.16;
      ctx.fillStyle = '#f5d2ae';
      ctx.fillRect(x + offset + 7, row * 26 + 5, 53, 2);
      ctx.globalAlpha = 1;
    }
  }
  for (let i = 0; i < 9000; i += 1) {
    ctx.globalAlpha = random() * 0.06;
    ctx.fillStyle = random() > 0.5 ? '#fff2dc' : '#50332a';
    ctx.fillRect(random() * w, random() * h, 1 + random() * 2, 1 + random() * 2);
  }
  ctx.globalAlpha = 1;
});

const coolBrickMap = canvasTexture((ctx, w, h) => {
  ctx.fillStyle = '#c4b9a5';
  ctx.fillRect(0, 0, w, h);
  const palette = ['#7e918a', '#8b998e', '#73867f', '#9aa392', '#7e8981'];
  for (let row = 0; row < 19; row += 1) {
    const offset = row % 2 ? 38 : 0;
    for (let x = -76; x < w + 76; x += 76) {
      ctx.fillStyle = palette[Math.floor(random() * palette.length)];
      ctx.fillRect(x + offset + 2, row * 27 + 2, 71, 23);
    }
  }
});

const cobbleMap = canvasTexture((ctx, w, h) => {
  ctx.fillStyle = '#78776f';
  ctx.fillRect(0, 0, w, h);
  const stones = ['#a9a18e', '#b6ad96', '#928a7b', '#c0b49a', '#898274', '#a49b86', '#b6aa90'];
  const rowHeight = h / 15;
  const stoneWidth = w / 8;
  for (let row = 0; row < 15; row += 1) {
    const offset = row % 2 ? stoneWidth / 2 : 0;
    for (let column = -1; column < 9; column += 1) {
      const x = column * stoneWidth + offset;
      const y = row * rowHeight;
      const inset = 4 + random() * 3;
      const stoneWidthHere = stoneWidth - inset * 2;
      const stoneHeightHere = rowHeight - inset * 2;
      ctx.beginPath();
      ctx.moveTo(x + inset + 8, y + inset);
      ctx.lineTo(x + stoneWidthHere - 3, y + inset + 3);
      ctx.lineTo(x + stoneWidthHere + inset, y + stoneHeightHere + inset - 5);
      ctx.lineTo(x + inset + 4, y + stoneHeightHere + inset);
      ctx.closePath();
      ctx.fillStyle = stones[Math.floor(random() * stones.length)];
      ctx.fill();
      ctx.strokeStyle = 'rgba(53, 50, 44, .35)';
      ctx.lineWidth = 2;
      ctx.stroke();
      ctx.fillStyle = 'rgba(255, 246, 221, .12)';
      ctx.fillRect(x + inset + 8, y + inset + 5, stoneWidthHere * 0.52, 2);
    }
  }
});

const roadMap = canvasTexture((ctx, w, h) => {
  ctx.fillStyle = '#666a62';
  ctx.fillRect(0, 0, w, h);
  for (let i = 0; i < 18000; i += 1) {
    ctx.globalAlpha = random() * 0.12;
    ctx.fillStyle = random() > 0.5 ? '#e2ddca' : '#171d1a';
    ctx.fillRect(random() * w, random() * h, 1 + random() * 2, 1 + random() * 2);
  }
  ctx.globalAlpha = 1;
});

const awningMap = canvasTexture((ctx, w, h) => {
  const colors = ['#c95847', '#f1e6cf', '#c95847', '#f1e6cf', '#c95847', '#f1e6cf', '#c95847', '#f1e6cf', '#c95847', '#f1e6cf', '#c95847', '#f1e6cf'];
  const stripe = w / colors.length;
  colors.forEach((color, i) => {
    ctx.fillStyle = color;
    ctx.fillRect(i * stripe, 0, stripe + 1, h);
  });
});

function mat(color, roughness = 0.8, extras = {}) {
  return new THREE.MeshStandardMaterial({ color, roughness, ...extras });
}

const plaster = new THREE.MeshStandardMaterial({ color: '#eee3cb', map: plasterMap, roughness: 0.96 });
const brick = new THREE.MeshStandardMaterial({ color: '#e4c6a3', map: brickMap, roughness: 0.93 });
const coolBrick = new THREE.MeshStandardMaterial({ color: '#e4e0d0', map: coolBrickMap, roughness: 0.92 });
const paleStone = new THREE.MeshStandardMaterial({ color: '#f0e7d3', map: plasterMap, roughness: 0.83 });
const trim = mat('#344c41', 0.55);
const darkTrim = mat('#253a33', 0.55);
const wood = mat('#80593e', 0.75);
const brass = mat('#b58952', 0.48, { metalness: 0.35 });
const coolGlass = mat('#a7c2b8', 0.24, { metalness: 0.1, transparent: true, opacity: 0.38, depthWrite: false, side: THREE.DoubleSide });
const interiorGlass = mat('#ffd894', 0.24, { emissive: '#cf803c', emissiveIntensity: 0.17 });

function box(parent, size, position, material, rotation) {
  const mesh = new THREE.Mesh(new THREE.BoxGeometry(...size), material);
  mesh.position.set(...position);
  if (rotation) mesh.rotation.set(...rotation);
  mesh.castShadow = true;
  mesh.receiveShadow = true;
  parent.add(mesh);
  return mesh;
}

function cylinder(parent, top, bottom, height, position, material, segments = 12) {
  const mesh = new THREE.Mesh(new THREE.CylinderGeometry(top, bottom, height, segments), material);
  mesh.position.set(...position);
  mesh.castShadow = true;
  mesh.receiveShadow = true;
  parent.add(mesh);
  return mesh;
}

function sphere(parent, position, scale, material, segments = 11) {
  const mesh = new THREE.Mesh(new THREE.SphereGeometry(1, segments, 8), material);
  mesh.position.set(...position);
  mesh.scale.set(...scale);
  mesh.castShadow = true;
  mesh.receiveShadow = true;
  parent.add(mesh);
  return mesh;
}

function beam(parent, start, end, radius, material, segments = 8) {
  const from = new THREE.Vector3(...start);
  const to = new THREE.Vector3(...end);
  const direction = new THREE.Vector3().subVectors(to, from);
  const mesh = new THREE.Mesh(new THREE.CylinderGeometry(radius, radius, direction.length(), segments), material);
  mesh.position.copy(from.add(to).multiplyScalar(0.5));
  mesh.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), direction.normalize());
  mesh.castShadow = true;
  parent.add(mesh);
  return mesh;
}

function textMaterial(text, background, foreground) {
  const map = canvasTexture((ctx, width, height) => {
    ctx.fillStyle = background;
    ctx.fillRect(0, 0, width, height);
    ctx.strokeStyle = 'rgba(239, 221, 181, .82)';
    ctx.lineWidth = 8;
    ctx.strokeRect(12, 12, width - 24, height - 24);
    ctx.fillStyle = foreground;
    ctx.font = '700 74px Georgia';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(text, width / 2, height / 2, width - 50);
  }, 1024, 256);
  return new THREE.MeshBasicMaterial({ map, toneMapped: false });
}

const ground = new THREE.Mesh(new THREE.PlaneGeometry(180, 180), mat('#a29b83', 0.98));
ground.rotation.x = -Math.PI / 2;
ground.position.set(0, -0.25, -3);
ground.receiveShadow = true;
scene.add(ground);

const sidewalkMap = cobbleMap.clone();
sidewalkMap.repeat.set(5, 1.15);
const sidewalkBump = cobbleMap.clone();
sidewalkBump.repeat.set(5, 1.15);
const sidewalkMat = new THREE.MeshStandardMaterial({ color: '#d9ceb4', map: sidewalkMap, bumpMap: sidewalkBump, bumpScale: 0.12, roughness: 0.97 });
const sidewalk = new THREE.Mesh(new THREE.PlaneGeometry(58, 8.2), sidewalkMat);
sidewalk.rotation.x = -Math.PI / 2;
sidewalk.position.set(0, -0.16, -2.8);
sidewalk.receiveShadow = true;
scene.add(sidewalk);

const roadMapRepeat = roadMap.clone();
roadMapRepeat.repeat.set(4, 3);
const road = new THREE.Mesh(new THREE.PlaneGeometry(140, 46), new THREE.MeshStandardMaterial({ color: '#a5a092', map: roadMapRepeat, roughness: 0.99 }));
road.rotation.x = -Math.PI / 2;
road.position.set(0, -0.22, 22);
road.receiveShadow = true;
scene.add(road);

for (let x = -29; x < 29; x += 1.8) box(scene, [1.73, 0.22, 0.48], [x, -0.06, 1.44], mat('#d5cab0'), null);

function windowFrame(parent, x, y, width, height, z, options = {}) {
  const frame = options.frame || trim;
  const sill = options.sill || paleStone;
  const inset = options.inset ?? 0.15;
  const pane = options.warm ? interiorGlass : coolGlass;
  box(parent, [width, height, 0.08], [x, y, z - inset], mat('#40574e', 0.55));
  box(parent, [width - 0.16, height - 0.17, 0.025], [x, y, z - inset + 0.047], pane);
  box(parent, [0.11, height + 0.17, 0.16], [x - width / 2, y, z], frame);
  box(parent, [0.11, height + 0.17, 0.16], [x + width / 2, y, z], frame);
  box(parent, [width + 0.16, 0.11, 0.16], [x, y - height / 2, z], frame);
  box(parent, [width + 0.16, 0.11, 0.16], [x, y + height / 2, z], frame);
  box(parent, [0.065, height, 0.11], [x, y, z + 0.045], frame);
  box(parent, [width, 0.06, 0.11], [x, y, z + 0.045], frame);
  box(parent, [width + 0.4, 0.15, 0.28], [x, y - height / 2 - 0.12, z + 0.06], sill);
}

function makeNeighbor(x, width, height, brickMaterial, roofColor) {
  const building = new THREE.Group();
  building.position.set(x, 0, -9.15);
  scene.add(building);
  const depth = 5.6;
  const front = 0.12;
  box(building, [width, height, depth], [0, height / 2, -depth / 2], brickMaterial);
  for (let floor = 0; floor < 4; floor += 1) {
    const y = 2.25 + floor * 3.0;
    if (y > height - 1.7) break;
    windowFrame(building, -width * 0.245, y, Math.min(1.72, width * 0.19), 1.78, front, { frame: floor % 2 ? wood : trim, warm: x > 0 && floor === 0 });
    windowFrame(building, width * 0.245, y, Math.min(1.72, width * 0.19), 1.78, front, { frame: floor % 2 ? wood : trim, warm: x < 0 && floor === 2 });
    box(building, [width + 0.2, 0.13, 0.3], [0, y - 1.04, front + 0.04], mat('#e2d7c0'));
  }
  box(building, [width + 0.6, 0.32, 0.62], [0, height - 0.1, 0.1], mat('#dbd0b8'));
  box(building, [width + 0.48, 0.58, depth + 0.4], [0, height + 0.34, -depth / 2], mat(roofColor));
  for (let i = 0; i < 5; i += 1) {
    const y = height + 0.32 + i * 0.12;
    box(building, [width + 0.55, 0.035, depth + 0.45], [0, y, -depth / 2], mat(i % 2 ? '#797061' : roofColor), null);
  }
  for (const side of [-1, 1]) {
    box(building, [0.14, height, 0.2], [side * (width / 2 - 0.52), height / 2, front + 0.16], mat('#e7dbc1'));
  }
  return building;
}

makeNeighbor(-14.2, 9.7, 15.9, brick, '#655c4f');
makeNeighbor(14.0, 9.2, 17.4, coolBrick, '#777667');

const cafe = new THREE.Group();
cafe.position.z = -8.9;
scene.add(cafe);
const width = 10.8;
const height = 13.2;
const depth = 5.1;
const front = 2.5;

box(cafe, [0.38, height, depth], [-width / 2 + 0.19, height / 2, front - depth / 2], plaster);
box(cafe, [0.38, height, depth], [width / 2 - 0.19, height / 2, front - depth / 2], mat('#d1c3a6'));
box(cafe, [width, height - 3.85, 0.36], [0, (height + 3.85) / 2, front - depth + 0.18], plaster);
box(cafe, [width, 0.4, depth], [0, 0.18, front - depth / 2], plaster);
box(cafe, [width, 0.37, 0.38], [0, height - 3.85, front - 0.17], plaster);
box(cafe, [width, 0.23, 0.48], [0, 4.1, front + 0.07], paleStone);
box(cafe, [width + 0.46, 0.28, 0.55], [0, 0.46, front + 0.08], mat('#d0c1a2'));
box(cafe, [width + 0.3, 0.17, 0.34], [0, 12.75, front + 0.1], paleStone);
box(cafe, [width + 0.65, 0.25, 0.43], [0, 13.08, front + 0.08], paleStone);
box(cafe, [width, height, 0.28], [0, height / 2, front - depth + 0.18], mat('#bfa781'));
box(cafe, [width, 0.25, depth], [0, height, front - depth / 2], plaster);

for (const y of [7.2, 10.14]) {
  box(cafe, [width + 0.46, 0.22, 0.49], [0, y, front + 0.12], paleStone);
  box(cafe, [width + 0.18, 0.1, 0.36], [0, y - 0.2, front + 0.12], mat('#c4b497'));
}

for (const floorY of [5.47, 8.45, 11.38]) {
  for (const x of [-2.75, 2.75]) {
    windowFrame(cafe, x, floorY, 1.72, 1.92, front + 0.32, {
      frame: floorY === 8.45 ? wood : darkTrim,
      sill: paleStone,
      inset: 0.25,
      warm: floorY === 5.47 && x === 2.75,
    });
  }
}

const windowWidth = 3.1;
const windowHeight = 2.95;
const windowY = 2.18;
windowFrame(cafe, -3.36, windowY, windowWidth, windowHeight, front + 0.19, { frame: darkTrim, sill: paleStone, inset: 0.29 });
windowFrame(cafe, 3.36, windowY, windowWidth, windowHeight, front + 0.19, { frame: darkTrim, sill: paleStone, inset: 0.29 });

const doorZ = front + 0.31;
const doorWidth = 1.52;
const doorHeight = 3.52;
box(cafe, [doorWidth + 0.32, doorHeight + 0.3, 0.2], [0, doorHeight / 2 + 0.23, doorZ - 0.06], wood);
box(cafe, [doorWidth, doorHeight, 0.07], [0, doorHeight / 2 + 0.23, doorZ], darkTrim);
box(cafe, [doorWidth - 0.19, doorHeight - 0.2, 0.035], [0, doorHeight / 2 + 0.25, doorZ + 0.044], coolGlass);
box(cafe, [0.075, doorHeight - 0.25, 0.06], [0, doorHeight / 2 + 0.24, doorZ + 0.07], wood);
box(cafe, [doorWidth + 0.44, 0.18, 0.43], [0, 0.25, doorZ + 0.12], paleStone);
cylinder(cafe, 0.045, 0.055, 0.16, [0.51, 1.43, doorZ + 0.13], brass, 9);
sphere(cafe, [0.51, 1.43, doorZ + 0.23], [0.075, 0.075, 0.075], brass, 9);

const interior = new THREE.Group();
interior.position.z = front - 1.23;
cafe.add(interior);
box(interior, [9.25, 0.12, 3.84], [0, 0.56, -0.88], mat('#ad8b62'));
box(interior, [8.9, 0.1, 0.15], [0, 3.0, -2.0], mat('#c7a574'));

const counter = mat('#536950', 0.69);
box(interior, [3.76, 1.0, 0.74], [-1.95, 1.12, -1.91], counter);
box(interior, [3.86, 0.14, 0.88], [-1.95, 1.7, -1.84], wood);
for (let i = 0; i < 4; i += 1) {
  box(interior, [0.72, 0.45, 0.04], [-3.3 + i * 0.9, 1.07, -1.51], mat('#71826b'));
  sphere(interior, [-3.3 + i * 0.9, 1.1, -1.47], [0.04, 0.04, 0.035], brass, 8);
}
box(interior, [1.35, 0.16, 0.16], [-3.12, 2.59, -1.9], wood);
for (let i = 0; i < 6; i += 1) {
  const bottle = mat(['#7e9469', '#be8250', '#d9c28f'][i % 3], 0.32);
  cylinder(interior, 0.07, 0.09, 0.43 + (i % 2) * 0.08, [-3.65 + i * 0.25, 2.92, -1.9], bottle, 9);
  cylinder(interior, 0.035, 0.035, 0.11, [-3.65 + i * 0.25, 3.19 + (i % 2) * 0.04, -1.9], bottle, 8);
}

function cafeTable(parent, x, z, scale = 1) {
  const table = new THREE.Group();
  table.position.set(x, 0.55, z);
  table.scale.setScalar(scale);
  parent.add(table);
  cylinder(table, 0.45, 0.47, 0.13, [0, 0.77, 0], wood, 18);
  cylinder(table, 0.07, 0.095, 0.71, [0, 0.36, 0], darkTrim, 10);
  cylinder(table, 0.25, 0.34, 0.09, [0, 0.07, 0], darkTrim, 10);
  return table;
}

function cafeChair(parent, x, z, angle = 0, scale = 1) {
  const chair = new THREE.Group();
  chair.position.set(x, 0.54, z);
  chair.rotation.y = angle;
  chair.scale.setScalar(scale);
  parent.add(chair);
  const seat = mat('#b87556');
  box(chair, [0.6, 0.12, 0.56], [0, 0.53, 0], seat);
  box(chair, [0.6, 0.67, 0.13], [0, 0.89, -0.24], seat);
  for (const lx of [-0.22, 0.22]) {
    for (const lz of [-0.18, 0.18]) box(chair, [0.07, 0.51, 0.07], [lx, 0.26, lz], wood);
  }
}

for (const z of [-0.45, -2.25]) {
  cafeTable(interior, 1.55, z, 0.86);
  cafeChair(interior, 0.86, z + 0.4, -0.12, 0.75);
  cafeChair(interior, 2.28, z - 0.42, Math.PI, 0.75);
}
cafeTable(interior, 3.55, -0.72, 0.72);
cafeChair(interior, 2.99, -0.3, -0.2, 0.66);
cafeChair(interior, 4.12, -1.12, Math.PI + 0.15, 0.66);

for (let shelf = 0; shelf < 3; shelf += 1) {
  box(interior, [0.11, 0.09, 2.6], [-4.17, 2.08 + shelf * 0.55, -0.83], wood);
  for (let jar = 0; jar < 5; jar += 1) {
    box(interior, [0.21, 0.33, 0.18], [-3.46 + jar * 0.48, 2.3 + shelf * 0.55, -0.84], mat(['#c48d50', '#829372', '#e3c894', '#a85f4d'][jar % 4], 0.38));
  }
}

const bulbs = [];
for (const x of [-2.55, 0, 2.55]) {
  cylinder(interior, 0.02, 0.02, 0.5, [x, 3.16, -0.85], darkTrim, 7);
  cylinder(interior, 0.18, 0.055, 0.17, [x, 2.86, -0.85], mat('#514638'), 12);
  bulbs.push(sphere(interior, [x, 2.73, -0.85], [0.085, 0.085, 0.085], new THREE.MeshStandardMaterial({ color: '#ffe0a2', emissive: '#ffb447', emissiveIntensity: 1.95, roughness: 0.23 }), 12));
}

function cafeSign() {
  const sign = new THREE.Group();
  cafe.add(sign);
  const z = front + 0.34;
  box(sign, [4.55, 0.85, 0.22], [0, 4.46, z], darkTrim);
  box(sign, [4.32, 0.67, 0.02], [0, 4.46, z + 0.121], mat('#315442'));
  const face = new THREE.Mesh(new THREE.PlaneGeometry(4.08, 0.45), textMaterial('KLEINE KÜCHE', '#315442', '#f2e5c6'));
  face.position.set(0, 4.46, z + 0.14);
  sign.add(face);
  for (const x of [-1.96, 1.96]) cylinder(sign, 0.038, 0.038, 0.65, [x, 4.46, z + 0.1], brass, 8);
}
cafeSign();

const awning = new THREE.Mesh(new THREE.PlaneGeometry(11.05, 1.55), new THREE.MeshStandardMaterial({ map: awningMap, roughness: 0.74, side: THREE.DoubleSide }));
awning.position.set(0, 3.82, front + 0.74);
awning.rotation.x = 0.47;
awning.castShadow = true;
cafe.add(awning);
box(cafe, [11.1, 0.14, 0.16], [0, 3.45, front + 1.36], darkTrim);
for (let stripe = 0; stripe < 12; stripe += 1) {
  const scallop = new THREE.Mesh(new THREE.SphereGeometry(0.39, 12, 8, 0, Math.PI * 2, 0, Math.PI / 2), mat(stripe % 2 ? '#f1e6cf' : '#c95847'));
  scallop.position.set(-5.03 + stripe * 0.915, 3.37, front + 1.38);
  scallop.rotation.x = Math.PI;
  scallop.scale.set(1, 0.78, 0.42);
  scallop.castShadow = true;
  cafe.add(scallop);
}

const roof = mat('#80544b', 0.91);
box(cafe, [6.2, 0.42, depth + 0.7], [-2.72, 14.0, front - depth / 2], roof, [0, 0, 0.4]);
box(cafe, [6.2, 0.42, depth + 0.7], [2.72, 14.0, front - depth / 2], roof, [0, 0, -0.4]);
box(cafe, [width + 0.8, 0.34, depth + 0.8], [0, 12.91, front - depth / 2], mat('#b3a387'));
const gableShape = new THREE.Shape();
gableShape.moveTo(-5.2, 0);
gableShape.lineTo(0, 2.35);
gableShape.lineTo(5.2, 0);
gableShape.closePath();
const gable = new THREE.Mesh(new THREE.ShapeGeometry(gableShape), plaster);
gable.position.set(0, 12.96, front + 0.11);
cafe.add(gable);
beam(cafe, [-5.35, 12.97, front + 0.18], [0, 15.42, front + 0.18], 0.11, mat('#715247'));
beam(cafe, [0, 15.42, front + 0.18], [5.35, 12.97, front + 0.18], 0.11, mat('#715247'));
box(cafe, [0.12, 1.05, 0.1], [0, 13.35, front + 0.16], paleStone);
box(cafe, [0.82, 0.12, 0.1], [0, 13.37, front + 0.17], paleStone);

function planter(parent, x, z, scale = 1) {
  const pot = new THREE.Group();
  pot.position.set(x, 0, z);
  pot.scale.setScalar(scale);
  parent.add(pot);
  cylinder(pot, 0.35, 0.28, 0.65, [0, 0.33, 0], mat('#bb7558'), 12);
  cylinder(pot, 0.39, 0.35, 0.1, [0, 0.67, 0], mat('#d28c66'), 12);
  cylinder(pot, 0.29, 0.29, 0.035, [0, 0.73, 0], mat('#504b3d'), 12);
  const leafColors = ['#536e4c', '#728652', '#87915d', '#496449'];
  for (let i = 0; i < 10; i += 1) {
    const angle = i * 2.4;
    const radius = 0.12 + random() * 0.2;
    const top = [Math.cos(angle) * radius, 1.0 + random() * 0.67, Math.sin(angle) * radius];
    const leaf = sphere(pot, top, [0.16, 0.43, 0.14], mat(leafColors[i % leafColors.length], 0.91), 9);
    leaf.rotation.z = Math.cos(angle) * 0.42;
    leaf.rotation.x = Math.sin(angle) * 0.46;
    beam(pot, [0, 0.73, 0], [top[0] * 0.72, top[1] - 0.2, top[2] * 0.72], 0.021, mat('#526547'), 6);
  }
}
planter(cafe, -4.54, front + 0.39, 0.95);
planter(cafe, 4.55, front + 0.39, 0.95);
planter(scene, -7.55, -0.35, 1.2);
planter(scene, 7.95, -0.42, 1.2);

function bicycle(x, z, scale = 1) {
  const group = new THREE.Group();
  group.position.set(x, 0.03, z);
  group.scale.setScalar(scale);
  scene.add(group);
  const frame = mat('#455a50', 0.42, { metalness: 0.4 });
  const tire = mat('#343b36', 0.9);
  const rear = [-0.75, 0.56, 0];
  const frontWheel = [0.98, 0.56, 0];
  for (const [wx, wy] of [rear, frontWheel]) {
    const wheel = new THREE.Mesh(new THREE.TorusGeometry(0.53, 0.046, 8, 28), tire);
    wheel.position.set(wx, wy, 0);
    wheel.castShadow = true;
    group.add(wheel);
    for (let spoke = 0; spoke < 10; spoke += 1) {
      const angle = spoke * Math.PI / 5;
      beam(group, [wx, wy, 0.015], [wx + Math.cos(angle) * 0.48, wy + Math.sin(angle) * 0.48, 0.015], 0.009, mat('#c4beaa', 0.48, { metalness: 0.4 }), 5);
    }
    cylinder(group, 0.055, 0.055, 0.17, [wx, wy, 0], brass, 8).rotation.x = Math.PI / 2;
  }
  const pedal = [-0.11, 0.56, 0];
  const seatJoint = [-0.3, 1.34, 0];
  const handleJoint = [0.5, 1.34, 0];
  for (const [from, to, radius] of [[rear, pedal, 0.044], [pedal, seatJoint, 0.046], [seatJoint, rear, 0.044], [seatJoint, handleJoint, 0.052], [handleJoint, pedal, 0.046], [handleJoint, frontWheel, 0.044]]) {
    beam(group, from, to, radius, frame);
  }
  beam(group, seatJoint, [-0.37, 1.47, 0], 0.04, frame, 7);
  box(group, [0.47, 0.1, 0.19], [-0.55, 1.51, 0], mat('#79573f'));
  beam(group, handleJoint, [0.65, 1.5, 0], 0.033, frame, 7);
  beam(group, [0.65, 1.5, 0], [0.84, 1.5, 0], 0.033, frame, 7);
  box(group, [1, 0.07, 0.52], [0, 0.22, 0.06], frame);
}
bicycle(-4.43, 0.06, 0.9);

function streetLamp(x, z) {
  const iron = mat('#3d4d43', 0.43, { metalness: 0.34 });
  const group = new THREE.Group();
  group.position.set(x, 0, z);
  scene.add(group);
  cylinder(group, 0.075, 0.14, 4.35, [0, 2.17, 0], iron, 12);
  cylinder(group, 0.23, 0.12, 0.22, [0, 0.24, 0], iron, 12);
  for (const y of [1.05, 2.52, 3.95]) cylinder(group, 0.15, 0.13, 0.1, [0, y, 0], brass, 9);
  beam(group, [0, 4.18, 0], [0.05, 4.63, 0], 0.06, iron, 8);
  beam(group, [0.05, 4.63, 0], [0.38, 4.75, 0], 0.055, iron, 8);
  box(group, [0.77, 0.1, 0.58], [0.38, 4.72, 0], iron);
  box(group, [0.53, 0.38, 0.38], [0.38, 4.45, 0], new THREE.MeshStandardMaterial({ color: '#ffe0a1', emissive: '#ffb248', emissiveIntensity: 1.5, roughness: 0.24 }));
  box(group, [0.82, 0.1, 0.62], [0.38, 4.23, 0], iron);
  const light = new THREE.PointLight('#ffc96e', 18, 8, 1.8);
  light.position.set(x + 0.38, 4.42, z);
  scene.add(light);
}
streetLamp(8.65, -0.7);

function outdoorTable(x, z) {
  const group = new THREE.Group();
  group.position.set(x, 0, z);
  scene.add(group);
  cylinder(group, 0.57, 0.57, 0.14, [0, 0.83, 0], paleStone, 20);
  cylinder(group, 0.07, 0.12, 0.78, [0, 0.43, 0], trim, 10);
  cylinder(group, 0.31, 0.37, 0.12, [0, 0.09, 0], trim, 10);
  for (const side of [-1, 1]) {
    const chair = new THREE.Group();
    chair.position.set(side * 0.92, 0, 0.1);
    group.add(chair);
    box(chair, [0.62, 0.09, 0.54], [0, 0.49, 0], trim);
    box(chair, [0.62, 0.56, 0.075], [0, 0.77, -0.23], trim);
    for (const leg of [-0.23, 0.23]) box(chair, [0.055, 0.48, 0.055], [leg, 0.24, 0.17], trim);
  }
}
outdoorTable(5.85, -1.13);

const windLeaves = [];
function streetTree(x, z, scale = 1) {
  const tree = new THREE.Group();
  tree.position.set(x, 0, z);
  tree.scale.setScalar(scale);
  scene.add(tree);
  cylinder(tree, 0.3, 0.46, 3.6, [0, 1.75, 0], mat('#775b43', 0.98), 10);
  const colors = ['#7f9068', '#8f9c72', '#a2a878', '#758769', '#b2ad79'];
  for (let i = 0; i < 12; i += 1) {
    const angle = i * 2.399;
    const ring = i < 8 ? 0.92 : 0.47;
    const y = 3.25 + (i % 4) * 0.68;
    const crown = sphere(tree, [Math.cos(angle) * ring, y, Math.sin(angle) * ring * 0.55], [0.79, 0.75, 0.73], mat(colors[i % colors.length], 0.97), 10);
    windLeaves.push({ crown, phase: random() * Math.PI * 2 });
  }
}
streetTree(-10.8, -0.42, 1.06);
streetTree(11.15, 0.16, 1.15);

const distant = [
  [-26, 17, 12, '#ddd1b5'],
  [26, 19, 12.5, '#d6cbb1'],
  [-37, 15, 13, '#d8c0a5'],
  [38, 16, 13, '#c9cdbb'],
];
for (const [x, h, w, color] of distant) {
  const building = new THREE.Group();
  building.position.set(x, 0, -17);
  scene.add(building);
  box(building, [w, h, 6], [0, h / 2, -3], new THREE.MeshStandardMaterial({ color, map: plasterMap, roughness: 0.95 }));
  box(building, [w + 0.5, 0.44, 6.5], [0, h + 0.2, -3], mat('#716a5a'));
}

const sunDisc = new THREE.Mesh(new THREE.SphereGeometry(2.3, 24, 16), new THREE.MeshBasicMaterial({ color: '#ffe7b4', transparent: true, opacity: 0.39, fog: false, toneMapped: false }));
sunDisc.position.set(-24, 23, -45);
scene.add(sunDisc);

const cloudMaterial = new THREE.MeshBasicMaterial({ color: '#f3f1df', transparent: true, opacity: 0.2, fog: true, depthWrite: false });
for (const [x, y, z, size] of [[-24, 18, -42, 1], [-7, 22, -52, 0.66], [27, 22, -48, 1], [40, 16, -41, 0.76]]) {
  const cloud = new THREE.Group();
  cloud.position.set(x, y, z);
  scene.add(cloud);
  for (let puff = 0; puff < 5; puff += 1) {
    const mesh = new THREE.Mesh(new THREE.SphereGeometry(1, 11, 8), cloudMaterial);
    mesh.position.set((puff - 2) * 1.5 * size, Math.sin(puff * 2) * 0.25, 0);
    mesh.scale.set(1.3 * size, 0.7 * size, 0.42);
    cloud.add(mesh);
  }
}

function resize() {
  const w = window.innerWidth;
  const h = window.innerHeight;
  renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, w < 760 ? 1.4 : 1.8));
  renderer.setSize(w, h, false);
  camera.aspect = w / h;
  camera.updateProjectionMatrix();
  camera.position.copy(camera.aspect < 0.82 ? narrowPosition : widePosition);
  camera.lookAt(target);
}
window.addEventListener('resize', resize, { passive: true });

const reduceMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
const clock = new THREE.Clock();

function draw() {
  window.requestAnimationFrame(draw);
  const time = clock.getElapsedTime();
  if (!reduceMotion) {
    const sway = Math.sin(time * 0.105) * 0.13;
    camera.position.x = cameraHome.x + sway;
    camera.position.y = cameraHome.y + Math.sin(time * 0.18) * 0.025;
    camera.lookAt(target.x + sway * 0.24, target.y, target.z);
    windLeaves.forEach(({ crown, phase }) => {
      crown.rotation.x = Math.sin(time * 0.48 + phase) * 0.022;
      crown.rotation.z = Math.cos(time * 0.38 + phase) * 0.025;
    });
    bulbs.forEach((bulb, index) => {
      bulb.material.emissiveIntensity = 1.75 + Math.sin(time * 1.2 + index * 1.7) * 0.07;
    });
  }
  renderer.render(scene, camera);
}

draw();