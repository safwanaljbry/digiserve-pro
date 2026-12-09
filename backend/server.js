const http = require("http");
const fs = require("fs");
const path = require("path");
const crypto = require("crypto");
const { calculateSalePrice, dispatchToProvider } = require("./services/providerService");

const PORT = process.env.PORT || 3000;
const ROOT_DIR = path.resolve(__dirname, "..");
const STORE_PATH = path.join(__dirname, "data", "store.json");
const UPLOADS_DIR = path.join(__dirname, "uploads");
const PUBLIC_HTML = path.join(ROOT_DIR, "frontend", "public", "index.html");
const APP_CSS = path.join(ROOT_DIR, "frontend", "src", "styles", "app.css");
const APP_JS = path.join(ROOT_DIR, "frontend", "src", "scripts", "app.js");

const PAGE_ROUTES = {
  "/": "home",
  "/home": "home",
  "/kyc": "kyc",
  "/wallet": "wallet",
  "/owner": "owner",
  "/developer": "developer",
  "/admin": "admin"
};

if (!fs.existsSync(UPLOADS_DIR)) {
  fs.mkdirSync(UPLOADS_DIR, { recursive: true });
}

function readStore() {
  const raw = fs.readFileSync(STORE_PATH, "utf8");
  const parsed = JSON.parse(raw);
  parsed.users = parsed.users || [];
  parsed.sessions = parsed.sessions || {};
  parsed.kycRequests = parsed.kycRequests || [];
  parsed.deposits = parsed.deposits || [];
  parsed.orders = parsed.orders || [];
  parsed.plans = parsed.plans || [];
  parsed.services = parsed.services || [];
  return parsed;
}

function writeStore(data) {
  fs.writeFileSync(STORE_PATH, JSON.stringify(data, null, 2), "utf8");
}

function saveBase64Image(base64Str, prefix = "img") {
  if (!base64Str || typeof base64Str !== "string" || !base64Str.startsWith("data:image/")) {
    return "";
  }
  const match = base64Str.match(/^data:image\/(png|jpeg|jpg|webp);base64,(.+)$/);
  if (!match) return "";
  const ext = match[1] === "jpeg" ? "jpg" : match[1];
  const fileName = `${prefix}_${Date.now()}_${crypto.randomBytes(3).toString("hex")}.${ext}`;
  fs.writeFileSync(path.join(UPLOADS_DIR, fileName), Buffer.from(match[2], "base64"));
  return `/uploads/${fileName}`;
}

function hashPassword(password, salt = crypto.randomBytes(16).toString("hex")) {
  const derived = crypto.scryptSync(String(password), salt, 64).toString("hex");
  return `${salt}:${derived}`;
}

function verifyPassword(password, storedHash) {
  const [salt, key] = String(storedHash || "").split(":");
  if (!salt || !key) return false;
  const derived = crypto.scryptSync(String(password), salt, 64).toString("hex");
  return crypto.timingSafeEqual(Buffer.from(key, "hex"), Buffer.from(derived, "hex"));
}

function sendJson(res, statusCode, payload) {
  res.writeHead(statusCode, { "Content-Type": "application/json; charset=utf-8" });
  res.end(JSON.stringify(payload));
}

function parseBody(req) {
  return new Promise((resolve, reject) => {
    let body = "";
    req.on("data", chunk => {
      body += chunk.toString("utf8");
      if (body.length > 8 * 1024 * 1024) reject(new Error("حجم البيانات كبير جداً"));
    });
    req.on("end", () => {
      try {
        resolve(body ? JSON.parse(body) : {});
      } catch (err) {
        reject(err);
      }
    });
  });
}

function getAuthenticatedUser(req, store) {
  const authHeader = req.headers["authorization"] || "";
  const token = authHeader.replace(/^Bearer\s+/i, "").trim();
  if (!token || !store.sessions[token]) return null;
  const userId = store.sessions[token];
  return store.users.find(u => u.id === userId) || null;
}

function getStaffRole(req, store) {
  const pin = String(req.headers["x-admin-pin"] || "");
  if (!pin) return null;
  if (pin === String(store.ownerPin || "1234")) return "owner";
  if (store.moderatorPin && pin === String(store.moderatorPin)) return "moderator";
  return null;
}

function sanitizeUser(user) {
  if (!user) return null;
  return {
    id: user.id,
    fullName: user.fullName,
    contact: user.contact,
    role: user.role || "user",
    blocked: Boolean(user.blocked),
    verified: Boolean(user.verified),
    kycStatus: user.kycStatus || "unverified",
    kycRejectionReason: user.kycRejectionReason || "",
    idCardNumber: user.idCardNumber || "",
    walletBalance: Number(user.walletBalance || 0),
    planId: user.planId || "free",
    planExpiresAt: user.planExpiresAt || null,
    createdAt: user.createdAt
  };
}

function serveStandalonePage(res, pageKey) {
  let html = fs.readFileSync(PUBLIC_HTML, "utf8");
  const bootScript = `<script>window.__INITIAL_PAGE__ = "${pageKey}";</script>`;
  html = html.replace("</body>", `${bootScript}\n</body>`);
  res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
  res.end(html);
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, `http://localhost:${PORT}`);
  const pathname = url.pathname.replace(/\/+$/, "") || "/";

  if (req.method === "GET" && Object.prototype.hasOwnProperty.call(PAGE_ROUTES, pathname)) {
    return serveStandalonePage(res, PAGE_ROUTES[pathname]);
  }
  if (req.method === "GET" && pathname === "/styles/app.css") {
    res.writeHead(200, { "Content-Type": "text/css; charset=utf-8" });
    return fs.createReadStream(APP_CSS).pipe(res);
  }
  if (req.method === "GET" && pathname === "/scripts/app.js") {
    res.writeHead(200, { "Content-Type": "application/javascript; charset=utf-8" });
    return fs.createReadStream(APP_JS).pipe(res);
  }
  if (req.method === "GET" && pathname.startsWith("/uploads/")) {
    const safeName = path.basename(pathname);
    const filePath = path.join(UPLOADS_DIR, safeName);
    if (!fs.existsSync(filePath)) return sendJson(res, 404, { error: "الصورة غير موجودة." });
    const ext = path.extname(safeName).toLowerCase();
    const mime = ext === ".png" ? "image/png" : ext === ".webp" ? "image/webp" : "image/jpeg";
    res.writeHead(200, { "Content-Type": mime });
    return fs.createReadStream(filePath).pipe(res);
  }

  // تسجيل حساب جديد (صلاحية مستخدم افتراضية user)
  if (req.method === "POST" && pathname === "/api/auth/register") {
    try {
      const { fullName, contact, password } = await parseBody(req);
      const cleanContact = String(contact || "").trim().toLowerCase();
      if (!fullName || !cleanContact || !password || String(password).length < 6) {
        return sendJson(res, 400, { error: "أدخل الاسم الكامل، البريد/الهاتف، وكلمة مرور من 6 أحرف على الأقل." });
      }
      const store = readStore();
      if (store.users.some(u => u.contact === cleanContact)) {
        return sendJson(res, 400, { error: "هذا البريد أو رقم الهاتف مسجل مسبقاً." });
      }

      const otpCode = String(Math.floor(100000 + Math.random() * 900000));
      const newUser = {
        id: `USR-${Date.now()}`,
        fullName: String(fullName).trim(),
        contact: cleanContact,
        role: "user",
        blocked: false,
        passwordHash: hashPassword(password),
        verified: false,
        kycStatus: "unverified",
        kycRejectionReason: "",
        idCardNumber: "",
        otpCode,
        walletBalance: 0.00,
        planId: "free",
        planExpiresAt: null,
        createdAt: new Date().toISOString()
      };

      const token = crypto.randomBytes(24).toString("hex");
      store.users.push(newUser);
      store.sessions[token] = newUser.id;
      writeStore(store);

      return sendJson(res, 201, {
        message: "تم إنشاء الحساب بنجاح.",
        token,
        user: sanitizeUser(newUser),
        demoOtp: otpCode
      });
    } catch {
      return sendJson(res, 400, { error: "تعذر إنشاء الحساب." });
    }
  }

  // تسجيل الدخول
  if (req.method === "POST" && pathname === "/api/auth/login") {
    try {
      const { contact, password } = await parseBody(req);
      const cleanContact = String(contact || "").trim().toLowerCase();
      const store = readStore();
      const user = store.users.find(u => u.contact === cleanContact);
      if (!user || !verifyPassword(password, user.passwordHash)) {
        return sendJson(res, 401, { error: "بيانات الدخول غير صحيحة." });
      }
      if (user.blocked) {
        return sendJson(res, 403, { error: "هذا الحساب موقوف من الإدارة." });
      }
      const token = crypto.randomBytes(24).toString("hex");
      store.sessions[token] = user.id;
      writeStore(store);
      return sendJson(res, 200, {
        message: `مرحباً بك، ${user.fullName}`,
        token,
        user: sanitizeUser(user)
      });
    } catch {
      return sendJson(res, 400, { error: "تعذر تسجيل الدخول." });
    }
  }

  // تسجيل الخروج
  if (req.method === "POST" && pathname === "/api/auth/logout") {
    const store = readStore();
    const authHeader = req.headers["authorization"] || "";
    const token = authHeader.replace(/^Bearer\s+/i, "").trim();
    if (token && store.sessions[token]) {
      delete store.sessions[token];
      writeStore(store);
    }
    return sendJson(res, 200, { message: "تم تسجيل الخروج." });
  }

  // جلب الحالة العامة
  if (req.method === "GET" && pathname === "/api/state") {
    const store = readStore();
    const user = getAuthenticatedUser(req, store);
    if (user && user.blocked) {
      return sendJson(res, 403, { error: "هذا الحساب موقوف من الإدارة." });
    }
    const activeTier = user ? user.planId : "free";

    const services = store.services.map(srv => ({
      ...srv,
      regularPrice: calculateSalePrice(srv.providerCost, store.profitMarginPercent, "free"),
      salePrice: calculateSalePrice(srv.providerCost, store.profitMarginPercent, activeTier)
    }));

    const userOrders = user ? store.orders.filter(o => o.userId === user.id) : [];
    const userDeposits = user ? store.deposits.filter(d => d.userId === user.id) : [];
    const userKyc = user ? store.kycRequests.find(k => k.userId === user.id) || null : null;

    return sendJson(res, 200, {
      user: sanitizeUser(user),
      userKyc,
      profitMarginPercent: store.profitMarginPercent,
      plans: store.plans,
      services,
      orders: userOrders,
      deposits: userDeposits
    });
  }

  // تقديم طلب توثيق الحساب بالبطاقة
  if (req.method === "POST" && pathname === "/api/kyc/submit") {
    try {
      const store = readStore();
      const user = getAuthenticatedUser(req, store);
      if (!user) return sendJson(res, 401, { error: "يرجى تسجيل الدخول أولاً." });
      if (user.blocked) return sendJson(res, 403, { error: "الحساب موقوف." });

      const { idCardNumber, idFullName, cardImage } = await parseBody(req);
      if (!idCardNumber || !String(idCardNumber).trim() || !idFullName || !String(idFullName).trim()) {
        return sendJson(res, 400, { error: "يرجى إدخال رقم البطاقة والاسم الكامل." });
      }

      const cardImageUrl = saveBase64Image(cardImage, "idcard");
      if (!cardImageUrl) {
        return sendJson(res, 400, { error: "يرجى إرفاق صورة واضحة للبطاقة." });
      }

      const kycRecord = {
        id: `KYC-${Date.now()}`,
        userId: user.id,
        userName: user.fullName,
        userContact: user.contact,
        idCardNumber: String(idCardNumber).trim(),
        idFullName: String(idFullName).trim(),
        cardImageUrl,
        status: "Pending",
        rejectionReason: "",
        submittedAt: new Date().toISOString()
      };

      store.kycRequests.unshift(kycRecord);
      user.kycStatus = "pending_owner";
      user.kycRejectionReason = "";
      user.idCardNumber = String(idCardNumber).trim();
      writeStore(store);

      return sendJson(res, 201, {
        message: "تم رفع البطاقة بنجاح، وحسابك الآن بانتظار موافقة المدير.",
        user: sanitizeUser(user),
        kyc: kycRecord
      });
    } catch {
      return sendJson(res, 400, { error: "تعذر إرسال طلب التوثيق." });
    }
  }

  // الاشتراك في باقة
  if (req.method === "POST" && pathname === "/api/plans/subscribe") {
    try {
      const store = readStore();
      const user = getAuthenticatedUser(req, store);
      if (!user) return sendJson(res, 401, { error: "يرجى تسجيل الدخول أولاً." });
      if (user.blocked) return sendJson(res, 403, { error: "الحساب موقوف." });

      const { planId } = await parseBody(req);
      const plan = store.plans.find(p => p.id === planId);
      if (!plan || plan.price <= 0) return sendJson(res, 400, { error: "الباقة غير متاحة للاشتراك." });
      if (user.walletBalance < plan.price) {
        return sendJson(res, 400, { error: "رصيد المحفظة غير كافٍ لتفعيل الباقة." });
      }

      user.walletBalance = Number((user.walletBalance - plan.price).toFixed(2));
      user.planId = plan.id;
      user.planExpiresAt = new Date(Date.now() + (plan.durationDays || 30) * 86400000).toISOString();

      store.orders.unshift({
        id: `SUB-${Date.now()}`,
        userId: user.id,
        userName: user.fullName,
        serviceId: plan.id,
        serviceTitle: `اشتراك ${plan.name}`,
        sceneType: "ai",
        targetAccount: user.contact,
        pricePaid: plan.price,
        profit: plan.price,
        status: "Completed",
        createdAt: new Date().toISOString()
      });

      writeStore(store);
      return sendJson(res, 200, { message: `تم تفعيل ${plan.name} بنجاح.`, user: sanitizeUser(user) });
    } catch {
      return sendJson(res, 400, { error: "تعذر تفعيل الباقة." });
    }
  }

  // إرسال طلب إيداع
  if (req.method === "POST" && pathname === "/api/deposit") {
    try {
      const store = readStore();
      const user = getAuthenticatedUser(req, store);
      if (!user) return sendJson(res, 401, { error: "يرجى تسجيل الدخول لشحن المحفظة." });
      if (user.blocked) return sendJson(res, 403, { error: "الحساب موقوف." });

      const { amount, method, reference, receiptImage } = await parseBody(req);
      const numericAmount = Number(amount);
      if (!numericAmount || numericAmount <= 0 || !reference || !String(reference).trim()) {
        return sendJson(res, 400, { error: "أدخل مبلغاً صحيحاً ورقم مرجع التحويل." });
      }

      const receiptUrl = saveBase64Image(receiptImage, "receipt");
      const deposit = {
        id: `DEP-${Date.now()}`,
        userId: user.id,
        userName: user.fullName,
        userContact: user.contact,
        amount: Number(numericAmount.toFixed(2)),
        method: String(method || "محفظة محلية"),
        reference: String(reference).trim(),
        receiptUrl,
        status: "Pending",
        createdAt: new Date().toISOString()
      };

      store.deposits.unshift(deposit);
      writeStore(store);
      return sendJson(res, 201, { message: "تم إرسال طلب الشحن وهو بانتظار الاعتماد.", deposit });
    } catch {
      return sendJson(res, 400, { error: "تعذر إرسال طلب الشحن." });
    }
  }

  // تنفيذ طلب خدمة
  if (req.method === "POST" && pathname === "/api/orders") {
    try {
      const store = readStore();
      const user = getAuthenticatedUser(req, store);
      if (!user) return sendJson(res, 401, { error: "يرجى تسجيل الدخول لإتمام الشراء." });
      if (user.blocked) return sendJson(res, 403, { error: "الحساب موقوف من الإدارة." });

      const { serviceId, targetAccount } = await parseBody(req);
      if (!serviceId || !targetAccount || !String(targetAccount).trim()) {
        return sendJson(res, 400, { error: "يرجى اختيار الخدمة وإدخال بيانات الحساب." });
      }

      const service = store.services.find(s => s.id === serviceId);
      if (!service) return sendJson(res, 404, { error: "الخدمة غير موجودة." });

      const salePrice = calculateSalePrice(service.providerCost, store.profitMarginPercent, user.planId || "free");
      if (user.walletBalance < salePrice) {
        return sendJson(res, 400, { error: "رصيد المحفظة غير كافٍ لإتمام الطلب." });
      }

      user.walletBalance = Number((user.walletBalance - salePrice).toFixed(2));
      const providerResult = await dispatchToProvider(service, String(targetAccount).trim());
      const profit = Number((salePrice - service.providerCost).toFixed(2));

      const order = {
        id: `ORD-${Date.now()}`,
        userId: user.id,
        userName: user.fullName,
        serviceId: service.id,
        serviceTitle: service.title,
        sceneType: service.sceneType || "card",
        targetAccount: String(targetAccount).trim(),
        pricePaid: salePrice,
        profit,
        status: providerResult.status,
        providerOrderId: providerResult.providerOrderId,
        createdAt: new Date().toISOString()
      };

      store.orders.unshift(order);
      writeStore(store);

      return sendJson(res, 201, {
        message: "تم تنفيذ الطلب بنجاح.",
        order,
        walletBalance: user.walletBalance
      });
    } catch {
      return sendJson(res, 400, { error: "تعذر معالجة الطلب." });
    }
  }

  // لوحة الإدارة والصلاحيات الكاملة
  if (req.method === "GET" && pathname === "/api/admin/overview") {
    const store = readStore();
    const role = getStaffRole(req, store);
    if (!role) return sendJson(res, 401, { error: "رمز الدخول الإداري غير صحيح." });

    const pricedServices = store.services.map(srv => ({
      ...srv,
      salePrice: calculateSalePrice(srv.providerCost, store.profitMarginPercent, "free")
    }));

    return sendJson(res, 200, {
      role,
      profitMarginPercent: store.profitMarginPercent,
      usersCount: store.users.length,
      users: store.users.map(sanitizeUser),
      services: pricedServices,
      kycRequests: store.kycRequests,
      deposits: store.deposits,
      orders: store.orders
    });
  }

  // إدارة المستخدمين: تعديل الرصيد، حظر/فك حظر، أو تغيير الباقة (المدير/المالك فقط)
  if (req.method === "POST" && pathname === "/api/admin/users/update") {
    try {
      const store = readStore();
      if (getStaffRole(req, store) !== "owner") {
        return sendJson(res, 403, { error: "إدارة المستخدمين والأرصدة متاحة للمدير فقط." });
      }
      const { userId, walletBalance, blocked, planId } = await parseBody(req);
      const targetUser = store.users.find(u => u.id === userId);
      if (!targetUser) return sendJson(res, 404, { error: "المستخدم غير موجود." });

      if (walletBalance !== undefined && walletBalance !== null && walletBalance !== "") {
        const numBal = Number(walletBalance);
        if (Number.isNaN(numBal) || numBal < 0) return sendJson(res, 400, { error: "رصيد غير صالح." });
        targetUser.walletBalance = Number(numBal.toFixed(2));
      }
      if (typeof blocked === "boolean") {
        targetUser.blocked = blocked;
      }
      if (planId && ["free", "pro", "merchant"].includes(String(planId))) {
        targetUser.planId = String(planId);
      }

      writeStore(store);
      return sendJson(res, 200, { message: "تم تحديث بيانات المستخدم.", user: sanitizeUser(targetUser) });
    } catch {
      return sendJson(res, 400, { error: "تعذر تحديث المستخدم." });
    }
  }

  // موافقة أو رفض توثيق البطاقة (المدير/المالك فقط)
  if (req.method === "POST" && pathname === "/api/admin/kyc/action") {
    try {
      const store = readStore();
      if (getStaffRole(req, store) !== "owner") {
        return sendJson(res, 403, { error: "اعتماد أو رفض البطاقات متاح للمدير فقط." });
      }
      const { kycId, action, reason } = await parseBody(req);
      const record = store.kycRequests.find(k => k.id === kycId);
      if (!record) return sendJson(res, 404, { error: "طلب التوثيق غير موجود." });

      const targetUser = store.users.find(u => u.id === record.userId);
      if (action === "approve") {
        record.status = "Approved";
        record.rejectionReason = "";
        if (targetUser) {
          targetUser.verified = true;
          targetUser.kycStatus = "verified";
          targetUser.kycRejectionReason = "";
        }
      } else {
        const cleanReason = String(reason || "بيانات البطاقة غير مطابقة").trim();
        record.status = "Rejected";
        record.rejectionReason = cleanReason;
        if (targetUser) {
          targetUser.verified = false;
          targetUser.kycStatus = "rejected";
          targetUser.kycRejectionReason = cleanReason;
        }
      }

      writeStore(store);
      return sendJson(res, 200, { message: "تم تحديث حالة التوثيق." });
    } catch {
      return sendJson(res, 400, { error: "تعذر تحديث التوثيق." });
    }
  }

  // قبول أو رفض الإيداعات (المدير والمشرف)
  if (req.method === "POST" && pathname === "/api/admin/deposits/action") {
    try {
      const store = readStore();
      const role = getStaffRole(req, store);
      if (!role) return sendJson(res, 401, { error: "غير مصرح لك." });

      const { depositId, action } = await parseBody(req);
      const dep = store.deposits.find(d => d.id === depositId);
      if (!dep) return sendJson(res, 404, { error: "طلب الإيداع غير موجود." });
      if (dep.status !== "Pending") return sendJson(res, 400, { error: "تمت معالجة الطلب مسبقاً." });

      if (action === "approve") {
        dep.status = "Approved";
        const targetUser = store.users.find(u => u.id === dep.userId);
        if (targetUser) {
          targetUser.walletBalance = Number((targetUser.walletBalance + dep.amount).toFixed(2));
        }
      } else {
        dep.status = "Rejected";
      }
      writeStore(store);
      return sendJson(res, 200, { message: "تم تحديث حالة الإيداع." });
    } catch {
      return sendJson(res, 400, { error: "حدث خطأ." });
    }
  }

  // إضافة خدمة جديدة (المدير/المالك)
  if (req.method === "POST" && pathname === "/api/admin/services") {
    try {
      const store = readStore();
      if (getStaffRole(req, store) !== "owner") {
        return sendJson(res, 403, { error: "إضافة الخدمات متاحة للمدير فقط." });
      }
      const { title, category, providerCost, inputLabel, deliveryTime, sceneType } = await parseBody(req);
      if (!title || !category || Number(providerCost) <= 0) {
        return sendJson(res, 400, { error: "أكمل بيانات الخدمة." });
      }
      const newService = {
        id: `srv-${Date.now()}`,
        category: String(category).trim(),
        title: String(title).trim(),
        badge: "جديد",
        sceneType: String(sceneType || "card"),
        accent: "#6366f1",
        providerCost: Number(Number(providerCost).toFixed(2)),
        inputLabel: String(inputLabel || "بيانات الحساب").trim(),
        deliveryTime: String(deliveryTime || "فوري").trim()
      };
      store.services.push(newService);
      writeStore(store);
      return sendJson(res, 201, { message: "تمت إضافة الخدمة.", service: newService });
    } catch {
      return sendJson(res, 400, { error: "تعذر إضافة الخدمة." });
    }
  }

  // تعديل أو حذف خدمة (المدير/المالك)
  if (req.method === "POST" && pathname === "/api/admin/services/manage") {
    try {
      const store = readStore();
      if (getStaffRole(req, store) !== "owner") {
        return sendJson(res, 403, { error: "تعديل أو حذف الخدمات متاح للمدير فقط." });
      }
      const { serviceId, action, title, providerCost } = await parseBody(req);
      const idx = store.services.findIndex(s => s.id === serviceId);
      if (idx === -1) return sendJson(res, 404, { error: "الخدمة غير موجودة." });

      if (action === "delete") {
        store.services.splice(idx, 1);
      } else {
        if (title && String(title).trim()) store.services[idx].title = String(title).trim();
        if (providerCost !== undefined && Number(providerCost) > 0) {
          store.services[idx].providerCost = Number(Number(providerCost).toFixed(2));
        }
      }
      writeStore(store);
      return sendJson(res, 200, { message: "تم تحديث قائمة الخدمات." });
    } catch {
      return sendJson(res, 400, { error: "تعذر تحديث الخدمة." });
    }
  }

  // تعديل هامش الربح (المدير/المالك)
  if (req.method === "POST" && pathname === "/api/settings") {
    try {
      const store = readStore();
      if (getStaffRole(req, store) !== "owner") {
        return sendJson(res, 403, { error: "تعديل نسبة الربح متاح للمدير فقط." });
      }
      const { profitMarginPercent } = await parseBody(req);
      const margin = Number(profitMarginPercent);
      if (Number.isNaN(margin) || margin < 0 || margin > 500) {
        return sendJson(res, 400, { error: "نسبة الربح غير صالحة." });
      }
      store.profitMarginPercent = margin;
      writeStore(store);
      return sendJson(res, 200, { message: "تم حفظ الإعدادات." });
    } catch {
      return sendJson(res, 400, { error: "تعذر حفظ الإعدادات." });
    }
  }

  sendJson(res, 404, { error: "المسار غير موجود." });
});

server.listen(PORT, () => {
  console.log(`DigiServe Pro Platform running at http://localhost:${PORT}`);
});