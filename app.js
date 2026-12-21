// READING ROOM — Complete app

const DB_NAME = "leaf-v2-library";
const DB_VERSION = 1;

let db = null;
let books = [];
let currentBook = null;
let pdfDoc = null;
let currentPage = 1;
let totalPages = 1;
let currentMode = "reflow";
let currentTheme = "light";
let resizeTimer;

const $ = id => document.getElementById(id);

function listen(id, event, fn) {
  const el = $(id);
  if (el) el.addEventListener(event, fn);
}

function status(state, message) {
  const s = $("storageStatus");
  const m = $("storageMessage");

  if (s) {
    s.textContent = state === "good" ? "Available" :
      state === "bad" ? "Unavailable" : "Checking...";
    s.className = "storage-status " + state;
  }

  if (m) m.textContent = message;
}

function openDatabase() {
  return new Promise((resolve, reject) => {
    let settled = false;
    const request = indexedDB.open(DB_NAME, DB_VERSION);

    const timeout = setTimeout(() => {
      if (!settled) {
        settled = true;
        reject(new Error("Database opening timed out. Another tab may be blocking access."));
      }
    }, 12000);

    request.onupgradeneeded = event => {
      const database = event.target.result;

      if (!database.objectStoreNames.contains("books")) {
        database.createObjectStore("books", { keyPath: "id" });
      }

      if (!database.objectStoreNames.contains("readingState")) {
        database.createObjectStore("readingState", { keyPath: "bookId" });
      }
    };

    request.onblocked = () => {
      status("bad", "Database access is blocked by another open Reading Room tab. Close other tabs and reload.");
    };

    request.onerror = () => {
      if (settled) return;
      settled = true;
      clearTimeout(timeout);
      reject(request.error || new Error("Could not open database."));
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
    const tx = db.transaction("books", "readonly");
    const request = tx.objectStore("books").getAll();

    request.onsuccess = () => resolve(request.result || []);
    request.onerror = () => reject(request.error);
  });
}

function saveBook(book) {
  return new Promise((resolve, reject) => {
    const tx = db.transaction("books", "readwrite");
    tx.objectStore("books").put(book);
    tx.oncomplete = resolve;
    tx.onerror = () => reject(tx.error);
    tx.onabort = () => reject(tx.error);
  });
}

function deleteBookData(id) {
  return new Promise((resolve, reject) => {
    const tx = db.transaction(["books", "readingState"], "readwrite");
    tx.objectStore("books").delete(id);
    tx.objectStore("readingState").delete(id);
    tx.oncomplete = resolve;
    tx.onerror = () => reject(tx.error);
    tx.onabort = () => reject(tx.error);
  });
}

function getState(id) {
  return new Promise(resolve => {
    const tx = db.transaction("readingState", "readonly");
    const request = tx.objectStore("readingState").get(id);
    request.onsuccess = () => resolve(request.result || null);
    request.onerror = () => resolve(null);
  });
}

function saveState() {
  if (!db || !currentBook) return;

  const tx = db.transaction("readingState", "readwrite");
  tx.objectStore("readingState").put({
    bookId: currentBook.id,
    page: currentPage,
    mode: currentMode
  });
}

function sizeText(bytes) {
  return bytes >= 1048576
    ? (bytes / 1048576).toFixed(1) + " MB"
    : Math.round(bytes / 1024) + " KB";
}

async function storageInfo() {
  if (!navigator.storage?.estimate) return;

  try {
    const estimate = await navigator.storage.estimate();
    if (estimate.usage != null) {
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
  if (!confirm('Delete "' + book.name + '" from Reading Room?')) return;

  try {
    await deleteBookData(book.id);
    await renderLibrary();
    status("good", "Book deleted from your library.");
    storageInfo();
  } catch (error) {
    alert("Could not delete book: " + error.message);
  }
}

async function hashFile(buffer) {
  if (!crypto.subtle) return null;

  const result = await crypto.subtle.digest("SHA-256", buffer);

  return Array.from(new Uint8Array(result))
    .map(x => x.toString(16).padStart(2, "0"))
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

async function openBook(id) {
  const book = books.find(item => item.id === id);
  if (!book) return;

  try {
    if (!window.pdfjsLib) {
      throw new Error("PDF reader could not load. Check your internet connection.");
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

    setMode(currentMode);
    applyAppearance();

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

function setMode(mode) {
  currentMode = mode;

  $("reflowModeBtn").classList.toggle("active", mode === "reflow");
  $("pdfModeBtn").classList.toggle("active", mode === "pdf");

  $("reflowContent").classList.toggle("hidden", mode !== "reflow");
  $("bookSpread").classList.toggle("hidden", mode !== "pdf");

  saveState();
}

async function renderReflow() {
  const container = $("reflowContent");
  container.innerHTML = "";

  for (let n = 1; n <= totalPages; n++) {
    const page = await pdfDoc.getPage(n);
    const content = await page.getTextContent();

    const section = document.createElement("section");
    section.className = "reflow-page";
    section.dataset.page = n;

    const heading = document.createElement("div");
    heading.className = "reflow-page-number";
    heading.textContent = "Page " + n;

    const paragraph = document.createElement("p");
    paragraph.textContent = content.items
      .map(item => item.str)
      .join(" ") || "No selectable text found on this page.";

    section.append(heading, paragraph);
    container.appendChild(section);
  }

  const target = container.querySelector('[data-page="' + currentPage + '"]');
  target?.scrollIntoView({ block: "start" });
  updatePageInfo();
}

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

  await page.render({ canvasContext: context, viewport }).promise;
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
      ? currentPage : currentPage - 1;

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

function updatePageInfo() {
  $("pageInfo").textContent =
    "Page " + currentPage + " of " + totalPages;
}

async function changePage(direction) {
  if (!pdfDoc) return;

  const double = currentMode === "pdf" &&
    window.matchMedia("(orientation: landscape)").matches;

  currentPage = Math.max(1, Math.min(
    totalPages,
    currentPage + direction * (double ? 2 : 1)
  ));

  if (currentMode === "reflow") {
    $("reflowContent")
      .querySelector('[data-page="' + currentPage + '"]')
      ?.scrollIntoView({ behavior: "smooth" });
    updatePageInfo();
  } else {
    await renderSpread();

    const layer = $("pageTurnLayer");
    layer.classList.remove("hidden");
    layer.classList.remove("turn-next", "turn-prev");
    void layer.offsetWidth;
    layer.classList.add(direction > 0 ? "turn-next" : "turn-prev");

    setTimeout(() => {
      layer.classList.add("hidden");
      layer.classList.remove("turn-next", "turn-prev");
    }, 450);
  }

  saveState();
}

function applyAppearance() {
  const content = $("reflowContent");
  if (!content) return;

  content.dataset.theme = currentTheme;
  content.style.fontFamily = $("fontFamily").value;
  content.style.fontSize = $("fontSize").value + "px";
  content.style.lineHeight = $("lineSpacing").value;
  content.style.maxWidth = $("readingWidth").value + "px";

  $("fontSizeValue").textContent = $("fontSize").value;

  document.querySelectorAll(".theme-option").forEach(button => {
    button.classList.toggle(
      "selected",
      button.dataset.theme === currentTheme
    );
  });
}

function saveAppearance() {
  const values = {
    theme: currentTheme,
    font: $("fontFamily").value,
    size: $("fontSize").value,
    spacing: $("lineSpacing").value,
    width: $("readingWidth").value
  };

  localStorage.setItem("readingRoomAppearance", JSON.stringify(values));
  applyAppearance();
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
  } catch (error) {
    currentTheme = "light";
  }

  applyAppearance();
}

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
      "Websites cannot request unrestricted access to your phone's storage " +
      "or provide native allow-once/always permissions."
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
    setMode("pdf");
    await renderSpread();
  });

  listen("appearanceBtn", "click", () => {
    $("appearancePanel").classList.toggle("hidden");
  });

  listen("fullscreenBtn", "click", () => {
    if (!document.fullscreenElement) {
      $("reader").requestFullscreen?.();
    } else {
      document.exitFullscreen?.();
    }
  });

  listen("themeBtn", "click", () => {
    document.body.classList.toggle("alternate-theme");
  });

  document.querySelectorAll(".theme-option").forEach(button => {
    button.addEventListener("click", () => {
      currentTheme = button.dataset.theme;
      saveAppearance();
    });
  });

  ["fontFamily", "fontSize", "lineSpacing", "readingWidth"]
    .forEach(id => {
      listen(id, "input", saveAppearance);
      listen(id, "change", saveAppearance);
    });

  const stage = $("pageStage");

  let startX = 0;
  let startY = 0;

  if (stage) {
    stage.addEventListener("touchstart", event => {
      startX = event.changedTouches[0].screenX;
      startY = event.changedTouches[0].screenY;
    }, { passive: true });

    stage.addEventListener("touchend", event => {
      const dx = event.changedTouches[0].screenX - startX;
      const dy = event.changedTouches[0].screenY - startY;

      if (Math.abs(dx) > 60 && Math.abs(dx) > Math.abs(dy) * 1.2) {
        changePage(dx < 0 ? 1 : -1);
      }
    }, { passive: true });
  }

  window.addEventListener("resize", () => {
    clearTimeout(resizeTimer);
    resizeTimer = setTimeout(() => {
      if (currentBook && currentMode === "pdf") renderSpread();
    }, 300);
  });
}

async function start() {
  setup();
  status("checking", "Connecting to your saved library...");

  try {
    await openDatabase();
    await renderLibrary();

    status("good", "Your Reading Room library is connected and ready.");
    storageInfo();

  } catch (error) {
    status("bad", "Library connection failed: " + error.message);

    $("bookList").innerHTML = `
      <div class="empty-state">
        <h3>Library connection failed</h3>
        <p>${error.message}</p>
        <p>Your saved books have not been intentionally deleted.</p>
      </div>`;
  }
}

start();
