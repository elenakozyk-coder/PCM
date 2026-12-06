const cellCount = 63;
const columns = 9;
const fixedWindows = new Set([1, 4, 7]);
const entranceCell = 58;
const objectTypes = {
  table: { name: 'Столик', glyph: '○', price: 85 },
  counter: { name: 'Каса', glyph: '▰', price: 110 },
  prep: { name: 'Стіл для кухні', glyph: '▤', price: 95 },
  stove: { name: 'Плита', glyph: '◉', price: 145 },
  sink: { name: 'Мийка', glyph: '≈', price: 75 },
  toilet: { name: 'Туалет', glyph: '◍', price: 160 },
  plant: { name: 'Рослина', glyph: '✳', price: 30 },
  shelf: { name: 'Полиця', glyph: '▥', price: 55 },
  rug: { name: 'Килимок', glyph: '▧', price: 25 },
};
const initialFurniture = [
  { type: 'table', cell: 10 },
  { type: 'table', cell: 16 },
  { type: 'prep', cell: 19 },
  { type: 'stove', cell: 20 },
  { type: 'shelf', cell: 33 },
  { type: 'sink', cell: 34 },
  { type: 'rug', cell: 49 },
];
const modeSettings = {
  free: { name: 'Вільний режим', cash: 2400, multiplier: 0.55 },
  normal: { name: 'Звичайний режим', cash: 850, multiplier: 1 },
  hard: { name: 'Важкий режим', cash: 620, multiplier: 1.25 },
};
const reviews = {
  speed: [
    'З кухні пахне чудово, але на замовлення чекав довгенько.',
    'Страва з’явилася на столі швидше, ніж я встиг вибрати напій!',
  ],
  clean: [
    'Смачна кава, та столикам не завадило б трохи уваги.',
    'Тут так чисто, що хочеться залишитися ще на одну каву.',
  ],
  comfort: [
    'Гарне місце, але між столиками трохи затісно.',
    'Маленький зал, зате одразу відчувається домашній затишок.',
  ],
  toilet: [
    'У залі затишно, але гостям знадобився б окремий туалет.',
    'Затишне кафе — добре, що про гостей подумали навіть у дрібницях.',
  ],
  good: [
    'Затишне місце з власним характером. Обов’язково зайду ще!',
    'Уже розповів про цю маленьку кухню друзям. До зустрічі!',
  ],
};

const startScreen = document.getElementById('startScreen');
const cafeScreen = document.getElementById('cafeScreen');
const roomGrid = document.getElementById('roomGrid');
const settingsDialog = document.getElementById('settingsDialog');
const storeDialog = document.getElementById('storeDialog');
const toast = document.getElementById('toast');
let mode = 'normal';
let character = 'lea';
let cafe = { cash: modeSettings.normal.cash, cleanliness: 34, furniture: initialFurniture.map((item) => ({ ...item })) };
let pendingItem = null;
let removing = false;
let toastTimer;

function showToast(message) {
  toast.textContent = message;
  toast.classList.add('visible');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => toast.classList.remove('visible'), 2400);
}

function loadCafe() {
  try {
    const saved = JSON.parse(localStorage.getItem('my-kitchen-save'));
    if (saved && modeSettings[saved.mode] && Array.isArray(saved.cafe?.furniture)) {
      mode = saved.mode;
      character = saved.character || character;
      cafe = saved.cafe;
      return true;
    }
  } catch {
    localStorage.removeItem('my-kitchen-save');
  }
  return false;
}

function saveCafe() {
  localStorage.setItem('my-kitchen-save', JSON.stringify({ mode, character, cafe }));
}

function selectMode(button) {
  document.querySelectorAll('.mode-option').forEach((option) => {
    const selected = option === button;
    option.classList.toggle('selected', selected);
    option.setAttribute('aria-pressed', String(selected));
  });
  mode = button.dataset.mode;
}

function selectCharacter(button) {
  document.querySelectorAll('.character-option').forEach((option) => {
    const selected = option === button;
    option.classList.toggle('selected', selected);
    option.setAttribute('aria-pressed', String(selected));
  });
  character = button.dataset.character;
}

function getObjectAt(cell) {
  return cafe.furniture.findIndex((item) => item.cell === cell);
}

function renderRoom() {
  roomGrid.replaceChildren();
  for (let cell = 0; cell < cellCount; cell += 1) {
    const tile = document.createElement('button');
    tile.type = 'button';
    tile.className = 'room-cell';
    tile.setAttribute('role', 'gridcell');
    tile.setAttribute('aria-label', `Клітинка ${Math.floor(cell / columns) + 1}, ${cell % columns + 1}`);

    if (Math.floor(cell / columns) === 0 && fixedWindows.has(cell % columns)) {
      tile.classList.add('window-cell');
      tile.setAttribute('aria-label', 'Незмінна вітрина');
      tile.disabled = true;
    } else if (cell === entranceCell) {
      tile.classList.add('entrance-cell');
      tile.setAttribute('aria-label', 'Вхід у кафе, незмінне місце');
      tile.disabled = true;
    } else {
      const objectIndex = getObjectAt(cell);
      if (objectIndex !== -1) {
        const object = cafe.furniture[objectIndex];
        const details = objectTypes[object.type];
        const furniture = document.createElement('span');
        furniture.className = `furniture ${object.type}`;
        furniture.innerHTML = `<span class="furniture-glyph" aria-hidden="true">${details.glyph}</span><span>${details.name}</span>`;
        tile.appendChild(furniture);
        tile.setAttribute('aria-label', `${details.name}. ${removing ? 'Натисни, щоб прибрати' : 'Натисни, щоб прибрати з кафе за половину вартості'}`);
        if (removing) tile.classList.add('removing');
      }
      tile.addEventListener('click', () => useRoomCell(cell));
    }
    roomGrid.appendChild(tile);
  }
  updateGuestReport();
  document.getElementById('furnitureCount').textContent = `Предметів: ${cafe.furniture.length}`;
  document.getElementById('cashDisplay').textContent = `$ ${cafe.cash}`;
  document.getElementById('storeBalance').textContent = `$ ${cafe.cash}`;
}

function useRoomCell(cell) {
  const objectIndex = getObjectAt(cell);
  if (removing) {
    if (objectIndex === -1) return;
    const [removed] = cafe.furniture.splice(objectIndex, 1);
    cafe.cash += Math.floor(objectTypes[removed.type].price * 0.5);
    removing = false;
    document.getElementById('removeButton').classList.remove('active-tool');
    showToast(`${objectTypes[removed.type].name} прибрано. Частину вартості повернуто.`);
    saveCafe();
    renderRoom();
    return;
  }
  if (!pendingItem) {
    if (objectIndex !== -1) showToast(`${objectTypes[cafe.furniture[objectIndex].type].name}. Обери меблі в комп’ютері, щоб змінити планування.`);
    else showToast('Натисни «Комп’ютер», щоб вибрати меблі для кафе.');
    return;
  }
  if (objectIndex !== -1) {
    showToast('Це місце зайняте. Вибери вільну клітинку.');
    return;
  }
  if (cafe.cash < pendingItem.price) {
    showToast('Не вистачає коштів. Обери інший предмет.');
    return;
  }
  cafe.furniture.push({ type: pendingItem.type, cell });
  cafe.cash -= pendingItem.price;
  showToast(`${pendingItem.name} встановлено за $ ${pendingItem.price}.`);
  pendingItem = null;
  document.getElementById('placementHint').textContent = 'Предмет встановлено. Комп’ютер знову готовий до замовлень.';
  saveCafe();
  renderRoom();
}

function scoreGuestExperience() {
  const count = (type) => cafe.furniture.filter((item) => item.type === type).length;
  const kitchenWorkstations = count('prep') + count('stove');
  const speed = Math.min(100, 43 + kitchenWorkstations * 17 + count('counter') * 7);
  const cleanliness = Math.min(100, Math.max(0, Number(cafe.cleanliness) || 0));
  const tables = count('table');
  const comfort = Math.min(100, Math.max(26, 37 + tables * 10 + count('plant') * 11 - Math.max(0, tables - 5) * 8));
  const hasToilet = count('toilet') > 0;
  const modePenalty = mode === 'hard' ? 8 : 0;
  const average = Math.max(0, (speed + cleanliness + comfort + (hasToilet ? 100 : 25)) / 4 - modePenalty);
  return { speed, cleanliness, comfort, toilet: hasToilet ? 100 : 25, average };
}

function updateMetric(name, value, label) {
  document.getElementById(`${name}Value`).textContent = label;
  document.getElementById(`${name}Bar`).style.width = `${value}%`;
}

function updateGuestReport() {
  const score = scoreGuestExperience();
  updateMetric('speed', score.speed, `${Math.max(2, Math.round((100 - score.speed) / 12))} хв`);
  updateMetric('clean', score.cleanliness, `${score.cleanliness}%`);
  updateMetric('comfort', score.comfort, `${score.comfort}%`);
  updateMetric('toilet', score.toilet, cafe.furniture.some((item) => item.type === 'toilet') ? 'Є' : 'Немає');
  const stars = Math.max(1, Math.min(5, Math.round(score.average / 20)));
  document.getElementById('ratingDisplay').innerHTML = `${(score.average / 20).toFixed(1)}<span>/5</span>`;
  document.getElementById('reviewStars').textContent = `${'★'.repeat(stars)}${'☆'.repeat(5 - stars)}`;

  const missingToilet = score.toilet < 50;
  const lowest = missingToilet ? 'toilet' : Object.entries({ speed: score.speed, clean: score.cleanliness, comfort: score.comfort }).sort((a, b) => a[1] - b[1])[0][0];
  const commentList = score.average > 78 ? reviews.good : reviews[lowest];
  const commentIndex = score.average > 78 ? 1 : Math.min(1, Math.floor(score[lowest === 'clean' ? 'cleanliness' : lowest] / 55));
  document.getElementById('reviewText').textContent = commentList[commentIndex];
  const authors = ['ЛІЗА · СУСІДКА ЗА РОГОМ', 'МАРК · ЗАЙШОВ ПІСЛЯ РОБОТИ', 'АННА · ЛЮБИТЬ КАВУ'];
  document.getElementById('reviewAuthor').textContent = authors[Math.floor(score.average / 34) % authors.length];
}

function showCafe() {
  startScreen.hidden = true;
  cafeScreen.hidden = false;
  document.getElementById('activeMode').textContent = modeSettings[mode].name;
  document.getElementById('characterBadge').textContent = { lea: 'Леа', jonas: 'Йонас', mira: 'Міра' }[character];
  renderRoom();
  saveCafe();
}

function startNewCafe() {
  if (localStorage.getItem('my-kitchen-save') && !window.confirm('Почати нову гру? Поточне збереження буде замінено.')) {
    return;
  }
  cafe = {
    cash: Math.round(modeSettings[mode].cash),
    cleanliness: 34,
    furniture: initialFurniture.map((item) => ({ ...item })),
  };
  saveCafe();
  showCafe();
  showToast('Кафе відчинено. Спершу можна навести лад або замовити нові меблі.');
}

function continueCafe() {
  if (!loadCafe()) return;
  document.querySelectorAll('.mode-option').forEach((option) => {
    const selected = option.dataset.mode === mode;
    option.classList.toggle('selected', selected);
    option.setAttribute('aria-pressed', String(selected));
  });
  document.querySelectorAll('.character-option').forEach((option) => {
    const selected = option.dataset.character === character;
    option.classList.toggle('selected', selected);
    option.setAttribute('aria-pressed', String(selected));
  });
  showCafe();
  showToast('З поверненням! Твоє кафе чекало на тебе.');
}

function renderStore() {
  const storeItems = document.getElementById('storeItems');
  storeItems.replaceChildren();
  Object.entries(objectTypes).forEach(([type, details]) => {
    const price = Math.round(details.price * modeSettings[mode].multiplier);
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'store-item';
    button.innerHTML = `<span class="store-item-glyph" aria-hidden="true">${details.glyph}</span><span class="store-item-name">${details.name}<small>$ ${price}</small></span>`;
    button.addEventListener('click', () => {
      pendingItem = { type, name: details.name, price };
      removing = false;
      storeDialog.close();
      document.getElementById('removeButton').classList.remove('active-tool');
      document.getElementById('placementHint').textContent = `${details.name}: натисни на вільне місце, щоб встановити за $ ${price}`;
      showToast(`Обрано: ${details.name}. Натисни на вільну клітинку.`);
    });
    storeItems.appendChild(button);
  });
}

document.querySelectorAll('.mode-option').forEach((button) => button.addEventListener('click', () => selectMode(button)));
document.querySelectorAll('.character-option').forEach((button) => button.addEventListener('click', () => selectCharacter(button)));
document.getElementById('startGame').addEventListener('click', startNewCafe);
document.getElementById('continueGame').addEventListener('click', continueCafe);
document.getElementById('backToMenu').addEventListener('click', () => {
  saveCafe();
  cafeScreen.hidden = true;
  startScreen.hidden = false;
  document.getElementById('continueGame').hidden = false;
});
document.getElementById('settingsButton').addEventListener('click', () => settingsDialog.showModal());
document.getElementById('computerButton').addEventListener('click', () => {
  renderStore();
  storeDialog.showModal();
});
document.getElementById('cleanButton').addEventListener('click', () => {
  if (cafe.cleanliness >= 100) {
    showToast('У кафе вже чисто!');
    return;
  }
  cafe.cleanliness = Math.min(100, cafe.cleanliness + 28);
  saveCafe();
  renderRoom();
  showToast('Ти прибрав у кафе. Гості це помітили!');
});
document.getElementById('removeButton').addEventListener('click', (event) => {
  removing = !removing;
  pendingItem = null;
  event.currentTarget.classList.toggle('active-tool', removing);
  document.getElementById('placementHint').textContent = removing ? 'Натисни на меблі, щоб прибрати їх і повернути половину вартості' : 'Обери предмет у комп’ютері, щоб розмістити';
  renderRoom();
});
document.getElementById('soundToggle').addEventListener('change', (event) => {
  localStorage.setItem('my-kitchen-sound', String(event.target.checked));
});
document.getElementById('volumeSlider').addEventListener('input', (event) => {
  document.getElementById('volumeLabel').textContent = `${event.target.value}%`;
  localStorage.setItem('my-kitchen-volume', event.target.value);
});

const savedSound = localStorage.getItem('my-kitchen-sound');
if (savedSound !== null) document.getElementById('soundToggle').checked = savedSound === 'true';
const savedVolume = localStorage.getItem('my-kitchen-volume');
if (savedVolume !== null) {
  document.getElementById('volumeSlider').value = savedVolume;
  document.getElementById('volumeLabel').textContent = `${savedVolume}%`;
}
if (localStorage.getItem('my-kitchen-save')) document.getElementById('continueGame').hidden = false;