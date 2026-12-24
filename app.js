import { initializeApp } from "https://www.gstatic.com/firebasejs/10.12.5/firebase-app.js";
import {
  getDatabase,
  ref,
  set,
  onValue
} from "https://www.gstatic.com/firebasejs/10.12.5/firebase-database.js";

// =========================================================================
// 1. CONFIGURAÇÃO DO FIREBASE E WHATSAPP
// =========================================================================
const WHATSAPP_NUMBER = "559193333302"; // Ajuste aqui se precisar adicionar o 9º dígito

const firebaseConfig = {
  apiKey: "AIzaSyDAJPsbGcKxmReCyhZZSZlouLVJWCxThFc",
  authDomain: "casadogaleto-8c687.firebaseapp.com",
  databaseURL: "https://casadogaleto-8c687-default-rtdb.firebaseio.com/",
  projectId: "casadogaleto-8c687",
  storageBucket: "casadogaleto-8c687.firebasestorage.app",
  messagingSenderId: "831050937854",
  appId: "1:831050937854:web:364542c9a664bcacc7fcaf",
  measurementId: "G-N7W2NX95XE"
};

const USE_FIREBASE = Boolean(firebaseConfig.apiKey && firebaseConfig.databaseURL);
let db = null;

if (USE_FIREBASE) {
  const app = initializeApp(firebaseConfig);
  db = getDatabase(app);
}

// =========================================================================
// 2. ESTADO GLOBAL DA APLICAÇÃO
// =========================================================================
const STORAGE_KEY = "casa_do_galeto_db_v1";

let state = {
  collaborators: [],      // [{ id, name, role }]
  menu: [],               // [{ id, name, price, category, image }]
  orders: [],             // [{ id, attendantName, clientName, items: [{productId, name, price, qty}], status: 'ativo'|'pagamento', createdAt }]
  reports: {}             // { 'YYYY-MM-DD': { openOrders: [...], closedShifts: [{ closedAt, total, itemsSummary }] } }
};

let currentAttendant = null;       // Colaborador selecionado na Página 01
let p3Mode = "menu";               // 'menu' | 'new-order' | 'edit-order'
let editingOrderId = null;
let cart = {};                     // { [productId]: qty }
let activeCategory = "todos";
let selectedDate = getLocalDateStr();
let tempImageBase64 = "";
let confirmCallback = null;

// =========================================================================
// 3. PERSISTÊNCIA (FIREBASE + FALLBACK LOCALSTORAGE)
// =========================================================================
function saveState() {
  if (USE_FIREBASE && db) {
    set(ref(db, "casaDoGaleto"), state).catch((err) => {
      console.error("Erro ao salvar no Firebase:", err);
      alert("Erro ao sincronizar com o Firebase. Verifique sua conexão e regras do banco.");
    });
  } else {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(state));
    renderAll();
  }
}

function initData() {
  const syncStatusEl = document.getElementById("sync-status");

  if (USE_FIREBASE && db) {
    syncStatusEl.textContent = "Conectado ao Firebase (Tempo Real)";
    onValue(ref(db, "casaDoGaleto"), (snapshot) => {
      const data = snapshot.val();
      state = {
        collaborators: data?.collaborators ? Object.values(data.collaborators) : [],
        menu: data?.menu ? Object.values(data.menu) : [],
        orders: data?.orders ? Object.values(data.orders) : [],
        reports: data?.reports || {}
      };
      renderAll();
    });
  } else {
    syncStatusEl.textContent = "Modo Local (pronto para conectar ao Firebase)";
    const saved = localStorage.getItem(STORAGE_KEY);
    if (saved) {
      try {
        state = { ...state, ...JSON.parse(saved) };
      } catch {
        // mantém estado inicial
      }
    }
    renderAll();
  }
}

// =========================================================================
// 4. UTILITÁRIOS
// =========================================================================
function uid() {
  return Date.now().toString(36) + Math.random().toString(36).slice(2, 7);
}

function formatMoney(val) {
  return Number(val || 0).toLocaleString("pt-BR", {
    style: "currency",
    currency: "BRL"
  });
}

function escapeHtml(str = "") {
  return String(str)
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
}

function getLocalDateStr(dateObj = new Date()) {
  const y = dateObj.getFullYear();
  const m = String(dateObj.getMonth() + 1).padStart(2, "0");
  const d = String(dateObj.getDate()).padStart(2, "0");
  return `${y}-${m}-${d}`;
}

function shiftDateStr(dateStr, deltaDays) {
  const [y, m, d] = dateStr.split("-").map(Number);
  const dt = new Date(y, m - 1, d + deltaDays);
  return getLocalDateStr(dt);
}

function formatDateLabel(dateStr) {
  if (dateStr === getLocalDateStr()) return "HOJE";
  const [y, m, d] = dateStr.split("-");
  return `${d}/${m}/${y}`;
}

function calcOrderTotal(items = []) {
  return items.reduce((sum, item) => sum + Number(item.price) * Number(item.qty), 0);
}

function showPage(pageNum) {
  document.querySelectorAll(".page").forEach((el) => el.classList.remove("active"));
  document.getElementById(`page-${pageNum}`).classList.add("active");

  const pill = document.getElementById("topbar-attendant");
  if (currentAttendant && pageNum !== 1) {
    pill.textContent = `${currentAttendant.name} (${currentAttendant.role})`;
    pill.classList.remove("hidden");
  } else {
    pill.classList.add("hidden");
  }
  window.scrollTo({ top: 0, behavior: "smooth" });
}

// Comprime imagem do dispositivo para salvar no Realtime Database sem precisar do Storage
function compressImage(file, maxSize = 240) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = (e) => {
      const img = new Image();
      img.onload = () => {
        const canvas = document.createElement("canvas");
        let { width, height } = img;
        if (width > height && width > maxSize) {
          height = Math.round((height * maxSize) / width);
          width = maxSize;
        } else if (height > maxSize) {
          width = Math.round((width * maxSize) / height);
          height = maxSize;
        }
        canvas.width = width;
        canvas.height = height;
        canvas.getContext("2d").drawImage(img, 0, 0, width, height);
        resolve(canvas.toDataURL("image/jpeg", 0.72));
      };
      img.onerror = reject;
      img.src = e.target.result;
    };
    reader.onerror = reject;
    reader.readAsDataURL(file);
  });
}

// =========================================================================
// 5. RENDERIZAÇÃO DAS 4 PÁGINAS
// =========================================================================
function renderAll() {
  renderPage1();
  renderPage2();
  renderPage3();
  renderPage4();
}

// ---------- PÁGINA 01 (Itens 01 e 02) ----------
function renderPage1() {
  const list = document.getElementById("collaborators-list");
  if (!state.collaborators.length) {
    list.innerHTML = `<div class="empty-state">Nenhum colaborador cadastrado. Clique em <strong>+ Adicionar colaborador</strong>.</div>`;
    return;
  }

  list.innerHTML = state.collaborators
    .map(
      (c) => `
      <div class="collab-card" data-id="${c.id}">
        <div>
          <strong>${escapeHtml(c.name)}</strong>
          <span>${escapeHtml(c.role)}</span>
        </div>
        <div style="display:flex; align-items:center; gap:10px;">
          <button class="btn btn-sm btn-primary" data-del-collab="${c.id}">Excluir</button>
          <span style="font-weight:800; color:var(--blue)">Entrar →</span>
        </div>
      </div>
    `
    )
    .join("");

  list.querySelectorAll(".collab-card").forEach((card) => {
    card.addEventListener("click", () => {
      currentAttendant = state.collaborators.find((c) => c.id === card.dataset.id);
      showPage(2);
    });
  });

  list.querySelectorAll("[data-del-collab]").forEach((btn) => {
    btn.addEventListener("click", (e) => {
      e.stopPropagation(); // Impede de entrar no cartão ao clicar em Excluir
      const collab = state.collaborators.find((c) => c.id === btn.dataset.delCollab);
      if (!collab) return;
      openConfirmModal(
        "Excluir colaborador",
        `Tem certeza que deseja excluir "${collab.name}"?`,
        () => {
          state.collaborators = state.collaborators.filter((c) => c.id !== collab.id);
          saveState();
        }
      );
    });
  });
}

// ---------- PÁGINA 02 (Itens 03 a 12) ----------
function renderPage2() {
  const activeList = document.getElementById("active-orders-list");
  const paymentList = document.getElementById("payment-orders-list");

  const activeOrders = state.orders.filter((o) => o.status === "ativo");
  const paymentOrders = state.orders.filter((o) => o.status === "pagamento");

  activeList.innerHTML = activeOrders.length
    ? activeOrders.map((o) => buildOrderHtml(o, false)).join("")
    : `<div class="empty-state">Nenhum pedido ativo no momento.</div>`;

  paymentList.innerHTML = paymentOrders.length
    ? paymentOrders.map((o) => buildOrderHtml(o, true)).join("")
    : `<div class="empty-state">Nenhum pedido na área de pagamento.</div>`;

  // Eventos dos botões laterais (Itens 07, 08, 11 e 12)
  document.querySelectorAll("[data-action='edit-order']").forEach((btn) => {
    btn.addEventListener("click", () => openOrderInPage3(btn.dataset.id));
  });

  document.querySelectorAll("[data-action='to-payment']").forEach((btn) => {
    btn.addEventListener("click", () => moveOrderToPayment(btn.dataset.id));
  });

  document.querySelectorAll("[data-action='finalize-order']").forEach((btn) => {
    btn.addEventListener("click", () => finalizeOrder(btn.dataset.id));
  });
}

function buildOrderHtml(order, isPayment) {
  const total = calcOrderTotal(order.items);
  const itemsHtml = (order.items || [])
    .map(
      (i) => `
      <li>
        <span>${i.qty}x ${escapeHtml(i.name)}</span>
        <strong>${formatMoney(i.price * i.qty)}</strong>
      </li>
    `
    )
    .join("");

  const sideButtons = isPayment
    ? `
      <button class="btn btn-accent" data-action="edit-order" data-id="${order.id}">Adicionar</button>
      <button class="btn btn-primary" data-action="finalize-order" data-id="${order.id}">Finalizar</button>
    `
    : `
      <button class="btn btn-outline" data-action="edit-order" data-id="${order.id}">EDITAR</button>
      <button class="btn btn-accent" data-action="to-payment" data-id="${order.id}">Pagamento</button>
    `;

  return `
    <div class="order-row">
      <div class="order-card ${isPayment ? "in-payment" : ""}">
        <div class="order-card-header">
          <span class="order-attendant">${escapeHtml(order.attendantName)}</span>
          ${order.clientName ? `<span class="order-client">Cliente: ${escapeHtml(order.clientName)}</span>` : ""}
        </div>
        <ul class="order-items">${itemsHtml}</ul>
        <div class="order-total-badge">Total: ${formatMoney(total)}</div>
      </div>
      <div class="order-side-actions">${sideButtons}</div>
    </div>
  `;
}

function moveOrderToPayment(orderId) {
  const order = state.orders.find((o) => o.id === orderId);
  if (!order) return;
  order.status = "pagamento";
  saveState();
}

function finalizeOrder(orderId) {
  const idx = state.orders.findIndex((o) => o.id === orderId);
  if (idx === -1) return;
  const order = state.orders[idx];
  const today = getLocalDateStr();

  if (!state.reports[today]) {
    state.reports[today] = { openOrders: [], closedShifts: [] };
  }
  if (!state.reports[today].openOrders) {
    state.reports[today].openOrders = [];
  }

  state.reports[today].openOrders.push({
    ...order,
    finalizedAt: new Date().toISOString()
  });

  // Remove o Item 11 da Página 02
  state.orders.splice(idx, 1);
  saveState();
}

// ---------- PÁGINA 03 (Itens 13 a 17 + Carrinho) ----------
function openPage3(mode, orderId = null) {
  p3Mode = mode;
  editingOrderId = orderId;
  cart = {};

  const titleEl = document.getElementById("p3-title");
  const clientBox = document.getElementById("order-client-box");
  const clientInput = document.getElementById("order-client-name");
  const cartFooter = document.getElementById("cart-footer");

  if (mode === "menu") {
    titleEl.textContent = "Cardápio";
    clientBox.classList.add("hidden");
    cartFooter.classList.add("hidden");
  } else {
    titleEl.textContent = mode === "edit-order" ? "Editar Pedido" : "Novo Pedido";
    clientBox.classList.remove("hidden");
    cartFooter.classList.remove("hidden");

    if (mode === "edit-order") {
      const existing = state.orders.find((o) => o.id === orderId);
      clientInput.value = existing?.clientName || "";
      (existing?.items || []).forEach((item) => {
        cart[item.productId] = item.qty;
      });
    } else {
      clientInput.value = "";
    }
  }

  renderPage3();
  showPage(3);
}

function openOrderInPage3(orderId) {
  openPage3("edit-order", orderId);
}

function renderPage3() {
  const list = document.getElementById("menu-products-list");
  const isOrderMode = p3Mode === "new-order" || p3Mode === "edit-order";

  const filtered = state.menu.filter(
    (p) => activeCategory === "todos" || p.category === activeCategory
  );

  if (!filtered.length) {
    list.innerHTML = `<div class="empty-state">Nenhum produto nesta categoria. Clique em <strong>+ Adicionar item</strong>.</div>`;
  } else {
    list.innerHTML = filtered
      .map((p) => {
        const qty = cart[p.id] || 0;
        const rightControls = isOrderMode
          ? `
            <div class="qty-control">
              <button class="qty-btn" data-qty-minus="${p.id}">-</button>
              <span class="qty-value">${qty}</span>
              <button class="qty-btn" data-qty-plus="${p.id}">+</button>
            </div>
          `
          : `
            <button class="btn btn-sm btn-accent" data-edit-prod="${p.id}">Editar</button>
            <button class="btn btn-sm btn-primary" data-del-prod="${p.id}">Excluir</button>
          `;

        return `
          <div class="product-card">
            <div class="product-thumb">
              ${p.image ? `<img src="${p.image}" alt="${escapeHtml(p.name)}" />` : ""}
            </div>
            <div class="product-info">
              <span class="product-cat-badge">${escapeHtml(p.category)}</span>
              <h4>${escapeHtml(p.name)}</h4>
              <div class="product-price">${formatMoney(p.price)}</div>
            </div>
            <div class="product-actions">${rightControls}</div>
          </div>
        `;
      })
      .join("");
  }

  // Eventos de quantidade no carrinho
  list.querySelectorAll("[data-qty-plus]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const id = btn.dataset.qtyPlus;
      cart[id] = (cart[id] || 0) + 1;
      renderPage3();
    });
  });

  list.querySelectorAll("[data-qty-minus]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const id = btn.dataset.qtyMinus;
      if (cart[id] > 1) cart[id] -= 1;
      else delete cart[id];
      renderPage3();
    });
  });

  // Eventos Editar (Item 16) e Excluir (Item 17)
  list.querySelectorAll("[data-edit-prod]").forEach((btn) => {
    btn.addEventListener("click", () => openProductModal(btn.dataset.editProd));
  });

  list.querySelectorAll("[data-del-prod]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const prod = state.menu.find((p) => p.id === btn.dataset.delProd);
      if (!prod) return;
      openConfirmModal(
        "Excluir produto",
        `Tem certeza que deseja excluir "${prod.name}" do cardápio?`,
        () => {
          state.menu = state.menu.filter((p) => p.id !== prod.id);
          saveState();
        }
      );
    });
  });

  updateCartFooter();
}

function updateCartFooter() {
  let count = 0;
  let total = 0;
  Object.entries(cart).forEach(([prodId, qty]) => {
    const prod = state.menu.find((p) => p.id === prodId);
    if (prod && qty > 0) {
      count += qty;
      total += prod.price * qty;
    }
  });
  document.getElementById("cart-items-count").textContent = `${count} ${count === 1 ? "item" : "itens"}`;
  document.getElementById("cart-total-value").textContent = `Total: ${formatMoney(total)}`;
}

// ---------- PÁGINA 04 (Itens 18, 19 e 20) ----------
function getAggregatedReport(dateStr) {
  const dayData = state.reports[dateStr] || { openOrders: [], closedShifts: [] };
  const isToday = dateStr === getLocalDateStr();
  const openOrders = Array.isArray(dayData.openOrders)
    ? dayData.openOrders
    : Object.values(dayData.openOrders || {});
  const closedShifts = Array.isArray(dayData.closedShifts)
    ? dayData.closedShifts
    : Object.values(dayData.closedShifts || {});

  const map = {};
  let revenue = 0;
  let ordersCount = 0;

  if (isToday) {
    // No dia atual, soma os pedidos do turno aberto até clicar em FINALIZAR TURNO (Item 19)
    ordersCount = openOrders.length;
    openOrders.forEach((order) => {
      (order.items || []).forEach((item) => {
        if (!map[item.name]) map[item.name] = { name: item.name,
