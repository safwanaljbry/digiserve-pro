"use strict";

const path = require("path");
const fs = require("fs");
const { createWorker } = require("tesseract.js");

let workerPromise = null;

async function getWorker() {
  if (!workerPromise) {
    workerPromise = createWorker("ara+eng", 1, {
      cachePath: path.join(__dirname, "..", "data", "tesseract-cache"),
      logger: message => {
        if (message.status === "recognizing text") {
          console.log(`[KYC OCR] ${Math.round((message.progress || 0) * 100)}%`);
        }
      }
    }).catch(error => {
      workerPromise = null;
      throw error;
    });
  }
  return workerPromise;
}

async function recognizeImage(filePath) {
  if (!filePath || !fs.existsSync(filePath)) {
    throw new Error("OCR image file not found");
  }

  const worker = await getWorker();
  const result = await worker.recognize(filePath);

  return {
    text: String(result.data.text || "").trim(),
    confidence: Number(result.data.confidence || 0)
  };
}

function extractLabeledField(text, labels) {
  const lines = String(text || "")
    .split(/\r?\n/)
    .map(line => line.trim())
    .filter(Boolean);

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];

    for (const label of labels) {
      const escaped = label.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
      const match = line.match(new RegExp(
        "(?:" + escaped + ")\\s*[:：\\-]?\\s*(.+)$",
        "i"
      ));

      if (match && match[1].trim()) {
        return match[1].trim().replace(/^[：:\-]+/, "").trim();
      }

      if (new RegExp("^\\s*" + escaped + "\\s*[:：\\-]?\\s*$", "i").test(line)) {
        if (lines[i + 1]) return lines[i + 1];
      }
    }
  }
  return "";
}

function extractKycFields(frontText, backText) {
  const front = String(frontText || "");
  const combined = front + "\n" + String(backText || "");

  const fullName = extractLabeledField(front, [
    "الاسم الكامل",
    "اسم صاحب البطاقة",
    "الاسم",
    "Full Name",
    "Name"
  ]);

  const idNumber = extractLabeledField(combined, [
    "رقم الهوية",
    "رقم البطاقة",
    "رقم البطاقة الشخصية",
    "رقم الوثيقة",
    "ID Number",
    "Identity Number",
    "Card Number"
  ]);

  const birthDate = extractLabeledField(combined, [
    "تاريخ الميلاد",
    "الميلاد",
    "Date of Birth",
    "Birth Date",
    "DOB"
  ]);

  const address = extractLabeledField(combined, [
    "محل الإقامة",
    "مكان الإقامة",
    "العنوان",
    "السكن",
    "Address"
  ]);

  const expiryDate = extractLabeledField(combined, [
    "تاريخ الانتهاء",
    "تاريخ الصلاحية",
    "صالحة حتى",
    "Expiry Date",
    "Expiration Date"
  ]);

  return {
    fullName,
    idNumber,
    birthDate,
    address,
    expiryDate,
    reviewRequired: !fullName || !idNumber
  };
}

async function extractKycText(frontPath, backPath) {
  const [front, back] = await Promise.all([
    recognizeImage(frontPath),
    recognizeImage(backPath)
  ]);

  return {
    engine: "tesseract.js",
    status: "completed",
    front,
    back,
    extractedFields: extractKycFields(front.text, back.text)
  };
}

module.exports = {
  extractKycText,
  extractKycFields
};
