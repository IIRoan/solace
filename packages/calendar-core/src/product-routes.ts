import product from "./product-info.json";

/** Kept apart from `product-info` so public client pages link here without shipping Zod. */
export const PRODUCT_ROUTES = {
  privacy: product.privacyPath,
  support: product.supportPath,
  licenses: product.licensesPath,
} as const;
