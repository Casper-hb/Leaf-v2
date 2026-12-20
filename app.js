const DB_NAME = "leaf-v2-library";
const DB_VERSION = 1;

let db;
let currentBook = null;
let currentPdf = null;
let currentPage = 1;
let totalPages = 0;
let renderTask = null;
let turning = false;

let viewMode = "auto";
let currentMode = "single";
let resizeTimer = null;

let appearance = {
  theme: "light",
  customColor: "#f5f0e6"
};

const $ = id => document.getElementById(id);

/* DATABASE */

function openDatabase() {
  return new Promise((resolve, reject) => {
    if (!window.indexedDB) {
      reject(new Error("This browser does not support local storage."));
      return;
    }

    const request = indexedDB.open(DB_NAME, DB_VERSION);

    request.onupgradeneeded = () => {
      const database = request.result;

      if (!database.objectStoreNames.contains("books")) {
        database.createObjectStore("books", { keyPath: "id" });
      }

      if (!database.objectStoreNames.contains("readingState")) {
        database.createObjectStore("readingState", {
          keyPath: "bookId"
        });
      }
    };

    request.onsuccess = () => {
      const database = request.result;

      database.onversionchange = () => database.close();

      resolve(database);
    };

    request.onerror = () => {
      reject(request.error || new Error("Database could not open."));
    };

    request.onblocked = () => {
      console.warn("Database opening is blocked by another tab.");
    };
  });
}

function store(name, mode = "readonly") {
  if (!db) {
    throw new Error("Database is not ready. Please reload Reading Room.");
  }

  if (!db.objectStoreNames.contains(name)) {
    throw new Error("Storage area not found: " + name);
  }

  return db.transaction(name, mode).objectStore(name);
}

function getAllBooks() {
  return new Promise((resolve, reject) => {
    try {
      const request = store("books").getAll();

      request.onsuccess = () => resolve(request.result || []);
      request.onerror = () => reject(request.error);
    } catch (error) {
      reject(error);
    }
  });
}

function saveBook(book) {
  return new Promise((resolve, reject) => {
    try {
      const request = store("books", "readwrite").put(book);

      request.onsuccess = () => resolve();
      request.onerror = () => reject(request.error);
    } catch (error) {
      reject(error);
    }
  });
}

function getState(id) {
  return new Promise((resolve, reject) => {
    try {
      const request = store("readingState").get(id);

      request.onsuccess = () => resolve(request.result || {});
      request.onerror = () => reject(request.error);
    } catch (error) {
      reject(error);
    }
  });
}

function saveState(state) {
  return new Promise((resolve, reject) => {
    try {
      const request = store("readingState", "readwrite").put(state);

      request.onsuccess = () => resolve();
      request.onerror = () => reject(request.error);
    } catch (error) {
      reject(error);
    }
  });
}

/* LIBRARY */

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
  if (!db) {
    throw new Error("Database is still connecting. Please try again.");
  }

  for (const file of files) {
    if (!file.name.toLowerCase().endsWith(".pdf")) continue;

    const book = {
      id: crypto.randomUUID
        ? crypto.randomUUID()
        : "book-" + Date.now() + "-" + Math.random().toString(16).slice(2),
      name: file.name,
      size: file.size,
      data: await file.arrayBuffer(),
      added: Date.now()
    };

    await saveBook(book);
  }

  await renderLibrary();
}

/* PDF READER */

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

    currentPage = Math.min(
      Math.max(state.page || 1, 1),
      totalPages
    );

    appearance = {
      ...appearance,
      ...(state.appearance || {})
    };

    viewMode = state.viewMode || "auto";

    $("readerTitle").textContent = book.name;
    $("reader").classList.remove("hidden");
    $("main").classList.add("hidden");
    $("addBookBtn").classList.add("hidden");

    updateBookmarkButton(state.bookmarks || []);
    applyAppearance();
    updateOrientationMode();

    await renderSpread();

  } catch (error) {
    console.error(error);
    alert("Could not open this PDF. Please reconnect and try again.");
  }
}

/* PAGE RENDERING */

async function renderPdfPage(pageNumber, canvas, slot) {
  const context = canvas.getContext("2d");

  if (!currentPdf || pageNumber < 1 || pageNumber > totalPages) {
    canvas.width = 1;
    canvas.height = 1;
    return;
  }

  const page = await currentPdf.getPage(pageNumber);

  const availableWidth = Math.max(100, slot.clientWidth - 12);
  const availableHeight = Math.max(100, slot.clientHeight - 12);

  const original = page.getViewport({ scale: 1 });

  const scale = Math.min(
    availableWidth / original.width,
    availableHeight / original.height,
    2
  );

  const viewport = page.getViewport({ scale });
  const ratio = Math.min(window.devicePixelRatio || 1, 2);

  canvas.width = Math.floor(viewport.width * ratio);
  canvas.height = Math.floor(viewport.height * ratio);

  canvas.style.width = `${viewport.width}px`;
  canvas.style.height = `${viewport.height}px`;

  context.setTransform(ratio, 0, 0, ratio, 0, 0);

  await page.render({
    canvasContext: context,
    viewport
  }).promise;
}

async function renderSpread() {
  if (!currentPdf || turning) return;

  const leftSlot = $("leftPage");
  const rightSlot = $("rightPage");

  const leftCanvas = $("leftCanvas");
  const rightCanvas = $("rightCanvas");

  const spread = $("bookSpread");

  spread.classList.toggle("single-mode", currentMode === "single");
  spread.classList.toggle("double-mode", currentMode === "double");

  leftSlot.classList.toggle("hidden", currentMode === "single");

  if (currentMode === "single") {
    await renderPdfPage(
      currentPage,
      rightCanvas,
      rightSlot
    );
  } else {
    await renderPdfPage(
      currentPage,
      leftCanvas,
      leftSlot
    );

    await renderPdfPage(
      currentPage + 1,
      rightCanvas,
      rightSlot
    );
  }

  $("pageInfo").textContent =
    currentMode === "single"
      ? `Page ${currentPage} of ${totalPages}`
      : `Pages ${currentPage}–${Math.min(currentPage + 1, totalPages)} of ${totalPages}`;

  const state = await getState(currentBook.id);
  updateBookmarkButton(state.bookmarks || []);

  await saveCurrentState();
}

/* SINGLE AND DOUBLE PAGE MODES */

function updateOrientationMode() {
  if (viewMode === "auto") {
    currentMode = window.matchMedia("(orientation: landscape)").matches
      ? "double"
      : "single";
  } else {
    currentMode = viewMode;
  }

  $("singleModeBtn").classList.toggle(
    "active",
    currentMode === "single"
  );

  $("doubleModeBtn").classList.toggle(
    "active",
    currentMode === "double"
  );

  $("bookSpread").classList.toggle(
    "single-mode",
    currentMode === "single"
  );

  $("bookSpread").classList.toggle(
    "double-mode",
    currentMode === "double"
  );

  $("leftPage").classList.toggle(
    "hidden",
    currentMode === "single"
  );
}

async function setViewMode(mode) {
  if (turning) return;

  viewMode = mode;
  currentMode = mode;

  $("singleModeBtn").classList.toggle(
    "active",
    mode === "single"
  );

  $("doubleModeBtn").classList.toggle(
    "active",
    mode === "double"
  );

  await renderSpread();
}

/* PAGE CURL */

async function animatePageTurn(direction) {
  if (!currentPdf || turning) return;

  const step = currentMode === "double" ? 2 : 1;
  const destination = currentPage + direction * step;

  if (destination < 1 || destination > totalPages) return;

  turning = true;

  const layer = $("pageTurnLayer");
  const front = $("turnFrontCanvas");
  const back = $("turnBackCanvas");

  const isDouble = currentMode === "double";

  const turningSlot = direction > 0
    ? $("rightPage")
    : (isDouble ? $("leftPage") : $("rightPage"));

  const targetPage = direction > 0
    ? (isDouble ? currentPage + 2 : currentPage + 1)
    : currentPage - 1;

  layer.className = "page-turn-layer";
  layer.classList.remove("hidden");

  if (direction > 0) {
    layer.style.left = "auto";
    layer.style.right = "0";
    layer.style.width = isDouble ? "50%" : "100%";
  } else {
    layer.style.right = "auto";
    layer.style.left = "0";
    layer.style.width = isDouble ? "50%" : "100%";
  }

  try {
    await renderPdfPage(
      direction > 0
        ? (isDouble ? currentPage + 1 : currentPage)
        : currentPage,
      front,
      turningSlot
    );

    await renderPdfPage(
      targetPage,
      back,
      turningSlot
    );

    layer.classList.add(
      direction > 0 ? "turn-next" : "turn-previous"
    );

    await new Promise(resolve => {
      let finished = false;

      const finish = () => {
        if (finished) return;
        finished = true;
        clearTimeout(fallback);
        layer.removeEventListener("animationend", finish);
        resolve();
      };

      const fallback = setTimeout(finish, 900);

      layer.addEventListener("animationend", finish, {
        once: true
      });
    });

    currentPage = destination;

  } catch (error) {
    console.error("Page turn error:", error);
    currentPage = destination;
  }

  layer.className = "page-turn-layer hidden";

  layer.style.left = "";
  layer.style.right = "";
  layer.style.width = "";

  turning = false;

  await renderSpread();
}

function changePage(direction) {
  return animatePageTurn(direction);
}

/* SWIPE GESTURES */

function setupPageSwipe() {
  const area = $("pageStage");

  let startX = 0;
  let startY = 0;

  area.style.touchAction = "pan-y";

  area.addEventListener("touchstart", event => {
    if (event.touches.length !== 1 || turning) return;

    startX = event.touches[0].clientX;
    startY = event.touches[0].clientY;
  }, { passive: true });

  area.addEventListener("touchend", event => {
    if (event.changedTouches.length !== 1 || turning) return;

    const dx = event.changedTouches[0].clientX - startX;
    const dy = event.changedTouches[0].clientY - startY;

    if (Math.abs(dx) < 55) return;
    if (Math.abs(dx) < Math.abs(dy) * 1.2) return;

    changePage(dx < 0 ? 1 : -1);
  }, { passive: true });
}

/* BOOKMARKS */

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
    appearance,
    viewMode
  });

  updateBookmarkButton(bookmarks);
}

function updateBookmarkButton(bookmarks) {
  $("bookmarkBtn").textContent =
    bookmarks.includes(currentPage) ? "★" : "☆";
}

/* APPEARANCE */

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
    reader.style.removeProperty("--reader-bg");
  } else {
    reader.style.setProperty(
      "--reader-bg",
      appearance.customColor
    );
  }

  $("customColor").value = appearance.customColor;

  document.querySelectorAll("[data-theme]").forEach(button => {
    button.classList.toggle(
      "active",
      button.dataset.theme === appearance.theme
    );
  });
}

function setupAppearance() {
  $("appearanceBtn").addEventListener("click", () => {
    $("appearancePanel").classList.toggle("hidden");
  });

  document.querySelectorAll("[data-theme]").forEach(button => {
    button.addEventListener("click", async () => {
      appearance.theme = button.dataset.theme;
      applyAppearance();
      await saveCurrentState();
    });
  });

  $("customColor").addEventListener("input", async event => {
    appearance.theme = "custom";
    appearance.customColor = event.target.value;
    applyAppearance();
    await saveCurrentState();
  });
}

/* SAVE READING POSITION */

async function saveCurrentState() {
  if (!currentBook || !db) return;

  const old = await getState(currentBook.id);

  await saveState({
    ...old,
    bookId: currentBook.id,
    page: currentPage,
    appearance,
    viewMode
  });
}

/* RESIZE AND ROTATION */

window.addEventListener("resize", () => {
  clearTimeout(resizeTimer);

  resizeTimer = setTimeout(async () => {
    if (!currentPdf || turning) return;

    updateOrientationMode();
    await renderSpread();
  }, 180);
});

/* READER EXIT */

function closeReader() {
  if (renderTask) {
    try {
      renderTask.cancel();
    } catch (_) {}
  }

  currentPdf = null;
  currentBook = null;
  turning = false;

  $("reader").classList.add("hidden");
  $("main").classList.remove("hidden");
  $("addBookBtn").classList.remove("hidden");

  $("pageTurnLayer").classList.add("hidden");

  renderLibrary();
}

/* FULLSCREEN */

async function toggleFullscreen() {
  try {
    if (!document.fullscreenElement) {
      await $("reader").requestFullscreen();
    } else {
      await document.exitFullscreen();
    }
  } catch (error) {
    console.log("Fullscreen unavailable:", error);
  }
}

/* INITIAL SETUP */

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

  $("prevPage").addEventListener("click", () => {
    changePage(-1);
  });

  $("nextPage").addEventListener("click", () => {
    changePage(1);
  });

  $("bookmarkBtn").addEventListener("click", toggleBookmark);

  $("singleModeBtn").addEventListener("click", () => {
    setViewMode("single");
  });

  $("doubleModeBtn").addEventListener("click", () => {
    setViewMode("double");
  });

  $("fullscreenBtn").addEventListener("click", toggleFullscreen);

  setupPageSwipe();
  setupAppearance();
}

/* START APP */

async function start() {
  // First make sure PDF.js is available.
  if (!window.pdfjsLib) {
    alert("PDF reader could not load. Connect to the internet and reload.");
    return;
  }

  pdfjsLib.GlobalWorkerOptions.workerSrc =
    "https://cdnjs.cloudflare.com/ajax/libs/pdf.js/3.11.174/pdf.worker.min.js";

  // Connect to the database BEFORE enabling any app buttons.
  db = await openDatabase();

  // Only now activate the app.
  setup();

  await renderLibrary();
}

start().catch(error => {
  console.error(error);
  alert("Reading Room could not start: " + error.message);
});
