import { z } from "zod";
import type { CategorySlug, Store } from "./catalog";
import {
  isJunkBrand,
  isJunkDescription,
  isJunkTitle,
  isPlaceholderImage,
} from "./enrich-validate";

const CATEGORY_VALUES = ["men", "footwear", "bags", "watches", "jewellery", "accessories"] as const;
const SOURCE_VALUES = ["Amazon", "Flipkart", "Meesho", "Myntra", "Ajio", "Other"] as const;

function isHttpUrl(value: string): boolean {
  try {
    const url = new URL(value);
    return url.protocol === "http:" || url.protocol === "https:";
  } catch {
    return false;
  }
}

export function isAmazonIndiaUrl(value: string): boolean {
  try {
    const host = new URL(value).hostname.toLowerCase();
    return host === "amazon.in" || host.endsWith(".amazon.in");
  } catch {
    return false;
  }
}

/** Extract an ASIN from a direct Amazon India product URL without changing the URL. */
export function extractAmazonIndiaAsin(value: string): string | null {
  if (!isAmazonIndiaUrl(value)) return null;
  try {
    const match = new URL(value).pathname.match(
      /\/(?:dp|product|gp\/product|gp\/aw\/d|exec\/obidos\/ASIN)\/([A-Z0-9]{10})(?:\/|$)/i,
    );
    return match?.[1]?.toUpperCase() ?? null;
  } catch {
    return null;
  }
}

export const productImportSchema = z
  .object({
    slug: z.string().max(120).optional().default(""),
    title: z
      .string()
      .trim()
      .min(1, "A real product title is required.")
      .max(200)
      .refine((value) => !isJunkTitle(value), "Promotional or non-product titles cannot be imported."),
    brand: z
      .string()
      .max(100)
      .optional()
      .transform((value) => value?.trim() ?? "")
      .refine((value) => !value || !isJunkBrand(value), "Enter a real brand or leave the field blank."),
    category: z.enum(CATEGORY_VALUES),
    source: z.enum(SOURCE_VALUES).default("Other"),
    price: z.number().finite().min(0).default(0),
    original_price: z.number().finite().min(0).default(0),
    image_url: z
      .string()
      .optional()
      .transform((value) => value?.trim() ?? "")
      .refine((value) => !value || isHttpUrl(value), "Image URL must be an http(s) URL or blank.")
      .refine((value) => !value || !isPlaceholderImage(value), "Placeholder images are not accepted; leave the field blank."),
    affiliate_url: z.string().trim().url().refine(isHttpUrl, "Affiliate URL must be an http(s) URL."),
    description: z
      .string()
      .max(2000)
      .optional()
      .default("")
      .transform((value) => value.trim())
      .refine((value) => !value || !isJunkDescription(value), "Promotional text cannot be used as product details."),
    rating: z.number().finite().min(0).max(5).default(0),
    reviews_count: z.number().int().min(0).default(0),
    is_trending: z.boolean().default(false),
    is_new_arrival: z.boolean().default(false),
    is_deal: z.boolean().default(false),
  })
  .superRefine((row, ctx) => {
    if ((row.source === "Amazon" || isAmazonIndiaUrl(row.affiliate_url)) && !extractAmazonIndiaAsin(row.affiliate_url)) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["affiliate_url"],
        message: "ASIN not found. Use a direct Amazon India product URL containing /dp/<ASIN>.",
      });
    }
  });

export type ProductImportInput = z.infer<typeof productImportSchema>;
export type ProductImportSource = Store;
export type ProductImportCategory = CategorySlug;

export type ProductImportResult = {
  rows: ProductImportInput[];
  errors: string[];
  warnings: string[];
  totalRows: number;
  invalidRows: number;
};

type CsvRecord = { line: number; cells: string[] };

function readCsvRecords(text: string): { records: CsvRecord[]; error: string | null } {
  const source = text.replace(/^\uFEFF/, "").replace(/\r\n?/g, "\n");
  const records: CsvRecord[] = [];
  let cells: string[] = [];
  let field = "";
  let inQuotes = false;
  let physicalLine = 1;
  let recordLine = 1;

  for (let index = 0; index < source.length; index += 1) {
    const character = source[index];
    if (character === undefined) continue;

    if (inQuotes) {
      if (character === '"') {
        if (source[index + 1] === '"') {
          field += '"';
          index += 1;
        } else {
          inQuotes = false;
        }
      } else {
        field += character;
        if (character === "\n") physicalLine += 1;
      }
      continue;
    }

    if (character === '"' && field.length === 0) {
      inQuotes = true;
    } else if (character === ",") {
      cells.push(field);
      field = "";
    } else if (character === "\n") {
      cells.push(field);
      if (cells.some((cell) => cell.trim())) records.push({ line: recordLine, cells });
      cells = [];
      field = "";
      physicalLine += 1;
      recordLine = physicalLine;
    } else {
      field += character;
    }
  }

  if (inQuotes) return { records, error: `CSV has an unclosed quoted field beginning near line ${recordLine}.` };
  if (field.length || cells.length) {
    cells.push(field);
    if (cells.some((cell) => cell.trim())) records.push({ line: recordLine, cells });
  }
  return { records, error: null };
}

const COLUMN_ALIASES: string[][] = [
  ["title", "product title", "product name", "name", "item name"],
  ["category", "product category", "product type", "type"],
  ["price", "selling price", "sale price", "current price", "our price", "sp"],
  ["original_price", "original price", "mrp", "list price", "was price", "strike price", "striked price"],
  ["affiliate_url", "affiliate url", "affiliate link", "url", "link", "product url", "product link", "buy url", "buy link", "product page"],
  ["image_url", "image url", "image", "img", "image link", "product image", "thumbnail", "picture", "photo"],
  ["brand", "brand name", "manufacturer", "make"],
  ["source", "store", "marketplace", "platform", "site"],
  ["description", "product description", "details", "about", "about product"],
  ["rating", "star rating", "stars", "star ratings"],
  ["reviews_count", "reviews count", "reviews", "number of reviews", "review count", "ratings count"],
  ["slug", "product slug", "handle"],
  ["is_trending", "trending", "is trending"],
  ["is_new_arrival", "new arrival", "is new arrival", "new"],
  ["is_deal", "deal", "is deal", "best deal"],
];

function normalizeHeader(value: string): string {
  return value
    .trim()
    .toLowerCase()
    .replace(/[\s_-]+/g, " ")
    .replace(/[^a-z0-9 ]/g, "")
    .trim();
}

function parseNumber(value: string): { value: number; missing: boolean; error?: string } {
  const trimmed = value.trim();
  if (!trimmed) return { value: 0, missing: true };
  const normalized = trimmed.replace(/^(?:₹|INR|Rs\.?)[\s]*/i, "").replace(/,/g, "");
  if (!/^\d+(?:\.\d{1,2})?$/.test(normalized)) {
    return { value: 0, missing: false, error: `"${trimmed}" is not a valid non-negative amount.` };
  }
  const amount = Number(normalized);
  if (!Number.isFinite(amount)) return { value: 0, missing: false, error: `"${trimmed}" is not a valid amount.` };
  return { value: amount, missing: false };
}

function parseCount(value: string): { value: number; missing: boolean; error?: string } {
  const trimmed = value.trim();
  if (!trimmed) return { value: 0, missing: true };
  if (!/^\d+$/.test(trimmed)) return { value: 0, missing: false, error: `"${trimmed}" is not a whole number.` };
  const amount = Number(trimmed);
  return Number.isSafeInteger(amount) ? { value: amount, missing: false } : { value: 0, missing: false, error: `"${trimmed}" is too large.` };
}

function isValidHttpUrl(value: string): boolean {
  return isHttpUrl(value);
}

function slugify(value: string): string {
  return value.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 60);
}

export function parseProductCsv(text: string): ProductImportResult {
  const { records, error: readError } = readCsvRecords(text);
  if (readError) {
    const totalRows = Math.max(0, records.length - 1);
    return { rows: [], errors: [readError], warnings: [], totalRows, invalidRows: totalRows };
  }
  const header = records[0];
  if (!header) return { rows: [], errors: ["The CSV file is empty."], warnings: [], totalRows: 0, invalidRows: 0 };

  const totalRows = records.length - 1;
  const indices = new Map<string, number>();
  header.cells.forEach((value, index) => {
    const normalized = normalizeHeader(value);
    const aliasSet = COLUMN_ALIASES.find((aliases) => aliases.includes(normalized));
    const canonical = aliasSet?.[0];
    if (canonical && !indices.has(canonical)) indices.set(canonical, index);
  });

  const required = ["title", "category", "affiliate_url"];
  const missingHeaders = required.filter((name) => !indices.has(name));
  if (missingHeaders.length) {
    return {
      rows: [],
      errors: [`CSV is missing required column(s): ${missingHeaders.join(", ")}.`],
      warnings: [],
      totalRows,
      invalidRows: totalRows,
    };
  }

  const errors: string[] = [];
  const warnings: string[] = [];
  const rows: ProductImportInput[] = [];
  let invalidRows = 0;
  const read = (cells: string[], name: string) => {
    const index = indices.get(name);
    return index === undefined ? "" : (cells[index] ?? "").trim();
  };
  const bool = (value: string) => /^(1|true|yes|y)$/i.test(value.trim());

  for (const record of records.slice(1)) {
    const line = record.line;
    const title = read(record.cells, "title");
    const category = read(record.cells, "category").toLowerCase();
    const affiliateUrl = read(record.cells, "affiliate_url");
    const brandRaw = read(record.cells, "brand");
    const sourceRaw = read(record.cells, "source");
    const imageRaw = read(record.cells, "image_url");
    const priceValue = parseNumber(read(record.cells, "price"));
    const originalValue = parseNumber(read(record.cells, "original_price"));
    const ratingValue = parseNumber(read(record.cells, "rating"));
    const reviewsValue = parseCount(read(record.cells, "reviews_count"));
    const rowErrors: string[] = [];

    if (!title) rowErrors.push(`Line ${line}: product title is missing.`);
    else if (isJunkTitle(title)) rowErrors.push(`Line ${line}: title is promotional or not a product title.`);
    if (!(CATEGORY_VALUES as readonly string[]).includes(category)) {
      rowErrors.push(`Line ${line}: category "${category || "(empty)"}" is invalid; use ${CATEGORY_VALUES.join(", ")}.`);
    }
    if (!affiliateUrl) rowErrors.push(`Line ${line}: affiliate URL is missing.`);
    else if (!isValidHttpUrl(affiliateUrl)) rowErrors.push(`Line ${line}: affiliate URL must be an http(s) URL.`);

    let source: ProductImportSource = "Other";
    if (sourceRaw) {
      const matched = SOURCE_VALUES.find((value) => value.toLowerCase() === sourceRaw.toLowerCase());
      if (matched) source = matched;
      else rowErrors.push(`Line ${line}: source "${sourceRaw}" is not supported.`);
    }
    if (isAmazonIndiaUrl(affiliateUrl)) source = "Amazon";
    if (source === "Amazon" && !extractAmazonIndiaAsin(affiliateUrl)) {
      rowErrors.push(`Line ${line}: ASIN not found. Use a direct Amazon India product URL containing /dp/<ASIN>.`);
    }

    if (priceValue.error) rowErrors.push(`Line ${line}: price ${priceValue.error}`);
    if (originalValue.error) rowErrors.push(`Line ${line}: original price ${originalValue.error}`);
    if (ratingValue.error || (!ratingValue.missing && (ratingValue.value < 0 || ratingValue.value > 5))) {
      rowErrors.push(`Line ${line}: rating must be a number from 0 to 5.`);
    }
    if (reviewsValue.error) rowErrors.push(`Line ${line}: reviews count ${reviewsValue.error}`);

    let imageUrl = imageRaw;
    if (imageUrl && !isValidHttpUrl(imageUrl)) {
      rowErrors.push(`Line ${line}: image URL must be an http(s) URL.`);
    } else if (isPlaceholderImage(imageUrl)) {
      imageUrl = "";
      warnings.push(`Line ${line}: placeholder image was rejected; product image unavailable because no real image URL was supplied.`);
    }

    const brand = brandRaw && !isJunkBrand(brandRaw) ? brandRaw : "";
    if (!brand) {
      warnings.push(
        brandRaw
          ? `Line ${line}: brand value "${brandRaw}" is not a verifiable product brand; Brand unavailable.`
          : `Line ${line}: brand was not supplied; Brand unavailable.`,
      );
    }
    if (priceValue.missing) warnings.push(`Line ${line}: price was not supplied; Price unavailable.`);
    if (imageRaw === "") warnings.push(`Line ${line}: image URL was not supplied; Product image unavailable.`);
    if (ratingValue.missing) warnings.push(`Line ${line}: rating was not supplied; Rating unavailable.`);

    const descriptionRaw = read(record.cells, "description");
    const description = isJunkDescription(descriptionRaw) ? "" : descriptionRaw;
    if (descriptionRaw && !description) warnings.push(`Line ${line}: promotional description was rejected; description unavailable.`);

    if (rowErrors.length) {
      errors.push(...rowErrors);
      invalidRows += 1;
      continue;
    }

    const asin = source === "Amazon" ? extractAmazonIndiaAsin(affiliateUrl) : null;
    const explicitSlug = read(record.cells, "slug");
    const row = {
      slug: asin ? `amz-${asin.toLowerCase()}` : explicitSlug || slugify(`${brand || "product"}-${title}`),
      title,
      brand,
      category: category as ProductImportCategory,
      source,
      price: priceValue.value,
      original_price: priceValue.value > 0 ? Math.max(originalValue.value, priceValue.value) : 0,
      image_url: imageUrl,
      affiliate_url: affiliateUrl,
      description,
      rating: ratingValue.value,
      reviews_count: reviewsValue.value,
      is_trending: bool(read(record.cells, "is_trending")),
      is_new_arrival: indices.has("is_new_arrival") ? bool(read(record.cells, "is_new_arrival")) : true,
      is_deal: bool(read(record.cells, "is_deal")),
    };
    const validated = productImportSchema.safeParse(row);
    if (!validated.success) {
      errors.push(...validated.error.issues.map((issue) => `Line ${line}: ${issue.message}`));
      invalidRows += 1;
      continue;
    }
    rows.push(validated.data);
  }

  return { rows, errors, warnings, totalRows, invalidRows };
}

export function missingProductFields(input: Pick<ProductImportInput, "brand" | "price" | "image_url">): string[] {
  const missing: string[] = [];
  if (!input.brand.trim()) missing.push("brand");
  if (input.price <= 0) missing.push("price");
  if (!input.image_url.trim() || isPlaceholderImage(input.image_url)) missing.push("image");
  return missing;
}

export function prepareProductImport(input: ProductImportInput) {
  const row = productImportSchema.parse(input);
  const asin = extractAmazonIndiaAsin(row.affiliate_url);
  const amazon = row.source === "Amazon" || isAmazonIndiaUrl(row.affiliate_url);
  if (amazon && !asin) {
    throw new Error("ASIN not found. Use a direct Amazon India product URL containing /dp/<ASIN>.");
  }
  const source: Store = asin ? "Amazon" : row.source;
  const missing = missingProductFields(row);
  const detail = missing.length
    ? `Missing ${missing.join(", ")}; no authorized Amazon API is connected. Supply these values by CSV or manual entry.`
    : null;
  return {
    ...row,
    slug: asin ? `amz-${asin.toLowerCase()}` : row.slug || slugify(`${row.brand || "product"}-${row.title}`),
    source,
    price: row.price,
    original_price: row.price > 0 ? Math.max(row.original_price, row.price) : 0,
    availability: "unknown",
    enrich_status: source === "Amazon" ? (missing.length ? "awaiting_data" : "done") : "pending",
    enrich_error: source === "Amazon" ? detail : null,
    ...(asin ? { sku: asin, gender: "men" } : {}),
  };
}