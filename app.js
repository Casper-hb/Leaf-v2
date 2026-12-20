// READING ROOM — Library and PDF reader

const DB_NAME = "leaf-v2-library";
const DB_VERSION = 1;

let db;
let books = [];
let currentBook = null;
let pdfDoc = null;
let currentPage = 1;
let totalPages = 1;
let currentMode = "reflow";
let currentTheme = "light";
let currentScale = 1;
let isDoublePage = false;
let touchStartX = 0;
let touchStartY = 0;
let resizeTimer = null;

const $ = id => document.getElementById(id);

function listen(id, event, callback) {
  const element = $(id);
  if (element) element.addEventListener(event, callback);
}

function makeId() {
  return crypto.randomUUID
    ? crypto.randomUUID()
    : Date.now() + "-" + Math.random().toString(16).slice(2);
}

function setStorageStatus(state, message) {
  const status = $("storageStatus");
  const info = $("storageMessage");

  if (status) {
    status.textContent =
      state === "good" ? "Available" :
      state === "bad" ? "Unavailable" : "Checking...";
    status.className = "storage-status " + state;
  }

  if (info) info.textContent = message;
}

function openDatabase() {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(DB_NAME, DB_VERSION);

    request.onupgradeneeded = event => {
      const database = event.target.result;

      if (!database.objectStoreNames.contains("books")) {
        database.createObjectStore("books", { keyPath: "id" });
      }

      if (!database.objectStoreNames.contains("readingState")) {
        database.createObjectStore("readingState", { keyPath: "bookId" });
      }
    };

    request.onsuccess = () => {
      db = request.result;
      resolve(db);
    };

    request.onerror = () => reject(request.error);
  });
}

function getAllBooks() {
  return new Promise((resolve, reject) => {
    const transaction = db.transaction("books", "readonly");
    const request = transaction.objectStore("books").getAll();

    request.onsuccess = () => resolve(request.result || []);
    request.onerror = () => reject(request.error);
  });
}

function getReadingState(bookId) {
  return new Promise(resolve => {
    const transaction = db.transaction("readingState", "readonly");
    const request = transaction.objectStore("readingState").get(bookId);

    request.onsuccess = () => resolve(request.result || null);
    request.onerror = () => resolve(null);
  });
}

function saveReadingState() {
  if (!db || !currentBook) return;

  const transaction = db.transaction("readingState", "readwrite");

  transaction.objectStore("readingState").put({
    bookId: currentBook.id,
    page: currentPage,
    mode: currentMode
  });
}

function saveBook(book) {
  return new Promise((resolve, reject) => {
    const transaction = db.transaction("books", "readwrite");

    transaction.objectStore("books").put(book);

    transaction.oncomplete = () => resolve();
    transaction.onerror = () => reject(transaction.error);
    transaction.onabort = () => reject(transaction.error);
  });
}

function deleteBookFromDatabase(bookId) {
  return new Promise((resolve, reject) => {
    const transaction = db.transaction(
      ["books", "readingState"],
      "readwrite"
    );

    transaction.objectStore("books").delete(bookId);
    transaction.objectStore("readingState").delete(bookId);

    transaction.oncomplete = () => resolve();
    transaction.onerror = () => reject(transaction.error);
    transaction.onabort = () => reject(transaction.error);
  });
}

function formatSize(bytes) {
  if (!bytes) return "0 KB";
  return bytes >= 1048576
    ? (bytes / 1048576).toFixed(1) + " MB"
    : (bytes / 1024).toFixed(0) + " KB";
}

async function updateStorageInformation() {
  if (!navigator.storage || !navigator.storage.estimate) return;

  try {
    const estimate = await navigator.storage.estimate();

    if (estimate.usage != null && estimate.quota != null) {
      const used = formatSize(estimate.usage);
      const total = formatSize(estimate.quota);

      setStorageStatus(
        "good",
        "Your library is accessible. Browser storage used: " +
        used + " of approximately " + total + "."
      );
    }
  } catch (error) {
    // Storage estimate is optional.
  }
}

async function renderLibrary() {
  const list = $("bookList");
  const count = $("bookCount");

  if (!list || !db) return;

  try {
    books = await getAllBooks();

    if (count) {
      count.textContent = books.length +
        (books.length === 1 ? " book" : " books");
    }

    list.innerHTML = "";

    if (!books.length) {
      list.innerHTML = `
        <div class="empty-state">
          <div class="empty-icon">⌑</div>
          <h3>Your library is waiting.</h3>
          <p>Add a PDF to begin reading.</p>
        </div>`;
      return;
    }

    books.sort((a, b) => (b.addedAt || 0) - (a.addedAt || 0));

    books.forEach(book => {
      const card = document.createElement("article");
      card.className = "book-card";

      const details = document.createElement("div");
      details.className = "book-details";

      const title = document.createElement("h3");
      title.textContent = book.name || "Untitled PDF";

      const meta = document.createElement("p");
      meta.textContent = formatSize(book.size || 0) + " · PDF";

      details.appendChild(title);
      details.appendChild(meta);

      const actions = document.createElement("div");
      actions.className = "book-actions";

      const readButton = document.createElement("button");
      readButton.className = "open-book";
      readButton.textContent = "Read";
      readButton.addEventListener("click", () => openBook(book.id));

      const deleteButton = document.createElement("button");
      deleteButton.className = "delete-book";
      deleteButton.textContent = "Delete";
      deleteButton.addEventListener("click", () => deleteBook(book));

      actions.appendChild(readButton);
      actions.appendChild(deleteButton);

      card.appendChild(details);
      card.appendChild(actions);
      list.appendChild(card);
    });

  } catch (error) {
    setStorageStatus("bad", "Could not load your saved library: " + error.message);
  }
}

async function deleteBook(book) {
  const name = book.name || "this book";

  if (!confirm('Delete "' + name + '" from Reading Room?')) return;

  try {
    await deleteBookFromDatabase(book.id);
    await renderLibrary();

    setStorageStatus("good", '"' + name + '" was removed from your Reading Room library.');
    updateStorageInformation();
  } catch (error) {
    alert("Could not delete this book: " + error.message);
  }
}

async function hashBuffer(buffer) {
  if (!crypto.subtle || !crypto.subtle.digest) return null;

  const digest = await crypto.subtle.digest("SHA-256", buffer);

  return Array.from(new Uint8Array(digest))
    .map(byte => byte.toString(16).padStart(2, "0"))
    .join("");
}

async function findDuplicate(file, hash) {
  for (const book of books) {
    if (book.hash && hash && book.hash === hash) {
      return book;
    }

    // Older books may not have a saved hash.
    if (!book.hash && book.data) {
      try {
        const oldBuffer = book.data instanceof ArrayBuffer
          ? book.data
          : book.data.buffer.slice(
              book.data.byteOffset,
              book.data.byteOffset + book.data.byteLength
            );

        const oldHash = await hashBuffer(oldBuffer);

        if (oldHash) {
          book.hash = oldHash;
          await saveBook(book);

          if (hash && oldHash === hash) return book;
        }
      } catch (error) {
        // Continue checking other books.
      }
    }

    // Fallback when hashing is unavailable.
    if (
      !hash &&
      book.name === file.name &&
      book.size === file.size
    ) {
      return book;
    }
  }

  return null;
}

async function importFiles(fileList) {
  const files = Array.from(fileList || []).filter(file =>
    file.type === "application/pdf" ||
    file.name.toLowerCase().endsWith(".pdf")
  );

  if (!files.length) return;

  let added = 0;
  let duplicates = 0;

  setStorageStatus("checking", "Importing your selected PDFs...");

  try {
    for (const file of files) {
      const buffer = await file.arrayBuffer();
      const hash = await hashBuffer(buffer);

      const duplicate = await findDuplicate(file, hash);

      if (duplicate) {
        duplicates++;
        continue;
      }

      const book = {
        id: makeId(),
        name: file.name,
        size: file.size,
        data: buffer,
        hash: hash,
        addedAt: Date.now()
      };

      await saveBook(book);
      added++;
    }

    await renderLibrary();

    let message = added + " book" + (added === 1 ? "" : "s") + " added.";

    if (duplicates) {
      message += " " + duplicates +
        " duplicate file" + (duplicates === 1 ? "" : "s") +
        " skipped.";
    }

    setStorageStatus("good", message);
    updateStorageInformation();

  } catch (error) {
    setStorageStatus("bad", "Import failed: " + error.message);
    alert("Something went wrong while importing: " + error.message);
  }
}

async function openBook(bookId) {
  const book = books.find(item => item.id === bookId);
  if (!book) return;

  try {
    currentBook = book;

    if (typeof pdfjsLib === "undefined") {
      throw new Error("The PDF reader could not load. Check your internet connection and reload the app.");
    }

    pdfjsLib.GlobalWorkerOptions.workerSrc =
      "https://cdnjs.cloudflare.com/ajax/libs/pdf.js/3.11.174/pdf.worker.min.js";

    const pdfData = book.data instanceof ArrayBuffer
      ? new Uint8Array(book.data)
      : new Uint8Array(book.data.buffer || book.data);

    pdfDoc = await pdfjsLib.getDocument({ data: pdfData }).promise;

    totalPages = pdfDoc.numPages;

    const savedState = await getReadingState(book.id);

    currentPage = savedState && savedState.page
      ? Math.min(savedState.page, totalPages)
      : 1;

    currentMode = savedState && savedState.mode
      ? savedState.mode
      : "reflow";

    $("readerTitle").textContent = book.name;
    $("reader").classList.remove("hidden");
    $("main").classList.add("hidden");
    $("addBookBtn").classList.add("hidden");
    $("topbar")?.classList.add("hidden");

    setReaderMode(currentMode);
    applySavedAppearance();
    updatePageInfo();

    if (currentMode === "reflow") {
      await renderReflow();
    } else {
      await renderSpread();
    }

    updateBookmarkButton();

  } catch (error) {
    alert("Could not open this PDF: " + error.message);
  }
}

function closeReader() {
  saveReadingState();

  currentBook = null;
  pdfDoc = null;

  $("reader").classList.add("hidden");
  $("main").classList.remove("hidden");
  $("addBookBtn").classList.remove("hidden");

  renderLibrary();
}

function setReaderMode(mode) {
  currentMode = mode;

  $("reflowModeBtn").classList.toggle("active", mode === "reflow");
  $("pdfModeBtn").classList.toggle("active", mode === "pdf");

  $("reflowContent").classList.toggle("hidden", mode !== "reflow");
  $("bookSpread").classList.toggle("hidden", mode !== "pdf");

  saveReadingState();
}

async function renderReflow() {
  if (!pdfDoc) return;

  const container = $("reflowContent");
  container.innerHTML = "";

  for (let pageNumber = 1; pageNumber <= totalPages; pageNumber++) {
    const page = await pdfDoc.getPage(pageNumber);
    const content = await page.getTextContent();

    const pageElement = document.createElement("section");
    pageElement.className = "reflow-page";
    pageElement.dataset.page = pageNumber;

    const heading = document.createElement("div");
    heading.className = "reflow-page-number";
    heading.textContent = "Page " + pageNumber;

    const paragraph = document.createElement("p");

    let lastY = null;
    let text = "";

    content.items.forEach(item => {
      if (!item.str) return;

      const y = item.transform ? item.transform[5] : null;

      if (lastY !== null && y !== null && Math.abs(y - lastY) > 5) {
        text += "\n";
      }

      text += item.str + " ";
      lastY = y;
    });

    paragraph.textContent = text.trim() ||
      "No selectable text found on this page. This may be a scanned PDF.";

    pageElement.appendChild(heading);
    pageElement.appendChild(paragraph);
    container.appendChild(pageElement);
  }

  const target = container.querySelector(
    '[data-page="' + currentPage + '"]'
  );

  if (target) target.scrollIntoView({ block: "start" });

  updatePageInfo();
}

function isLandscape() {
  return window.matchMedia("(orientation: landscape)").matches;
}

async function renderCanvas(pageNumber, canvas) {
  if (!pdfDoc || pageNumber < 1 || pageNumber > totalPages || !canvas) {
    if (canvas) {
      const context = canvas.getContext("2d");
      context.clearRect(0, 0, canvas.width, canvas.height);
    }
    return;
  }

  const page = await pdfDoc.getPage(pageNumber);
  const baseViewport = page.getViewport({ scale: 1 });

  const availableWidth = Math.max(
    200,
    (canvas.parentElement.clientWidth || window.innerWidth) - 24
  );

  const availableHeight = Math.max(
    250,
    window.innerHeight - 180
  );

  const scale = Math.min(
    availableWidth / baseViewport.width,
    availableHeight / baseViewport.height,
    2
  );

  const viewport = page.getViewport({ scale });

  const ratio = window.devicePixelRatio || 1;

  canvas.width = Math.floor(viewport.width * ratio);
  canvas.height = Math.floor(viewport.height * ratio);
  canvas.style.width = viewport.width + "px";
  canvas.style.height = viewport.height + "px";

  const context = canvas.getContext("2d");
  context.setTransform(ratio, 0, 0, ratio, 0, 0);

  await page.render({
    canvasContext: context,
    viewport: viewport
  }).promise;
}

async function renderSpread() {
  if (!pdfDoc) return;

  isDoublePage = isLandscape();

  const leftSlot = $("leftPage");
  const rightSlot = $("rightPage");
  const spread = $("bookSpread");

  spread.classList.toggle("double-mode", isDoublePage);
  spread.classList.toggle("single-mode", !isDoublePage);

  if (isDoublePage) {
    leftSlot.classList.remove("hidden");
    rightSlot.classList.remove("hidden");

    const leftNumber = currentPage % 2 === 0
      ? currentPage
      : currentPage - 1;

    const rightNumber = leftNumber + 1;

    await renderCanvas(leftNumber, $("leftCanvas"));
    await renderCanvas(rightNumber, $("rightCanvas"));
  } else {
    leftSlot.classList.add("hidden");
    rightSlot.classList.remove("hidden");

    await renderCanvas(currentPage, $("rightCanvas"));
  }

  updatePageInfo();
  saveReadingState();
}

function updatePageInfo() {
  const info = $("pageInfo");
  if (!info) return;

  info.textContent = "Page " + currentPage + " of " + totalPages;
}

async function changePage(direction) {
  if (!pdfDoc) return;

  const step = isDoublePage && currentMode === "pdf" ? 2 : 1;

  currentPage = Math.max(
    1,
    Math.min(totalPages, currentPage + direction * step)
  );

  if (currentMode === "reflow") {
    const target = $("reflowContent").querySelector(
      '[data-page="' + currentPage + '"]'
    );

    if (target) target.scrollIntoView({ behavior: "smooth", block: "start" });

    updatePageInfo();
  } else {
    await renderSpread();
    showPageTurn(direction);
  }

  saveReadingState();
  updateBookmarkButton();
}

function showPageTurn(direction) {
  const layer = $("pageTurnLayer");
  if (!layer) return;

  layer.classList.remove("hidden");
  layer.classList.remove("turn-next", "turn-prev");

  void layer.offsetWidth;

  layer.classList.add(direction > 0 ? "turn-next" : "turn-prev");

  setTimeout(() => {
    layer.classList.add("hidden");
    layer.classList.remove("turn-next", "turn-prev");
  }, 450);
}

function applyAppearance() {
  const content = $("reflowContent");
  if (!content) return;

  content.dataset.theme = currentTheme;

  const font = $("fontFamily")?.value || "Georgia";
  const size = $("fontSize")?.value || 18;
  const spacing = $("lineSpacing")?.value || 1.7;
  const width = $("readingWidth")?.value || 760;
  const color = $("customColor")?.value || "#f5f0e6";

  content.style.fontFamily = font;
  content.style.fontSize = size + "px";
  content.style.lineHeight = spacing;
  content.style.maxWidth = width + "px";

  if (currentTheme === "custom") {
    content.style.background = color;
  } else {
    content.style.background = "";
  }

  if ($("fontSizeValue")) {
    $("fontSizeValue").textContent = size;
  }

  document.querySelectorAll(".theme-option").forEach(button => {
    button.classList.toggle(
      "selected",
      button.dataset.theme === currentTheme
    );
  });
}

function applySavedAppearance() {
  try {
    const saved = JSON.parse(localStorage.getItem("readingRoomAppearance") || "{}");

    currentTheme = saved.theme || "light";

    if ($("fontFamily")) $("fontFamily").value = saved.font || "Georgia";
    if ($("fontSize")) $("fontSize").value = saved.size || 18;
    if ($("lineSpacing")) $("lineSpacing").value = saved.spacing || 1.7;
    if ($("readingWidth")) $("readingWidth").value = saved.width || 760;
    if ($("customColor")) $("customColor").value = saved.color || "#f5f0e6";

  } catch (error) {
    currentTheme = "light";
  }

  applyAppearance();
}

function saveAppearance() {
  const appearance = {
    theme: currentTheme,
    font: $("fontFamily")?.value || "Georgia",
    size: $("fontSize")?.value || 18,
    spacing: $("lineSpacing")?.value || 1.7,
    width: $("readingWidth")?.value || 760,
    color: $("customColor")?.value || "#f5f0e6"
  };

  localStorage.setItem(
    "readingRoomAppearance",
    JSON.stringify(appearance)
  );

  applyAppearance();
}

function updateBookmarkButton() {
  if (!$("bookmarkBtn")) return;

  $("bookmarkBtn").textContent = "☆";
  $("bookmarkBtn").title = "Bookmark current page";
}

async function toggleBookmark() {
  if (!currentBook) return;

  const transaction = db.transaction("readingState", "readwrite");
  const store = transaction.objectStore("readingState");
  const request = store.get(currentBook.id);

  request.onsuccess = () => {
    const state = request.result || {
      bookId: currentBook.id,
      page: currentPage,
      mode: currentMode
    };

    state.bookmark = currentPage;
    store.put(state);

    $("bookmarkBtn").textContent = "★";
    $("bookmarkBtn").title = "Bookmarked page " + currentPage;
  };
}

async function goToBookmark() {
  if (!currentBook) return;

  const state = await getReadingState(currentBook.id);

  if (!state || !state.bookmark) {
    alert("You haven't bookmarked a page yet.");
    return;
  }

  currentPage = state.bookmark;

  if (currentMode === "reflow") {
    const target = $("reflowContent").querySelector(
      '[data-page="' + currentPage + '"]'
    );

    if (target) target.scrollIntoView({ behavior: "smooth" });
    updatePageInfo();
  } else {
    await renderSpread();
  }
}

function setupAppearance() {
  listen("appearanceBtn", "click", () => {
    $("appearancePanel").classList.toggle("hidden");
  });

  document.querySelectorAll(".theme-option").forEach(button => {
    button.addEventListener("click", () => {
      currentTheme = button.dataset.theme;
      saveAppearance();
    });
  });

  ["fontFamily", "fontSize", "lineSpacing", "readingWidth", "customColor"]
    .forEach(id => {
      listen(id, "input", saveAppearance);
      listen(id, "change", saveAppearance);
    });
}

function setup() {
  listen("addBookBtn", "click", () => $("fileInput").click());

  listen("fileInput", "change", async event => {
    await importFiles(event.target.files);
    event.target.value = "";
  });

  listen("refreshLibraryBtn", "click", async () => {
    await renderLibrary();
    await updateStorageInformation();
    setStorageStatus("good", "Your Reading Room library has been refreshed.");
  });

  listen("storageInfoBtn", "click", () => {
    alert(
      "Reading Room stores imported PDFs in its own browser storage.\n\n" +
      "When you select a PDF, the app saves a copy in you
