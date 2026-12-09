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

if (!fs.existsSync(UPLOADS_DIR)) {
  fs.mkdirSync(UPLOADS_DIR, { recursive: true });
}

function readStore() {
  const raw = fs.readFileSync(STORE_PATH, "utf8");
  const parsed = JSON.parse(raw);
  parsed.users = parsed.users || [];
  parsed.sessions = parsed.sessions || {};
  parsed.deposits = parsed.deposits || [];
  parsed.orders = parsed.orders || [];
  parsed.plans = parsed.plans || [];
  return parsed;
}

function writeStore(data) {
  fs.writeFileSync(STORE_PATH, JSON.stringify(data, null, 2), "utf8");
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
      if (body.length > 6 * 1024 * 1024) reject(new Error("حجم البيانات كبير جداً"));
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

function checkAdminAuth(req, store) {
  const pin = req.headers["x-admin-pin"];
  return pin && String(pin) === String(store.adminPin || "1234");
}

function sanitizeUser(user) {
  if (!user) return null;
  return {
    id: user.id,
    fullName: user.fullName,
    contact: user.contact,
    verified: Boolean(user.verified),
    walletBalance: Number(user.walletBalance || 0),
    planId: user.planId || "free",
    planExpiresAt: user.planExpiresAt || null,
    createdAt: user.createdAt
  };
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, `http://localhost:${PORT}`);
  const pathname = url.pathname;

  if (req.method === "GET" && pathname === "/") {
    res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
    return fs.createReadStream(PUBLIC_HTML).pipe(res);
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

  // 1. إنشاء حساب جديد وإرسال كود التحقق OTP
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
        passwordHash: hashPassword(password),
        verified: false,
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
        message: "تم إنشاء الحساب! يرجى إدخال رمز التحقق لتفعيل حسابك.",
        token,
        user: sanitizeUser(newUser),
        demoOtp: otpCode
      });
    } catch {
      return sendJson(res, 400, { error: "تعذر إنشاء الحساب." });
    }
  }

  // 2. التحقق من الحساب عبر كود OTP
  if (req.method === "POST" && pathname === "/api/auth/verify-otp") {
    try {
      const store = readStore();
      const user = getAuthenticatedUser(req, store);
      if (!user) return sendJson(res, 401, { error: "يرجى تسجيل الدخول أولاً." });

      const { otp } = await parseBody(req);
      if (String(otp).trim() !== String(user.otpCode)) {
        return sendJson(res, 400, { error: "رمز التحقق غير صحيح." });
      }

      user.verified = true;
      user.otpCode = null;
      writeStore(store);

      return sendJson(res, 200, {
        message: "تم توثيق حسابك بنجاح ✓",
        user: sanitizeUser(user)
      });
    } catch {
      return sendJson(res, 400, { error: "تعذر التحقق من الرمز." });
    }
  }

  // 3. إعادة إرسال كود التحقق
  if (req.method === "POST" && pathname === "/api/auth/resend-otp") {
    const store = readStore();
    const user = getAuthenticatedUser(req, store);
    if (!user) return sendJson(res, 401, { error: "يرجى تسجيل الدخول أولاً." });
    user.otpCode = String(Math.floor(100000 + Math.random() * 900000));
    writeStore(store);
    return sendJson(res, 200, {
      message: "تم إرسال رمز تحقق جديد.",
      demoOtp: user.otpCode
    });
  }

  // 4. تسجيل الدخول
  if (req.method === "POST" && pathname === "/api/auth/login") {
    try {
      const { contact, password } = await parseBody(req);
      const cleanContact = String(contact || "").trim().toLowerCase();
      const store = readStore();
      const user = store.users.find(u => u.contact === cleanContact);
      if (!user || !verifyPassword(password, user.passwordHash)) {
        return sendJson(res, 401, { error: "بيانات الدخول غير صحيحة." });
      }

      const token = crypto.randomBytes(24).toString("hex");
      store.sessions[token] = user.id;
      writeStore(store);

      return sendJson(res, 200, {
        message: `مرحباً بك مجدداً، ${user.fullName}`,
        token,
        user: sanitizeUser(user),
        demoOtp: user.verified ? null : user.otpCode
      });
    } catch {
      return sendJson(res, 400, { error: "تعذر تسجيل الدخول." });
    }
  }

  // 5. تسجيل الخروج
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

  // 6. جلب الحالة العامة وحالة المستخدم الحالي
  if (req.method === "GET" && pathname === "/api/state") {
    const store = readStore();
    const user = getAuthenticatedUser(req, store);
    const activeTier = user ? user.planId : "free";

    const services = store.services.map(srv => ({
      ...srv,
      regularPrice: calculateSalePrice(srv.providerCost, store.profitMarginPercent, "free"),
      salePrice: calculateSalePrice(srv.providerCost, store.profitMarginPercent, activeTier)
    }));

    const userOrders = user ? store.orders.filter(o => o.userId === user.id) : [];
    const userDeposits = user ? store.deposits.filter(d => d.userId === user.id) : [];

    return sendJson(res, 200, {
      user: sanitizeUser(user),
      profitMarginPercent: store.profitMarginPercent,
      plans: store.plans,
      services,
      orders: userOrders,
      deposits: userDeposits
    });
  }

  // 7. الاشتراك في باقة مدفوعة (Pro / Merchant VIP)
  if (req.method === "POST" && pathname === "/api/plans/subscribe") {
    try {
      const store = readStore();
      const user = getAuthenticatedUser(req, store);
      if (!user) return sendJson(res, 401, { error: "يرجى تسجيل الدخول للاشتراك في الباقات." });
      if (!user.verified) return sendJson(res, 403, { error: "يرجى توثيق حسابك بكود التحقق أولاً." });

      const { planId } = await parseBody(req);
      const plan = store.plans.find(p => p.id === planId);
      if (!plan) return sendJson(res, 404, { error: "الباقة غير موجودة." });
      if (plan.price <= 0) return sendJson(res, 400, { error: "أنت بالفعل على الباقة المجانية." });
      if (user.walletBalance < plan.price) {
        return sendJson(res, 400, { error: `رصيدك الحالي ($${user.walletBalance.toFixed(2)}) لا يكفي لتفعيل ${plan.name}.` });
      }

      user.walletBalance = Number((user.walletBalance - plan.price).toFixed(2));
      user.planId = plan.id;
      const expires = new Date(Date.now() + (plan.durationDays || 30) * 24 * 60 * 60 * 1000);
      user.planExpiresAt = expires.toISOString();

      store.orders.unshift({
        id: `SUB-${Date.now()}`,
        userId: user.id,
        userName: user.fullName,
        serviceId: plan.id,
        serviceTitle: `اشتراك ${plan.name}`,
        iconType: "ai",
        targetAccount: user.contact,
        pricePaid: plan.price,
        profit: plan.price,
        status: "Completed",
        createdAt: new Date().toISOString()
      });

      writeStore(store);
      return sendJson(res, 200, {
        message: `تم تفعيل ${plan.name} بنجاح! استمتع بخصم ${plan.discountPercent}% على جميع الخدمات.`,
        user: sanitizeUser(user)
      });
    } catch {
      return sendJson(res, 400, { error: "تعذر تفعيل الباقة." });
    }
  }

  // 8. إرسال طلب إيداع (مرتبط بحساب المستخدم)
  if (req.method === "POST" && pathname === "/api/deposit") {
    try {
      const store = readStore();
      const user = getAuthenticatedUser(req, store);
      if (!user) return sendJson(res, 401, { error: "يرجى تسجيل الدخول لشحن المحفظة." });

      const { amount, method, reference, receiptImage } = await parseBody(req);
      const numericAmount = Number(amount);
      if (!numericAmount || numericAmount <= 0) {
        return sendJson(res, 400, { error: "أدخل مبلغاً صحيحاً أكبر من صفر." });
      }
      if (!reference || !String(reference).trim()) {
        return sendJson(res, 400, { error: "يرجى إدخال رقم العملية أو المرجع." });
      }

      let receiptUrl = "";
      if (receiptImage && typeof receiptImage === "string" && receiptImage.startsWith("data:image/")) {
        const match = receiptImage.match(/^data:image\/(png|jpeg|jpg|webp);base64,(.+)$/);
        if (match) {
          const ext = match[1] === "jpeg" ? "jpg" : match[1];
          const fileName = `receipt_${Date.now()}.${ext}`;
          fs.writeFileSync(path.join(UPLOADS_DIR, fileName), Buffer.from(match[2], "base64"));
          receiptUrl = `/uploads/${fileName}`;
        }
      }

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

      return sendJson(res, 201, {
        message: "تم إرسال طلب الشحن للإدارة بنجاح.",
        deposit
      });
    } catch {
      return sendJson(res, 400, { error: "تعذر إرسال طلب الشحن." });
    }
  }

  // 9. تنفيذ طلب خدمة (يتطلب تسجيل الدخول والتحقق وتوافر الرصيد)
  if (req.method === "POST" && pathname === "/api/orders") {
    try {
      const store = readStore();
      const user = getAuthenticatedUser(req, store);
      if (!user) return sendJson(res, 401, { error: "يرجى تسجيل الدخول لإتمام عملية الشراء." });
      if (!user.verified) return sendJson(res, 403, { error: "حسابك غير موثّق بعد. أدخل كود التحقق أولاً." });

      const { serviceId, targetAccount } = await parseBody(req);
      if (!serviceId || !targetAccount || !String(targetAccount).trim()) {
        return sendJson(res, 400, { error: "يرجى اختيار الخدمة وإدخال بيانات الحساب." });
      }

      const service = store.services.find(s => s.id === serviceId);
      if (!service) return sendJson(res, 404, { error: "الخدمة غير موجودة." });

      const salePrice = calculateSalePrice(
        service.providerCost,
        store.profitMarginPercent,
        user.planId || "free"
      );

      if (user.walletBalance < salePrice) {
        return sendJson(res, 400, { error: "رصيد المحفظة غير كافٍ. اشحن رصيدك أولاً." });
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
        iconType: service.iconType || "card",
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

  // 10. واجهات لوحة الإدارة الكاملة
  if (req.method === "GET" && pathname === "/api/admin/overview") {
    const store = readStore();
    if (!checkAdminAuth(req, store)) return sendJson(res, 401, { error: "رمز الإدارة غير صحيح." });
    return sendJson(res, 200, {
      profitMarginPercent: store.profitMarginPercent,
      usersCount: store.users.length,
      users: store.users.map(sanitizeUser),
      deposits: store.deposits,
      orders: store.orders
    });
  }

  if (req.method === "POST" && pathname === "/api/admin/deposits/action") {
    try {
      const store = readStore();
      if (!checkAdminAuth(req, store)) return sendJson(res, 401, { error: "غير مصرح لك." });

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
      return sendJson(res, 200, { message: "تم تحديث حالة الإيداع.", deposit: dep });
    } catch {
      return sendJson(res, 400, { error: "حدث خطأ." });
    }
  }

  if (req.method === "POST" && pathname === "/api/admin/services") {
    try {
      const store = readStore();
      if (!checkAdminAuth(req, store)) return sendJson(res, 401, { error: "غير مصرح لك." });

      const { title, category, providerCost, inputLabel, deliveryTime, iconType } = await parseBody(req);
      if (!title || !category || Number(providerCost) <= 0) {
        return sendJson(res, 400, { error: "أكمل بيانات الخدمة." });
      }
      const newService = {
        id: `srv-${Date.now()}`,
        category: String(category).trim(),
        title: String(title).trim(),
        badge: "جديد",
        iconType: String(iconType || "card"),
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

  if (req.method === "POST" && pathname === "/api/settings") {
    try {
      const store = readStore();
      if (!checkAdminAuth(req, store)) return sendJson(res, 401, { error: "غير مصرح لك." });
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