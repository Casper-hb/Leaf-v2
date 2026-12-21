// READING ROOM — Continuous Reflow Reader

const DB_NAME = "leaf-v2-library";
const DB_VERSION = 1;

let db = null;
let books = [];
let currentBook = null;
let pdfDoc = null;

let currentPage = 1;
let totalPages = 1;
let reflowPageCount = 1;

let currentMode = "reflow";
let currentTheme = "light";
let resizeTimer = null;
let renderingReflow = false;

const $ = id => document.getElementById(id);

function listen(id, event, fn) {
  const element = $(id);
  if (element) element.addEventListener(event, fn);
}

function status(state, message) {
  const indicator = $("storageStatus");
  const text = $("storageMessage");

  if (indicator) {
    indicator.textContent =
      state === "good" ? "Available" :
      state === "bad" ? "Unavailable" :
      "Checking...";

    indicator.className = "storage-status " + state;
  }

  if (text) text.textContent = message;
}

// DATABASE — KEEP THE EXISTING LIBRARY

function openDatabase() {
  return new Promise((resolve, reject) => {
    let settled = false;
    const request = indexedDB.open(DB_NAME, DB_VERSION);

    const timeout = setTimeout(() => {
      if (!settled) {
        settled = true;
        reject(new Error("Database opening timed out."));
      }
    }, 12000);

    request.onupgradeneeded = event => {
      const database = event.target.result;

      if (!database.objectStoreNames.contains("books")) {
        database.createObjectStore("books", { keyPath: "id" });
      }

      if (!database.objectStoreNames.contains("readingState")) {
        database.createObjectStore("readingState", {
          keyPath: "bookId"
        });
      }
    };

    request.onblocked = () => {
      status("bad", "Close other Reading Room tabs and reload.");
    };

    request.onerror = () => {
      if (settled) return;
      settled = true;
      clearTimeout(timeout);
      reject(request.error);
    };

    request.onsuccess = () => {
      if (settled) {
        request.result.close();
        return;
      }

      settled = true;
      clearTimeout(timeout);
      db = request.result;
      db.onversionchange = () => db.close();
      resolve(db);
    };
  });
}

function getAllBooks() {
  return new Promise((resolve, reject) => {
    const request = db.transaction("books", "readonly")
      .objectStore("books").getAll();

    request.onsuccess = () => resolve(request.result || []);
    request.onerror = () => reject(request.error);
  });
}

function saveBook(book) {
  return new Promise((resolve, reject) => {
    const transaction = db.transaction("books", "readwrite");
    transaction.objectStore("books").put(book);
    transaction.oncomplete = resolve;
    transaction.onerror = () => reject(transaction.error);
    transaction.onabort = () => reject(transaction.error);
  });
}

function deleteBookData(id) {
  return new Promise((resolve, reject) => {
    const transaction = db.transaction(
      ["books", "readingState"],
      "readwrite"
    );

    transaction.objectStore("books").delete(id);
    transaction.objectStore("readingState").delete(id);

    transaction.oncomplete = resolve;
    transaction.onerror = () => reject(transaction.error);
    transaction.onabort = () => reject(transaction.error);
  });
}

function getState(id) {
  return new Promise(resolve => {
    const request = db.transaction("readingState", "readonly")
      .objectStore("readingState").get(id);

    request.onsuccess = () => resolve(request.result || null);
    request.onerror = () => resolve(null);
  });
}

function saveState() {
  if (!db || !currentBook) return;

  try {
    const transaction = db.transaction("readingState", "readwrite");

    transaction.objectStore("readingState").put({
      bookId: currentBook.id,
      page: currentPage,
      mode: currentMode
    });
  } catch (error) {
    console.warn("Reading position could not be saved:", error);
  }
}

// LIBRARY

function sizeText(bytes) {
  return bytes >= 1048576
    ? (bytes / 1048576).toFixed(1) + " MB"
    : Math.round(bytes / 1024) + " KB";
}

async function storageInfo() {
  if (!navigator.storage?.estimate) return;

  try {
    const estimate = await navigator.storage.estimate();

    if (estimate.usage != null && $("storageMessage")) {
      $("storageMessage").textContent =
        "Library accessible. Browser storage used: " +
        sizeText(estimate.usage) + ".";
    }
  } catch (error) {}
}

async function renderLibrary() {
  if (!db) throw new Error("Database is not connected.");

  const list = $("bookList");
  books = await getAllBooks();

  books.sort((a, b) => (b.addedAt || 0) - (a.addedAt || 0));

  $("bookCount").textContent =
    books.length + (books.length === 1 ? " book" : " books");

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

  books.forEach(book => {
    const card = document.createElement("article");
    card.className = "book-card";

    const details = document.createElement("div");
    details.className = "book-details";

    const title = document.createElement("h3");
    title.textContent = book.name || "Untitled PDF";

    const meta = document.createElement("p");
    meta.textContent = sizeText(book.size || 0) + " · PDF";

    details.append(title, meta);

    const actions = document.createElement("div");
    actions.className = "book-actions";

    const open = document.createElement("button");
    open.className = "open-book";
    open.textContent = "Read";
    open.onclick = () => openBook(book.id);

    const remove = document.createElement("button");
    remove.className = "delete-book";
    remove.textContent = "Delete";
    remove.onclick = () => deleteBook(book);

    actions.append(open, remove);
    card.append(details, actions);
    list.appendChild(card);
  });
}

async function deleteBook(book) {
  if (!confirm('Delete "' + book.name + '" from Reading Room?')) {
    return;
  }

  try {
    await deleteBookData(book.id);
    await renderLibrary();
    status("good", "Book deleted from your library.");
    storageInfo();
  } catch (error) {
    alert("Could not delete book: " + error.message);
  }
}

// IMPORT AND DUPLICATE CHECKING

async function hashFile(buffer) {
  if (!crypto.subtle) return null;

  const result = await crypto.subtle.digest("SHA-256", buffer);

  return Array.from(new Uint8Array(result))
    .map(value => value.toString(16).padStart(2, "0"))
    .join("");
}

async function importFiles(fileList) {
  const files = Array.from(fileList || []).filter(file =>
    file.name.toLowerCase().endsWith(".pdf")
  );

  if (!files.length) return;

  let added = 0;
  let skipped = 0;

  status("checking", "Importing selected books...");

  try {
    for (const file of files) {
      const data = await file.arrayBuffer();
      const hash = await hashFile(data);

      let duplicate = false;

      for (const old of books) {
        let oldHash = old.hash;

        if (!oldHash && old.data && hash) {
          const oldData = old.data instanceof ArrayBuffer
            ? old.data
            : old.data.buffer.slice(
                old.data.byteOffset,
                old.data.byteOffset + old.data.byteLength
              );

          oldHash = await hashFile(oldData);

          if (oldHash) {
            old.hash = oldHash;
            await saveBook(old);
          }
        }

        if (hash && oldHash === hash) {
          duplicate = true;
          break;
        }

        if (!hash && old.name === file.name &&
            old.size === file.size) {
          duplicate = true;
          break;
        }
      }

      if (duplicate) {
        skipped++;
        continue;
      }

      const book = {
        id: crypto.randomUUID
          ? crypto.randomUUID()
          : Date.now() + "-" + Math.random(),
        name: file.name,
        size: file.size,
        data,
        hash,
        addedAt: Date.now()
      };

      await saveBook(book);
      books.push(book);
      added++;
    }

    await renderLibrary();

    status("good", added + " book(s) added. " +
      skipped + " duplicate(s) skipped.");

    storageInfo();

  } catch (error) {
    status("bad", "Import failed: " + error.message);
    alert("Import failed: " + error.message);
  }
}

// OPENING A BOOK

async function openBook(id) {
  const book = books.find(item => item.id === id);
  if (!book) return;

  try {
    if (!window.pdfjsLib) {
      throw new Error("PDF reader could not load. Check your connection.");
    }

    currentBook = book;

    pdfjsLib.GlobalWorkerOptions.workerSrc =
      "https://cdnjs.cloudflare.com/ajax/libs/pdf.js/3.11.174/pdf.worker.min.js";

    const data = book.data instanceof ArrayBuffer
      ? new Uint8Array(book.data)
      : new Uint8Array(book.data.buffer || book.data);

    pdfDoc = await pdfjsLib.getDocument({ data }).promise;
    totalPages = pdfDoc.numPages;

    const saved = await getState(id);

    currentPage = saved?.page || 1;
    currentMode = saved?.mode || "reflow";

    $("readerTitle").textContent = book.name;
    $("reader").classList.remove("hidden");
    $("main").classList.add("hidden");
    $("addBookBtn").classList.add("hidden");

    loadAppearance();
    setMode(currentMode);

    if (currentMode === "reflow") {
      await renderReflow();
    } else {
      await renderSpread();
    }

  } catch (error) {
    alert("Could not open PDF: " + error.message);
  }
}

function closeReader() {
  saveState();

  currentBook = null;
  pdfDoc = null;

  $("reader").classList.add("hidden");
  $("main").classList.remove("hidden");
  $("addBookBtn").classList.remove("hidden");

  renderLibrary();
}

// READING MODE

function setMode(mode) {
  currentMode = mode;

  $("reflowModeBtn").classList.toggle("active", mode === "reflow");
  $("pdfModeBtn").classList.toggle("active", mode === "pdf");

  $("reflowContent").classList.toggle("hidden", mode !== "reflow");
  $("bookSpread").classList.toggle("hidden", mode !== "pdf");

  saveState();
}


 // NEW CONTINUOUS REFLOW ENGINE

async function renderReflow() {
  if (!pdfDoc || renderingReflow) return;

  renderingReflow = true;

  const container = $("reflowContent");
  container.innerHTML = "";

  try {
    const paragraphs = [];

    // Extract text from every PDF page.
    // Do not preserve the original page boundaries.

    for (let number = 1; number <= totalPages; number++) {
      const page = await pdfDoc.getPage(number);
      const content = await page.getTextContent();

      let lines = [];
      let line = "";

      for (const item of content.items) {
        if (!item.str) continue;

        line += item.str;

        if (item.hasEOL) {
          if (line.trim()) lines.push(line.trim());
          line = "";
        }
      }

      if (line.trim()) lines.push(line.trim());

      if (lines.length) {
        paragraphs.push(lines.join(" "));
      }
    }

    if (!paragraphs.length) {
      container.textContent =
        "This PDF has no selectable text. It may be scanned.";
      return;
    }

    const bookText = document.createElement("div");
    bookText.className = "reflow-book-text";

    paragraphs.forEach(text => {
      const paragraph = document.createElement("p");
      paragraph.textContent = text;
      bookText.appendChild(paragraph);
    });

    container.appendChild(bookText);

    container.style.display = "block";
    container.style.boxSizing = "border-box";
    container.style.overflowX = "auto";
    container.style.overflowY = "hidden";
    container.style.padding = "28px 30px";
    container.style.columnFill = "auto";
    container.style.columnGap = "0px";
    container.style.columnRule = "none";
    container.style.scrollBehavior = "smooth";

    bookText.style.boxSizing = "border-box";
    bookText.style.margin = "0";
    bookText.style.padding = "0";
    bookText.style.width = "auto";
    bookText.style.maxWidth = "none";

    applyAppearance();

    await new Promise(resolve => setTimeout(resolve, 100));

    configureReflowColumns();
    measureReflowPages();

    currentPage = Math.max(
      1,
      Math.min(currentPage, reflowPageCount)
    );

    goToReflowPage(currentPage, false);
    updatePageInfo();

  } catch (error) {
    console.error("Reflow error:", error);
    container.textContent = "Unable to display this PDF as a reflowable book.";
  } finally {
    renderingReflow = false;
  }
}

function configureReflowColumns() {
  const container = $("reflowContent");

  const pageWidth = Math.max(240, container.clientWidth);
  const pageHeight = Math.max(300, container.clientHeight);

  container.style.height = pageHeight + "px";
  container.style.columnWidth = pageWidth + "px";
  container.style.columnGap = "0px";

  const bookText = container.querySelector(".reflow-book-text");

  if (bookText) {
    bookText.style.textAlign = "justify";
    bookText.style.textAlignLast = "left";
    bookText.style.hyphens = "auto";
    bookText.style.wordBreak = "normal";
  }

  container.style.columnFill = "auto";
}

function measureReflowPages() {
  const container = $("reflowContent");
  const width = Math.max(1, container.clientWidth);

  reflowPageCount = Math.max(
    1,
    Math.ceil(container.scrollWidth / width)
  );

  updatePageInfo();
}

function goToReflowPage(page, smooth = true) {
  const container = $("reflowContent");
  const width = Math.max(1, container.clientWidth);

  container.scrollTo({
    left: (page - 1) * width,
    top: 0,
    behavior: smooth ? "smooth" : "auto"
  });
}

function updateReflowPosition() {
  if (currentMode !== "reflow") return;

  const container = $("reflowContent");
  const width = Math.max(1, container.clientWidth);

  currentPage = Math.max(
    1,
    Math.min(
      reflowPageCount,
      Math.round(container.scrollLeft / width) + 1
    )
  );

  updatePageInfo();
  saveState();
}

// ORIGINAL PDF MODE

async function renderCanvas(number, canvas) {
  const context = canvas.getContext("2d");

  if (number < 1 || number > totalPages) {
    canvas.width = 1;
    canvas.height = 1;
    return;
  }

  const page = await pdfDoc.getPage(number);
  const base = page.getViewport({ scale: 1 });

  const width = Math.max(200, canvas.parentElement.clientWidth - 24);
  const height = Math.max(250, window.innerHeight - 180);

  const scale = Math.min(width / base.width, height / base.height, 2);
  const viewport = page.getViewport({ scale });
  const ratio = window.devicePixelRatio || 1;

  canvas.width = viewport.width * ratio;
  canvas.height = viewport.height * ratio;

  canvas.style.width = viewport.width + "px";
  canvas.style.height = viewport.height + "px";

  context.setTransform(ratio, 0, 0, ratio, 0, 0);

  await page.render({
    canvasContext: context,
    viewport
  }).promise;
}

async function renderSpread() {
  if (!pdfDoc) return;

  const double = window.matchMedia("(orientation: landscape)").matches;

  $("bookSpread").classList.toggle("double-mode", double);
  $("bookSpread").classList.toggle("single-mode", !double);

  if (double) {
    $("leftPage").classList.remove("hidden");
    $("rightPage").classList.remove("hidden");

    const left = currentPage % 2 === 0
      ? currentPage
      : currentPage - 1;

    await renderCanvas(left, $("leftCanvas"));
    await renderCanvas(left + 1, $("rightCanvas"));

  } else {
    $("leftPage").classList.add("hidden");
    $("rightPage").classList.remove("hidden");

    await renderCanvas(currentPage, $("rightCanvas"));
  }

  updatePageInfo();
  saveState();
}

// PAGE NAVIGATION

function updatePageInfo() {
  const total = currentMode === "reflow"
    ? reflowPageCount
    : totalPages;

  $("pageInfo").textContent =
    "Page " + currentPage + " of " + total;
}

async function changePage(direction) {
  if (!pdfDoc) return;

  if (currentMode === "reflow") {
    currentPage = Math.max(
      1,
      Math.min(reflowPageCount, currentPage + direction)
    );

    goToReflowPage(currentPage);
    updatePageInfo();
    saveState();
    return;
  }

  const double = window.matchMedia("(orientation: landscape)").matches;

  currentPage = Math.max(
    1,
    Math.min(
      totalPages,
      currentPage + direction * (double ? 2 : 1)
    )
  );

  await renderSpread();

  const layer = $("pageTurnLayer");

  if (layer) {
    layer.classList.remove("hidden");
    layer.classList.remove("turn-next", "turn-previous");

    void layer.offsetWidth;

    layer.classList.add(
      direction > 0 ? "turn-next" : "turn-previous"
    );

    setTimeout(() => {
      layer.classList.add("hidden");
      layer.classList.remove("turn-next", "turn-previous");
    }, 650);
  }

  saveState();
}

// APPEARANCE

function applyAppearance() {
  const content = $("reflowContent");
  if (!content) return;

  const font = $("fontFamily").value;
  const size = $("fontSize").value;
  const spacing = $("lineSpacing").value;
  const width = $("readingWidth").value;

  content.style.fontFamily = font;
  content.style.fontSize = size + "px";
  content.style.lineHeight = spacing;

  const bookText = content.querySelector(".reflow-book-text");

  if (bookText) {
    bookText.style.maxWidth = "none";
    bookText.style.width = "auto";
  }

  $("fontSizeValue").textContent = size;

  const reader = $("reader");

  reader.classList.remove(
    "theme-light",
    "theme-sepia",
    "theme-dark",
    "theme-mint"
  );

  reader.classList.add("theme-" + currentTheme);

  document.querySelectorAll(".theme-option").forEach(button => {
    button.classList.toggle(
      "active",
      button.dataset.theme === currentTheme
    );
  });

  content.style.setProperty("--reading-width", width + "px");

  const custom = $("customColor").value;

  if (currentTheme === "light" && custom) {
    content.style.backgroundColor = custom;
  } else {
    content.style.backgroundColor = "";
  }

  configureReflowColumns();
}

function saveAppearance() {
  const values = {
    theme: currentTheme,
    font: $("fontFamily").value,
    size: $("fontSize").value,
    spacing: $("lineSpacing").value,
    width: $("readingWidth").value,
    color: $("customColor").value
  };

  localStorage.setItem(
    "readingRoomAppearance",
    JSON.stringify(values)
  );

  applyAppearance();

  if (currentBook && currentMode === "reflow") {
    const oldPage = currentPage;

    setTimeout(() => {
      measureReflowPages();
      currentPage = Math.min(oldPage, reflowPageCount);
      goToReflowPage(currentPage, false);
      updatePageInfo();
    }, 80);
  }
}

function loadAppearance() {
  try {
    const saved = JSON.parse(
      localStorage.getItem("readingRoomAppearance") || "{}"
    );

    currentTheme = saved.theme || "light";
    $("fontFamily").value = saved.font || "Georgia";
    $("fontSize").value = saved.size || 18;
    $("lineSpacing").value = saved.spacing || 1.7;
    $("readingWidth").value = saved.width || 760;
    $("customColor").value = saved.color || "#f5f0e6";

  } catch (error) {
    currentTheme = "light";
  }

  applyAppearance();
}

// CONTROLS

function setup() {
  listen("addBookBtn", "click", () => $("fileInput").click());

  listen("fileInput", "change", async event => {
    await importFiles(event.target.files);
    event.target.value = "";
  });

  listen("refreshLibraryBtn", "click", async () => {
    try {
      await renderLibrary();
      status("good", "Library refreshed.");
      storageInfo();
    } catch (error) {
      status("bad", error.message);
    }
  });

  listen("storageInfoBtn", "click", () => {
    alert(
      "Reading Room saves imported PDFs in its own browser storage.\n\n" +
      "You select each original file through the browser file picker. " +
      "After importing, Reading Room keeps its own saved copy.\n\n" +
      "Websites cannot request unrestricted access to your phone's " +
      "storage or provide native allow-once/always permissions."
    );
  });

  listen("backBtn", "click", closeReader);

  listen("prevPage", "click", () => changePage(-1));
  listen("nextPage", "click", () => changePage(1));

  listen("reflowModeBtn", "click", async () => {
    setMode("reflow");
    await renderReflow();
  });

  listen("pdfModeBtn", "click", async () => {
