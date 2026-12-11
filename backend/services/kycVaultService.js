"use strict";

const fs = require("fs");
const path = require("path");
const crypto = require("crypto");

const BUCKET = "digiserve-private-kyc";
const INDEX_KEY = "kyc-vault/index.enc";
const MAGIC = Buffer.from("DSK1");

function getConfig() {
  const url = String(process.env.SUPABASE_URL || "").replace(/\/+$/, "");
  const secret = String(process.env.SUPABASE_SECRET_KEY || "");
  const rawKey = String(process.env.KYC_ENCRYPTION_KEY || "").trim();

  if (!url || !secret || !rawKey) {
    throw new Error("Supabase or KYC encryption configuration is missing.");
  }

  const key = /^[a-f0-9]{64}$/i.test(rawKey)
    ? Buffer.from(rawKey, "hex")
    : Buffer.from(rawKey, "base64");

  if (key.length !== 32) {
    throw new Error("KYC_ENCRYPTION_KEY must represent exactly 32 bytes.");
  }

  return { url, secret, key };
}

function encryptBuffer(input) {
  const { key } = getConfig();
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv("aes-256-gcm", key, iv);

  const encrypted = Buffer.concat([
    cipher.update(Buffer.from(input)),
    cipher.final()
  ]);

  return Buffer.concat([
    MAGIC,
    iv,
    cipher.getAuthTag(),
    encrypted
  ]);
}

function decryptBuffer(input) {
  const { key } = getConfig();
  const buffer = Buffer.from(input);

  // Backward compatibility with the earlier JSON envelope.
  if (buffer.length && buffer[0] === 123) {
    const envelope = JSON.parse(buffer.toString("utf8"));
    if (envelope.version !== 1 || envelope.algorithm !== "aes-256-gcm") {
      throw new Error("Unsupported encrypted KYC object.");
    }

    const decipher = crypto.createDecipheriv(
      "aes-256-gcm", key, Buffer.from(envelope.iv, "base64")
    );
    decipher.setAuthTag(Buffer.from(envelope.tag, "base64"));

    return Buffer.concat([
      decipher.update(Buffer.from(envelope.data, "base64")),
      decipher.final()
    ]);
  }

  if (buffer.length < 32 || !buffer.subarray(0, 4).equals(MAGIC)) {
    throw new Error("Invalid encrypted KYC object.");
  }

  const iv = buffer.subarray(4, 16);
  const tag = buffer.subarray(16, 32);
  const ciphertext = buffer.subarray(32);

  const decipher = crypto.createDecipheriv("aes-256-gcm", key, iv);
  decipher.setAuthTag(tag);

  return Buffer.concat([
    decipher.update(ciphertext),
    decipher.final()
  ]);
}

function objectUrl(objectKey) {
  const { url } = getConfig();
  const safeKey = objectKey.split("/").map(encodeURIComponent).join("/");
  return `${url}/storage/v1/object/${BUCKET}/${safeKey}`;
}

function apiHeaders(extra = {}) {
  const { secret } = getConfig();

  // New sb_secret keys are API keys, not JWT bearer tokens.
  return {
    apikey: secret,
    ...extra
  };
}

async function putObject(objectKey, content) {
  const response = await fetch(objectUrl(objectKey), {
    method: "POST",
    headers: apiHeaders({
      "Content-Type": "application/octet-stream",
      "x-upsert": "true"
    }),
    body: content
  });

  if (!response.ok) {
    const detail = await response.text().catch(() => "");
    throw new Error(`Supabase upload failed (${response.status}): ${detail.slice(0, 250)}`);
  }
}

async function getObject(objectKey) {
  const response = await fetch(objectUrl(objectKey), {
    method: "GET",
    headers: apiHeaders()
  });

  if (!response.ok) {
    const detail = await response.text().catch(() => "");
    let errorInfo = {};

    try {
      errorInfo = JSON.parse(detail);
    } catch {}

    const missingObject =
      response.status === 404 ||
      errorInfo.code === "NoSuchKey" ||
      String(errorInfo.statusCode || "") === "404";

    if (missingObject) return null;

    throw new Error(`Supabase download failed (${response.status}): ${detail.slice(0, 250)}`);
  }

  return Buffer.from(await response.arrayBuffer());
}

async function removeObject(objectKey) {
  const response = await fetch(objectUrl(objectKey), {
    method: "DELETE",
    headers: apiHeaders()
  });

  if (!response.ok) {
    const detail = await response.text().catch(() => "");
    throw new Error(`Supabase delete failed (${response.status}): ${detail.slice(0, 200)}`);
  }
}

function imageMime(fileName) {
  const ext = path.extname(String(fileName || "")).toLowerCase();
  return ({
    ".jpg": "image/jpeg",
    ".jpeg": "image/jpeg",
    ".png": "image/png",
    ".webp": "image/webp"
  })[ext] || "application/octet-stream";
}

async function uploadLocalImage(record, kind, privateDir, fileName) {
  if (!fileName || path.basename(fileName) !== fileName) {
    throw new Error(`Missing or invalid legacy ${kind} image filename.`);
  }

  const filePath = path.join(privateDir, fileName);
  if (!fs.existsSync(filePath)) {
    throw new Error(`Legacy ${kind} image is missing. Migration stopped safely.`);
  }

  const objectKey = `kyc/${record.id}/${kind}.enc`;
  const original = fs.readFileSync(filePath);

  await putObject(objectKey, encryptBuffer(original));

  record.cloudImages = record.cloudImages || {};
  record.cloudImages[kind] = {
    key: objectKey,
    contentType: imageMime(fileName)
  };

  return true;
}

async function uploadRecordImages(record, privateDir) {
  try {
    for (const [kind, field] of [
      ["front", "frontImageFile"],
      ["back", "backImageFile"],
      ["selfie", "selfieImageFile"]
    ]) {
      await uploadLocalImage(record, kind, privateDir, record[field]);
    }
  } catch (uploadError) {
    try {
      await deleteRecordImages(record);
    } catch (cleanupError) {
      throw new Error(
        `KYC image upload failed; automatic cleanup also failed: ${cleanupError.message}. Original error: ${uploadError.message}`
      );
    }
    throw uploadError;
  }
}

async function saveRecords(records) {
  const data = Buffer.from(JSON.stringify(records || []), "utf8");
  await putObject(INDEX_KEY, encryptBuffer(data));
}

async function loadRecords(store) {
  const remote = await getObject(INDEX_KEY);

  if (remote) {
    const records = JSON.parse(decryptBuffer(remote).toString("utf8"));
    if (!Array.isArray(records)) throw new Error("Invalid encrypted KYC index.");

    store.kycRequests = records;
    return records;
  }

  const legacy = Array.isArray(store.kycRequests) ? store.kycRequests : [];
  const privateDir = path.join(__dirname, "..", "private-kyc");

  // Do not publish a migrated index until every legacy image is uploaded.
  for (const record of legacy) {
    if (!record || !record.id) {
      throw new Error("Invalid legacy KYC record. Migration stopped.");
    }

    for (const [kind, field] of [
      ["front", "frontImageFile"],
      ["back", "backImageFile"],
      ["selfie", "selfieImageFile"]
    ]) {
      if (record.cloudImages && record.cloudImages[kind]) continue;
      await uploadLocalImage(record, kind, privateDir, record[field]);
    }
  }

  await saveRecords(legacy);
  store.kycRequests = legacy;
  return legacy;
}

async function getImage(record, kind) {
  const image = record?.cloudImages?.[kind];
  if (!image?.key) return null;

  const encrypted = await getObject(image.key);
  if (!encrypted) return null;

  return {
    buffer: decryptBuffer(encrypted),
    contentType: image.contentType || "application/octet-stream"
  };
}

function localMetadata(record) {
  return {
    id: record.id,
    userId: record.userId,
    status: record.status,
    rejectionReason: record.rejectionReason || "",
    submittedAt: record.submittedAt || ""
  };
}

function selfTest() {
  const sample = crypto.randomBytes(128);
  const recovered = decryptBuffer(encryptBuffer(sample));

  if (!crypto.timingSafeEqual(sample, recovered)) {
    throw new Error("AES-256-GCM self-test failed.");
  }
  return true;
}

async function selfTestCloud() {
  const sample = crypto.randomBytes(128);
  const key = `kyc-vault/health/${crypto.randomBytes(16).toString("hex")}.enc`;
  let uploaded = false;

  try {
    const encrypted = encryptBuffer(sample);
    await putObject(key, encrypted);
    uploaded = true;

    const downloaded = await getObject(key);
    if (!downloaded) throw new Error("Cloud object could not be downloaded.");

    const recovered = decryptBuffer(downloaded);
    if (!crypto.timingSafeEqual(sample, recovered)) {
      throw new Error("Cloud encryption round-trip failed.");
    }

    await removeObject(key);
    uploaded = false;

    return {
      storage: "connected",
      encryption: "verified",
      cleanup: "verified",
      bucket: BUCKET
    };
  } finally {
    if (uploaded) {
      await removeObject(key);
    }
  }
}


async function deleteRecordImages(record) {
  if (!record || !/^KYC-[A-Za-z0-9_-]+$/.test(String(record.id || ""))) {
    throw new Error("Invalid KYC record identifier.");
  }

  const allowedKinds = ["front", "back", "selfie"];
  const images = record.cloudImages || {};

  for (const kind of allowedKinds) {
    const image = images[kind];
    if (!image || !image.key) continue;

    const expectedKey = `kyc/${record.id}/${kind}.enc`;
    if (image.key !== expectedKey) {
      throw new Error("KYC image key validation failed.");
    }

    await removeObject(image.key);
    delete images[kind];
  }

  record.cloudImages = images;
  return true;
}
module.exports = {
  loadRecords,
  saveRecords,
  uploadRecordImages,
  deleteRecordImages,
  getImage,
  localMetadata,
  selfTest,
  selfTestCloud
};
