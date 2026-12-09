let currentUser = null;
let currentUserKyc = null;
let currentServices = [];
let currentPlans = [];
let selectedCategory = "الكل";
let selectedServiceId = "";
let selectedPaymentMethod = "محفظة محلية";
let receiptImageBase64 = "";
let cardImageBase64 = "";
let lastOrderId = "";
let authToken = localStorage.getItem("digiserve_token") || "";
let adminPin = sessionStorage.getItem("digiserve_admin_pin") || "";

const SCENE_META = {
  gaming: {
    label: " واجهة شحن الألعاب الفوري",
    cssClass: "scene-gaming",
    badge: "GAME ZONE"
  },
  binance: {
    label: " واجهة Binance و USDT الرقمية",
    cssClass: "scene-binance",
    badge: "BINANCE PAY"
  },
  ai: {
    label: " واجهة اشتراكات الذكاء الاصطناعي",
    cssClass: "scene-ai",
    badge: "AI PRO"
  },
  design: {
    label: " واجهة التصميم والأدوات الرقمية",
    cssClass: "scene-design",
    badge: "CREATIVE"
  },
  card: {
    label: " واجهة البطاقات الرقمية والأكواد",
    cssClass: "scene-card",
    badge: "GIFT CARD"
  }
};

function apiHeaders(extra = {}) {
  const headers = { ...extra };
  if (authToken) headers["Authorization"] = `Bearer ${authToken}`;
  if (adminPin) headers["x-admin-pin"] = adminPin;
  return headers;
}

function getScene(type) {
  return SCENE_META[type] || SCENE_META.card;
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
  await loadState();
}

function logoutStaff() {
  adminPin = "";
  sessionStorage.removeItem("digiserve_admin_pin");
  document.getElementById("adminContentBox").style.display = "none";
  document.getElementById("adminLockBox").style.display = "block";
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
    grid.innerHTML = `<div class="order-meta">لا توجد خدمات مطابقة.</div>`;
    return;
  }

  if (!selectedServiceId || !filtered.some(s => s.id === selectedServiceId)) {
    selectedServiceId = filtered[0].id;
  }

  grid.innerHTML = filtered.map(srv => {
    const sc = getScene(srv.sceneType);
    return `
      <div class="service-card ${srv.id === selectedServiceId ? "selected" : ""}" onclick="selectServiceCard('${srv.id}')">
        <div class="scene-preview ${sc.cssClass}">
          <div>
            <div class="scene-label">${sc.badge}</div>
            <div class="order-meta">${srv.category}</div>
          </div>
          <span class="pill ok">${srv.badge || "متاح"}</span>
        </div>
        <div class="service-title">${srv.title}</div>
        <div class="service-footer">
          <span class="order-meta"> ${srv.deliveryTime || "فوري"}</span>
          <div>
            ${srv.salePrice < srv.regularPrice ? `<span class="strike-price">$${Number(srv.regularPrice).toFixed(2)}</span>` : ""}
            <span class="service-price">$${Number(srv.salePrice).toFixed(2)}</span>
          </div>
        </div>
      </div>
    `;
  }).join("");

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
  const sc = getScene(srv.sceneType);

  document.getElementById("operationBanner").className = `op-banner ${sc.cssClass}`;
  document.getElementById("operationBanner").innerHTML = `
    <div>
      <div class="scene-label">${sc.label}</div>
      <h2 style="margin:4px 0 0;">${srv.title}</h2>
    </div>
    <span class="pill ok">${srv.category}</span>
  `;

  document.getElementById("serviceIdInput").value = srv.id;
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

function renderIdentitySection() {
  const card = document.getElementById("walletIdentityCard");
  const statusEl = document.getElementById("kycCurrentStatusText");
  const rejectNote = document.getElementById("identityRejectionNote");

  if (!currentUser) {
    card.style.display = "none";
    statusEl.textContent = "يرجى تسجيل الدخول لرفع البطاقة وطلب التوثيق.";
    return;
  }

  card.style.display = "block";
  document.getElementById("identityName").textContent = currentUser.fullName;
  document.getElementById("identityMeta").textContent = `${currentUser.contact}  رقم الحساب: ${currentUser.id}`;

  const pill = document.getElementById("identityStatusPill");
  const headerKyc = document.getElementById("userKycBadge");

  if (currentUser.kycStatus === "verified") {
    pill.className = "pill ok";
    pill.textContent = "موثق بالبطاقة ";
    headerKyc.className = "badge kyc-ok";
    headerKyc.textContent = "موثق ";
    statusEl.textContent = `حسابك موثق بالكامل (رقم البطاقة: ${currentUser.idCardNumber || "معتمد"})`;
    rejectNote.style.display = "none";
  } else if (currentUser.kycStatus === "pending_owner") {
    pill.className = "pill wait";
    pill.textContent = "بانتظار موافقة المالك";
    headerKyc.className = "badge kyc-wait";
    headerKyc.textContent = "قيد موافقة المالك";
    statusEl.textContent = "تم رفع البطاقة بنجاح وحسابك الآن بانتظار موافقة المالك.";
    rejectNote.style.display = "none";
  } else if (currentUser.kycStatus === "rejected") {
    pill.className = "pill no";
    pill.textContent = "مرفوض - أعد رفع البطاقة";
    headerKyc.className = "badge kyc-wait";
    headerKyc.textContent = "مرفوض";
    statusEl.textContent = "تم رفض طلب التوثيق السابق يمكنك إعادة إرسال صورة أوضح.";
    rejectNote.textContent = `سبب الرفض: ${currentUser.kycRejectionReason || "يرجى مراجعة البيانات"}`;
    rejectNote.style.display = "block";
  } else {
    pill.className = "pill wait";
    pill.textContent = "غير موثق";
    headerKyc.className = "badge kyc-wait";
    headerKyc.textContent = "غير موثق";
    statusEl.textContent = "لم يتم توثيق الحساب بالبطاقة بعد.";
    rejectNote.style.display = "none";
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
          <span class="pill ok">${plan.badge}</span>
        </div>
        <div class="plan-price">${plan.price === 0 ? "مجانا" : `$${Number(plan.price).toFixed(2)} / شهر`}</div>
        <ul class="plan-features">
          ${(plan.features || []).map(f => `<li>${f}</li>`).join("")}
        </ul>
        ${isCurrent
          ? `<button type="button" class="btn ghost full" disabled> باقتك الحالية</button>`
          : plan.price > 0
            ? `<button type="button" class="btn primary full" onclick="subscribePlan('${plan.id}')">تفعيل الباقة</button>`
            : ``}
      </div>
    `;
  }).join("");
}

async function subscribePlan(planId) {
  if (!currentUser) return openAuthModal("login");
  const res = await fetch("/api/plans/subscribe", {
    method: "POST",
    headers: apiHeaders({ "Content-Type": "application/json" }),
    body: JSON.stringify({ planId })
  });
  const data = await res.json();
  document.getElementById("planMessage").textContent = data.message || data.error || "";
  if (res.ok) await loadState();
}

function showReceiptModal(order) {
  lastOrderId = order.id;
  const sc = getScene(order.sceneType);
  document.getElementById("receiptDetails").innerHTML = `
    <div><strong>نوع العملية:</strong> ${sc.label}</div>
    <div><strong>رقم العملية:</strong> ${order.id}</div>
    <div><strong>الخدمة:</strong> ${order.serviceTitle}</div>
    <div><strong>الحساب:</strong> ${order.targetAccount}</div>
    <div><strong>المبلغ:</strong> $${Number(order.pricePaid).toFixed(2)}</div>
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
    container.innerHTML = `<div class="order-meta">سجل الدخول لعرض عملياتك.</div>`;
    return;
  }
  if (!orders.length) {
    container.innerHTML = `<div class="order-meta">لا توجد عمليات منفذة بعد.</div>`;
    return;
  }
  container.innerHTML = orders.map(o => {
    const sc = getScene(o.sceneType);
    return `
      <div class="order-item">
        <div>
          <div><strong>${o.serviceTitle}</strong> <span class="order-meta">(${sc.badge})</span></div>
          <div class="order-meta">${o.targetAccount}  ${o.id}</div>
        </div>
        <div style="text-align:left;">
          <div><strong>$${Number(o.pricePaid).toFixed(2)}</strong></div>
          <span class="pill ok">مكتمل</span>
        </div>
      </div>
    `;
  }).join("");
}

function renderUserDeposits(deposits) {
  const userList = document.getElementById("userDepositsList");
  if (!currentUser) {
    userList.innerHTML = `<div class="order-meta">سجل الدخول لعرض الإيداعات.</div>`;
    return;
  }
  const pill = (st) => st === "Approved"
    ? `<span class="pill ok">مقبول</span>`
    : st === "Rejected" ? `<span class="pill no">مرفوض</span>` : `<span class="pill wait">قيد المراجعة</span>`;

  userList.innerHTML = deposits.length ? deposits.map(d => `
    <div class="order-item">
      <div>
        <div><strong>$${Number(d.amount).toFixed(2)}</strong> عبر ${d.method}</div>
        <div class="order-meta">مرجع: ${d.reference}  ${d.id}</div>
      </div>
      <div>${pill(d.status)}</div>
    </div>
  `).join("") : `<div class="order-meta">لا توجد إيداعات بعد.</div>`;
}

async function loadAdminOverview() {
  if (!adminPin) return;
  const res = await fetch("/api/admin/overview", { headers: apiHeaders() });
  if (!res.ok) return;
  const data = await res.json();

  document.getElementById("adminLockBox").style.display = "none";
  document.getElementById("adminContentBox").style.display = "grid";

  const isOwner = data.role === "owner";
  document.getElementById("activeRoleLabel").textContent = isOwner ? "المالك (Owner)" : "مشرف (Moderator)";
  document.getElementById("rolePermissionsDesc").textContent = isOwner
    ? "صلاحية كاملة: اعتماد/رفض البطاقات والإيداعات إضافة الخدمات وتعديل الأرباح."
    : "صلاحية إشرافية: مراجعة طلبات الإيداع وعرض الحالات.";
  document.getElementById("ownerOnlySection").style.display = isOwner ? "grid" : "none";

  const totalProfit = (data.orders || []).reduce((acc, item) => acc + Number(item.profit || 0), 0);
  const pendingKyc = (data.kycRequests || []).filter(k => k.status === "Pending").length;

  document.getElementById("totalProfitStat").textContent = `$${totalProfit.toFixed(2)}`;
  document.getElementById("totalUsersStat").textContent = String(data.usersCount || 0);
  document.getElementById("pendingKycStat").textContent = String(pendingKyc);
  document.getElementById("marginInput").value = data.profitMarginPercent ?? 22;

  document.getElementById("adminKycList").innerHTML = (data.kycRequests || []).length
    ? data.kycRequests.map(k => {
      const kPill = k.status === "Approved"
        ? `<span class="pill ok">معتمد </span>`
        : k.status === "Rejected" ? `<span class="pill no">مرفوض</span>` : `<span class="pill wait">بانتظار المالك</span>`;
      return `
        <div class="order-item">
          <div>
            <div><strong>${k.idFullName}</strong> - بطاقة: <strong>${k.idCardNumber}</strong></div>
            <div class="order-meta">الحساب: ${k.userName} (${k.userContact}) ${k.cardImageUrl ? ` <a href="${k.cardImageUrl}" target="_blank" style="color:#818cf8;">عرض صورة البطاقة</a>` : ""}</div>
          </div>
          <div class="row">
            ${(k.status === "Pending" && isOwner) ? `
              <button type="button" class="btn success sm" onclick="handleKycAction('${k.id}', 'approve')"> موافقة المالك</button>
              <button type="button" class="btn danger sm" onclick="handleKycAction('${k.id}', 'reject')"> رفض</button>
            ` : kPill}
          </div>
        </div>
      `;
    }).join("")
    : `<div class="order-meta">لا توجد طلبات توثيق بالبطاقة حاليا.</div>`;

  const depPill = (st) => st === "Approved"
    ? `<span class="pill ok">مقبول</span>`
    : st === "Rejected" ? `<span class="pill no">مرفوض</span>` : `<span class="pill wait">معلق</span>`;

  document.getElementById("adminDepositsList").innerHTML = (data.deposits || []).length
    ? data.deposits.map(d => `
      <div class="order-item">
        <div>
          <div><strong>$${Number(d.amount).toFixed(2)}</strong> - ${d.userName || "مستخدم"} (${d.method})</div>
          <div class="order-meta">مرجع: ${d.reference} ${d.receiptUrl ? ` <a href="${d.receiptUrl}" target="_blank" style="color:#818cf8;">عرض الإيصال</a>` : ""}</div>
        </div>
        <div class="row">
          ${d.status === "Pending" ? `
            <button type="button" class="btn success sm" onclick="handleDepositAction('${d.id}', 'approve')"> قبول</button>
            <button type="button" class="btn danger sm" onclick="handleDepositAction('${d.id}', 'reject')"> رفض</button>
          ` : depPill(d.status)}
        </div>
      </div>
    `).join("")
    : `<div class="order-meta">لا توجد إيداعات.</div>`;
}

async function handleKycAction(kycId, action) {
  let reason = "";
  if (action === "reject") {
    reason = prompt("اكتب سبب رفض البطاقة (اختياري):") || "صورة البطاقة غير واضحة";
  }
  const res = await fetch("/api/admin/kyc/action", {
    method: "POST",
    headers: apiHeaders({ "Content-Type": "application/json" }),
    body: JSON.stringify({ kycId, action, reason })
  });
  const data = await res.json();
  if (!res.ok) return alert(data.error || "تعذر التحديث.");
  await loadState();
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
  currentUserKyc = data.userKyc || null;
  currentServices = data.services || [];
  currentPlans = data.plans || [];

  if (currentUser) {
    document.getElementById("guestHeaderActions").style.display = "none";
    document.getElementById("userHeaderActions").style.display = "flex";
    document.getElementById("walletBalance").textContent = Number(currentUser.walletBalance).toFixed(2);
    document.getElementById("userPlanBadge").textContent = String(currentUser.planId || "free").toUpperCase();
  } else {
    document.getElementById("guestHeaderActions").style.display = "flex";
    document.getElementById("userHeaderActions").style.display = "none";
  }

  renderIdentitySection();
  renderCategories(currentServices);
  renderServicesGrid();
  renderPlans(currentPlans);
  renderOrders(data.orders || []);
  renderUserDeposits(data.deposits || []);
  await loadAdminOverview();
}

document.getElementById("searchInput").addEventListener("input", renderServicesGrid);

document.getElementById("kycCardFile").addEventListener("change", (e) => {
  const file = e.target.files?.[0];
  if (!file) return;
  const reader = new FileReader();
  reader.onload = () => {
    cardImageBase64 = String(reader.result || "");
    document.getElementById("kycPreviewImg").src = cardImageBase64;
    document.getElementById("kycPreviewBox").style.display = "block";
  };
  reader.readAsDataURL(file);
});

document.getElementById("kycForm").addEventListener("submit", async (e) => {
  e.preventDefault();
  if (!currentUser) return openAuthModal("login");
  const msgEl = document.getElementById("kycMessage");
  const res = await fetch("/api/kyc/submit", {
    method: "POST",
    headers: apiHeaders({ "Content-Type": "application/json" }),
    body: JSON.stringify({
      idFullName: document.getElementById("kycFullName").value,
      idCardNumber: document.getElementById("kycCardNumber").value,
      cardImage: cardImageBase64
    })
  });
  const data = await res.json();
  msgEl.textContent = data.message || data.error || "";
  if (res.ok) {
    cardImageBase64 = "";
    document.getElementById("kycPreviewBox").style.display = "none";
    await loadState();
  }
});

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
  if (!res.ok) return (errEl.textContent = data.error || "تعذر إنشاء الحساب.");
  authToken = data.token;
  localStorage.setItem("digiserve_token", authToken);
  closeAuthModal();
  await loadState();
  switchTab("kyc");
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
  if (!res.ok) return (errEl.textContent = data.error || "فشل الدخول.");
  authToken = data.token;
  localStorage.setItem("digiserve_token", authToken);
  closeAuthModal();
  await loadState();
});

document.getElementById("orderForm").addEventListener("submit", async (e) => {
  e.preventDefault();
  if (!currentUser) return openAuthModal("login");
  const statusEl = document.getElementById("statusMessage");
  statusEl.textContent = "جاري التنفيذ...";
  const res = await fetch("/api/orders", {
    method: "POST",
    headers: apiHeaders({ "Content-Type": "application/json" }),
    body: JSON.stringify({
      serviceId: document.getElementById("serviceIdInput").value,
      targetAccount: document.getElementById("targetAccount").value
    })
  });
  const data = await res.json();
  if (!res.ok) return (statusEl.textContent = data.error || "حدث خطأ.");
  statusEl.textContent = "";
  document.getElementById("targetAccount").value = "";
  showReceiptModal(data.order);
  await loadState();
});

document.getElementById("depositForm").addEventListener("submit", async (e) => {
  e.preventDefault();
  if (!currentUser) return openAuthModal("login");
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
  document.getElementById("walletMessage").textContent = data.message || data.error || "";
  if (res.ok) {
    document.getElementById("depositAmount").value = "";
    document.getElementById("depositRef").value = "";
    document.getElementById("receiptFile").value = "";
    document.getElementById("receiptPreviewBox").style.display = "none";
    receiptImageBase64 = "";
    await loadState();
  }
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
      sceneType: document.getElementById("newSrvSceneType").value
    })
  });
  const data = await res.json();
  document.getElementById("adminMessage").textContent = data.message || data.error || "";
  if (res.ok) {
    e.target.reset();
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
  const data = await res.json();
  document.getElementById("adminMessage").textContent = data.message || data.error || "";
  if (res.ok) await loadState();
});

loadState();
const ROUTE_PATHS = {
  home: "/",
  kyc: "/kyc",
  wallet: "/wallet",
  owner: "/owner",
  developer: "/developer",
  admin: "/admin"
};

function switchTab(tabName) {
  const targetTab = ROUTE_PATHS[tabName] ? tabName : "home";
  const targetUrl = ROUTE_PATHS[targetTab];

  document.querySelectorAll(".tab-panel").forEach(el => el.classList.remove("active"));
  document.querySelectorAll(".nav-btn").forEach(btn => btn.classList.remove("active"));
  document.getElementById(`tab-${targetTab}`)?.classList.add("active");
  document.querySelector(`.nav-btn[data-tab="${targetTab}"]`)?.classList.add("active");

  if (window.location.pathname !== targetUrl) {
    window.history.pushState({ page: targetTab }, "", targetUrl);
  }
}

window.addEventListener("popstate", () => {
  const pathKey = Object.keys(ROUTE_PATHS).find(k => ROUTE_PATHS[k] === window.location.pathname) || "home";
  document.querySelectorAll(".tab-panel").forEach(el => el.classList.remove("active"));
  document.querySelectorAll(".nav-btn").forEach(btn => btn.classList.remove("active"));
  document.getElementById(`tab-${pathKey}`)?.classList.add("active");
  document.querySelector(`.nav-btn[data-tab="${pathKey}"]`)?.classList.add("active");
});

document.addEventListener("DOMContentLoaded", () => {
  const initialPage = window.__INITIAL_PAGE__ ||
    Object.keys(ROUTE_PATHS).find(k => ROUTE_PATHS[k] === window.location.pathname) ||
    "home";
  switchTab(initialPage);
});

function selectServiceCard(serviceId) {
  selectedServiceId = serviceId;
  renderServicesGrid();
  const inputEl = document.getElementById("targetAccount");
  const cardEl = document.getElementById("checkoutCard");
  if (cardEl) cardEl.scrollIntoView({ behavior: "smooth", block: "nearest" });
  if (inputEl) setTimeout(() => inputEl.focus(), 180);
}

function quickTopupAndSelect() {
  switchTab("wallet");
  const amtEl = document.getElementById("depositAmount");
  if (amtEl) setTimeout(() => amtEl.focus(), 180);
}

function selectServiceCard(serviceId) {
  selectedServiceId = serviceId;
  renderServicesGrid();
  const inputEl = document.getElementById("targetAccount");
  const cardEl = document.getElementById("checkoutCard");
  if (cardEl) cardEl.scrollIntoView({ behavior: "smooth", block: "nearest" });
  if (inputEl) setTimeout(() => inputEl.focus(), 180);
}

function quickTopupAndSelect() {
  switchTab("wallet");
  const amtEl = document.getElementById("depositAmount");
  if (amtEl) setTimeout(() => amtEl.focus(), 180);
}

function syncJeebSessionGate() {
  const isLoggedIn = Boolean(authToken && currentUser);
  const container = document.querySelector("main.container");
  const bottomNav = document.querySelector(".bottom-nav");
  const activeTab = document.querySelector(".tab-panel.active")?.id || "tab-home";
  const isAdminTab = activeTab === "tab-admin";

  const sectionsToGate = [
    "walletIdentityCard",
    "categoriesGrid",
    "servicesVisualGrid",
    "checkoutCard",
    "plansGrid",
    "ordersList",
    "userDepositsList"
  ];

  sectionsToGate.forEach(id => {
    const el = document.getElementById(id);
    if (!el) return;
    if (!isLoggedIn) {
      el.style.setProperty("display", "none", "important");
    } else {
      el.style.removeProperty("display");
    }
  });

  document.querySelectorAll(".search-box, .section-title").forEach(el => {
    if (!isLoggedIn) {
      el.style.setProperty("display", "none", "important");
    } else {
      el.style.removeProperty("display");
    }
  });

  document.querySelectorAll(".nav-btn").forEach(btn => {
    const tab = btn.dataset.tab;
    if (!isLoggedIn) {
      btn.style.setProperty("display", tab === "admin" ? "" : "none", "important");
    } else {
      btn.style.removeProperty("display");
    }
  });

  if (bottomNav) {
    const visibleButtons = Array.from(bottomNav.querySelectorAll(".nav-btn")).filter(
      b => getComputedStyle(b).display !== "none"
    );
    bottomNav.style.gridTemplateColumns = `repeat(${Math.max(visibleButtons.length, 1)}, minmax(0, 1fr))`;
  }

  let gateEl = document.getElementById("jeebLockedGate");
  if (!isLoggedIn && !isAdminTab) {
    if (!gateEl && container) {
      gateEl = document.createElement("section");
      gateEl.id = "jeebLockedGate";
      gateEl.className = "jeeb-gate-card";
      gateEl.innerHTML = `
        <div class="jeeb-gate-icon">🔐</div>
        <h2 style="margin:0;">محفظة DigiServe PRO</h2>
        <p class="order-meta" style="margin:0;font-size:13.5px;line-height:1.7;">
          لحماية حسابك وبياناتك، لا تظهر الخدمات والأرصدة والعمليات إلا بعد تسجيل الدخول.
        </p>
        <div class="row" style="justify-content:center;margin-top:4px;">
          <button type="button" class="btn primary" onclick="openAuthModal('login')">تسجيل الدخول</button>
          <button type="button" class="btn success" onclick="openAuthModal('register')">إنشاء حساب جديد</button>
        </div>
      `;
      container.prepend(gateEl);
    }
    if (gateEl) gateEl.style.display = "grid";
  } else if (gateEl) {
    gateEl.style.display = "none";
  }
}

const _prevLoadState = typeof loadState === "function" ? loadState : null;
if (_prevLoadState) {
  loadState = async function (...args) {
    await _prevLoadState.apply(this, args);
    syncJeebSessionGate();
  };
}

const _prevSwitchTabGate = typeof switchTab === "function" ? switchTab : null;
if (_prevSwitchTabGate) {
  switchTab = function (tabName) {
    const isLoggedIn = Boolean(authToken && currentUser);
    if (!isLoggedIn && tabName !== "admin") {
      syncJeebSessionGate();
      openAuthModal("login");
      return;
    }
    _prevSwitchTabGate.call(this, tabName);
    syncJeebSessionGate();
  };
}

document.addEventListener("DOMContentLoaded", () => {
  syncJeebSessionGate();
  setTimeout(syncJeebSessionGate, 150);
});

function extractNameFromFileName(file) {
  if (!file || !file.name) return "";
  const base = file.name.replace(/\.[^.]+$/, "").replace(/[_-]+/g, " ").trim();
  if (/^(img|dsc|pxl|screenshot|photo|image|id|front|back|selfie|\d+)/i.test(base)) {
    return "";
  }
  return base;
}

function autoFillKycNameFromFiles() {
  const nameInput = document.getElementById("kycFullName");
  const frontInput = document.getElementById("kycFrontFile");
  const backInput = document.getElementById("kycBackFile");
  const selfieInput = document.getElementById("kycSelfieFile");
  if (!nameInput) return;

  const candidate =
    extractNameFromFileName(frontInput?.files?.[0]) ||
    extractNameFromFileName(backInput?.files?.[0]) ||
    (typeof currentUser !== "undefined" && currentUser?.fullName ? currentUser.fullName : "");

  if (candidate && !nameInput.value.trim()) {
    nameInput.value = candidate;
  }
}

async function submitThreeStepKyc(e) {
  e.preventDefault();
  const cardNum = document.getElementById("kycCardNumber")?.value.trim() || "";
  const frontFile = document.getElementById("kycFrontFile")?.files?.[0];
  const backFile = document.getElementById("kycBackFile")?.files?.[0];
  const selfieFile = document.getElementById("kycSelfieFile")?.files?.[0];
  const msgEl = document.getElementById("kycMessage");

  if (!frontFile || !backFile || !selfieFile) {
    if (msgEl) {
      msgEl.textContent = "يرجى إرفاق الصورة الأمامية والخلفية للبطاقة وصورة السيلفي معاً.";
      msgEl.className = "status error";
    }
    return;
  }

  autoFillKycNameFromFiles();
  const extractedName =
    document.getElementById("kycFullName")?.value.trim() ||
    (typeof currentUser !== "undefined" && currentUser?.fullName) ||
    "اسم مستخرج تلقائياً";

  const toBase64 = file =>
    new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(reader.result);
      reader.onerror = reject;
      reader.readAsDataURL(file);
    });

  const [frontBase64, backBase64, selfieBase64] = await Promise.all([
    toBase64(frontFile),
    toBase64(backFile),
    toBase64(selfieFile)
  ]);

  const res = await fetch("/api/kyc/submit", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      ...(typeof authToken !== "undefined" && authToken ? { Authorization: `Bearer ${authToken}` } : {})
    },
    body: JSON.stringify({
      idFullName: extractedName,
      idCardNumber: cardNum || "AUTO-ID",
      cardImage: frontBase64,
      idFrontImage: frontBase64,
      idBackImage: backBase64,
      selfieImage: selfieBase64,
      autoExtractedName: true
    })
  });

  const data = await res.json();
  if (msgEl) {
    msgEl.textContent = data.message || data.error || "تم إرسال طلب التوثيق.";
    msgEl.className = res.ok ? "status success" : "status error";
  }
  if (res.ok && typeof loadState === "function") {
    await loadState();
  }
}

document.addEventListener("DOMContentLoaded", () => {
  const kycForm = document.getElementById("kycForm");
  if (kycForm) {
    kycForm.addEventListener("submit", submitThreeStepKyc, true);
  }
  ["kycFrontFile", "kycBackFile", "kycSelfieFile"].forEach(id => {
    const input = document.getElementById(id);
    if (input) {
      input.addEventListener("change", autoFillKycNameFromFiles);
    }
  });
});
