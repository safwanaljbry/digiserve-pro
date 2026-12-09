const TIER_DISCOUNTS = {
  free: 0,
  pro: 8,
  merchant: 15
};

function calculateSalePrice(providerCost, marginPercent = 20, tier = "free") {
  const basePrice = providerCost * (1 + marginPercent / 100);
  const discount = TIER_DISCOUNTS[tier] || 0;
  const finalPrice = basePrice * (1 - discount / 100);
  return Number(Math.max(finalPrice, providerCost).toFixed(2));
}

async function dispatchToProvider(service, targetAccount) {
  return {
    providerOrderId: `PRV-${Date.now()}`,
    status: "Completed",
    serviceId: service.id,
    targetAccount,
    executedAt: new Date().toISOString()
  };
}

module.exports = {
  TIER_DISCOUNTS,
  calculateSalePrice,
  dispatchToProvider
};