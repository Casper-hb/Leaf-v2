/* =========================================
   READING ROOM
   Complete application
========================================= */

const DB_NAME = "leaf-v2-library";
const DB_VERSION = 1;

let db = null;
let currentBook = null;
let currentPdf = null;

let currentPage = 1;
let totalPages = 0;

let turning = false;
let saveTimer = null;

let readerMode = "reflow";
let pdfViewMode = "auto";
let currentPdfLayout = "single";

let reflowPages = [];
let reflowBuilt = false;

let appearance = {
  theme: "light",
  customColor: "#f5f0e6",
  fontFamily: "Georgia",
  fontSize: 18,
  lineSpacing: 1.7,
  readingWidth: 760
};

const $ = id => document.getElementById(id);


/* =========================================
   SAFE EVENT LISTENERS
========================================= */

function listen(id, event, callback) {
  const element = $(id);
  if (element) element.addEventListener(event, callback);
}


/* =========================================
   DATABASE
========================================= */

function openDatabase() {
  return new Promise((resolve, reject) => {
    if (!window.indexedDB) {
      reject(new Error("IndexedDB is unavailable."));
      return;
    }

    const request = indexedDB.open(DB_NAME, DB_VERSION);

    request.onupgradeneeded = () => {
      const database = request.result;

      if (!database.objectStoreNames.contains("books")) {
        database.createObjectStore("books", {
          keyPath: "id"
        });
      }

      if (!database.objectStoreNames.contains("readingState")) {
        database.createObjectStore("readingState", {
          keyPath: "bookId"
        });
      }
    };

    request.onsuccess = () => {
      db = request.result;
      db.onversionchange = () => db.close();
      resolve(db);
    };

    request.onerror = () => reject(request.error);
  });
}

function store(name, mode = "readonly") {
  if (!db) throw new Error("Database is not ready.");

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
    request.onsuccess = () => resolve();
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
    request.onsuccess = () => resolve();
    request.onerror = () => reject(request.error);
  });
}


/* =========================================
   SAVE READING PROGRESS
========================================= */

async function saveCurrentState() {
  if (!currentBook || !db) return;

  try {
    const oldState = await getState(currentBook.id);

    await saveState({
      ...oldState,
      bookId: currentBook.id,
      page: currentPage,
      appearance,
      readerMode,
      pdfViewMode,
      bookmarks: oldState.bookmarks || []
    });
  } catch (error) {
    console.error("Could not save reading progress:", error);
  }
}


/* =========================================
   LIBRARY
========================================= */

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
  if (!db) throw new Error("Database is not ready.");

  for (const file of files) {
    if (!file.name.toLowerCase().endsWith(".pdf")) continue;

    const id = crypto.randomUUID
      ? crypto.randomUUID()
      : "book-" + Date.now() + "-" + Math.random();

    const book = {
      id,
      name: file.name,
      size: file.size,
      data: await file.arrayBuffer(),
      added: Date.now()
    };

    await saveBook(book);
  }

  await renderLibrary();
}


/* =========================================
   OPEN BOOK
========================================= */

async function openBook(id) {
  try {
    const books = await getAllBooks();
    const book = books.find(item => item.id === id);

    if (!book) return;

    if (!window.pdfjsLib) {
      throw new Error("PDF reader library did not load. Check your internet connection and reload.");
    }

    currentBook = book;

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

    readerMode = state.readerMode || "reflow";
    pdfViewMode = state.pdfViewMode || "auto";

    reflowPages = [];
    reflowBuilt = false;

    $("readerTitle").textContent = book.name;

    $("reader").classList.remove("hidden");
    $("main").classList.add("hidden");
    $("addBookBtn").classList.add("hidden");

    updateBookmarkButton(state.bookmarks || []);
    applyAppearance();
    updateModeButtons();

    await renderReader();

  } catch (error) {
    console.error(error);
    alert("Could not open this PDF: " + error.message);
  }
}

async function closeBook() {
  await saveCurrentState();

  currentBook = null;
  currentPdf = null;
  reflowPages = [];
  reflowBuilt = false;

  $("reader").classList.add("hidden");
  $("main").classList.remove("hidden");
  $("addBookBtn").classList.remove("hidden");

  await renderLibrary();
}


/* =========================================
   PDF TEXT EXTRACTION
========================================= */

function extractPageParagraphs(textContent) {
  const items = textContent.items.filter(item =>
    item.str && item.str.trim()
  );

  const lines = [];
  let currentLine = "";
  let previousY = null;

  for (const item of items) {
    const y = item.transform ? item.transform[5] : null;

    if (
      previousY !== null &&
      y !== null &&
      Math.abs(previousY - y) > 4 &&
      currentLine.trim()
    ) {
      lines.push(currentLine.trim());
      currentLine = "";
    }

    currentLine += item.str;

    if (item.hasEOL) {
      if (currentLine.trim()) {
        lines.push(currentLine.trim());
      }
      currentLine = "";
    }

    previousY = y;
  }

  if (currentLine.trim()) {
    lines.push(currentLine.trim());
  }

  const paragraphs = [];
  let paragraph = "";

  for (const line of lines) {
    if (!line.trim()) continue;

    if (!paragraph) {
      paragraph = line;
    } else {
      paragraph += " " + line;
    }

    if (/[.!?:]["')\]]?$/.test(line.trim())) {
      paragraphs.push(paragraph);
      paragraph = "";
    }
  }

  if (paragraph.trim()) paragraphs.push(paragraph);

  return paragraphs;
}

async function buildReflowContent() {
  if (reflowBuilt) return;

  const content = $("reflowContent");

  content.innerHTML = `
    <p class="reflow-placeholder">
      Preparing your reading experience...
    </p>`;

  reflowPages = [];

  for (let pageNumber = 1; pageNumber <= totalPages; pageNumber++) {
    const page = await currentPdf.getPage(pageNumber);
    const textContent = await page.getTextContent();

    const paragraphs = extractPageParagraphs(textContent);

    reflowPages.push({
      pageNumber,
      paragraphs
    });

    if (pageNumber % 10 === 0) {
      content.innerHTML = `
        <p class="reflow-placeholder">
          Preparing your book... ${pageNumber} of ${totalPages}
        </p>`;

      await new Promise(resolve => setTimeout(resolve, 0));
    }
  }

  content.innerHTML = "";

  let hasText = false;

  for (const pageData of reflowPages) {
    const section = document.createElement("section");

    section.className = "reflow-page";
    section.dataset.sourcePage = pageData.pageNumber;

    if (pageData.paragraphs.length) {
      hasText = true;

      for (const paragraphText of pageData.paragraphs) {
        const paragraph = document.createElement("p");
        paragraph.textContent = paragraphText;
        section.append(paragraph);
      }
    } else {
      const message = document.createElement("p");
      message.className = "reflow-placeholder";
      message.textContent =
        "No selectable text found on this PDF page. It may be scanned or image-based.";
      section.append(message);
    }

    content.append(section);
  }

  if (!hasText) {
    content.innerHTML = `
      <div class="reflow-placeholder">
        <h2>No readable text found</h2>
        <p>This PDF may contain scanned images rather than selectable text.</p>
        <p>Use Original PDF mode to view it.</p>
      </div>`;
  }

  reflowBuilt = true;
}


/* =========================================
   READER MODE
========================================= */

function updateModeButtons() {
  $("reflowModeBtn").classList.toggle(
    "active",
    readerMode === "reflow"
  );

  $("pdfModeBtn").classList.toggle(
    "active",
    readerMode === "pdf"
  );
}

async function setReaderMode(mode) {
  if (turning) return;

  readerMode = mode;

  updateModeButtons();

  await renderReader();
  await saveCurrentState();
}

async function renderReader() {
  const reflow = $("reflowContent");
  const spread = $("bookSpread");

  if (readerMode === "reflow") {
    spread.classList.add("hidden");
    reflow.classList.remove("hidden");

    await buildReflowContent();

    applyAppearance();
    goToReflowPage(currentPage);

  } else {
    reflow.classList.add("hidden");
    spread.classList.remove("hidden");

    updateOrientationMode();
    await renderSpread();
  }

  updatePageInfo();
}


/* =========================================
   REFLOW NAVIGATION
========================================= */

function goToReflowPage(pageNumber) {
  const content = $("reflowContent");

  const target = content.querySelector(
    `[data-source-page="${pageNumber}"]`
  );

  if (!target) return;

  target.scrollIntoView({
    behavior: "auto",
    block: "start"
  });

  currentPage = pageNumber;

  updatePageInfo();
  updateBookmarkButtonForCurrent();
}

function updateReflowPosition() {
  const content = $("reflowContent");
  const sections = content.querySelectorAll(".reflow-page");

  let selectedPage = currentPage;

  for (const section of sections) {
    const rect = section.getBoundingClientRect();

    if (rect.top < content.getBoundingClientRect().top + 150) {
      selectedPage = Number(section.dataset.sourcePage);
    }
  }

  if (selectedPage !== currentPage) {
    currentPage = selectedPage;
    updatePageInfo();
    updateBookmarkButtonForCurrent();

    clearTimeout(saveTimer);
    saveTimer = setTimeout(saveCurrentState, 500);
  }
}


/* =========================================
   ORIGINAL PDF RENDERING
========================================= */

async function renderPdfPage(pageNumber, canvas, slot) {
  if (
    !currentPdf ||
    pageNumber < 1 ||
    pageNumber > totalPages
  ) {
    canvas.width = 1;
    canvas.height = 1;
    return;
  }

  const page = await currentPdf.getPage(pageNumber);

  const availableWidth = Math.max(100, slot.clientWidth - 16);
  const availableHeight = Math.max(100, slot.clientHeight - 16);

  const original = page.getViewport({ scale: 1 });

  const scale = Math.min(
    availableWidth / original.width,
    availableHeight / original.height,
    3
  );

  const viewport = page.getViewport({ scale });

  const ratio = Math.min(window.devicePixelRatio || 1, 3);

  canvas.width = Math.floor(viewport.width * ratio);
  canvas.height = Math.floor(viewport.height * ratio);

  canvas.style.width = `${viewport.width}px`;
  canvas.style.height = `${viewport.height}px`;

  const context = canvas.getContext("2d");

  context.setTransform(ratio, 0, 0, ratio, 0, 0);

  await page.render({
    canvasContext: context,
    viewport
  }).promise;
}

async function renderSpread() {
  if (!currentPdf || turning || readerMode !== "pdf") return;

  const leftSlot = $("leftPage");
  const rightSlot = $("rightPage");
  const spread = $("bookSpread");

  spread.classList.toggle(
    "single-mode",
    currentPdfLayout === "single"
  );

  spread.classList.toggle(
    "double-mode",
    currentPdfLayout === "double"
  );

  leftSlot.classList.toggle(
    "hidden",
    currentPdfLayout === "single"
  );

  if (currentPdfLayout === "single") {
    await renderPdfPage(
      currentPage,
      $("rightCanvas"),
      rightSlot
    );
  } else {
    await renderPdfPage(
      currentPage,
      $("leftCanvas"),
      leftSlot
    );

    await renderPdfPage(
      currentPage + 1,
      $("rightCanvas"),
      rightSlot
    );
  }

  updatePageInfo();
  updateBookmarkButtonForCurrent();

  await saveCurrentState();
}

function updateOrientationMode() {
  if (pdfViewMode === "auto") {
    currentPdfLayout =
      window.matchMedia("(orientation: landscape)").matches
        ? "double"
        : "single";
  } else {
    currentPdfLayout = pdfViewMode;
  }

  $("bookSpread").classList.toggle(
    "single-mode",
    currentPdfLayout === "single"
  );

  $("bookSpread").classList.toggle(
    "double-mode",
    currentPdfLayout === "double"
  );

  $("leftPage").classList.toggle(
    "hidden",
    currentPdfLayout === "single"
  );
}


/* =========================================
   PAGE INFORMATION
========================================= */

function updatePageInfo() {
  $("pageInfo").textContent =
    `Page ${currentPage} of ${totalPages}`;
}


/* =========================================
   PAGE NAVIGATION
========================================= */

async function changePage(direction) {
  if (!currentPdf || turning) return;

  if (readerMode === "reflow") {
    const next = currentPage + direction;

    if (next < 1 || next > totalPages) return;

    goToReflowPage(next);
    await saveCurrentState();
    return;
  }

  await animatePageTurn(direction);
}

async function animatePageTurn(direction) {
  if (!currentPdf || turning) return;

  const step = currentPdfLayout === "double" ? 2 : 1;
  const destination = currentPage + direction * step;

  if (destination < 1 || destination > totalPages) return;

  turning = true;

  const layer = $("pageTurnLayer");
  const front = $("turnFrontCanvas");
  const back = $("turnBackCanvas");

  const isDouble = currentPdfLayout === "double";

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
      let done = false;

      const finish = () => {
        if (done) return;
        done = true;
        clearTimeout(fallback);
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


/* =========================================
   BOOKMARKS
========================================= */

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
    readerMode,
    pdfViewMode
  });

  updateBookmarkButton(bookmarks);
}

async function updateBookmarkButtonForCurrent() {
  if (!currentBook) return;

  const state = await getState(currentBook.id);
  updateBookmarkButton(state.bookmarks || []);
}

function updateBookmarkButton(bookmarks) {
  $("bookmarkBtn").textContent =
    bookmarks.includes(currentPage) ? "★" : "☆";
}


/* =========================================
   APPEARANCE
========================================= */

function applyAppearance() {
  const reader = $("reader");
  const content = $("reflowContent");

  reader.classList.remove(
    "theme-light",
    "theme-sepia",
    "theme-dark",
    "theme-mint"
  );

  if (appearance.theme !== "custom") {
    reader.classList.add("theme-" + appearance.theme);
  }

  content.style.background =
    appearance.theme === "custom"
      ? appearance.customColor
      : "";

  content.style.color = "";
  content.style.fontFamily = appearance.fontFamily;
  content.style.fontSize = appearance.fontSize + "px";
  content.style.lineHeight = appearance.lineSpacing;

  content.style.setProperty(
    "--reading-width",
    appearance.readingWidth + "px"
  );

  content.querySelectorAll(".reflow-page").forEach(section => {
    section.style.maxWidth = appearance.readingWidth + "px";
  });

  $("fontFamily").value = appearance.fontFamily;
  $("fontSize").value = appearance.fontSize;
  $("fontSizeValue").textContent = appearance.fontSize;
  $("lineSpacing").value = appearance.lineSpacing;
  $("readingWidth").value = appearance.readingWidth;
  $("customColor").value = appearance.customColor;

  document.querySelectorAll("[data-theme]").forEach(button => {
    button.classList.toggle(
      "active",
      button.dataset.theme === appearance.theme
    );
  });
}

function setupAppearance() {
  listen("appearanceBtn", "click", () => {
    $("appearancePanel").classList.toggle("hidden");
  });

  document.querySelectorAll
