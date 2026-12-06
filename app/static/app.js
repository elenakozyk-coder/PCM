const dropZone = document.getElementById('dropZone');
const fileInput = document.getElementById('fileInput');
const uploadBtn = document.getElementById('uploadBtn');
const imageInput = document.getElementById('imageInput');
const imageBtn = document.getElementById('imageBtn');
const selectedFile = document.getElementById('selectedFile');
const imagePreview = document.getElementById('imagePreview');
const aiLog = document.getElementById('aiLog');
const analyzeForm = document.getElementById('analyzeForm');
const descInput = document.getElementById('descriptionInput');
const openFilePickerBtn = document.getElementById('openFilePickerBtn');
const newTaskBtn = document.getElementById('newTaskBtn');
let currentProductId = null;
let currentProductStatus = null;
let allProducts = [];

const hasProductTable = Boolean(document.getElementById('productsTableBody'));

function showNotice(level, title, message) {
  const stack = document.getElementById('noticeStack');
  if (!stack) return;

  const symbols = { critical: '!', warning: '!', info: 'i' };
  const notice = document.createElement('article');
  notice.className = `notice notice-${level}`;
  notice.setAttribute('role', level === 'critical' ? 'alert' : 'status');

  const symbol = document.createElement('span');
  symbol.className = 'notice-symbol';
  symbol.textContent = symbols[level] || symbols.info;
  symbol.setAttribute('aria-hidden', 'true');

  const content = document.createElement('span');
  content.className = 'notice-copy';
  const heading = document.createElement('strong');
  heading.textContent = title;
  const body = document.createElement('span');
  body.textContent = message;
  content.append(heading, body);

  const close = document.createElement('button');
  close.className = 'notice-close';
  close.type = 'button';
  close.setAttribute('aria-label', 'Закрити сповіщення');
  close.textContent = '×';
  close.addEventListener('click', () => notice.remove());

  notice.append(symbol, content, close);
  stack.appendChild(notice);
  window.setTimeout(() => notice.remove(), level === 'critical' ? 10000 : 6500);
}

const marketplaceDetails = {
  prom: {
    title: 'Prom',
    message: 'Інтеграція Prom ще не реалізована. Зараз немає ні експортного шаблону, ні підключення до кабінету. Товари залишаються у вашому каталозі.',
  },
  kasta: {
    title: 'Kasta',
    message: 'Експорт Kasta ще не налаштований. Цей розділ поки інформаційний; файл не створювався і дані нікуди не надсилалися.',
  },
  joom: {
    title: 'Joom',
    message: 'Підключення Joom ще не реалізоване. Потрібно узгодити формат каталогу та спосіб передавання товарів.',
  },
  epicenter: {
    title: 'Епіцентр',
    message: 'Експорт для Епіцентру поки недоступний: шаблон і канал завантаження ще не налаштовані.',
  },
  'epicenter-ua': {
    title: 'Епіцентр UA',
    message: 'Окремий формат Епіцентр UA ще не налаштований. Дані не надсилалися.',
  },
  allo: {
    title: 'ALLO',
    message: 'Інтеграція ALLO ще не підключена. Зараз сторінка показує лише стан, жодної відправки товарів немає.',
  },
  eva: {
    title: 'EVA',
    message: 'Експорт товарів у EVA ще не реалізований. Файл для цього майданчика не створюється.',
  },
  fua: {
    title: 'F.ua',
    message: 'Експортний формат і підключення F.ua ще не налаштовані. Товари залишаються у локальному каталозі.',
  },
  hotline: {
    title: 'Hotline',
    message: 'Експортний канал Hotline ще не підключений. Цей екран поки показує лише стан інтеграції.',
  },
  monomarket: {
    title: 'Monomarket',
    message: 'Експортний формат Monomarket ще не реалізований. Каталог доступний для завантаження у звичайний Excel.',
  },
  'rozetka-ua': {
    title: 'Rozetka UA',
    message: 'Окремий формат Rozetka UA ще не налаштований. Доступний лише загальний XLSX-шаблон Rozetka.',
  },
};

function openMarketplaceStatus(key) {
  const details = marketplaceDetails[key];
  if (!details) return;
  const panel = document.getElementById('marketplaceDetail');
  document.getElementById('marketplaceDetailTitle').textContent = details.title;
  document.getElementById('marketplaceDetailMessage').textContent = details.message;
  document.getElementById('marketplaceDetailExport').hidden = true;
  panel.hidden = false;
  panel.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
  showNotice('warning', `${details.title}: ще не підключено`, 'Цей розділ поки не виконує експорт. Перегляньте пояснення на сторінці.');
}

document.querySelectorAll('[data-marketplace-open]').forEach((button) => {
  button.addEventListener('click', () => openMarketplaceStatus(button.dataset.marketplaceOpen));
});

document.querySelectorAll('[data-marketplace-export]').forEach((button) => {
  button.addEventListener('click', () => exportProducts(button.dataset.marketplaceExport));
});

document.getElementById('marketplaceDetailExport')?.addEventListener('click', () => exportProducts('rozetka'));

if (dropZone) {
  dropZone.addEventListener('click', () => fileInput.click());

  ['dragenter', 'dragover'].forEach((eventName) => {
    dropZone.addEventListener(eventName, (event) => {
      event.preventDefault();
      dropZone.style.borderColor = '#2563eb';
      dropZone.style.background = '#eff6ff';
    });
  });

  ['dragleave', 'drop'].forEach((eventName) => {
    dropZone.addEventListener(eventName, (event) => {
      event.preventDefault();
      dropZone.style.borderColor = '#dfe7f1';
      dropZone.style.background = '#f8fafc';
    });
  });

  dropZone.addEventListener('drop', (event) => {
    const file = event.dataTransfer.files[0];
    if (file) {
      fileInput.files = event.dataTransfer.files;
      showSelectedFile(file);
    }
  });
}

function showSelectedFile(file) {
  if (!selectedFile) return;
  selectedFile.textContent = `Вибрано: ${file.name} (${Math.round(file.size / 1024)} КБ)`;
  selectedFile.classList.add('has-file');
}

fileInput?.addEventListener('change', () => {
  const file = fileInput.files[0];
  if (file) {
    showSelectedFile(file);
    appendLog({ type: 'status', payload: `Вибрано файл: ${file.name}` });
  }
});

imageBtn?.addEventListener('click', () => imageInput.click());
openFilePickerBtn?.addEventListener('click', () => fileInput.click());
newTaskBtn?.addEventListener('click', () => fileInput.click());
document.getElementById('emptyImportBtn')?.addEventListener('click', () => {
  activateNav('import');
  fileInput.click();
});

imageInput?.addEventListener('change', () => {
  imagePreview.innerHTML = '';
  [...imageInput.files].forEach((file) => {
    const url = URL.createObjectURL(file);
    const figure = document.createElement('figure');
    figure.innerHTML = `<img src="${url}" alt="${file.name}"><figcaption>${file.name}</figcaption>`;
    imagePreview.appendChild(figure);
  });
});

// Products list, analyze and modal
function productStatusLabel(status) {
  const labels = {
    IMPORTED: 'Імпортовано',
    READY_FOR_REVIEW: 'На перевірці',
    CONFLICT: 'Конфлікт',
    APPROVED: 'Підтверджено',
    EXPORT_READY: 'Готово до експорту',
    EXPORTED: 'Експортовано',
    ERROR: 'Помилка',
  };
  return labels[status] || status || 'Без статусу';
}

function renderProducts() {
  const tbody = document.getElementById('productsTableBody');
  if (!tbody) return;

  const query = (document.getElementById('productSearch')?.value || '').trim().toLocaleLowerCase('uk');
  const status = document.getElementById('statusFilter')?.value || '';
  const category = document.getElementById('categoryFilter')?.value || '';
  const filteredProducts = allProducts.filter((product) => {
    const searchable = [product.sku, product.offer_id, product.name, product.brand].filter(Boolean).join(' ').toLocaleLowerCase('uk');
    return (!query || searchable.includes(query))
      && (!status || product.status === status)
      && (!category || product.category === category);
  });

  tbody.innerHTML = '';
  filteredProducts.forEach((p) => {
    const tr = document.createElement('tr');
    tr.className = 'product-row';
    const productCell = document.createElement('td');
    productCell.className = 'product-cell';
    if (p.image_url) {
      const image = document.createElement('img');
      image.className = 'product-thumb';
      image.src = p.image_url;
      image.alt = '';
      image.loading = 'lazy';
      productCell.appendChild(image);
    } else {
      const imagePlaceholder = document.createElement('span');
      imagePlaceholder.className = 'product-thumb placeholder';
      imagePlaceholder.setAttribute('aria-hidden', 'true');
      productCell.appendChild(imagePlaceholder);
    }
    const productCopy = document.createElement('span');
    productCopy.className = 'product-copy';
    const productName = document.createElement('strong');
    productName.textContent = p.name || 'Без назви';
    const productSku = document.createElement('small');
    productSku.textContent = `Артикул: ${p.sku || '—'}${p.brand ? ` · ${p.brand}` : ''}`;
    productCopy.append(productName, productSku);
    productCell.appendChild(productCopy);

    const offerCell = document.createElement('td');
    offerCell.textContent = p.offer_id || '—';
    const categoryCell = document.createElement('td');
    categoryCell.textContent = p.category || '—';
    const stockCell = document.createElement('td');
    stockCell.textContent = p.stock ?? '—';
    const priceCell = document.createElement('td');
    priceCell.textContent = p.price == null ? '—' : new Intl.NumberFormat('uk-UA', { style: 'currency', currency: 'UAH', maximumFractionDigits: 2 }).format(p.price);
    const statusCell = document.createElement('td');
    const statusBadge = document.createElement('span');
    statusBadge.className = `status-badge status-${(p.status || '').toLowerCase()}`;
    statusBadge.textContent = productStatusLabel(p.status);
    statusCell.appendChild(statusBadge);
    tr.append(productCell, offerCell, categoryCell, stockCell, priceCell, statusCell);
    tr.addEventListener('click', () => openProductModal(p.id));
    tbody.appendChild(tr);
  });

  const visibleCount = document.getElementById('visibleCount');
  const emptyCatalog = document.getElementById('emptyCatalog');
  if (visibleCount) visibleCount.textContent = `${filteredProducts.length} ${filteredProducts.length === 1 ? 'позиція' : 'позицій'}`;
  if (emptyCatalog) emptyCatalog.hidden = filteredProducts.length > 0;
}

async function fetchProducts() {
  const tbody = document.getElementById('productsTableBody');
  if (!tbody) return;

  const response = await fetch('/api/products');
  if (!response.ok) throw new Error('Не вдалося завантажити каталог');
  allProducts = await response.json();
  const categories = [...new Set(allProducts.map((product) => product.category).filter(Boolean))].sort((a, b) => a.localeCompare(b, 'uk'));
  const categoryFilter = document.getElementById('categoryFilter');
  if (categoryFilter) {
    const selectedCategory = categoryFilter.value;
    categoryFilter.replaceChildren(new Option('Усі категорії', ''));
    categories.forEach((category) => categoryFilter.add(new Option(category, category)));
    categoryFilter.value = categories.includes(selectedCategory) ? selectedCategory : '';
  }
  const totalCount = document.getElementById('total-count');
  const photoCount = document.getElementById('photo-count');
  if (totalCount) totalCount.textContent = allProducts.length;
  if (photoCount) photoCount.textContent = allProducts.filter((product) => product.image_url).length;
  renderProducts();
}

async function fetchDashboard() {
  const response = await fetch('/api/dashboard');
  if (!response.ok) return;
  const stats = await response.json();
  const values = {
    'total-count': stats.total,
    'processed-count': stats.processed_ai,
    'ready-count': stats.ready,
    'review-count': stats.pending_review,
    'missing-count': stats.missing_data,
    'error-count': stats.errors,
  };
  Object.entries(values).forEach(([id, value]) => {
    const element = document.getElementById(id);
    if (element) element.textContent = value;
  });

  const engineStatus = document.getElementById('engine-status');
  const engineStatusInline = document.getElementById('engine-status-inline');
  const reviewStatus = document.getElementById('review-status');
  const approvedStatus = document.getElementById('approved-status');
  if (engineStatus) engineStatus.textContent = 'Готово до імпорту';
  if (engineStatusInline) engineStatusInline.textContent = 'Система активна';
  if (reviewStatus) reviewStatus.textContent = stats.pending_review;
  if (approvedStatus) approvedStatus.textContent = stats.ready;
  const missingCount = document.getElementById('missing-count');
  const errorCount = document.getElementById('error-count');
  if (missingCount) missingCount.textContent = `${stats.missing_data} товарів`;
  if (errorCount) errorCount.textContent = `${stats.errors} помилок`;
}

['productSearch', 'statusFilter', 'categoryFilter'].forEach((id) => {
  document.getElementById(id)?.addEventListener('input', renderProducts);
  document.getElementById(id)?.addEventListener('change', renderProducts);
});

async function openProductModal(productId) {
  currentProductId = productId;
  const res = await fetch(`/api/products/${productId}`);
  if (!res.ok) {
    alert('Не вдалося завантажити товар');
    return;
  }
  const p = await res.json();
  currentProductStatus = p.status;
  document.getElementById('modalTitle').textContent = `${p.sku || ''} — ${p.name || ''}`;
  const info = document.getElementById('productInfo');
  info.innerHTML = `<p><strong>Бренд:</strong> ${p.brand || '—'}</p><p><strong>Категорія:</strong> ${p.category || '—'}</p><p><strong>Ціна:</strong> ${p.price ?? '—'}</p><p><strong>Статус:</strong> ${p.status}</p>`;
  updateProductApprovalControl();
  document.getElementById('productImageStatus').textContent = p.image_url ? `Фото: ${p.image_url}` : 'Фото не завантажено';

  const tbody = document.querySelector('#attributesTable tbody');
  tbody.innerHTML = '';
  (p.attributes || []).forEach((a) => {
    const tr = document.createElement('tr');
    tr.innerHTML = `
      <td>${a.name}</td>
      <td>${a.original_value || ''}</td>
      <td>${a.ai_value || ''}</td>
      <td>${a.source_url ? `<a href="${a.source_url}" target="_blank" rel="noreferrer">${a.source_type || 'Джерело'}</a>` : '—'}</td>
      <td>${(a.confidence * 100).toFixed ? (a.confidence * 100).toFixed(0) + '%' : a.confidence}</td>
      <td>
        <button data-attr="${a.id}" data-product="${p.id}" class="approve-attr" title="Підтвердити">✓</button>
        <button data-attr="${a.id}" data-product="${p.id}" class="reject-attr" title="Відхилити">✕</button>
      </td>
    `;
    tbody.appendChild(tr);
  });

  // show modal
  const modal = document.getElementById('productModal');
  modal.style.display = 'block';
  modal.setAttribute('aria-hidden', 'false');

  document.querySelectorAll('.approve-attr').forEach((btn) => {
    btn.addEventListener('click', async (e) => {
      const attrId = e.target.getAttribute('data-attr');
      const prodId = e.target.getAttribute('data-product');
      // find ai_value to approve
      const row = e.target.closest('tr');
      const aiVal = row.children[2].textContent;
      e.target.disabled = true;
      const res = await fetch(`/api/products/${prodId}/attributes/${attrId}/approve`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ approved_value: aiVal }),
      });
      if (res.ok) {
        row.style.background = '#ecfdf5';
      } else {
        alert('Не вдалося підтвердити');
      }
      e.target.disabled = false;
    });

  });

  document.querySelectorAll('.reject-attr').forEach((btn) => {
    btn.addEventListener('click', async (e) => {
      const attrId = e.target.getAttribute('data-attr');
      const prodId = e.target.getAttribute('data-product');
      const res = await fetch(`/api/products/${prodId}/attributes/${attrId}/reject`, { method: 'POST' });
      if (res.ok) e.target.closest('tr').style.background = '#fef2f2';
    });
  });
}

function updateProductApprovalControl() {
  const button = document.getElementById('approveProductBtn');
  const status = document.getElementById('productApprovalStatus');
  if (!button || !status) return;

  const approved = currentProductStatus === 'APPROVED';
  button.disabled = approved;
  button.textContent = approved ? 'Товар підтверджено' : 'Підтвердити товар';
  status.textContent = approved
    ? 'Товар включений у файл експорту Rozetka.'
    : 'Підтвердження дозволить додати товар у файл експорту Rozetka.';
}

document.getElementById('approveProductBtn')?.addEventListener('click', async (event) => {
  if (!currentProductId || currentProductStatus === 'APPROVED') return;

  const button = event.currentTarget;
  button.disabled = true;
  button.textContent = 'Підтверджую…';
  try {
    const response = await fetch(`/api/products/${currentProductId}/approve`, { method: 'POST' });
    const data = await response.json();
    if (!response.ok) throw new Error(data.detail || 'Не вдалося підтвердити товар');

    currentProductStatus = 'APPROVED';
    const product = allProducts.find((item) => item.id === currentProductId);
    if (product) product.status = 'APPROVED';
    updateProductApprovalControl();
    renderProducts();
    await fetchDashboard();
    appendLog({ type: 'status', payload: `Товар ${currentProductId} підтверджено для експорту` });
    showNotice('info', 'Товар підтверджено', 'Його можна включити у файл експорту Rozetka.');
  } catch (error) {
    showNotice('critical', 'Не вдалося підтвердити товар', error.message);
    button.disabled = false;
    button.textContent = 'Підтвердити товар';
  }
});

function activateNav(sectionId) {
  const pages = {
    catalog: { title: 'Товари', subtitle: 'Каталог товарів' },
    import: { title: 'Імпорт', subtitle: 'Завантаження з Excel, CSV або Google Sheets' },
    export: { title: 'Експорт', subtitle: 'Підготовка файлів для маркетплейсів' },
  };
  const page = pages[sectionId];
  if (!page) return;

  document.querySelector('.app-shell').dataset.view = sectionId;
  document.querySelectorAll('.nav-item').forEach((nav) => {
    nav.classList.toggle('active', nav.dataset.section === sectionId);
  });
  document.getElementById('pageTitle').textContent = page.title;
  document.getElementById('pageSubtitle').textContent = page.subtitle;
  window.scrollTo({ top: 0, behavior: 'smooth' });

  appendLog({ type: 'status', payload: `Вибрано розділ: ${sectionId}` });
}

document.querySelectorAll('.nav-item').forEach((item) => {
  item.addEventListener('click', () => {
    activateNav(item.dataset.section || 'overview');
  });
});

document.getElementById('modalClose').addEventListener('click', () => {
  const modal = document.getElementById('productModal');
  modal.style.display = 'none';
  modal.setAttribute('aria-hidden', 'true');
});

document.getElementById('chooseProductImage')?.addEventListener('click', () => {
  document.getElementById('productImageInput').click();
});

document.getElementById('productImageInput')?.addEventListener('change', async (event) => {
  const file = event.target.files[0];
  if (!file || !currentProductId) return;
  const formData = new FormData();
  formData.append('file', file);
  formData.append('product_id', currentProductId);
  const response = await fetch('/api/upload-image', { method: 'POST', body: formData });
  const data = await response.json();
  if (!response.ok) {
    alert(data.detail || 'Не вдалося завантажити фото');
    return;
  }
  document.getElementById('productImageStatus').textContent = `Фото: ${data.url}`;
  await fetchProducts();
});

// initial load
if (hasProductTable) {
  fetchProducts();
  fetchDashboard();
}

if (uploadBtn) {
  uploadBtn.addEventListener('click', async () => {
    const file = fileInput.files[0];
    if (!file) {
      appendLog({ type: 'status', payload: 'Файл не вибрано. Спочатку завантажте Excel/CSV.' });
      alert('Будь ласка, виберіть файл');
      return;
    }

    const formData = new FormData();
    formData.append('file', file);
    appendLog({ type: 'status', payload: 'Імпорт розпочато…' });

    uploadBtn.disabled = true;
    uploadBtn.textContent = 'Імпортую…';
    try {
      const response = await fetch('/api/upload', { method: 'POST', body: formData });
      const data = await response.json();
      if (!response.ok || data.status !== 'ok') throw new Error(data.detail || 'Помилка імпорту');
      const message = `Імпорт успішний: ${data.count} товарів`;
      appendLog({ type: 'status', payload: message });
      const importResult = document.getElementById('importResult');
      if (importResult) importResult.textContent = message;
      fileInput.value = '';
      if (selectedFile) selectedFile.textContent = 'Файл не вибрано';
      await fetchProducts();
      await fetchDashboard();
    } catch (error) {
      appendLog({ type: 'error', payload: error.message });
      const importResult = document.getElementById('importResult');
      if (importResult) importResult.textContent = error.message;
    } finally {
      uploadBtn.disabled = false;
      uploadBtn.textContent = 'Імпортувати';
    }
  });
}

async function uploadImages() {
  for (const file of imageInput.files) {
    const formData = new FormData();
    formData.append('file', file);
    const response = await fetch('/api/upload-image', { method: 'POST', body: formData });
    if (!response.ok) throw new Error('Не вдалося завантажити фото');
  }
}

document.getElementById('uploadImagesBtn')?.addEventListener('click', async () => {
  try {
    if (!imageInput.files.length) {
      alert('Спочатку виберіть фото');
      return;
    }
    await uploadImages();
    alert('Фото завантажено');
  } catch (error) {
    alert(error.message);
  }
});

async function exportProducts(target) {
  try {
    const response = await fetch(`/api/export?target=${target}`, { method: 'POST' });
    if (!response.ok) {
      const data = await response.json();
      const level = response.status >= 500 ? 'critical' : 'warning';
      showNotice(level, level === 'critical' ? 'Помилка сервера експорту' : 'Експорт не виконано', data.detail || 'Перевірте каталог і повторіть спробу.');
      return;
    }
    const file = await response.blob();
    const disposition = response.headers.get('Content-Disposition') || '';
    const filename = disposition.match(/filename="?([^";]+)"?/i)?.[1] || 'SKU_PRIM_READY.xlsx';
    const url = URL.createObjectURL(file);
    const link = document.createElement('a');
    link.href = url;
    link.download = filename;
    link.click();
    URL.revokeObjectURL(url);
    appendLog({ type: 'status', payload: `Експортовано файл ${filename}` });
    showNotice('info', 'Файл підготовлено', `${filename} завантажується на пристрій.`);
  } catch (error) {
    showNotice('critical', 'Не вдалося виконати експорт', error.message || 'Перевірте з’єднання із сервером.');
  }
}

document.getElementById('exportExcelBtn')?.addEventListener('click', () => exportProducts('excel'));
document.getElementById('exportCsvBtn')?.addEventListener('click', () => exportProducts('excel'));
document.getElementById('exportExcelBtnSecondary')?.addEventListener('click', () => exportProducts('excel'));

async function refreshGoogleSheetsStatus() {
  const statusElement = document.getElementById('googleSheetsStatus');
  if (!statusElement) return;
  try {
    const response = await fetch('/api/integrations/google-sheets/status');
    const status = await response.json();
    statusElement.textContent = status.configured
      ? `Доступ налаштовано${status.service_account_email ? ` · ${status.service_account_email}` : ''}`
      : 'Потрібне налаштування доступу';
    statusElement.classList.toggle('connected', status.configured);
  } catch {
    statusElement.textContent = 'Не вдалося перевірити доступ';
    statusElement.classList.remove('connected');
  }
}

async function syncGoogleSheets(action) {
  const spreadsheetUrl = document.getElementById('spreadsheetUrl')?.value.trim();
  const worksheet = document.getElementById('worksheetName')?.value.trim();
  const resultElement = document.getElementById('googleSheetsResult');
  if (!spreadsheetUrl || !worksheet) {
    resultElement.textContent = 'Вкажіть посилання на Google-таблицю та назву аркуша.';
    return;
  }

  const button = document.getElementById(action === 'import' ? 'googleSheetsImportBtn' : 'googleSheetsExportBtn');
  button.disabled = true;
  button.textContent = action === 'import' ? 'Імпортую…' : 'Експортую…';
  resultElement.textContent = '';
  let failureLevel = 'warning';
  try {
    const response = await fetch(`/api/integrations/google-sheets/${action}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ spreadsheet_url: spreadsheetUrl, worksheet }),
    });
    const data = await response.json();
    if (!response.ok) {
      if (response.status >= 500) failureLevel = 'critical';
      throw new Error(data.detail || 'Не вдалося виконати синхронізацію');
    }

    if (action === 'import') {
      resultElement.textContent = `Імпорт завершено: додано ${data.created}, оновлено ${data.updated}, пропущено ${data.skipped}.`;
      appendLog({ type: 'status', payload: resultElement.textContent });
      await fetchProducts();
      await fetchDashboard();
    } else {
      resultElement.textContent = `Експортовано ${data.count} товарів у аркуш «${data.worksheet}».`;
      appendLog({ type: 'status', payload: resultElement.textContent });
    }
    showNotice('info', 'Синхронізацію завершено', resultElement.textContent);
  } catch (error) {
    resultElement.textContent = error.message;
    appendLog({ type: 'error', payload: error.message });
    showNotice(failureLevel, failureLevel === 'critical' ? 'Помилка Google Sheets API' : 'Google Sheets недоступний', error.message);
  } finally {
    button.disabled = false;
    button.textContent = action === 'import' ? 'Імпортувати з Google' : 'Експортувати в Google';
    await refreshGoogleSheetsStatus();
  }
}

document.getElementById('googleSheetsImportBtn')?.addEventListener('click', () => syncGoogleSheets('import'));
document.getElementById('googleSheetsExportBtn')?.addEventListener('click', () => syncGoogleSheets('export'));
refreshGoogleSheetsStatus();

// SSE: connect to /api/process and stream AI logs
function connectSSE() {
  if (!aiLog) return;
  // prefer EventSource if available
  if (window.EventSource) {
    return;
  } else {
    // fallback: fetch stream
    fetch('/api/process').then((res) => {
      const reader = res.body.getReader();
      const decoder = new TextDecoder();
      function read() {
        reader.read().then(({ done, value }) => {
          if (done) return;
          const text = decoder.decode(value);
          try {
            const obj = JSON.parse(text);
            appendLog(obj);
          } catch (e) {
            appendLog({ type: 'raw', payload: text });
          }
          read();
        });
      }
      read();
    }).catch(() => {});
  }
}

function appendLog(obj, persist = true) {
  if (!aiLog) return;
  aiLog.querySelector('.log-empty')?.remove();
  const line = document.createElement('div');
  line.className = 'log-line';
  const time = document.createElement('time');
  time.className = 'log-time';
  const formatTimestamp = (value) => {
    if (!value) return '';
    const date = new Date(value);
    return Number.isNaN(date.getTime()) ? '' : date.toLocaleString('uk-UA', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' });
  };
  time.textContent = formatTimestamp(obj.created_at);
  if (obj.created_at) time.dateTime = obj.created_at;
  const t = document.createElement('span');
  t.className = 'log-type';
  const level = obj.level || (obj.type === 'error' ? 'error' : 'info');
  line.classList.add(`log-${level}`);
  t.textContent = `[${level}] `;
  const p = document.createElement('span');
  p.className = 'log-payload';
  p.textContent = typeof obj.payload === 'string' ? obj.payload : JSON.stringify(obj.payload);
  line.appendChild(time);
  line.appendChild(t);
  line.appendChild(p);
  aiLog.appendChild(line);
  aiLog.scrollTop = aiLog.scrollHeight;

  if (persist) {
    fetch('/api/activity', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ level, message: typeof obj.payload === 'string' ? obj.payload : JSON.stringify(obj.payload) }),
    }).then((response) => response.ok ? response.json() : null).then((event) => {
      if (!event) return;
      time.textContent = formatTimestamp(event.created_at);
      time.dateTime = event.created_at;
    }).catch(() => {});
  }
}

async function loadActivityLog() {
  if (!aiLog) return;
  try {
    const response = await fetch('/api/activity?limit=30');
    if (!response.ok) return;
    const events = await response.json();
    if (events.length) {
      aiLog.querySelector('.log-empty')?.remove();
      events.forEach((event) => appendLog(event, false));
    }
  } catch {
    // Keep the local activity panel usable when the history endpoint is unavailable.
  }
}

// manual analyze form: send description and optionally a small image
if (analyzeForm) {
  analyzeForm.addEventListener('submit', async (e) => {
    e.preventDefault();
    appendLog({ type: 'status', payload: 'Починаю аналіз товару...' });

    const fd = new FormData();
    const file = fileInput.files[0];
    if (file) fd.append('file', file);
    fd.append('text', descInput.value || '');

    // call API to start processing (server should stream back to /api/process)
    await fetch('/api/process', { method: 'POST', body: fd });
    appendLog({ type: 'status', payload: 'Запит на аналіз надіслано.' });
  });
}

// start SSE client
connectSSE();
loadActivityLog();
