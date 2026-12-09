let currentUser = null;
let currentServices = [];
let currentPlans = [];
let selectedCategory = "الكل";
let selectedServiceId = "";
let selectedPaymentMethod = "محفظة محلية";
let receiptImageBase64 = "";
let lastOrderId = "";
let authToken = localStorage.getItem("digiserve_token") || "";
let adminPin = sessionStorage.getItem("digiserve_admin_pin") || "";

const ICONS_SVG = {
  game: `<svg width="26" height="26" viewBox="0 0 24 24" fill="none" stroke="#fbbf24" stroke-width="2"><rect x="2" y="6" width="20" height="12" rx="4"/><path d="M6 12h4M8 10v4M15 11h.01M18 13h.01"/></svg>`,
  ai: `<svg width="26" height="26" viewBox="0 0 24 24" fill="none" stroke="#34d399" stroke-width="2"><path d="M12 2v4M12 18v4M4.93 4.93l2.83 2.83M16.24 16.24l2.83 2.83M2 12h4M18 12h4"/><circle cx="12" cy="12" r="4"/></svg>`,
  design: `<svg width="26" height="26" viewBox="0 0 24 24" fill="none" stroke="#38bdf8" stroke-width="2"><path d="M12 19l7-7 3 3-7 7-3-3z"/><path d="M18 13l-1.5-7.5L2 2l3.5 14.5L13 18l5-5z"/></svg>`,
  card: `<svg width="26" height="26" viewBox="0 0 24 24" fill="none" stroke="#818cf8" stroke-width="2"><rect x="2" y="5" width="20" height="14" rx="3"/><path d="M2 10h20M6 15h4"/></svg>`,
  social: `<svg width="26" height="26" viewBox="0 0 24 24" fill="none" stroke="#f472b6" stroke-width="2"><path d="M22 12h-4l-3 9L9 3l-3 9H2"/></svg>`
};

function apiHeaders(extra = {}) {
  const headers = { ...extra };
  if (authToken) headers["Authorization"] = `Bearer ${authToken}`;
  if (adminPin) headers["x-admin-pin"] = adminPin;
  return headers;
}

function getServiceThumbHtml(iconType, accent = "#6366f1") {
  const svg = ICONS_SVG[iconType] || ICONS_SVG.card;
  return `<div class="service-thumb" style="background:${accent}22;border:1px solid ${accent}55;">${svg}</div>`;
}

function switchTab(tabName) {
  document.querySelectorAll(".tab-panel").forEach(el => el.classList.remove("active"));
  document.querySelectorAll(".nav-btn").forEach(btn => btn.classList.remove("active"));
  document.getElementById(`tab-${tabName}`)?.classList.add("active");
  document.querySelector(`.nav-btn[data-tab="${tabName}"]`)?.classList.add("active");
}

function openAuthModal(mode = "login") {
  switchAuthMode(mode);
  document.getElementById("authErrorMsg").textContent = "";
  document.getElementById("authModal").style.display = "grid";
}

function closeAuthModal() {
  document.getElementById("authModal").style.display = "none";
}

function switchAuthMode(mode) {
  const isLogin = mode === "login";
  document.getElementById("loginForm").style.display = isLogin ? "grid" : "none";
  document.getElementById("registerForm").style.display = isLogin ? "none" : "grid";
  document.getElementById("tabLoginBtn").classList.toggle("active", isLogin);
  document.getElementById("tabRegisterBtn").classList.toggle("active", !isLogin);
}

async function logoutUser() {
  await fetch("/api/auth/logout", { method: "POST", headers: apiHeaders() });
  authToken = "";
  localStorage.removeItem("digiserve_token");
  document.getElementById("verifyBanner").style.display = "none";
  await loadState();
}

async function resendOtp() {
  const res = await fetch("/api/auth/resend-otp", { method: "POST", headers: apiHeaders() });
  const data = await res.json();
  if (res.ok && data.demoOtp) {
    document.getElementById("demoOtpHint").textContent = `(رمزك التجريبي: ${data.demoOtp})`;
  }
}

function selectPaymentMethod(btn, accountNo, receiverName) {
  document.querySelectorAll(".method-btn").forEach(b => b.classList.remove("active"));
  btn.classList.add("active");
  selectedPaymentMethod = btn.dataset.method;
  document.getElementById("accountNumberText").textContent = accountNo;
  document.getElementById("receiverNameText").textContent = receiverName;
}

function copyAccountNumber() {
  const text = document.getElementById("accountNumberText").textContent;
  navigator.clipboard?.writeText(text);
  document.getElementById("walletMessage").textContent = `تم نسخ رقم الحساب: ${text}`;
}

function renderCategories(services) {
  const uniqueCats = ["الكل", ...new Set(services.map(s => s.category))];
  document.getElementById("categoriesGrid").innerHTML = uniqueCats.map(cat => `
    <button type="button" class="cat-card ${selectedCategory === cat ? "active" : ""}" onclick="chooseCategory('${cat.replace(/'/g, "\\'")}')">
      ${cat}
    </button>
  `).join("");
}

function chooseCategory(category) {
  selectedCategory = category;
  renderCategories(currentServices);
  renderServicesGrid();
}

function getFilteredServices() {
  const query = (document.getElementById("searchInput").value || "").trim().toLowerCase();
  return currentServices.filter(srv => {
    const matchesCat = selectedCategory === "الكل" || srv.category === selectedCategory;
    const matchesSearch = !query || srv.title.toLowerCase().includes(query) || srv.category.toLowerCase().includes(query);
    return matchesCat && matchesSearch;
  });
}

function renderServicesGrid() {
  const filtered = getFilteredServices();
  const grid = document.getElementById("servicesVisualGrid");

  if (!filtered.length) {
    grid.innerHTML = `<div class="order-meta">لا توجد خدمات مطابقة لبحثك.</div>`;
    return;
  }

  if (!selectedServiceId || !filtered.some(s => s.id === selectedServiceId)) {
    selectedServiceId = filtered[0].id;
  }

  grid.innerHTML = filtered.map(srv => `
    <div class="service-card ${srv.id === selectedServiceId ? "selected" : ""}" onclick="selectServiceCard('${srv.id}')">
      <div class="service-card-top">
        ${getServiceThumbHtml(srv.iconType, srv.accent)}
        <span class="service-badge">${srv.badge || srv.category}</span>
      </div>
      <div class="service-title">${srv.title}</div>
      <div class="service-footer">
        <span class="order-meta">⏱️ ${srv.deliveryTime || "فوري"}</span>
        <div>
          ${srv.salePrice < srv.regularPrice ? `<span class="strike-price">$${Number(srv.regularPrice).toFixed(2)}</span>` : ""}
          <span class="service-price">$${Number(srv.salePrice).toFixed(2)}</span>
        </div>
      </div>
    </div>
  `).join("");

  updateCheckoutBox();
}

function selectServiceCard(serviceId) {
  selectedServiceId = serviceId;
  renderServicesGrid();
  document.getElementById("checkoutCard")?.scrollIntoView({ behavior: "smooth", block: "nearest" });
}

function updateCheckoutBox() {
  const srv = currentServices.find(s => s.id === selectedServiceId);
  if (!srv) return;
  document.getElementById("serviceIdInput").value = srv.id;
  document.getElementById("selectedServiceThumb").outerHTML = getServiceThumbHtml(srv.iconType, srv.accent).replace('class="service-thumb"', 'id="selectedServiceThumb" class="service-thumb"');
  document.getElementById("selectedServiceTitle").textContent = srv.title;
  document.getElementById("selectedServiceCategory").textContent = `${srv.category} • ${srv.badge || "متاح"}`;
  document.getElementById("targetLabel").textContent = srv.inputLabel;
  document.getElementById("deliveryTimeText").textContent = srv.deliveryTime || "فوري";
  document.getElementById("selectedPrice").textContent = `$${Number(srv.salePrice).toFixed(2)}`;

  const strikeEl = document.getElementById("regularPriceStrike");
  if (srv.salePrice < srv.regularPrice) {
    strikeEl.textContent = `$${Number(srv.regularPrice).toFixed(2)}`;
    strikeEl.style.display = "inline";
  } else {
    strikeEl.style.display = "none";
  }
}

function renderPlans(plans) {
  const activePlanId = currentUser?.planId || "free";
  document.getElementById("plansGrid").innerHTML = plans.map(plan => {
    const isCurrent = activePlanId === plan.id;
    return `
      <div class="plan-card ${isCurrent ? "active-plan" : ""}">
        <div style="display:flex;justify-content:space-between;align-items:center;">
          <strong>${plan.name}</strong>
          <span class="service-badge">${plan.badge}</span>
        </div>
        <div class="plan-price">${plan.price === 0 ? "مجاناً" : `$${Number(plan.price).toFixed(2)} / شهر`}</div>
        <ul class="plan-features">
          ${(plan.features || []).map(f => `<li>${f}</li>`).join("")}
        </ul>
        ${isCurrent
          ? `<button type="button" class="btn ghost full" disabled>✓ باقتك الحالية</button>`
          : plan.price > 0
            ? `<button type="button" class="btn primary full" onclick="subscribePlan('${plan.id}')">تفعيل الباقة الآن</button>`
            : ``}
      </div>
    `;
  }).join("");
}

async function subscribePlan(planId) {
  const msgEl = document.getElementById("planMessage");
  if (!currentUser) {
    openAuthModal("login");
    return;
  }
  const res = await fetch("/api/plans/subscribe", {
    method: "POST",
    headers: apiHeaders({ "Content-Type": "application/json" }),
    body: JSON.stringify({ planId })
  });
  const data = await res.json();
  msgEl.textContent = data.message || data.error || "";
  if (res.ok) await loadState();
}

function showReceiptModal(order) {
  lastOrderId = order.id;
  document.getElementById("receiptDetails").innerHTML = `
    <div><strong>رقم العملية:</strong> ${order.id}</div>
    <div><strong>الخدمة:</strong> ${order.serviceTitle}</div>
    <div><strong>الحساب المستهدف:</strong> ${order.targetAccount}</div>
    <div><strong>المبلغ المدفوع:</strong> $${Number(order.pricePaid).toFixed(2)}</div>
    <div><strong>الحالة:</strong> مكتمل وفوري ✅</div>
  `;
  document.getElementById("receiptModal").style.display = "grid";
}

function closeReceiptModal() {
  document.getElementById("receiptModal").style.display = "none";
}

function copyOrderId() {
  if (!lastOrderId) return;
  navigator.clipboard?.writeText(lastOrderId);
  closeReceiptModal();
}

function renderOrders(orders) {
  const container = document.getElementById("ordersList");
  if (!currentUser) {
    container.innerHTML = `<div class="order-meta">سجّل الدخول لعرض سجل طلباتك الخاص.</div>`;
    return;
  }
  if (!orders.length) {
    container.innerHTML = `<div class="order-meta">لا توجد طلبات منفذة حتى الآن.</div>`;
    return;
  }
  container.innerHTML = orders.map(o => `
    <div class="order-item">
      <div class="order-left">
        ${getServiceThumbHtml(o.iconType || "card")}
        <div>
          <div><strong>${o.serviceTitle}</strong></div>
          <div class="order-meta">${o.targetAccount} • ${o.id}</div>
        </div>
      </div>
      <div style="text-align:left;">
        <div><strong>$${Number(o.pricePaid).toFixed(2)}</strong></div>
        <span class="pill ok">مكتمل</span>
      </div>
    </div>
  `).join("");
}

function renderUserDeposits(deposits) {
  const userList = document.getElementById("userDepositsList");
  if (!currentUser) {
    userList.innerHTML = `<div class="order-meta">سجّل الدخول لمتابعة إيداعاتك.</div>`;
    return;
  }
  const statusPill = (st) => {
    if (st === "Approved") return `<span class="pill ok">مقبول</span>`;
    if (st === "Rejected") return `<span class="pill no">مرفوض</span>`;
    return `<span class="pill wait">بانتظار التأكيد</span>`;
  };
  userList.innerHTML = deposits.length ? deposits.map(d => `
    <div class="order-item">
      <div>
        <div><strong>$${Number(d.amount).toFixed(2)}</strong> عبر ${d.method}</div>
        <div class="order-meta">مرجع: ${d.reference} • ${d.id}</div>
      </div>
      <div>${statusPill(d.status)}</div>
    </div>
  `).join("") : `<div class="order-meta">لا توجد عمليات إيداع بعد.</div>`;
}

async function loadAdminOverview() {
  if (!adminPin) return;
  const res = await fetch("/api/admin/overview", { headers: apiHeaders() });
  if (!res.ok) return;
  const data = await res.json();

  document.getElementById("adminLockBox").style.display = "none";
  document.getElementById("adminContentBox").style.display = "grid";

  const totalProfit = (data.orders || []).reduce((acc, item) => acc + Number(item.profit || 0), 0);
  const pendingCount = (data.deposits || []).filter(d => d.status === "Pending").length;

  document.getElementById("totalProfitStat").textContent = `$${totalProfit.toFixed(2)}`;
  document.getElementById("totalUsersStat").textContent = String(data.usersCount || 0);
  document.getElementById("pendingDepositsStat").textContent = String(pendingCount);
  document.getElementById("marginInput").value = data.profitMarginPercent ?? 22;

  const statusPill = (st) => {
    if (st === "Approved") return `<span class="pill ok">مقبول</span>`;
    if (st === "Rejected") return `<span class="pill no">مرفوض</span>`;
    return `<span class="pill wait">معلّق</span>`;
  };

  document.getElementById("adminDepositsList").innerHTML = (data.deposits || []).length
    ? data.deposits.map(d => `
      <div class="order-item">
        <div>
          <div><strong>$${Number(d.amount).toFixed(2)}</strong> — ${d.userName || "مستخدم"} (${d.method})</div>
          <div class="order-meta">مرجع: ${d.reference} ${d.receiptUrl ? `• <a href="${d.receiptUrl}" target="_blank" style="color:#818cf8;">عرض الإيصال</a>` : ""}</div>
        </div>
        <div class="row">
          ${d.status === "Pending" ? `
            <button type="button" class="btn success sm" onclick="handleDepositAction('${d.id}', 'approve')">✅ قبول</button>
            <button type="button" class="btn danger sm" onclick="handleDepositAction('${d.id}', 'reject')">❌ رفض</button>
          ` : statusPill(d.status)}
        </div>
      </div>
    `).join("")
    : `<div class="order-meta">لا توجد إيداعات للمراجعة.</div>`;
}

async function handleDepositAction(depositId, action) {
  const res = await fetch("/api/admin/deposits/action", {
    method: "POST",
    headers: apiHeaders({ "Content-Type": "application/json" }),
    body: JSON.stringify({ depositId, action })
  });
  if (res.ok) await loadState();
}

async function loadState() {
  const res = await fetch("/api/state", { headers: apiHeaders() });
  const data = await res.json();

  currentUser = data.user || null;
  currentServices = data.services || [];
  currentPlans = data.plans || [];

  if (currentUser) {
    document.getElementById("guestHeaderActions").style.display = "none";
    document.getElementById("userHeaderActions").style.display = "flex";
    document.getElementById("walletBalance").textContent = Number(currentUser.walletBalance).toFixed(2);
    const planObj = currentPlans.find(p => p.id === currentUser.planId);
    document.getElementById("userPlanBadge").textContent = `${currentUser.verified ? "✓ " : ""}${planObj ? planObj.id.toUpperCase() : "FREE"}`;
    document.getElementById("verifyBanner").style.display = currentUser.verified ? "none" : "flex";
  } else {
    document.getElementById("guestHeaderActions").style.display = "flex";
    document.getElementById("userHeaderActions").style.display = "none";
    document.getElementById("verifyBanner").style.display = "none";
  }

  renderCategories(currentServices);
  renderServicesGrid();
  renderPlans(currentPlans);
  renderOrders(data.orders || []);
  renderUserDeposits(data.deposits || []);
  await loadAdminOverview();
}

document.getElementById("searchInput").addEventListener("input", renderServicesGrid);

document.getElementById("receiptFile").addEventListener("change", (e) => {
  const file = e.target.files?.[0];
  if (!file) return;
  const reader = new FileReader();
  reader.onload = () => {
    receiptImageBase64 = String(reader.result || "");
    document.getElementById("receiptPreviewImg").src = receiptImageBase64;
    document.getElementById("receiptPreviewBox").style.display = "block";
  };
  reader.readAsDataURL(file);
});

document.getElementById("registerForm").addEventListener("submit", async (e) => {
  e.preventDefault();
  const errEl = document.getElementById("authErrorMsg");
  const res = await fetch("/api/auth/register", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      fullName: document.getElementById("regFullName").value,
      contact: document.getElementById("regContact").value,
      password: document.getElementById("regPassword").value
    })
  });
  const data = await res.json();
  if (!res.ok) {
    errEl.textContent = data.error || "تعذر إنشاء الحساب.";
    return;
  }
  authToken = data.token;
  localStorage.setItem("digiserve_token", authToken);
  if (data.demoOtp) {
    document.getElementById("demoOtpHint").textContent = `(رمزك التجريبي: ${data.demoOtp})`;
  }
  closeAuthModal();
  await loadState();
});

document.getElementById("loginForm").addEventListener("submit", async (e) => {
  e.preventDefault();
  const errEl = document.getElementById("authErrorMsg");
  const res = await fetch("/api/auth/login", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      contact: document.getElementById("loginContact").value,
      password: document.getElementById("loginPassword").value
    })
  });
  const data = await res.json();
  if (!res.ok) {
    errEl.textContent = data.error || "فشل تسجيل الدخول.";
    return;
  }
  authToken = data.token;
  localStorage.setItem("digiserve_token", authToken);
  if (data.demoOtp) {
    document.getElementById("demoOtpHint").textContent = `(رمزك التجريبي: ${data.demoOtp})`;
  }
  closeAuthModal();
  await loadState();
});

document.getElementById("otpQuickForm").addEventListener("submit", async (e) => {
  e.preventDefault();
  const res = await fetch("/api/auth/verify-otp", {
    method: "POST",
    headers: apiHeaders({ "Content-Type": "application/json" }),
    body: JSON.stringify({ otp: document.getElementById("otpInput").value })
  });
  const data = await res.json();
  if (!res.ok) {
    alert(data.error || "رمز التحقق غير صحيح.");
    return;
  }
  document.getElementById("otpInput").value = "";
  await loadState();
});

document.getElementById("orderForm").addEventListener("submit", async (e) => {
  e.preventDefault();
  if (!currentUser) {
    openAuthModal("login");
    return;
  }
  const statusEl = document.getElementById("statusMessage");
  statusEl.textContent = "جاري تنفيذ الطلب...";
  const res = await fetch("/api/orders", {
    method: "POST",
    headers: apiHeaders({ "Content-Type": "application/json" }),
    body: JSON.stringify({
      serviceId: document.getElementById("serviceIdInput").value,
      targetAccount: document.getElementById("targetAccount").value
    })
  });
  const data = await res.json();
  if (!res.ok) {
    statusEl.textContent = data.error || "حدث خطأ.";
    return;
  }
  statusEl.textContent = "";
  document.getElementById("targetAccount").value = "";
  showReceiptModal(data.order);
  await loadState();
});

document.getElementById("depositForm").addEventListener("submit", async (e) => {
  e.preventDefault();
  if (!currentUser) {
    openAuthModal("login");
    return;
  }
  const msgEl = document.getElementById("walletMessage");
  const res = await fetch("/api/deposit", {
    method: "POST",
    headers: apiHeaders({ "Content-Type": "application/json" }),
    body: JSON.stringify({
      amount: document.getElementById("depositAmount").value,
      method: selectedPaymentMethod,
      reference: document.getElementById("depositRef").value,
      receiptImage: receiptImageBase64
    })
  });
  const data = await res.json();
  if (!res.ok) {
    msgEl.textContent = data.error || "تعذر الشحن.";
    return;
  }
  document.getElementById("depositAmount").value = "";
  document.getElementById("depositRef").value = "";
  document.getElementById("receiptFile").value = "";
  document.getElementById("receiptPreviewBox").style.display = "none";
  receiptImageBase64 = "";
  msgEl.textContent = data.message;
  await loadState();
});

document.getElementById("adminLoginForm").addEventListener("submit", async (e) => {
  e.preventDefault();
  const pin = document.getElementById("adminPinInput").value;
  adminPin = pin;
  const res = await fetch("/api/admin/overview", { headers: apiHeaders() });
  if (!res.ok) {
    adminPin = "";
    document.getElementById("adminAuthError").textContent = "رمز الإدارة غير صحيح.";
    return;
  }
  sessionStorage.setItem("digiserve_admin_pin", pin);
  document.getElementById("adminAuthError").textContent = "";
  await loadState();
});

document.getElementById("addServiceForm").addEventListener("submit", async (e) => {
  e.preventDefault();
  const res = await fetch("/api/admin/services", {
    method: "POST",
    headers: apiHeaders({ "Content-Type": "application/json" }),
    body: JSON.stringify({
      title: document.getElementById("newSrvTitle").value,
      category: document.getElementById("newSrvCategory").value,
      providerCost: document.getElementById("newSrvCost").value,
      inputLabel: document.getElementById("newSrvInputLabel").value,
      iconType: document.getElementById("newSrvIconType").value
    })
  });
  if (res.ok) {
    e.target.reset();
    document.getElementById("adminMessage").textContent = "تمت إضافة الخدمة بنجاح.";
    await loadState();
  }
});

document.getElementById("settingsForm").addEventListener("submit", async (e) => {
  e.preventDefault();
  const res = await fetch("/api/settings", {
    method: "POST",
    headers: apiHeaders({ "Content-Type": "application/json" }),
    body: JSON.stringify({
      profitMarginPercent: Number(document.getElementById("marginInput").value)
    })
  });
  if (res.ok) {
    document.getElementById("adminMessage").textContent = "تم حفظ نسبة الربح.";
    await loadState();
  }
});

loadState();