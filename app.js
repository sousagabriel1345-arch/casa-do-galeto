import { initializeApp } from "https://www.gstatic.com/firebasejs/10.12.5/firebase-app.js";
import {
  getDatabase,
  ref,
  set,
  onValue,
  remove,
  push
} from "https://www.gstatic.com/firebasejs/10.12.5/firebase-database.js";

// =========================================================================
// 1. CONFIGURAÇÃO DO FIREBASE E WHATSAPP
// =========================================================================
const WHATSAPP_NUMBER = "559193333302"; // Ajuste aqui se precisar adicionar o 9º dígito
const INITIAL_FALLBACK_PIN = "1234";    // Usado apenas até o gerente salvar um PIN novo pelo app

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
  menu: [],               // [{ id, name, price, category, image, byWeight }]
  orders: [],             // [{ id, attendantName, clientName, notes, orderType, tableBlock, tableNumber, isPaid, address, deliveryFee, items: [...], status: 'ativo'|'pagamento', createdAt }]
  reports: {},            // { 'YYYY-MM-DD': { openOrders, openCashOuts, openCancellations, closedShifts } }
  settings: {}            // { managerPin }
};

let currentAttendant = null;       // Colaborador selecionado na Página 01
let p3Mode = "menu";               // 'menu' | 'new-order' | 'edit-order'
let editingOrderId = null;
let payingOrderId = null;          // Pedido aberto no modal de pagamento
let weighingProductId = null;      // Produto aberto no modal de peso
let cancellingOrderId = null;      // Pedido aberto no modal de cancelamento
let cart = {};                     // { [productId]: qty | { isWeight: true, weight, pricePerKg, total } }
let activeCategory = "todos";
let activeOrderFilter = "todos";
let menuSearchQuery = "";
let selectedDate = getLocalDateStr();
let tempImageBase64 = "";
let confirmCallback = null;
let hasConnectedOnce = false;
let offlineTimer = null;

// =========================================================================
// 3. PERSISTÊNCIA INDIVIDUAL (FIREBASE + FALLBACK LOCALSTORAGE) E CONEXÃO
// =========================================================================
function updateConnectionUI(isConnected) {
  const syncStatusEl = document.getElementById("sync-status");
  const banner = document.getElementById("offline-banner");

  if (isConnected) {
    hasConnectedOnce = true;
    if (offlineTimer) {
      clearTimeout(offlineTimer);
      offlineTimer = null;
    }
    if (syncStatusEl) {
      syncStatusEl.textContent = USE_FIREBASE
        ? "Conectado ao Firebase (Tempo Real)"
        : "Modo Local (pronto para conectar ao Firebase)";
    }
    if (banner) banner.classList.add("hidden");
  } else {
    const showOffline = () => {
      if (syncStatusEl) syncStatusEl.textContent = "Sem conexão (Offline)";
      if (banner) banner.classList.remove("hidden");
    };

    if (hasConnectedOnce || !navigator.onLine) {
      showOffline();
    } else {
      if (offlineTimer) clearTimeout(offlineTimer);
      offlineTimer = setTimeout(showOffline, 3500);
    }
  }
}

window.addEventListener("offline", () => updateConnectionUI(false));
window.addEventListener("online", () => {
  if (!USE_FIREBASE) updateConnectionUI(true);
});

function saveLocalState() {
  localStorage.setItem(STORAGE_KEY, JSON.stringify(state));
  renderAll();
}

function handleFirebaseError(action, err) {
  console.error(`Erro ao ${action} no Firebase:`, err);
  alert(`Erro ao ${action}. Verifique sua conexão e as regras do Firebase.`);
}

// Converte listas antigas (índices 0, 1, 2) para chaves por ID automaticamente
function normalizeCollection(rawObj, path) {
  if (!rawObj) return [];
  const entries = Object.entries(rawObj);
  let needsMigration = false;
  const normalizedMap = {};

  entries.forEach(([key, item]) => {
    if (!item || typeof item !== "object") return;
    const itemId = item.id || uid();
    const cleanItem = { ...item, id: itemId };
    normalizedMap[itemId] = cleanItem;
    if (key !== itemId) needsMigration = true;
  });

  if (needsMigration && USE_FIREBASE && db) {
    set(ref(db, `casaDoGaleto/${path}`), normalizedMap).catch((err) =>
      console.error(`Erro ao migrar ${path}:`, err)
    );
  }

  return Object.values(normalizedMap);
}

function saveItem(collection, item) {
  if (USE_FIREBASE && db) {
    set(ref(db, `casaDoGaleto/${collection}/${item.id}`), item).catch((err) =>
      handleFirebaseError("salvar", err)
    );
  } else {
    const idx = state[collection].findIndex((x) => x.id === item.id);
    if (idx >= 0) state[collection][idx] = item;
    else state[collection].push(item);
    saveLocalState();
  }
}

function deleteItem(collection, id) {
  if (USE_FIREBASE && db) {
    remove(ref(db, `casaDoGaleto/${collection}/${id}`)).catch((err) =>
      handleFirebaseError("excluir", err)
    );
  } else {
    state[collection] = state[collection].filter((x) => x.id !== id);
    saveLocalState();
  }
}

function ensureLocalDayReport(dateStr) {
  if (!state.reports[dateStr]) {
    state.reports[dateStr] = {
      openOrders: [],
      openCashOuts: [],
      openCancellations: [],
      closedShifts: []
    };
  }
  ["openOrders", "openCashOuts", "openCancellations", "closedShifts"].forEach((key) => {
    if (!Array.isArray(state.reports[dateStr][key])) {
      state.reports[dateStr][key] = Object.values(state.reports[dateStr][key] || {});
    }
  });
  return state.reports[dateStr];
}

function initData() {
  if (USE_FIREBASE && db) {
    onValue(ref(db, ".info/connected"), (snap) => {
      updateConnectionUI(Boolean(snap.val()));
    });

    onValue(ref(db, "casaDoGaleto"), (snapshot) => {
      const data = snapshot.val();
      const ordersList = normalizeCollection(data?.orders, "orders");
      ordersList.sort((a, b) => (a.createdAt || "").localeCompare(b.createdAt || ""));

      state = {
        collaborators: normalizeCollection(data?.collaborators, "collaborators"),
        menu: normalizeCollection(data?.menu, "menu"),
        orders: ordersList,
        reports: data?.reports || {},
        settings: data?.settings || {}
      };
      renderAll();
    });
  } else {
    updateConnectionUI(navigator.onLine);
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
// 4. UTILITÁRIOS E SEGURANÇA (PIN NO FIREBASE)
// =========================================================================
function uid() {
  return Date.now().toString(36) + Math.random().toString(36).slice(2, 7);
}

function isManagerRole(role = "") {
  return String(role).trim().toLowerCase() === "gerente";
}

function getActiveManagerPin() {
  return String(state.settings?.managerPin || INITIAL_FALLBACK_PIN);
}

function saveManagerPin(newPin) {
  if (USE_FIREBASE && db) {
    return set(ref(db, "casaDoGaleto/settings/managerPin"), newPin).catch((err) => {
      handleFirebaseError("salvar novo PIN", err);
      throw err;
    });
  } else {
    state.settings = { ...(state.settings || {}), managerPin: newPin };
    saveLocalState();
    return Promise.resolve();
  }
}

function requestManagerPin(actionText = "continuar") {
  const input = prompt(`Digite o PIN de gerente para ${actionText}:`);
  if (input === null) return false;
  if (input.trim() !== getActiveManagerPin()) {
    alert("PIN incorreto.");
    return false;
  }
  return true;
}

function verifyManagerPermission(actionText) {
  if (isManagerRole(currentAttendant?.role)) return true;
  return requestManagerPin(actionText);
}

function formatMoney(val) {
  return Number(val || 0).toLocaleString("pt-BR", {
    style: "currency",
    currency: "BRL"
  });
}

function formatWeight(kg) {
  return `${Number(kg || 0).toFixed(3).replace(".", ",")} kg`;
}

function formatOrderTime(isoStr) {
  if (!isoStr) return "";
  const dt = new Date(isoStr);
  if (isNaN(dt.getTime())) return "";
  return dt.toLocaleTimeString("pt-BR", { hour: "2-digit", minute: "2-digit" });
}

function getElapsedMinutes(isoStr) {
  if (!isoStr) return 0;
  const dt = new Date(isoStr);
  if (isNaN(dt.getTime())) return 0;
  return Math.max(0, Math.floor((Date.now() - dt.getTime()) / 60000));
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

function calcOrderTotal(items = [], deliveryFee = 0) {
  const itemsSum = items.reduce((sum, item) => sum + Number(item.price) * Number(item.qty), 0);
  return itemsSum + Number(deliveryFee || 0);
}

function getOrderShortLabel(order) {
  const orderType = order.orderType || "mesa";
  if (orderType === "retirada") return "Retirada";
  if (orderType === "entrega") return "Entrega";
  if (order.tableNumber) return `Bloco ${order.tableBlock || "A"} • Mesa ${order.tableNumber}`;
  return "Mesa";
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

  // Mostra o botão de relatório apenas se o cargo for "gerente"
  const reportBtn = document.getElementById("btn-open-report");
  if (reportBtn) {
    reportBtn.classList.toggle("hidden", !isManagerRole(currentAttendant?.role));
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

// ---------- PÁGINA 01 (Colaboradores) ----------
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
      const selected = state.collaborators.find((c) => c.id === card.dataset.id);
      if (!selected) return;

      if (isManagerRole(selected.role)) {
        if (!requestManagerPin(`entrar como ${selected.name}`)) return;
      }

      currentAttendant = selected;
      showPage(2);
    });
  });

  list.querySelectorAll("[data-del-collab]").forEach((btn) => {
    btn.addEventListener("click", (e) => {
      e.stopPropagation();
      const collab = state.collaborators.find((c) => c.id === btn.dataset.delCollab);
      if (!collab) return;

      if (!requestManagerPin(`excluir "${collab.name}"`)) return;

      openConfirmModal(
        "Excluir colaborador",
        `Tem certeza que deseja excluir "${collab.name}"?`,
        () => {
          deleteItem("collaborators", collab.id);
        }
      );
    });
  });
}

// ---------- PÁGINA 02 (Pedidos Ativos e Pagamento) ----------
function updateOrderFilterChips(activeOrders) {
  const counts = {
    todos: activeOrders.length,
    mesa: activeOrders.filter((o) => (o.orderType || "mesa") === "mesa").length,
    retirada: activeOrders.filter((o) => o.orderType === "retirada").length,
    entrega: activeOrders.filter((o) => o.orderType === "entrega").length
  };
  const labels = {
    todos: "Todos",
    mesa: "Mesas",
    retirada: "Retirada",
    entrega: "Entrega"
  };

  document.querySelectorAll("#order-filters .filter-chip").forEach((btn) => {
    const key = btn.dataset.filter;
    btn.classList.toggle("active", key === activeOrderFilter);
    btn.textContent = `${labels[key]} (${counts[key] ?? 0})`;
  });
}

function renderPage2() {
  const activeList = document.getElementById("active-orders-list");
  const paymentList = document.getElementById("payment-orders-list");

  const allActiveOrders = state.orders.filter((o) => o.status === "ativo");
  const paymentOrders = state.orders.filter((o) => o.status === "pagamento");

  updateOrderFilterChips(allActiveOrders);

  const filteredActive = allActiveOrders.filter(
    (o) => activeOrderFilter === "todos" || (o.orderType || "mesa") === activeOrderFilter
  );

  activeList.innerHTML = filteredActive.length
    ? filteredActive.map((o) => buildOrderHtml(o, false)).join("")
    : `<div class="empty-state">${
        activeOrderFilter === "todos"
          ? "Nenhum pedido ativo no momento."
          : "Nenhum pedido ativo neste filtro."
      }</div>`;

  paymentList.innerHTML = paymentOrders.length
    ? paymentOrders.map((o) => buildOrderHtml(o, true)).join("")
    : `<div class="empty-state">Nenhum pedido na área de pagamento.</div>`;

  document.querySelectorAll("[data-action='edit-order']").forEach((btn) => {
    btn.addEventListener("click", () => openOrderInPage3(btn.dataset.id));
  });

  document.querySelectorAll("[data-action='cancel-order']").forEach((btn) => {
    btn.addEventListener("click", () => openCancelOrderModal(btn.dataset.id));
  });

  document.querySelectorAll("[data-action='print-order']").forEach((btn) => {
    btn.addEventListener("click", () => printOrder(btn.dataset.id));
  });

  document.querySelectorAll("[data-action='to-payment']").forEach((btn) => {
    btn.addEventListener("click", () => moveOrderToPayment(btn.dataset.id));
  });

  document.querySelectorAll("[data-action='finalize-order']").forEach((btn) => {
    btn.addEventListener("click", () => openPaymentModal(btn.dataset.id));
  });
}

function buildOrderHtml(order, isPayment) {
  const deliveryFee = order.orderType === "entrega" ? Number(order.deliveryFee || 0) : 0;
  const total = calcOrderTotal(order.items, deliveryFee);
  const orderType = order.orderType || "mesa";
  const timeStr = formatOrderTime(order.createdAt);
  const elapsedMins = getElapsedMinutes(order.createdAt);
  const typeLabel = getOrderShortLabel(order);

  let waitClass = "";
  let waitSuffix = "";
  if (!isPayment && timeStr) {
    if (elapsedMins >= 35) {
      waitClass = "wait-danger";
      waitSuffix = ` (${elapsedMins} min)`;
    } else if (elapsedMins >= 20) {
      waitClass = "wait-warn";
      waitSuffix = ` (${elapsedMins} min)`;
    }
  }

  const itemsHtml = (order.items || [])
    .map(
      (i) => `
      <li>
        <span>${i.isWeight ? escapeHtml(i.name) : `${i.qty}x ${escapeHtml(i.name)}`}</span>
        <strong>${formatMoney(i.price * i.qty)}</strong>
      </li>
    `
    )
    .join("");

  const deliveryFeeHtml =
    deliveryFee > 0
      ? `<li><span>Taxa de entrega</span><strong>${formatMoney(deliveryFee)}</strong></li>`
      : "";

  const sideButtons = isPayment
    ? `
      <button class="btn btn-accent" data-action="edit-order" data-id="${order.id}">Adicionar</button>
      <button class="btn btn-primary" data-action="finalize-order" data-id="${order.id}">Finalizar</button>
      <button class="btn btn-print" data-action="print-order" data-id="${order.id}">🖨️ Imprimir</button>
    `
    : `
      <button class="btn btn-outline" data-action="edit-order" data-id="${order.id}">EDITAR</button>
      <button class="btn btn-primary" data-action="cancel-order" data-id="${order.id}">Cancelar</button>
      <button class="btn btn-accent" data-action="to-payment" data-id="${order.id}">Pagamento</button>
      <button class="btn btn-print" data-action="print-order" data-id="${order.id}">🖨️ Imprimir</button>
    `;

  return `
    <div class="order-row">
      <div class="order-card type-${orderType} ${isPayment ? "in-payment" : ""}">
        <div class="order-card-header">
          <span class="order-attendant">${escapeHtml(order.attendantName)}</span>
          <span class="order-type-badge type-${orderType}">${escapeHtml(typeLabel)}</span>
          ${order.isPaid ? `<span class="order-paid-badge">✅ JÁ PAGO</span>` : ""}
          ${timeStr ? `<span class="order-time ${waitClass}">🕒 ${timeStr}${waitSuffix}</span>` : ""}
          ${order.clientName ? `<span class="order-client">Cliente: ${escapeHtml(order.clientName)}</span>` : ""}
        </div>
        ${orderType === "entrega" && order.address ? `<div class="order-address-box"><strong>📍 Endereço:</strong> ${escapeHtml(order.address)}</div>` : ""}
        <ul class="order-items">${itemsHtml}${deliveryFeeHtml}</ul>
        ${order.notes ? `<div class="order-notes-box"><strong>Obs:</strong> ${escapeHtml(order.notes)}</div>` : ""}
        <div class="order-total-badge">Total: ${formatMoney(total)}</div>
      </div>
      <div class="order-side-actions">${sideButtons}</div>
    </div>
  `;
}

function moveOrderToPayment(orderId) {
  const order = state.orders.find((o) => o.id === orderId);
  if (!order) return;
  saveItem("orders", { ...order, status: "pagamento" });
}

// --- Cancelamento com registro de motivo ---
function openCancelOrderModal(orderId) {
  const order = state.orders.find((o) => o.id === orderId);
  if (!order) return;

  const modal = document.getElementById("modal-cancel-order");
  if (!modal) {
    deleteItem("orders", orderId);
    return;
  }

  cancellingOrderId = orderId;
  const deliveryFee = order.orderType === "entrega" ? Number(order.deliveryFee || 0) : 0;
  const total = calcOrderTotal(order.items, deliveryFee);
  const clientPart = order.clientName ? ` • ${order.clientName}` : "";

  document.getElementById("cancel-order-summary").textContent =
    `${getOrderShortLabel(order)}${clientPart} — ${formatMoney(total)}`;
  const reasonInput = document.getElementById("cancel-order-reason");
  reasonInput.value = "";
  modal.classList.remove("hidden");
  reasonInput.focus();
}

function executeOrderCancellation(orderId, reason) {
  const order = state.orders.find((o) => o.id === orderId);
  if (!order) return;

  const today = getLocalDateStr();
  const deliveryFee = order.orderType === "entrega" ? Number(order.deliveryFee || 0) : 0;
  const total = calcOrderTotal(order.items, deliveryFee);

  const cancellationRecord = {
    id: uid(),
    orderLabel: getOrderShortLabel(order),
    clientName: order.clientName || "",
    attendantName: order.attendantName || "Atendente",
    cancelledBy: currentAttendant ? currentAttendant.name : "Equipe",
    reason,
    total,
    itemsSummary: (order.items || [])
      .map((i) => (i.isWeight ? i.name : `${i.qty}x ${i.name}`))
      .join(", "),
    cancelledAt: new Date().toISOString()
  };

  if (USE_FIREBASE && db) {
    set(
      ref(db, `casaDoGaleto/reports/${today}/openCancellations/${cancellationRecord.id}`),
      cancellationRecord
    )
      .then(() => remove(ref(db, `casaDoGaleto/orders/${orderId}`)))
      .catch((err) => handleFirebaseError("registrar cancelamento", err));
  } else {
    const day = ensureLocalDayReport(today);
    day.openCancellations.push(cancellationRecord);
    state.orders = state.orders.filter((o) => o.id !== orderId);
    saveLocalState();
  }
}

function printOrder(orderId) {
  const order = state.orders.find((o) => o.id === orderId);
  if (!order) return;

  const orderType = order.orderType || "mesa";
  const deliveryFee = orderType === "entrega" ? Number(order.deliveryFee || 0) : 0;
  const total = calcOrderTotal(order.items, deliveryFee);

  let typeLabel = "MESA";
  if (orderType === "retirada") {
    typeLabel = "RETIRADA NO LOCAL";
  } else if (orderType === "entrega") {
    typeLabel = "ENTREGA";
  } else if (order.tableNumber) {
    typeLabel = `BLOCO ${order.tableBlock || "A"} - MESA ${order.tableNumber}`;
  }

  const dateNow = new Date().toLocaleString("pt-BR", {
    day: "2-digit",
    month: "2-digit",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit"
  });

  const itemsRows = (order.items || [])
    .map(
      (i) => `
      <div class="item-row">
        <span>${i.isWeight ? escapeHtml(i.name) : `${i.qty}x ${escapeHtml(i.name)}`}</span>
        <span>${formatMoney(i.price * i.qty)}</span>
      </div>
    `
    )
    .join("");

  const deliveryFeeRow =
    deliveryFee > 0
      ? `
      <div class="item-row">
        <span>Taxa de entrega</span>
        <span>${formatMoney(deliveryFee)}</span>
      </div>
    `
      : "";

  const printWindow = window.open("", "_blank", "width=340,height=600");
  if (!printWindow) {
    alert("Permita pop-ups no navegador para conseguir imprimir o pedido.");
    return;
  }

  printWindow.document.write(`
    <!DOCTYPE html>
    <html lang="pt-BR">
    <head>
      <meta charset="UTF-8" />
      <title>Pedido - Casa do Galeto</title>
      <style>
        @page { margin: 4mm; }
        body {
          font-family: "Courier New", Courier, monospace;
          width: 72mm;
          max-width: 100%;
          margin: 0 auto;
          padding: 4px;
          color: #000;
          font-size: 13px;
          line-height: 1.35;
        }
        .center { text-align: center; }
        .title { font-size: 16px; font-weight: bold; margin-bottom: 2px; }
        .type-box {
          font-size: 15px;
          font-weight: bold;
          border: 1px solid #000;
          padding: 4px;
          margin: 8px 0;
          text-align: center;
        }
        .divider {
          border-top: 1px dashed #000;
          margin: 8px 0;
        }
        .item-row {
          display: flex;
          justify-content: space-between;
          gap: 8px;
          margin-bottom: 4px;
        }
        .notes-box {
          border: 1px dashed #000;
          padding: 4px;
          margin-top: 6px;
          font-size: 12px;
        }
        .total-row {
          display: flex;
          justify-content: space-between;
          font-size: 15px;
          font-weight: bold;
          margin-top: 6px;
        }
      </style>
    </head>
    <body>
      <div class="center">
        <div class="title">CASA DO GALETO</div>
        <div>${dateNow}</div>
      </div>

      <div class="type-box">${escapeHtml(typeLabel)}</div>
      ${order.isPaid ? `<div class="type-box" style="border-style:double;">*** PEDIDO JÁ PAGO ***</div>` : ""}

      <div><strong>Atendente:</strong> ${escapeHtml(order.attendantName)}</div>
      ${order.clientName ? `<div><strong>Cliente:</strong> ${escapeHtml(order.clientName)}</div>` : ""}
      ${orderType === "entrega" && order.address ? `<div><strong>Endereço:</strong> ${escapeHtml(order.address)}</div>` : ""}

      <div class="divider"></div>
      ${itemsRows}
      ${deliveryFeeRow}
      ${order.notes ? `<div class="notes-box"><strong>OBS:</strong> ${escapeHtml(order.notes)}</div>` : ""}
      <div class="divider"></div>

      <div class="total-row">
        <span>TOTAL:</span>
        <span>${formatMoney(total)}</span>
      </div>

      <script>
        window.onload = function () {
          window.print();
          window.onafterprint = function () { window.close(); };
        };
      </script>
    </body>
    </html>
  `);

  printWindow.document.close();
}

// --- Modal de Pagamento Dividido (Pix, Dinheiro, Débito, Crédito) ---
function openPaymentModal(orderId) {
  const order = state.orders.find((o) => o.id === orderId);
  if (!order) return;

  const modal = document.getElementById("modal-payment");
  if (!modal) {
    finalizeOrderWithPayments(orderId, { pix: 0, cash: 0, debit: 0, credit: 0 });
    return;
  }

  payingOrderId = orderId;
  const deliveryFee = order.orderType === "entrega" ? Number(order.deliveryFee || 0) : 0;
  const total = calcOrderTotal(order.items, deliveryFee);
  document.getElementById("pay-order-total").textContent = formatMoney(total);
  document.getElementById("pay-pix").value = "";
  document.getElementById("pay-cash").value = "";
  document.getElementById("pay-debit").value = "";
  document.getElementById("pay-credit").value = "";

  updatePaymentStatus();
  modal.classList.remove("hidden");
}

function getPaymentInputValues() {
  const pix = Math.max(0, parseFloat(document.getElementById("pay-pix")?.value) || 0);
  const cash = Math.max(0, parseFloat(document.getElementById("pay-cash")?.value) || 0);
  const debit = Math.max(0, parseFloat(document.getElementById("pay-debit")?.value) || 0);
  const credit = Math.max(0, parseFloat(document.getElementById("pay-credit")?.value) || 0);
  return { pix, cash, debit, credit };
}

function updatePaymentStatus() {
  const order = state.orders.find((o) => o.id === payingOrderId);
  if (!order) return;

  const deliveryFee = order.orderType === "entrega" ? Number(order.deliveryFee || 0) : 0;
  const total = calcOrderTotal(order.items, deliveryFee);
  const { pix, cash, debit, credit } = getPaymentInputValues();
  const paid = pix + cash + debit + credit;
  const diff = Number((paid - total).toFixed(2));

  const statusBox = document.getElementById("pay-status-box");
  statusBox.className = "pay-status-box";

  if (diff < -0.009) {
    statusBox.classList.add("missing");
    statusBox.textContent = `Falta receber: ${formatMoney(Math.abs(diff))}`;
  } else if (diff > 0.009) {
    statusBox.classList.add("change");
    statusBox.textContent = `Troco a devolver: ${formatMoney(diff)}`;
  } else {
    statusBox.classList.add("ok");
    statusBox.textContent = "Pagamento exato! Pronto para confirmar.";
  }
}

function finalizeOrderWithPayments(orderId, payments) {
  const order = state.orders.find((o) => o.id === orderId);
  if (!order) return;
  const today = getLocalDateStr();
  const finalizedOrder = {
    ...order,
    payments,
    finalizedAt: new Date().toISOString()
  };

  if (USE_FIREBASE && db) {
    push(ref(db, `casaDoGaleto/reports/${today}/openOrders`), finalizedOrder)
      .then(() => remove(ref(db, `casaDoGaleto/orders/${orderId}`)))
      .catch((err) => handleFirebaseError("finalizar pedido", err));
  } else {
    const day = ensureLocalDayReport(today);
    day.openOrders.push(finalizedOrder);
    state.orders = state.orders.filter((o) => o.id !== orderId);
    saveLocalState();
  }
}

// --- Modal de Peso (Balança) ---
function openWeightModal(productId) {
  const prod = state.menu.find((p) => p.id === productId);
  if (!prod) return;

  weighingProductId = productId;
  const existing = cart[productId];

  const priceKgInput = document.getElementById("weight-price-kg");
  const kgInput = document.getElementById("weight-kg-input");
  const finalValInput = document.getElementById("weight-final-value");
  const removeBtn = document.getElementById("btn-remove-weight");

  document.getElementById("weight-product-name").textContent = `⚖️ ${prod.name}`;

  priceKgInput.value = (existing?.pricePerKg ?? prod.price ?? 65).toFixed(2);
  priceKgInput.readOnly = true;

  kgInput.value = existing?.weight ? existing.weight : "";
  finalValInput.value = existing?.total ? existing.total.toFixed(2) : "";
  finalValInput.readOnly = true;

  removeBtn.classList.toggle("hidden", !existing);
  document.getElementById("modal-weight").classList.remove("hidden");
  kgInput.focus();
}

function recalcWeightTotal() {
  const priceKg = Math.max(0, parseFloat(document.getElementById("weight-price-kg").value) || 0);
  const kg = Math.max(0, parseFloat(document.getElementById("weight-kg-input").value) || 0);
  const rounded = Math.round(priceKg * kg);
  document.getElementById("weight-final-value").value = kg > 0 ? rounded.toFixed(2) : "";
}

// ---------- PÁGINA 03 (Cardápio e Carrinho) ----------
function toggleTableFields() {
  const typeEl = document.getElementById("order-type");
  const tableFields = document.getElementById("order-table-fields");
  const paidBox = document.getElementById("order-paid-box");
  const paidCheck = document.getElementById("order-is-paid");
  const deliveryFields = document.getElementById("order-delivery-fields");
  if (!typeEl) return;

  const isMesa = typeEl.value === "mesa";
  const isEntrega = typeEl.value === "entrega";

  if (tableFields) tableFields.classList.toggle("hidden", !isMesa);
  if (paidBox) paidBox.classList.toggle("hidden", isMesa);
  if (deliveryFields) deliveryFields.classList.toggle("hidden", !isEntrega);
  if (isMesa && paidCheck) paidCheck.checked = false;

  updateCartFooter();
}

function openPage3(mode, orderId = null) {
  p3Mode = mode;
  editingOrderId = orderId;
  cart = {};
  menuSearchQuery = "";

  const searchInput = document.getElementById("menu-search-input");
  if (searchInput) searchInput.value = "";

  const titleEl = document.getElementById("p3-title");
  const clientBox = document.getElementById("order-client-box");
  const clientInput = document.getElementById("order-client-name");
  const notesInput = document.getElementById("order-notes");
  const paidCheck = document.getElementById("order-is-paid");
  const addressInput = document.getElementById("order-address");
  const deliveryFeeInput = document.getElementById("order-delivery-fee");
  const typeSelect = document.getElementById("order-type");
  const blockSelect = document.getElementById("order-block");
  const tableInput = document.getElementById("order-table");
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
      if (notesInput) notesInput.value = existing?.notes || "";
      if (paidCheck) paidCheck.checked = Boolean(existing?.isPaid);
      if (addressInput) addressInput.value = existing?.address || "";
      if (deliveryFeeInput) deliveryFeeInput.value = existing?.deliveryFee ? existing.deliveryFee : "";
      if (typeSelect) typeSelect.value = existing?.orderType || "mesa";
      if (blockSelect) blockSelect.value = existing?.tableBlock || "A";
      if (tableInput) tableInput.value = existing?.tableNumber || "";
      (existing?.items || []).forEach((item) => {
        if (item.isWeight) {
          cart[item.productId] = {
            isWeight: true,
            weight: Number(item.weight || 0),
            pricePerKg: Number(item.pricePerKg || 65),
            total: Number(item.price || 0)
          };
        } else {
          cart[item.productId] = item.qty;
        }
      });
    } else {
      clientInput.value = "";
      if (notesInput) notesInput.value = "";
      if (paidCheck) paidCheck.checked = false;
      if (addressInput) addressInput.value = "";
      if (deliveryFeeInput) deliveryFeeInput.value = "";
      if (typeSelect) typeSelect.value = "mesa";
      if (blockSelect) blockSelect.value = "A";
      if (tableInput) tableInput.value = "";
    }
    toggleTableFields();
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

  const filtered = state.menu.filter((p) => {
    const matchesCat = activeCategory === "todos" || p.category === activeCategory;
    const matchesSearch =
      !menuSearchQuery || (p.name || "").toLowerCase().includes(menuSearchQuery);
    return matchesCat && matchesSearch;
  });

  if (!filtered.length) {
    list.innerHTML = menuSearchQuery
      ? `<div class="empty-state">Nenhum produto encontrado para "<strong>${escapeHtml(menuSearchQuery)}</strong>".</div>`
      : `<div class="empty-state">Nenhum produto nesta categoria. Clique em <strong>+ Adicionar item</strong>.</div>`;
  } else {
    list.innerHTML = filtered
      .map((p) => {
        const entry = cart[p.id];
        let rightControls = "";

        if (isOrderMode) {
          if (p.byWeight) {
            rightControls = `
              <button class="btn btn-sm ${entry ? "btn-primary" : "btn-accent"}" data-weigh-prod="${p.id}">
                ${entry ? "⚖️ Editar peso" : "⚖️ Pesar"}
              </button>
            `;
          } else {
            const qty = typeof entry === "number" ? entry : 0;
            rightControls = `
              <div class="qty-control">
                <button class="qty-btn" data-qty-minus="${p.id}">-</button>
                <span class="qty-value">${qty}</span>
                <button class="qty-btn" data-qty-plus="${p.id}">+</button>
              </div>
            `;
          }
        } else {
          rightControls = `
            <button class="btn btn-sm btn-accent" data-edit-prod="${p.id}">Editar</button>
            <button class="btn btn-sm btn-primary" data-del-prod="${p.id}">Excluir</button>
          `;
        }

        const weightInfo =
          isOrderMode && p.byWeight && entry?.isWeight
            ? `<div class="weight-badge-cart">${formatWeight(entry.weight)} • ${formatMoney(entry.total)}</div>`
            : "";

        return `
          <div class="product-card">
            <div class="product-thumb">
              ${p.image ? `<img src="${p.image}" alt="${escapeHtml(p.name)}" />` : ""}
            </div>
            <div class="product-info">
              <span class="product-cat-badge">${escapeHtml(p.category)}${p.byWeight ? " • Por Kg" : ""}</span>
              <h4>${escapeHtml(p.name)}</h4>
              <div class="product-price">${formatMoney(p.price)}${p.byWeight ? " / kg" : ""}</div>
              ${weightInfo}
            </div>
            <div class="product-actions">${rightControls}</div>
          </div>
        `;
      })
      .join("");
  }

  list.querySelectorAll("[data-weigh-prod]").forEach((btn) => {
    btn.addEventListener("click", () => openWeightModal(btn.dataset.weighProd));
  });

  list.querySelectorAll("[data-qty-plus]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const id = btn.dataset.qtyPlus;
      cart[id] = (typeof cart[id] === "number" ? cart[id] : 0) + 1;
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
          deleteItem("menu", prod.id);
        }
      );
    });
  });

  updateCartFooter();
}

function updateCartFooter() {
  let count = 0;
  let total = 0;
  Object.entries(cart).forEach(([prodId, entry]) => {
    const prod = state.menu.find((p) => p.id === prodId);
    if (!prod || !entry) return;
    if (entry.isWeight) {
      count += 1;
      total += Number(entry.total || 0);
    } else if (entry > 0) {
      count += entry;
      total += prod.price * entry;
    }
  });

  const orderType = document.getElementById("order-type")?.value || "mesa";
  if (orderType === "entrega") {
    const fee = Math.max(0, parseFloat(document.getElementById("order-delivery-fee")?.value) || 0);
    total += fee;
  }

  document.getElementById("cart-items-count").textContent = `${count} ${count === 1 ? "item" : "itens"}`;
  document.getElementById("cart-total-value").textContent = `Total: ${formatMoney(total)}`;
}

// ---------- PÁGINA 04 (Relatório de Turno, Sangrias e Cancelamentos) ----------
function toList(val) {
  if (!val) return [];
  return Array.isArray(val) ? val : Object.values(val);
}

function getAggregatedReport(dateStr) {
  const dayData = state.reports[dateStr] || {};
  const isToday = dateStr === getLocalDateStr();

  const openOrders = toList(dayData.openOrders);
  const openCashOuts = toList(dayData.openCashOuts);
  const openCancellations = toList(dayData.openCancellations);
  const closedShifts = toList(dayData.closedShifts);

  const map = {};
  let revenue = 0;
  let ordersCount = 0;
  const paymentTotals = { pix: 0, cash: 0, debit: 0, credit: 0 };
  let cashOutsList = [...openCashOuts];
  let cancellationsList = [...openCancellations];

  const sumOrder = (order) => {
    (order.items || []).forEach((item) => {
      const label = item.baseName || item.name;
      if (!map[label]) map[label] = { name: label, qty: 0, total: 0 };
      map[label].qty += Number(item.qty);
      map[label].total += Number(item.price) * Number(item.qty);
      revenue += Number(item.price) * Number(item.qty);
    });
    const fee = order.orderType === "entrega" ? Number(order.deliveryFee || 0) : 0;
    if (fee > 0) {
      if (!map["Taxa de entrega"]) map["Taxa de entrega"] = { name: "Taxa de entrega", qty: 0, total: 0 };
      map["Taxa de entrega"].qty += 1;
      map["Taxa de entrega"].total += fee;
      revenue += fee;
    }
    if (order.payments) {
      paymentTotals.pix += Number(order.payments.pix || 0);
      paymentTotals.cash += Number(order.payments.cash || 0);
      paymentTotals.debit += Number(order.payments.debit || 0);
      paymentTotals.credit += Number(order.payments.credit || order.payments.card || 0);
    }
  };

  if (isToday) {
    ordersCount = openOrders.length;
    openOrders.forEach(sumOrder);
  } else {
    ordersCount = openOrders.length;
    openOrders.forEach(sumOrder);
    closedShifts.forEach((shift) => {
      ordersCount += Number(shift.ordersCount || 0);
      (shift.itemsSummary || []).forEach((item) => {
        if (!map[item.name]) map[item.name] = { name: item.name, qty: 0, total: 0 };
        map[item.name].qty += Number(item.qty);
        map[item.name].total += Number(item.total);
        revenue += Number(item.total);
      });
      if (shift.paymentTotals) {
        paymentTotals.pix += Number(shift.paymentTotals.pix || 0);
        paymentTotals.cash += Number(shift.paymentTotals.cash || 0);
        paymentTotals.debit += Number(shift.paymentTotals.debit || 0);
        paymentTotals.credit += Number(shift.paymentTotals.credit || shift.paymentTotals.card || 0);
      }
      if (shift.cashOuts) {
        cashOutsList = cashOutsList.concat(toList(shift.cashOuts));
      }
      if (shift.cancellations) {
        cancellationsList = cancellationsList.concat(toList(shift.cancellations));
      }
    });
  }

  cashOutsList.sort((a, b) => (a.createdAt || "").localeCompare(b.createdAt || ""));
  cancellationsList.sort((a, b) => (a.cancelledAt || "").localeCompare(b.cancelledAt || ""));

  const cashOutsTotal = cashOutsList.reduce((sum, c) => sum + Number(c.amount || 0), 0);
  const netCash = Number((paymentTotals.cash - cashOutsTotal).toFixed(2));
  const itemsList = Object.values(map).sort((a, b) => b.qty - a.qty);

  return {
    itemsList,
    revenue,
    ordersCount,
    paymentTotals,
    cashOutsList,
    cashOutsTotal,
    netCash,
    cancellationsList,
    closedShifts,
    isToday
  };
}

function renderPage4() {
  document.getElementById("report-date-label").textContent = formatDateLabel(selectedDate);
  document.getElementById("report-date-input").value = selectedDate;

  const {
    itemsList,
    revenue,
    ordersCount,
    paymentTotals,
    cashOutsList,
    cashOutsTotal,
    netCash,
    cancellationsList,
    closedShifts,
    isToday
  } = getAggregatedReport(selectedDate);

  document.getElementById("report-orders-count").textContent = ordersCount;
  document.getElementById("report-revenue-total").textContent = formatMoney(revenue);

  const paySummaryEl = document.getElementById("report-payments-summary");
  if (paySummaryEl) {
    paySummaryEl.innerHTML = `
      <div class="report-pay-card">
        <span>Pix</span>
        <strong>${formatMoney(paymentTotals.pix)}</strong>
      </div>
      <div class="report-pay-card">
        <span>Dinheiro</span>
        <strong>${formatMoney(paymentTotals.cash)}</strong>
      </div>
      <div class="report-pay-card">
        <span>Débito</span>
        <strong>${formatMoney(paymentTotals.debit)}</strong>
      </div>
      <div class="report-pay-card">
        <span>Crédito</span>
        <strong>${formatMoney(paymentTotals.credit)}</strong>
      </div>
    `;
  }

  // Botão de saída só habilitado para o turno de hoje
  const cashOutBtn = document.getElementById("btn-open-cashout-modal");
  if (cashOutBtn) {
    cashOutBtn.disabled = !isToday;
    cashOutBtn.style.opacity = isToday ? "1" : "0.5";
  }

  // Bloco de Saídas de Caixa e Saldo Líquido em Dinheiro
  const cashOutsBox = document.getElementById("report-cashouts-box");
  if (cashOutsBox) {
    const itemsHtml = cashOutsList.length
      ? cashOutsList
          .map(
            (c) => `
            <div class="report-extra-item">
              <div>
                <strong>${escapeHtml(c.reason)}</strong>
                <span class="report-extra-meta">🕒 ${formatOrderTime(c.createdAt)} • por ${escapeHtml(c.by || "Gerente")}</span>
              </div>
              <div style="display:flex; align-items:center; gap:8px;">
                <strong style="color:#b71c1c;">- ${formatMoney(c.amount)}</strong>
                ${
                  isToday
                    ? `<button type="button" class="btn btn-sm btn-outline" data-del-cashout="${c.id}" style="padding:2px 7px;">✕</button>`
                    : ""
                }
              </div>
            </div>
          `
          )
          .join("")
      : `<div style="font-size:0.82rem; color:#666;">Nenhuma saída de caixa registrada ${isToday ? "neste turno" : "nesta data"}.</div>`;

    cashOutsBox.innerHTML = `
      <div class="net-cash-banner ${netCash < 0 ? "negative" : ""}">
        <span>💵 Dinheiro líquido em caixa</span>
        <span>${formatMoney(netCash)}</span>
      </div>
      <div class="report-extra-title">Saídas de caixa (Total: ${formatMoney(cashOutsTotal)})</div>
      ${itemsHtml}
    `;

    cashOutsBox.querySelectorAll("[data-del-cashout]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const id = btn.dataset.delCashout;
        openConfirmModal("Excluir saída", "Deseja remover esta saída de caixa?", () => {
          deleteCashOut(id);
        });
      });
    });
  }

  // Bloco de Histórico de Cancelamentos
  const cancelBox = document.getElementById("report-cancellations-box");
  if (cancelBox) {
    if (!cancellationsList.length) {
      cancelBox.classList.add("hidden");
    } else {
      cancelBox.classList.remove("hidden");
      cancelBox.innerHTML = `
        <div class="report-extra-title" style="color:#b71c1c;">
          ⚠️ Pedidos cancelados (${cancellationsList.length})
        </div>
        ${cancellationsList
          .map(
            (c) => `
            <div class="cancel-item-row">
              <div>
                <strong>${escapeHtml(c.orderLabel)}${c.clientName ? ` • ${escapeHtml(c.clientName)}` : ""}</strong>
                — <strong>${formatMoney(c.total)}</strong>
              </div>
              <div class="report-extra-meta">
                🕒 ${formatOrderTime(c.cancelledAt)} • cancelado por ${escapeHtml(c.cancelledBy || "Equipe")}
              </div>
              ${c.itemsSummary ? `<div class="report-extra-meta">Itens: ${escapeHtml(c.itemsSummary)}</div>` : ""}
              <div class="cancel-reason-text">Motivo: ${escapeHtml(c.reason)}</div>
            </div>
          `
          )
          .join("")}
      `;
    }
  }

  const listEl = document.getElementById("report-items-list");
  if (!itemsList.length) {
    listEl.innerHTML = `<div class="empty-state">Nenhum pedido finalizado ${isToday ? "no turno atual" : "nesta data"}.</div>`;
  } else {
    listEl.innerHTML = itemsList
      .map(
        (item) => `
        <div class="report-item-row">
          <span class="report-qty">${item.qty}</span>
          <span>${escapeHtml(item.name)}</span>
          <span style="color:var(--red)">${formatMoney(item.total)}</span>
        </div>
      `
      )
      .join("");
  }

  const closedBox = document.getElementById("closed-shifts-box");
  if (isToday && closedShifts.length) {
    closedBox.classList.remove("hidden");
    closedBox.innerHTML = `
      <strong>Turnos já finalizados hoje (${closedShifts.length}):</strong>
      ${closedShifts
        .map(
          (s, i) =>
            `<div style="margin-top:4px;">• Turno ${i + 1} (${s.closedAt}): ${s.ordersCount} pedidos — <strong>${formatMoney(s.total)}</strong></div>`
        )
        .join("")}
    `;
  } else {
    closedBox.classList.add("hidden");
  }

  const finishBtn = document.getElementById("btn-finish-shift");
  finishBtn.disabled = !isToday;
  finishBtn.style.opacity = isToday ? "1" : "0.5";
}

function saveCashOut(amount, reason) {
  const today = getLocalDateStr();
  const entry = {
    id: uid(),
    amount: Number(amount.toFixed(2)),
    reason,
    by: currentAttendant ? currentAttendant.name : "Gerente",
    createdAt: new Date().toISOString()
  };

  if (USE_FIREBASE && db) {
    set(ref(db, `casaDoGaleto/reports/${today}/openCashOuts/${entry.id}`), entry).catch((err) =>
      handleFirebaseError("registrar saída de caixa", err)
    );
  } else {
    const day = ensureLocalDayReport(today);
    day.openCashOuts.push(entry);
    saveLocalState();
  }
}

function deleteCashOut(id) {
  const today = getLocalDateStr();
  if (USE_FIREBASE && db) {
    remove(ref(db, `casaDoGaleto/reports/${today}/openCashOuts/${id}`)).catch((err) =>
      handleFirebaseError("excluir saída de caixa", err)
    );
  } else {
    const day = ensureLocalDayReport(today);
    day.openCashOuts = day.openCashOuts.filter((c) => c.id !== id);
    saveLocalState();
  }
}

// =========================================================================
// 6. MODAIS E EVENTOS
// =========================================================================
function openProductModal(productId = null) {
  const modal = document.getElementById("modal-product");
  const title = document.getElementById("modal-product-title");
  const previewWrap = document.getElementById("product-image-preview-wrap");
  const previewImg = document.getElementById("product-image-preview");
  const byWeightCheck = document.getElementById("product-by-weight");

  document.getElementById("form-product").reset();
  document.getElementById("product-id").value = "";
  if (byWeightCheck) byWeightCheck.checked = false;
  tempImageBase64 = "";
  previewWrap.classList.add("hidden");

  if (productId) {
    const p = state.menu.find((item) => item.id === productId);
    if (p) {
      title.textContent = "Editar Item do Cardápio";
      document.getElementById("product-id").value = p.id;
      document.getElementById("product-name").value = p.name;
      document.getElementById("product-price").value = p.price;
      document.getElementById("product-category").value = p.category;
      if (byWeightCheck) byWeightCheck.checked = Boolean(p.byWeight);
      if (p.image) {
        tempImageBase64 = p.image;
        previewImg.src = p.image;
        previewWrap.classList.remove("hidden");
      }
    }
  } else {
    title.textContent = "Adicionar Item ao Cardápio";
  }

  modal.classList.remove("hidden");
}

function openConfirmModal(title, message, onConfirm) {
  document.getElementById("confirm-title").textContent = title;
  document.getElementById("confirm-message").textContent = message;
  confirmCallback = onConfirm;
  document.getElementById("modal-confirm").classList.remove("hidden");
}

// --- Eventos Página 01 ---
document.getElementById("btn-open-collab-modal").addEventListener("click", () => {
  document.getElementById("form-collab").reset();
  document.getElementById("modal-collab").classList.remove("hidden");
});

document.getElementById("btn-cancel-collab").addEventListener("click", () => {
  document.getElementById("modal-collab").classList.add("hidden");
});

document.getElementById("form-collab").addEventListener("submit", (e) => {
  e.preventDefault();
  const name = document.getElementById("collab-name").value.trim();
  const role = document.getElementById("collab-role").value.trim();
  if (!name || !role) return;

  saveItem("collaborators", { id: uid(), name, role });
  document.getElementById("modal-collab").classList.add("hidden");
});

// --- Eventos Página 02 ---
document.getElementById("btn-add-order").addEventListener("click", () => openPage3("new-order"));
document.getElementById("btn-open-menu").addEventListener("click", () => openPage3("menu"));
document.getElementById("btn-back-p1").addEventListener("click", () => showPage(1));
document.getElementById("btn-open-report").addEventListener("click", () => {
  selectedDate = getLocalDateStr();
  renderPage4();
  showPage(4);
});

document.getElementById("order-filters")?.addEventListener("click", (e) => {
  const btn = e.target.closest(".filter-chip");
  if (!btn) return;
  activeOrderFilter = btn.dataset.filter;
  renderPage2();
});

// Atualiza os alertas de tempo de espera a cada 30 segundos
setInterval(() => {
  if (document.getElementById("page-2")?.classList.contains("active")) {
    renderPage2();
  }
}, 30000);

// --- Eventos Modal Cancelamento de Pedido ---
document.getElementById("btn-cancel-order-abort")?.addEventListener("click", () => {
  document.getElementById("modal-cancel-order").classList.add("hidden");
  cancellingOrderId = null;
});

document.getElementById("btn-cancel-order-confirm")?.addEventListener("click", () => {
  const reason = document.getElementById("cancel-order-reason")?.value.trim() || "";
  if (!reason) {
    alert("Informe o motivo do cancelamento.");
    return;
  }
  const orderId = cancellingOrderId;
  document.getElementById("modal-cancel-order").classList.add("hidden");
  cancellingOrderId = null;
  executeOrderCancellation(orderId, reason);
});

// --- Eventos Modal de Pagamento ---
["pay-pix", "pay-cash", "pay-debit", "pay-credit"].forEach((id) => {
  document.getElementById(id)?.addEventListener("input", updatePaymentStatus);
});

document.getElementById("btn-cancel-payment")?.addEventListener("click", () => {
  document.getElementById("modal-payment").classList.add("hidden");
  payingOrderId = null;
});

document.getElementById("btn-confirm-payment")?.addEventListener("click", () => {
  const order = state.orders.find((o) => o.id === payingOrderId);
  if (!order) return;

  const deliveryFee = order.orderType === "entrega" ? Number(order.deliveryFee || 0) : 0;
  const total = calcOrderTotal(order.items, deliveryFee);
  const { pix, cash, debit, credit } = getPaymentInputValues();
  const paid = pix + cash + debit + credit;

  if (paid + 0.009 < total) {
    alert(`O valor informado (${formatMoney(paid)}) é menor que o total do pedido (${formatMoney(total)}).`);
    return;
  }

  const change = Math.max(0, Number((paid - total).toFixed(2)));
  const effectiveCash = Math.max(0, Number((cash - change).toFixed(2)));

  document.getElementById("modal-payment").classList.add("hidden");
  finalizeOrderWithPayments(payingOrderId, {
    pix: Number(pix.toFixed(2)),
    cash: effectiveCash,
    debit: Number(debit.toFixed(2)),
    credit: Number(credit.toFixed(2))
  });
  payingOrderId = null;
});

// --- Eventos Modal de Peso (Balança) ---
document.getElementById("weight-kg-input")?.addEventListener("input", recalcWeightTotal);
document.getElementById("weight-price-kg")?.addEventListener("input", recalcWeightTotal);

document.getElementById("btn-unlock-kg-price")?.addEventListener("click", () => {
  if (!verifyManagerPermission("alterar o preço por Kg")) return;
  const input = document.getElementById("weight-price-kg");
  input.readOnly = false;
  input.focus();
  input.select();
});

document.getElementById("btn-unlock-discount")?.addEventListener("click", () => {
  if (!verifyManagerPermission("aplicar desconto no valor")) return;
  const input = document.getElementById("weight-final-value");
  input.readOnly = false;
  input.focus();
  input.select();
});

document.getElementById("btn-cancel-weight")?.addEventListener("click", () => {
  document.getElementById("modal-weight").classList.add("hidden");
  weighingProductId = null;
});

document.getElementById("btn-remove-weight")?.addEventListener("click", () => {
  if (weighingProductId) {
    delete cart[weighingProductId];
    renderPage3();
  }
  document.getElementById("modal-weight").classList.add("hidden");
  weighingProductId = null;
});

document.getElementById("btn-confirm-weight")?.addEventListener("click", () => {
  const prod = state.menu.find((p) => p.id === weighingProductId);
  if (!prod) return;

  const pricePerKg = parseFloat(document.getElementById("weight-price-kg").value);
  const weight = parseFloat(document.getElementById("weight-kg-input").value);
  const finalValue = parseFloat(document.getElementById("weight-final-value").value);

  if (isNaN(weight) || weight <= 0) {
    alert("Informe o peso válido da balança (em kg).");
    return;
  }
  if (isNaN(finalValue) || finalValue < 0) {
    alert("Informe um valor válido.");
    return;
  }

  if (!isNaN(pricePerKg) && pricePerKg > 0 && pricePerKg !== Number(prod.price)) {
    saveItem("menu", { ...prod, price: pricePerKg });
  }

  cart[weighingProductId] = {
    isWeight: true,
    weight,
    pricePerKg: !isNaN(pricePerKg) && pricePerKg > 0 ? pricePerKg : Number(prod.price),
    total: Math.round(finalValue)
  };

  document.getElementById("modal-weight").classList.add("hidden");
  weighingProductId = null;
  renderPage3();
});

// --- Eventos Página 03 ---
document.getElementById("btn-p3-back").addEventListener("click", () => showPage(2));
document.getElementById("btn-cancel-cart").addEventListener("click", () => showPage(2));
document.getElementById("btn-open-product-modal").addEventListener("click", () => openProductModal());

document.getElementById("category-tabs").addEventListener("click", (e) => {
  const btn = e.target.closest(".cat-tab");
  if (!btn) return;
  document.querySelectorAll(".cat-tab").forEach((t) => t.classList.remove("active"));
  btn.classList.add("active");
  activeCategory = btn.dataset.cat;
  renderPage3();
});

document.getElementById("menu-search-input")?.addEventListener("input", (e) => {
  menuSearchQuery = e.target.value.trim().toLowerCase();
  renderPage3();
});

document.getElementById("order-type")?.addEventListener("change", toggleTableFields);
document.getElementById("order-delivery-fee")?.addEventListener("input", updateCartFooter);

document.getElementById("btn-confirm-cart").addEventListener("click", () => {
  const items = Object.entries(cart)
    .map(([prodId, entry]) => {
      const p = state.menu.find((item) => item.id === prodId);
      if (!p || !entry) return null;

      if (entry.isWeight) {
        return {
          productId: p.id,
          baseName: p.name,
          name: `${p.name} (${formatWeight(entry.weight)})`,
          price: Number(entry.total),
          qty: 1,
          isWeight: true,
          weight: Number(entry.weight),
          pricePerKg: Number(entry.pricePerKg)
        };
      }

      if (entry > 0) {
        return {
          productId: p.id,
          baseName: p.name,
          name: p.name,
          price: Number(p.price),
          qty: entry
        };
      }
      return null;
    })
    .filter(Boolean);

  if (!items.length) {
    alert("Adicione pelo menos 1 item ao pedido antes de concluir.");
    return;
  }

  const clientName = document.getElementById("order-client-name").value.trim();
  const notes = document.getElementById("order-notes")?.value.trim() || "";
  const orderType = document.getElementById("order-type")?.value || "mesa";
  const tableBlock = orderType === "mesa" ? (document.getElementById("order-block")?.value || "A") : "";
  const tableNumber = orderType === "mesa" ? (document.getElementById("order-table")?.value.trim() || "") : "";
  const isPaid = orderType !== "mesa" && Boolean(document.getElementById("order-is-paid")?.checked);
  const address = orderType === "entrega" ? (document.getElementById("order-address")?.value.trim() || "") : "";
  const deliveryFee =
    orderType === "entrega"
      ? Math.max(0, parseFloat(document.getElementById("order-delivery-fee")?.value) || 0)
      : 0;

  if (orderType === "mesa" && !tableNumber) {
    alert("Informe o número da mesa.");
    return;
  }

  if (p3Mode === "edit-order" && editingOrderId) {
    const existing = state.orders.find((o) => o.id === editingOrderId);
    if (existing) {
      saveItem("orders", {
        ...existing,
        items,
        clientName,
        notes,
        orderType,
        tableBlock,
        tableNumber,
        isPaid,
        address,
        deliveryFee
      });
    }
  } else {
    saveItem("orders", {
      id: uid(),
      attendantName: currentAttendant ? currentAttendant.name : "Atendente",
      clientName,
      notes,
      orderType,
      tableBlock,
      tableNumber,
      isPaid,
      address,
      deliveryFee,
      items,
      status: "ativo",
      createdAt: new Date().toISOString()
    });
  }

  showPage(2);
});

// --- Eventos Modal Produto ---
document.getElementById("btn-cancel-product").addEventListener("click", () => {
  document.getElementById("modal-product").classList.add("hidden");
});

document.getElementById("product-image").addEventListener("change", async (e) => {
  const file = e.target.files?.[0];
  if (!file) return;
  try {
    tempImageBase64 = await compressImage(file);
    document.getElementById("product-image-preview").src = tempImageBase64;
    document.getElementById("product-image-preview-wrap").classList.remove("hidden");
  } catch {
    alert("Não foi possível carregar esta imagem.");
  }
});

document.getElementById("btn-remove-image").addEventListener("click", () => {
  tempImageBase64 = "";
  document.getElementById("product-image").value = "";
  document.getElementById("product-image-preview-wrap").classList.add("hidden");
});

document.getElementById("form-product").addEventListener("submit", (e) => {
  e.preventDefault();
  const id = document.getElementById("product-id").value;
  const name = document.getElementById("product-name").value.trim();
  const price = parseFloat(document.getElementById("product-price").value);
  const category = document.getElementById("product-category").value;
  const byWeight = Boolean(document.getElementById("product-by-weight")?.checked);

  if (!name || isNaN(price) || !category) return;

  saveItem("menu", {
    id: id || uid(),
    name,
    price,
    category,
    byWeight,
    image: tempImageBase64
  });

  document.getElementById("modal-product").classList.add("hidden");
});

// --- Eventos Modal Confirmação ---
document.getElementById("btn-confirm-cancel").addEventListener("click", () => {
  document.getElementById("modal-confirm").classList.add("hidden");
  confirmCallback = null;
});

document.getElementById("btn-confirm-ok").addEventListener("click", () => {
  document.getElementById("modal-confirm").classList.add("hidden");
  if (confirmCallback) confirmCallback();
  confirmCallback = null;
});

// --- Eventos Página 04 (Relatório, Sangria e Alterar PIN) ---
document.getElementById("btn-p4-back").addEventListener("click", () => showPage(2));

document.getElementById("btn-prev-day").addEventListener("click", () => {
  selectedDate = shiftDateStr(selectedDate, -1);
  renderPage4();
});

document.getElementById("btn-next-day").addEventListener("click", () => {
  selectedDate = shiftDateStr(selectedDate, 1);
  renderPage4();
});

document.getElementById("report-date-input").addEventListener("change", (e) => {
  if (e.target.value) {
    selectedDate = e.target.value;
    renderPage4();
  }
});

// Modal Saída de Caixa (Sangria)
document.getElementById("btn-open-cashout-modal")?.addEventListener("click", () => {
  document.getElementById("cashout-amount").value = "";
  document.getElementById("cashout-reason").value = "";
  document.getElementById("modal-cashout").classList.remove("hidden");
  document.getElementById("cashout-amount").focus();
});

document.getElementById("btn-cancel-cashout")?.addEventListener("click", () => {
  document.getElementById("modal-cashout").classList.add("hidden");
});

document.getElementById("btn-confirm-cashout")?.addEventListener("click", () => {
  const amount = parseFloat(document.getElementById("cashout-amount").value);
  const reason = document.getElementById("cashout-reason").value.trim();

  if (isNaN(amount) || amount <= 0) {
    alert("Informe um valor válido para a saída de caixa.");
    return;
  }
  if (!reason) {
    alert("Informe o motivo ou descrição da saída.");
    return;
  }

  document.getElementById("modal-cashout").classList.add("hidden");
  saveCashOut(amount, reason);
});

// Modal Alterar PIN do Gerente
document.getElementById("btn-open-pin-modal")?.addEventListener("click", () => {
  document.getElementById("pin-current").value = "";
  document.getElementById("pin-new").value = "";
  document.getElementById("pin-confirm").value = "";
  document.getElementById("modal-change-pin").classList.remove("hidden");
  document.getElementById("pin-current").focus();
});

document.getElementById("btn-cancel-pin")?.addEventListener("click", () => {
  document.getElementById("modal-change-pin").classList.add("hidden");
});

document.getElementById("btn-confirm-pin")?.addEventListener("click", () => {
  const currentVal = document.getElementById("pin-current").value.trim();
  const newVal = document.getElementById("pin-new").value.trim();
  const confirmVal = document.getElementById("pin-confirm").value.trim();

  if (currentVal !== getActiveManagerPin()) {
    alert("O PIN atual está incorreto.");
    return;
  }
  if (newVal.length < 4) {
    alert("O novo PIN deve ter pelo menos 4 dígitos.");
    return;
  }
  if (newVal !== confirmVal) {
    alert("A confirmação do novo PIN não confere.");
    return;
  }

  saveManagerPin(newVal).then(() => {
    document.getElementById("modal-change-pin").classList.add("hidden");
    alert("PIN de gerente alterado com sucesso!");
  });
});

// Finalizar turno e enviar para o WhatsApp
document.getElementById("btn-finish-shift").addEventListener("click", () => {
  const today = getLocalDateStr();
  const {
    itemsList,
    revenue,
    ordersCount,
    paymentTotals,
    cashOutsList,
    cashOutsTotal,
    netCash,
    cancellationsList
  } = getAggregatedReport(today);

  if (!itemsList.length && !cashOutsList.length) {
    alert("Não há pedidos finalizados ou movimentações neste turno para encerrar.");
    return;
  }

  openConfirmModal(
    "Finalizar Turno",
    "Deseja encerrar o turno atual e enviar o relatório para o WhatsApp?",
    () => {
      const timeNow = new Date().toLocaleTimeString("pt-BR", {
        hour: "2-digit",
        minute: "2-digit"
      });
      const dateBr = today.split("-").reverse().join("/");

      const lines = [
        `*FECHAMENTO DE TURNO — CASA DO GALETO*`,
        `Data: ${dateBr} às ${timeNow}`,
        `Responsável: ${currentAttendant ? currentAttendant.name : "Equipe"}`,
        `Pedidos finalizados: ${ordersCount}`,
        ``,
        `*FORMAS DE PAGAMENTO:*`,
        `• Pix: ${formatMoney(paymentTotals.pix)}`,
        `• Dinheiro (bruto): ${formatMoney(paymentTotals.cash)}`,
        `• Débito: ${formatMoney(paymentTotals.debit)}`,
        `• Crédito: ${formatMoney(paymentTotals.credit)}`
      ];

      if (cashOutsList.length) {
        lines.push(
          ``,
          `*SAÍDAS DE CAIXA (SANGRIAS):*`,
          ...cashOutsList.map(
            (c) => `• ${formatOrderTime(c.createdAt)} - ${c.reason}: -${formatMoney(c.amount)}`
          ),
          `• Total de saídas: -${formatMoney(cashOutsTotal)}`
        );
      }

      lines.push(`*DINHEIRO LÍQUIDO EM CAIXA: ${formatMoney(netCash)}*`);

      if (cancellationsList.length) {
        lines.push(
          ``,
          `*CANCELAMENTOS (${cancellationsList.length}):*`,
          ...cancellationsList.map(
            (c) =>
              `• ${formatOrderTime(c.cancelledAt)} - ${c.orderLabel} (${formatMoney(c.total)}) — ${c.reason} [por ${c.cancelledBy}]`
          )
        );
      }

      lines.push(
        ``,
        `*RESUMO DE PRODUTOS:*`,
        ...(itemsList.length
          ? itemsList.map((i) => `• ${i.qty}x ${i.name} — ${formatMoney(i.total)}`)
          : [`• Nenhum item vendido`]),
        ``,
        `*TOTAL DE VENDAS: ${formatMoney(revenue)}*`
      );

      const closedShift = {
        closedAt: timeNow,
        ordersCount,
        total: revenue,
        paymentTotals,
        cashOutsTotal,
        netCash,
        cashOuts: cashOutsList,
        cancellations: cancellationsList,
        itemsSummary: itemsList
      };

      if (USE_FIREBASE && db) {
        push(ref(db, `casaDoGaleto/reports/${today}/closedShifts`), closedShift)
          .then(() =>
            Promise.all([
              remove(ref(db, `casaDoGaleto/reports/${today}/openOrders`)),
              remove(ref(db, `casaDoGaleto/reports/${today}/openCashOuts`)),
              remove(ref(db, `casaDoGaleto/reports/${today}/openCancellations`))
            ])
          )
          .catch((err) => handleFirebaseError("fechar turno", err));
      } else {
        const day = ensureLocalDayReport(today);
        day.closedShifts.push(closedShift);
        day.openOrders = [];
        day.openCashOuts = [];
        day.openCancellations = [];
        saveLocalState();
      }

      const whatsappUrl = `https://wa.me/${WHATSAPP_NUMBER}?text=${encodeURIComponent(lines.join("\n"))}`;
      window.open(whatsappUrl, "_blank");
    }
  );
});

// Inicializa o app
initData();
