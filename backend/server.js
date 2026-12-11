const http = require("http");
const fs = require("fs");
const path = require("path");
const crypto = require("crypto");
const { calculateSalePrice, dispatchToProvider } = require("./services/providerService");
const { extractKycText } = require("./services/kycOcrService");
const kycVault = require("./services/kycVaultService");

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
  "/account": "kyc",
  "/wallet": "wallet",
  "/orders": "orders",
  "/plans": "plans",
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
  const safeData = {
    ...data,
    kycRequests: (data.kycRequests || []).map(kycVault.localMetadata)
  };
  fs.writeFileSync(STORE_PATH, JSON.stringify(safeData, null, 2), "utf8");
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
      if (body.length > 24 * 1024 * 1024) reject(new Error("حجم البيانات كبير جداً"));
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

function safeSecretEqual(candidate, configured) {
  const left = Buffer.from(String(candidate || ""));
  const right = Buffer.from(String(configured || ""));
  return left.length > 0 && left.length === right.length && crypto.timingSafeEqual(left, right);
}

function getStaffRole(req) {
  const pin = String(req.headers["x-admin-pin"] || "");
  if (!pin) return null;
  const ownerPin = process.env.OWNER_PIN || "";
  const moderatorPin = process.env.MODERATOR_PIN || "";
  if (safeSecretEqual(pin, ownerPin)) return "owner";
  if (safeSecretEqual(pin, moderatorPin)) return "moderator";
  return null;
}

function sanitizeUser(user) {
  if (!user) return null;
  return {
    id: user.id,
    fullName: user.fullName,
    contact: user.contact,
    email: user.email || "",
    phone: user.phone || "",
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

  // معاينة صور التوثيق: للموظفين المصرح لهم فقط
  if (req.method === "GET" && pathname === "/api/admin/kyc-image") {
    try {
      if (getStaffRole(req) !== "owner") {
        return sendJson(res, 403, { error: "عرض صور الهوية متاح للمالك فقط." });
      }

      const store = readStore();
      await kycVault.loadRecords(store);

      const kycId = url.searchParams.get("kycId") || "";
      const kind = url.searchParams.get("kind") || "";
      if (!["front", "back", "selfie"].includes(kind)) {
        return sendJson(res, 400, { error: "نوع الصورة غير صحيح." });
      }

      const record = store.kycRequests.find(item => item.id === kycId);
      if (!record) return sendJson(res, 404, { error: "طلب التوثيق غير موجود." });

      const image = await kycVault.getImage(record, kind);
      if (!image) return sendJson(res, 404, { error: "الصورة غير موجودة في التخزين الآمن." });

      res.writeHead(200, {
        "Content-Type": image.contentType,
        "Content-Length": image.buffer.length,
        "Cache-Control": "private, no-store, no-cache, must-revalidate",
        "Pragma": "no-cache",
        "X-Content-Type-Options": "nosniff"
      });
      return res.end(image.buffer);
    } catch (error) {
      console.error("KYC image retrieval failed:", error.message);
      return sendJson(res, 503, { error: "تعذر استرجاع الصورة من التخزين الآمن." });
    }
  }
  if (req.method === "POST" && pathname === "/api/auth/register") {
    try {
      const body = await parseBody(req);
      const email = String(body.email || "").trim().toLowerCase();
      const phone = String(body.phone || "").trim();
      const password = body.password;
      const contact = email || String(body.contact || "").trim().toLowerCase();

      const validEmail = /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email);
      const validPhone = /^\+?[0-9][0-9\s()-]{6,19}$/.test(phone);

      if (!validEmail || !validPhone || !password || String(password).length < 8) {
        return sendJson(res, 400, {
          error: "يرجى إدخال بريد إلكتروني صحيح ورقم هاتف صحيح وكلمة مرور من 8 أحرف على الأقل."
        });
      }

      const store = readStore();
      const duplicate = store.users.some(u =>
        String(u.email || u.contact || "").trim().toLowerCase() === email ||
        String(u.phone || "").replace(/[\s()-]/g, "") === phone.replace(/[\s()-]/g, "") ||
        (!u.email && String(u.contact || "").trim().toLowerCase() === phone.toLowerCase())
      );

      if (duplicate) {
        return sendJson(res, 400, {
          error: "البريد الإلكتروني أو رقم الهاتف مسجل مسبقاً."
        });
      }

      const newUser = {
        id: `USR-${Date.now()}`,
        fullName: "مستخدم جديد",
        contact: email,
        email,
        phone,
        role: "user",
        blocked: false,
        passwordHash: hashPassword(password),
        verified: false,
        kycStatus: "unverified",
        kycRejectionReason: "",
        idCardNumber: "",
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
        user: sanitizeUser(newUser)
      });
    } catch (err) {
      console.error("Registration error:", err);
      return sendJson(res, 400, { error: "تعذر إنشاء الحساب." });
    }
  }
  if (req.method === "POST" && pathname === "/api/auth/login") {
    try {
      const { contact, password } = await parseBody(req);
      const cleanContact = String(contact || "").trim().toLowerCase();
      const store = readStore();
      const user = store.users.find(u =>
        String(u.contact || "").trim().toLowerCase() === cleanContact ||
        String(u.email || "").trim().toLowerCase() === cleanContact ||
        String(u.phone || "").trim().toLowerCase() === cleanContact
      );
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
    if (user) {
      try {
        await kycVault.loadRecords(store);
      } catch (error) {
        console.error("KYC state load failed:", error.message);
        return sendJson(res, 503, { error: "تعذر تحميل حالة التوثيق حالياً." });
      }
    }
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
    const userKycRecord = user
      ? store.kycRequests.find(k => k.userId === user.id) || null
      : null;

    const userKyc = userKycRecord ? {
      id: userKycRecord.id,
      status: userKycRecord.status,
      rejectionReason: userKycRecord.rejectionReason || "",
      submittedAt: userKycRecord.submittedAt || ""
    } : null;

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
  if (req.method === "POST" && pathname === "/api/kyc/submit") {
    try {
      const store = readStore();
      const user = getAuthenticatedUser(req, store);

      if (!user) return sendJson(res, 401, { error: "يرجى تسجيل الدخول أولاً." });
      if (user.blocked) return sendJson(res, 403, { error: "الحساب موقوف." });

      await kycVault.loadRecords(store);

      const body = await parseBody(req);
      const images = {
        front: body.idFrontImage,
        back: body.idBackImage,
        selfie: body.selfieImage
      };

      const privateDir = path.join(__dirname, "private-kyc");
      fs.mkdirSync(privateDir, { recursive: true });

      function savePrivateImage(value, kind) {
        if (typeof value !== "string") return null;
        const match = value.match(/^data:image\/(jpeg|jpg|png|webp);base64,([A-Za-z0-9+/=]+)$/i);
        if (!match) return null;

        const buffer = Buffer.from(match[2], "base64");
        if (!buffer.length || buffer.length > 5 * 1024 * 1024) return null;

        const ext = match[1].toLowerCase() === "png" ? "png" :
          match[1].toLowerCase() === "webp" ? "webp" : "jpg";

        const fileName = `${crypto.randomBytes(24).toString("hex")}-${kind}.${ext}`;
        fs.writeFileSync(path.join(privateDir, fileName), buffer, { flag: "wx" });
        return fileName;
      }

      const frontFile = savePrivateImage(images.front, "front");
      const backFile = savePrivateImage(images.back, "back");
      const selfieFile = savePrivateImage(images.selfie, "selfie");

      if (!frontFile || !backFile || !selfieFile) {
        for (const name of [frontFile, backFile, selfieFile]) {
          if (name) {
            try { fs.unlinkSync(path.join(privateDir, name)); } catch {}
          }
        }
        return sendJson(res, 400, {
          error: "يرجى رفع الصور الثلاث بصيغة JPG أو PNG أو WEBP، وألا يتجاوز حجم كل صورة 5 ميجابايت."
        });
      }

      let ocrResult = {
        engine: "tesseract.js",
        status: "pending",
        front: { text: "", confidence: 0 },
        back: { text: "", confidence: 0 }
      };

      try {
        ocrResult = await extractKycText(
          path.join(privateDir, frontFile),
          path.join(privateDir, backFile)
        );
      } catch (ocrError) {
        console.error("KYC OCR processing failed:", ocrError.message);
        ocrResult.status = "failed";
      }

      const kycRecord = {
        id: `KYC-${Date.now()}-${crypto.randomBytes(4).toString("hex")}`,
        userId: user.id,
        userName: user.fullName || "",
        userContact: user.contact || "",
        email: user.email || "",
        phone: user.phone || "",
        idCardNumber: ocrResult.extractedFields?.idNumber || "",
        idFullName: ocrResult.extractedFields?.fullName || "",
        ocr: ocrResult,
        extractedFields: ocrResult.extractedFields || {},
        frontImageFile: frontFile,
        backImageFile: backFile,
        selfieImageFile: selfieFile,
        status: "Pending",
        verificationMethod: "manual_review",
        rejectionReason: "",
        submittedAt: new Date().toISOString()
      };

      // Upload images, then persist a new index without mutating the live store first.
      await kycVault.uploadRecordImages(kycRecord, privateDir);

      const nextKycRequests = [kycRecord, ...(store.kycRequests || [])];
      // If the storage response is ambiguous, preserve images: the index may have committed.
      await kycVault.saveRecords(nextKycRequests);

      store.kycRequests = nextKycRequests;
      user.kycStatus = "pending_owner";
      user.kycRejectionReason = "";
      writeStore(store);

      // Keep the original local files until the encrypted cloud upload and index save succeeded.
      for (const name of [frontFile, backFile, selfieFile]) {
        try { fs.unlinkSync(path.join(privateDir, name)); } catch {}
      }

      return sendJson(res, 201, {
        message: "تم استلام الصور الثلاث. طلبك بانتظار مراجعة الإدارة.",
        user: sanitizeUser(user),
        kyc: {
          id: kycRecord.id,
          status: kycRecord.status,
          submittedAt: kycRecord.submittedAt
        }
      });
    } catch (err) {
      console.error("KYC submission error:", err.message);
      return sendJson(res, 503, { error: "تعذر حفظ طلب التوثيق في التخزين الآمن. لم يتم اعتماد الطلب." });
    }
  }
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
  if (req.method === "GET" && pathname === "/api/admin/kyc/storage-check") {
    if (getStaffRole(req) !== "owner") {
      return sendJson(res, 403, { error: "هذا الفحص متاح للمالك فقط." });
    }

    try {
      const result = await kycVault.selfTestCloud();
      return sendJson(res, 200, {
        success: true,
        message: "تم التحقق من اتصال التخزين والتشفير.",
        result
      });
    } catch (error) {
      console.error("KYC cloud health check failed:", error.message);
      return sendJson(res, 503, {
        success: false,
        error: "فشل التحقق من التخزين السحابي أو التشفير."
      });
    }
  }

  if (req.method === "POST" && pathname === "/api/admin/kyc/test-cleanup") {
    try {
      if (getStaffRole(req) !== "owner") {
        return sendJson(res, 403, { error: "Owner access required." });
      }

      const body = await parseBody(req);
      const userId = String(body.userId || "");
      const kycId = String(body.kycId || "");

      if (!/^USR-\d+$/.test(userId) || !/^KYC-[A-Za-z0-9_-]+$/.test(kycId)) {
        return sendJson(res, 400, { error: "Invalid test identifiers." });
      }

      const store = readStore();
      const testUser = (store.users || []).find(user => user.id === userId);

      if (!testUser || !/^kyc-test-\d+@example\.com$/i.test(testUser.email || "")) {
        return sendJson(res, 403, { error: "Only designated test accounts can be removed." });
      }

      await kycVault.loadRecords(store);
      const record = (store.kycRequests || []).find(item =>
        item.id === kycId && item.userId === userId
      );

      if (!record) {
        return sendJson(res, 404, { error: "Matching test KYC record not found." });
      }

      await kycVault.deleteRecordImages(record);

      const remaining = store.kycRequests.filter(item => item.id !== kycId);
      await kycVault.saveRecords(remaining);
      store.kycRequests = remaining;

      store.users = store.users.filter(user => user.id !== userId);

      for (const [token, session] of Object.entries(store.sessions || {})) {
        const sessionUserId = typeof session === "string"
          ? session
          : session?.userId || session?.id;
        if (sessionUserId === userId) delete store.sessions[token];
      }

      writeStore(store);
      return sendJson(res, 200, { success: true, cleaned: true });
    } catch (error) {
      console.error("KYC test cleanup failed:", error.message);
      return sendJson(res, 503, { error: "Test cleanup could not be completed." });
    }
  }
  if (req.method === "GET" && pathname === "/api/admin/overview") {
    const store = readStore();
    const role = getStaffRole(req);
    if (!role) return sendJson(res, 401, { error: "رمز الدخول الإداري غير صحيح." });

    if (role === "owner") {
      try {
        await kycVault.loadRecords(store);
      } catch (error) {
        console.error("KYC admin load failed:", error.message);
        return sendJson(res, 503, { error: "تعذر تحميل طلبات التوثيق الآمنة." });
      }
    }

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
      kycRequests: role === "owner" ? store.kycRequests : [],
      deposits: store.deposits,
      orders: store.orders
    });
  }
  if (req.method === "POST" && pathname === "/api/admin/users/update") {
    try {
      const store = readStore();
      if (getStaffRole(req) !== "owner") {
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
      if (getStaffRole(req) !== "owner") {
        return sendJson(res, 403, { error: "اعتماد أو رفض البطاقات متاح للمالك فقط." });
      }

      const store = readStore();
      await kycVault.loadRecords(store);

      const { kycId, action, reason } = await parseBody(req);
      if (!["approve", "reject"].includes(action)) {
        return sendJson(res, 400, { error: "الإجراء غير صحيح." });
      }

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

      await kycVault.saveRecords(store.kycRequests);
      writeStore(store);
      return sendJson(res, 200, { message: "تم تحديث حالة التوثيق." });
    } catch (error) {
      console.error("KYC action failed:", error.message);
      return sendJson(res, 503, { error: "تعذر تحديث التوثيق في التخزين الآمن." });
    }
  }
  if (req.method === "POST" && pathname === "/api/admin/deposits/action") {
    try {
      const store = readStore();
      const role = getStaffRole(req);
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
      if (getStaffRole(req) !== "owner") {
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
      if (getStaffRole(req) !== "owner") {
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
      if (getStaffRole(req) !== "owner") {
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