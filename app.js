
const DB_NAME = "leaf-v2-library";
const DB_VERSION = 1;

let db;
let currentBook = null;
let currentPdf = null;
let currentPage = 1;
let totalPages = 0;
let renderTask = null;

let appearance = {
  theme: "light",
  font: "Georgia",
  size: 19,
  line: 1.65,
  margin: 24,
  customColor: "#f5f0e6"
};

const $ = id => document.getElementById(id);

function openDatabase() {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(DB_NAME, DB_VERSION);

    request.onupgradeneeded = () => {
      const database = request.result;

      if (!database.objectStoreNames.contains("books")) {
        database.createObjectStore("books", { keyPath: "id" });
      }

      if (!database.objectStoreNames.contains("readingState")) {
        database.createObjectStore("readingState", { keyPath: "bookId" });
      }
    };

    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

function store(name, mode = "readonly") {
  return db.transaction(name, mode).objectStore(name);
}

function getAllBooks() {
  return new Promise((resolve, reject) => {
    const request = store("books").getAll();
    request.onsuccess = () => resolve(request.result || []);
    request.onerror = () => reject(request.error);
  });
}

function saveBook(book) {
  return new Promise((resolve, reject) => {
    const request = store("books", "readwrite").put(book);
    request.onsuccess = resolve;
    request.onerror = () => reject(request.error);
  });
}

function getState(id) {
  return new Promise((resolve, reject) => {
    const request = store("readingState").get(id);
    request.onsuccess = () => resolve(request.result || {});
    request.onerror = () => reject(request.error);
  });
}

function saveState(state) {
  return new Promise((resolve, reject) => {
    const request = store("readingState", "readwrite").put(state);
    request.onsuccess = resolve;
    request.onerror = () => reject(request.error);
  });
}

function formatSize(bytes) {
  return bytes < 1048576
    ? `${Math.round(bytes / 1024)} KB`
    : `${(bytes / 1048576).toFixed(2)} MB`;
}

async function renderLibrary() {
  const books = await getAllBooks();

  $("bookCount").textContent =
    `${books.length} ${books.length === 1 ? "book" : "books"}`;

  const list = $("bookList");
  list.innerHTML = "";

  if (!books.length) {
    list.innerHTML = `
      <div class="empty-state">
        <div class="empty-icon">⌑</div>
        <h3>Your library is waiting</h3>
        <p>Import a PDF to begin reading.</p>
      </div>`;
    return;
  }

  for (const book of books) {
    const state = await getState(book.id);

    const card = document.createElement("article");
    card.className = "book-card";

    const cover = document.createElement("div");
    cover.className = "book-cover";
    cover.textContent = "▤";

    const details = document.createElement("div");
    details.className = "book-details";

    const heading = document.createElement("h3");
    heading.textContent = book.name;

    const info = document.createElement("p");
    info.textContent =
      `${formatSize(book.size)} · Page ${state.page || 1}`;

    details.append(heading, info);

    const button = document.createElement("button");
    button.className = "open-book";
    button.textContent = "Read";
    button.onclick = () => openBook(book.id);

    card.append(cover, details, button);
    list.append(card);
  }
}

async function importFiles(files) {
  for (const file of files) {
    if (!file.name.toLowerCase().endsWith(".pdf")) continue;

    const book = {
      id: crypto.randomUUID(),
      name: file.name,
      size: file.size,
      data: await file.arrayBuffer(),
      added: Date.now()
    };

    await saveBook(book);
  }

  await renderLibrary();
}

async function openBook(id) {
  const books = await getAllBooks();
  const book = books.find(item => item.id === id);

  if (!book) return;

  currentBook = book;

  try {
    const loading = pdfjsLib.getDocument({
      data: new Uint8Array(book.data)
    });

    currentPdf = await loading.promise;
    totalPages = currentPdf.numPages;

    const state = await getState(id);
    currentPage = Math.min(state.page || 1, totalPages);

    appearance = {
      ...appearance,
      ...(state.appearance || {})
    };

    $("readerTitle").textContent = book.name;
    $("reader").classList.remove("hidden");
    $("main").classList.add("hidden");
    $("addBookBtn").classList.add("hidden");

    updateBookmarkButton(state.bookmarks || []);
    applyAppearance();

    await renderPage();

  } catch (error) {
    console.error(error);
    alert("Could not open this PDF. Connect to the internet and try again.");
  }
}

async function renderPage() {
  if (!currentPdf) return;

  if (renderTask) {
    try {
      renderTask.cancel();
      await renderTask.promise;
    } catch (_) {}

    renderTask = null;
  }

  const page = await currentPdf.getPage(currentPage);
  const canvas = $("pdfCanvas");
  const context = canvas.getContext("2d");

  const width = $("pdfContainer").clientWidth - 24;
  const original = page.getViewport({ scale: 1 });
  const scale = Math.min(2, Math.max(0.5, width / original.width));
  const viewport = page.getViewport({ scale });

  canvas.width = viewport.width;
  canvas.height = viewport.height;

  renderTask = page.render({
    canvasContext: context,
    viewport
  });

  await renderTask.promise;

  $("pageInfo").textContent = `Page ${currentPage} of ${totalPages}`;

  const state = await getState(currentBook.id);
  updateBookmarkButton(state.bookmarks || []);

  await saveCurrentState();
}

async function saveCurrentState() {
  if (!currentBook) return;

  const old = await getState(currentBook.id);

  await saveState({
    ...old,
    bookId: currentBook.id,
    page: currentPage,
    appearance
  });
}

async function changePage(direction) {
  const next = currentPage + direction;

  if (next < 1 || next > totalPages) return;

  currentPage = next;
  await renderPage();
}

function closeReader() {
  if (renderTask) {
    try {
      renderTask.cancel();
    } catch (_) {}

    renderTask = null;
  }

  currentPdf = null;
  currentBook = null;

  $("reader").classList.add("hidden");
  $("main").classList.remove("hidden");
  $("addBookBtn").classList.remove("hidden");

  renderLibrary();
}

async function toggleBookmark() {
  if (!currentBook) return;

  const state = await getState(currentBook.id);
  const bookmarks = state.bookmarks || [];
  const index = bookmarks.indexOf(currentPage);

  if (index >= 0) {
    bookmarks.splice(index, 1);
  } else {
    bookmarks.push(currentPage);
  }

  await saveState({
    ...state,
    bookId: currentBook.id,
    page: currentPage,
    bookmarks,
    appearance
  });

  updateBookmarkButton(bookmarks);
}

function updateBookmarkButton(bookmarks) {
  $("bookmarkBtn").textContent =
    bookmarks.includes(currentPage) ? "★" : "☆";
}

function createAppearancePanel() {
  if ($("appearancePanel")) return;

  const panel = document.createElement("section");
  panel.id = "appearancePanel";
  panel.className = "appearance-panel hidden";

  panel.innerHTML = `
    <h2>Reading Appearance</h2>

    <div class="appearance-group">
      <label>Page theme</label>
      <div class="theme-options">
        <button class="theme-option" data-theme="light">
          <span class="theme-swatch" style="background:#fff"></span>
          Light
        </button>
        <button class="theme-option" data-theme="sepia">
          <span class="theme-swatch" style="background:#e9d9b9"></span>
          Sepia
        </button>
        <button class="theme-option" data-theme="dark">
          <span class="theme-swatch" style="background:#25282c"></span>
          Dark
        </button>
        <button class="theme-option" data-theme="mint">
          <span class="theme-swatch" style="background:#d9eee0"></span>
          Mint
        </button>
      </div>
    </div>

    <div class="appearance-group">
      <label>Font</label>
      <div class="font-options">
        <button class="font-option" data-font="Georgia">Serif</button>
        <button class="font-option" data-font="Arial">Sans</button>
        <button class="font-option" data-font="Verdana">Verdana</button>
        <button class="font-option" data-font="Times New Roman">Classic</button>
      </div>
    </div>

    <div class="appearance-group">
      <label>Text size <span id="sizeValue" class="appearance-value"></span></label>
      <input id="sizeRange" type="range" min="12" max="32" value="19">
    </div>

    <div class="appearance-group">
      <label>Line spacing <span id="lineValue" class="appearance-value"></span></label>
      <input id="lineRange" type="range" min="1.2" max="2.2" step="0.05" value="1.65">
    </div>

    <div class="appearance-group">
      <label>Page margins <span id="marginValue" class="appearance-value"></span></label>
      <input id="marginRange" type="range" min="8" max="48" value="24">
    </div>

    <div class="appearance-group">
      <label>Custom background colour</label>
      <input id="customColor" type="color" value="#f5f0e6">
    </div>

    <button id="resetAppearance" class="open-book">Reset appearance</button>
  `;

  $("reader").append(panel);

  panel.querySelectorAll("[data-theme]").forEach(button => {
    button.addEventListener("click", () => {
      appearance.theme = button.dataset.theme;
      applyAppearance();
      saveCurrentState();
    });
  });

  panel.querySelectorAll("[data-font]").forEach(button => {
    button.addEventListener("click", () => {
      appearance.font = button.dataset.font;
      applyAppearance();
      saveCurrentState();
    });
  });

  $("sizeRange").addEventListener("input", event => {
    appearance.size = Number(event.target.value);
    applyAppearance();
    saveCurrentState();
  });

  $("lineRange").addEventListener("input", event => {
    appearance.line = Number(event.target.value);
    applyAppearance();
    saveCurrentState();
  });

  $("marginRange").addEventListener("input", event => {
    appearance.margin = Number(event.target.value);
    applyAppearance();
    saveCurrentState();
  });

  $("customColor").addEventListener("input", event => {
    appearance.customColor = event.target.value;
    appearance.theme = "custom";
    applyAppearance();
    saveCurrentState();
  });

  $("resetAppearance").addEventListener("click", () => {
    appearance = {
      theme: "light",
      font: "Georgia",
      size: 19,
      line: 1.65,
      margin: 24,
      customColor: "#f5f0e6"
    };

    applyAppearance();
    saveCurrentState();
  });
}

function applyAppearance() {
  const reader = $("reader");

  reader.classList.remove(
    "theme-light",
    "theme-sepia",
    "theme-dark",
    "theme-mint"
  );

  if (appearance.theme !== "custom") {
    reader.classList.add("theme-" + appearance.theme);
  }

  reader.style.setProperty("--reader-font", appearance.font);
  reader.style.setProperty("--reader-size", appearance.size + "px");
  reader.style.setProperty("--reader-line", appearance.line);
  reader.style.setProperty("--reader-margin", appearance.margin + "px");

  if (appearance.theme === "custom") {
    reader.style.setProperty("--reader-bg", appearance.customColor);
  } else {
    reader.style.removeProperty("--reader-bg");
  }

  $("sizeRange").value = appearance.size;
  $("lineRange").value = appearance.line;
  $("marginRange").value = appearance.margin;
  $("customColor").value = appearance.customColor;

  $("sizeValue").textContent = appearance.size + " px";
  $("lineValue").textContent = appearance.line.toFixed(2);
  $("marginValue").textContent = appearance.margin + " px";

  document.querySelectorAll("[data-theme]").forEach(button => {
    button.classList.toggle(
      "active",
      button.dataset.theme === appearance.theme
    );
  });

  document.querySelectorAll("[data-font]").forEach(button => {
    button.classList.toggle(
      "active",
      button.dataset.font === appearance.font
    );
  });
}

function setupPageSwipe() {
  const area = $("pdfContainer");

  let startX = 0;
  let startY = 0;

  // Allow vertical scrolling while detecting horizontal swipes.
  area.style.touchAction = "pan-y";

  area.addEventListener("touchstart", event => {
    if (event.touches.length !== 1) return;

    startX = event.touches[0].clientX;
    startY = event.touches[0].clientY;
  }, { passive: true });

  area.addEventListener("touchend", event => {
    if (event.changedTouches.length !== 1) return;

    const dx = event.changedTouches[0].clientX - startX;
    const dy = event.changedTouches[0].clientY - startY;

    if (Math.abs(dx) < 60) return;
    if (Math.abs(dx) < Math.abs(dy) * 1.2) return;

    if (dx < 0) {
      changePage(1);
    } else {
      changePage(-1);
    }
  }, { passive: true });
}

function setup() {
  $("addBookBtn").addEventListener("click", () => {
    $("fileInput").click();
  });

  $("fileInput").addEventListener("change", async event => {
    try {
      await importFiles(event.target.files);
    } catch (error) {
      console.error(error);
      alert("Import failed: " + error.message);
    }

    event.target.value = "";
  });

  $("themeBtn").addEventListener("click", () => {
    document.body.classList.toggle("light");
  });

  $("backBtn").addEventListener("click", closeReader);
  $("prevPage").addEventListener("click", () => changePage(-1));
  $("nextPage").addEventListener("click", () => changePage(1));
  $("bookmarkBtn").addEventListener("click", toggleBookmark);

  // Enable finger-swipe page turning.
  setupPageSwipe();

  const appearanceButton = document.createElement("button");
  appearanceButton.className = "icon-btn";
  appearanceButton.textContent = "Aa";
  appearanceButton.title = "Reading Appearance";

  $("readerTitle").parentNode.insertBefore(
    appearanceButton,
    $("bookmarkBtn")
  );

  createAppearancePanel();

  appearanceButton.addEventListener("click", () => {
    $("appearancePanel").classList.toggle("hidden");
  });
}

async function start() {
  setup();

  if (!window.pdfjsLib) {
    alert("PDF reader could not load. Connect to the internet and reload Reading Room.");
    return;
  }

  pdfjsLib.GlobalWorkerOptions.workerSrc =
    "https://cdnjs.cloudflare.com/ajax/libs/pdf.js/3.11.174/pdf.worker.min.js";

  db = await openDatabase();
  await renderLibrary();
}

start().catch(error => {
  console.error(error);
  alert("Reading Room could not start: " + error.message);
});
