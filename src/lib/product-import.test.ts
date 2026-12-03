import { describe, expect, it } from "vitest";
import {
  extractAmazonIndiaAsin,
  missingProductFields,
  parseProductCsv,
  prepareProductImport,
} from "./product-import";

const affiliateUrl = "https://www.amazon.in/dp/B07XYZ1234?tag=stylemart-21&linkCode=ogi";

describe("Amazon affiliate product imports", () => {
  it("extracts ASINs from supported Amazon India product paths only", () => {
    expect(extractAmazonIndiaAsin(affiliateUrl)).toBe("B07XYZ1234");
    expect(extractAmazonIndiaAsin("https://amazon.in/gp/product/B07XYZ1234?tag=keep-this")).toBe("B07XYZ1234");
    expect(extractAmazonIndiaAsin("https://amazon.in/s?k=shirts")).toBeNull();
    expect(extractAmazonIndiaAsin("https://www.amazon.com/dp/B07XYZ1234")).toBeNull();
  });

  it("imports CSV product data without credentials and leaves missing data unavailable", () => {
    const csv = `title,category,affiliate_url,brand,price,image_url,rating\n"Cotton Oversized Tee",men,"${affiliateUrl}",,, ,`;
    const parsed = parseProductCsv(csv);
    const row = parsed.rows[0];
    expect(parsed.errors).toEqual([]);
    expect(row?.source).toBe("Amazon");
    expect(row?.slug).toBe("amz-b07xyz1234");
    expect(row?.affiliate_url).toBe(affiliateUrl);
    expect(row?.brand).toBe("");
    expect(row?.price).toBe(0);
    expect(row?.image_url).toBe("");
    expect(parsed.warnings).toContain("Line 2: price was not supplied; Price unavailable.");
    expect(parsed.warnings).toContain("Line 2: image URL was not supplied; Product image unavailable.");
    expect(missingProductFields(row ?? { brand: "", price: 0, image_url: "" })).toEqual(["brand", "price", "image"]);
  });

  it("preserves the affiliate URL exactly while preparing a product for storage", () => {
    const parsed = parseProductCsv(
      `title,category,affiliate_url,brand,price,image_url\n"Cotton Oversized Tee",men,"${affiliateUrl}","Wear House",1499,https://images.example.com/tee.jpg`,
    );
    const row = parsed.rows[0];
    expect(row).toBeDefined();
    if (!row) return;
    const prepared = prepareProductImport(row);
    expect(prepared.affiliate_url).toBe(affiliateUrl);
    expect(prepared.sku).toBe("B07XYZ1234");
    expect(prepared.availability).toBe("unknown");
    expect(prepared.enrich_status).toBe("done");
  });

  it("rejects malformed links and promotional titles with row reasons", () => {
    const parsed = parseProductCsv(
      "title,category,affiliate_url,price\nGreat deals,men,https://www.amazon.in/s?k=shirt,1299",
    );
    expect(parsed.rows).toHaveLength(0);
    expect(parsed.errors).toContain("Line 2: title is promotional or not a product title.");
    expect(parsed.errors).toContain("Line 2: ASIN not found. Use a direct Amazon India product URL containing /dp/<ASIN>.");
  });

  it("rejects placeholder images rather than saving them", () => {
    const parsed = parseProductCsv(
      `title,category,affiliate_url,brand,price,image_url\n"Cotton Oversized Tee",men,"${affiliateUrl}","Wear House",1499,https://images.unsplash.com/photo-1445205170230-053b83016050?auto=format`,
    );
    expect(parsed.rows[0]?.image_url).toBe("");
    expect(parsed.warnings.some((warning) => warning.includes("placeholder image was rejected"))).toBe(true);
  });
});