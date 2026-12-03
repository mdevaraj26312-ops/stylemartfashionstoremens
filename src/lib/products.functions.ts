import { createServerFn } from "@tanstack/react-start";
import { createClient } from "@supabase/supabase-js";
import { z } from "zod";
import type { Database } from "@/integrations/supabase/types";
import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";
import type { Product, CategorySlug, Store } from "./catalog";
import { prepareProductImport, productImportSchema } from "./product-import";

type ProductRow = Database["public"]["Tables"]["products"]["Row"];

function publicClient() {
  const key = process.env.SUPABASE_PUBLISHABLE_KEY!;
  const url = process.env.SUPABASE_URL!;
  return createClient<Database>(url, key, {
    auth: { storage: undefined, persistSession: false, autoRefreshToken: false },
    global: {
      fetch: (input, init) => {
        const h = new Headers(init?.headers);
        if (key.startsWith("sb_") && h.get("Authorization") === `Bearer ${key}`) {
          h.delete("Authorization");
        }
        h.set("apikey", key);
        return fetch(input, { ...init, headers: h });
      },
    },
  });
}

function mapRow(r: ProductRow): Product {
  return {
    slug: r.slug,
    name: r.title,
    brand: r.brand,
    category: r.category as CategorySlug,
    source: r.source as Store,
    price: Number(r.price),
    original: Number(r.original_price),
    img: r.image_url,
    affiliateUrl: r.affiliate_url,
    description: r.description,
    rating: Number(r.rating),
    reviews: r.reviews_count,
    trending: r.is_trending,
    newArrival: r.is_new_arrival,
    deal: r.is_deal,
  };
}

const listSchema = z.object({
  category: z.string().optional(),
  source: z.string().optional(),
  q: z.string().optional(),
  maxPrice: z.number().optional(),
  sort: z.enum(["featured", "price-asc", "price-desc", "discount", "rating", "newest"]).optional(),
  flag: z.enum(["trending", "new", "deal"]).optional(),
  page: z.number().int().min(1).default(1),
  pageSize: z.number().int().min(1).max(100).default(24),
});

export const listProducts = createServerFn({ method: "GET" })
  .inputValidator((input: unknown) => listSchema.parse(input))
  .handler(async ({ data }) => {
    const supabase = publicClient();
    const sel = (s: string): string => s;
    const from = (data.page - 1) * data.pageSize;
    const to = from + data.pageSize - 1;

    let q = supabase
      .from("products")
      .select(sel("*"), { count: "exact" })
      .not("category", "in", '("women","kids")')
      // Items the partner reports as unavailable are hidden from the storefront.
      .neq("availability", "out_of_stock");
    if (data.category) q = q.eq("category", data.category as never);
    if (data.source) q = q.eq("source", data.source as never);
    if (data.maxPrice) q = q.lte("price", data.maxPrice);
    if (data.flag === "trending") q = q.eq("is_trending", true);
    if (data.flag === "new") q = q.eq("is_new_arrival", true);
    if (data.flag === "deal") q = q.eq("is_deal", true);
    if (data.q && data.q.trim()) {
      const term = data.q.trim().split(/\s+/).map((t) => `${t}:*`).join(" & ");
      q = q.textSearch("search_tsv", term, { config: "simple" });
    }

    switch (data.sort) {
      case "price-asc":
        q = q.order("price", { ascending: true });
        break;
      case "price-desc":
        q = q.order("price", { ascending: false });
        break;
      case "rating":
        q = q.order("rating", { ascending: false });
        break;
      case "newest":
        q = q.order("created_at", { ascending: false });
        break;
      default:
        q = q.order("is_trending", { ascending: false }).order("created_at", { ascending: false });
    }

    const { data: rows, count, error } = await q.range(from, to).returns<ProductRow[]>();
    if (error) throw new Error(error.message);
    return { items: (rows ?? []).map(mapRow), total: count ?? 0 };
  });

export const getProduct = createServerFn({ method: "GET" })
  .inputValidator((input: unknown) => z.object({ slug: z.string() }).parse(input))
  .handler(async ({ data }) => {
    const supabase = publicClient();
    const sel = (s: string): string => s;
    const { data: row, error } = await supabase
      .from("products")
      .select(sel("*"))
      .eq("slug", data.slug)
      .maybeSingle()
      .returns<ProductRow | null>();
    if (error) throw new Error(error.message);
    return row ? mapRow(row) : null;
  });

export const getRelated = createServerFn({ method: "GET" })
  .inputValidator((input: unknown) =>
    z.object({ category: z.string(), excludeSlug: z.string(), limit: z.number().default(4) }).parse(input),
  )
  .handler(async ({ data }) => {
    const supabase = publicClient();
    const sel = (s: string): string => s;
    const { data: rows, error } = await supabase
      .from("products")
      .select(sel("*"))
      .eq("category", data.category as never)
      .neq("slug", data.excludeSlug)
      .limit(data.limit)
      .returns<ProductRow[]>();
    if (error) throw new Error(error.message);
    return (rows ?? []).map(mapRow);
  });

export const getProductsBySlugs = createServerFn({ method: "GET" })
  .inputValidator((input: unknown) => z.object({ slugs: z.array(z.string()) }).parse(input))
  .handler(async ({ data }) => {
    if (data.slugs.length === 0) return [] as Product[];
    const supabase = publicClient();
    const sel = (s: string): string => s;
    const { data: rows, error } = await supabase
      .from("products")
      .select(sel("*"))
      .in("slug", data.slugs)
      .returns<ProductRow[]>();
    if (error) throw new Error(error.message);
    return (rows ?? []).map(mapRow);
  });

/* ---------- Admin ---------- */

async function assertAdmin(ctx: { supabase: Awaited<ReturnType<typeof publicClient>>; userId: string }) {
  const { data, error } = await ctx.supabase
    .from("user_roles")
    .select("role")
    .eq("user_id", ctx.userId)
    .eq("role", "admin")
    .maybeSingle();
  if (error || !data) throw new Error("Forbidden");
}

export const adminUpsertProduct = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((input: unknown) => productImportSchema.parse(input))
  .handler(async ({ data, context }) => {
    await assertAdmin({ supabase: context.supabase as never, userId: context.userId });
    const product = prepareProductImport(data);
    const { error } = await context.supabase.from("products").upsert(product as never, { onConflict: "slug" });
    if (error) throw new Error(error.message);
    return { ok: true };
  });

export const adminDeleteProduct = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((input: unknown) => z.object({ slug: z.string() }).parse(input))
  .handler(async ({ data, context }) => {
    await assertAdmin({ supabase: context.supabase as never, userId: context.userId });
    const { error } = await context.supabase.from("products").delete().eq("slug", data.slug);
    if (error) throw new Error(error.message);
    return { ok: true };
  });

export const adminBulkImport = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((input: unknown) => z.object({ rows: z.array(productImportSchema).max(5000) }).parse(input))
  .handler(async ({ data, context }) => {
    await assertAdmin({ supabase: context.supabase as never, userId: context.userId });
    const chunkSize = 500;
    let saved = 0;
    let inserted = 0;
    let updated = 0;
    let skipped = 0;
    let failed = 0;
    let pending = 0;
    const errors: string[] = [];
    const prepared: ReturnType<typeof prepareProductImport>[] = [];
    const seenAsins = new Set<string>();

    for (const [index, input] of data.rows.entries()) {
      try {
        const row = prepareProductImport(input);
        const asin = row.source === "Amazon" ? row.sku : undefined;
        if (typeof asin === "string" && seenAsins.has(asin)) {
          skipped += 1;
          errors.push(`Row ${index + 1}: duplicate ASIN in this import; only the first row was kept.`);
          continue;
        }
        if (typeof asin === "string") seenAsins.add(asin);
        prepared.push(row);
      } catch (error) {
        failed += 1;
        errors.push(`Row ${index + 1}: ${(error as Error).message}`);
      }
    }

    for (let offset = 0; offset < prepared.length; offset += chunkSize) {
      const chunk = prepared.slice(offset, offset + chunkSize);
      const slugs = chunk.map((row) => row.slug);
      const asins = chunk
        .map((row) => (row.source === "Amazon" ? row.sku : undefined))
        .filter((asin): asin is string => typeof asin === "string");
      const { data: existingBySlug, error: slugLookupError } = await context.supabase
        .from("products")
        .select("slug")
        .in("slug", slugs);
      if (slugLookupError) {
        failed += chunk.length;
        errors.push(`Rows ${offset + 1}-${offset + chunk.length}: could not verify existing products: ${slugLookupError.message}`);
        continue;
      }
      const existingSlugs = new Set((existingBySlug ?? []).map((row) => row.slug));

      let existingAsins = new Set<string>();
      if (asins.length) {
        const { data: existingByAsin, error: asinLookupError } = await context.supabase
          .from("products")
          .select("sku")
          .in("sku", asins);
        if (asinLookupError) {
          failed += chunk.length;
          errors.push(`Rows ${offset + 1}-${offset + chunk.length}: could not verify Amazon ASINs: ${asinLookupError.message}`);
          continue;
        }
        existingAsins = new Set(
          (existingByAsin ?? []).map((row) => row.sku).filter((sku): sku is string => typeof sku === "string"),
        );
      }

      const candidates = chunk.filter((row, index) => {
        if (row.source !== "Amazon") return true;
        const asin = asins.find((value) => value === row.sku);
        if (!asin || (!existingAsins.has(asin) && !existingSlugs.has(row.slug))) return true;
        skipped += 1;
        errors.push(`Row ${offset + index + 1}: ASIN ${asin} already exists; the existing product and affiliate link were left unchanged.`);
        return false;
      });
      if (candidates.length === 0) continue;

      const { data: savedRows, error } = await context.supabase
        .from("products")
        .upsert(candidates as never, { onConflict: "slug" })
        .select("slug");
      if (error) {
        failed += candidates.length;
        errors.push(`Rows ${offset + 1}-${offset + candidates.length}: ${error.message}`);
        continue;
      }

      const confirmedSlugs = new Set((savedRows ?? []).map((row) => row.slug));
      for (const row of candidates) {
        if (!confirmedSlugs.has(row.slug)) {
          failed += 1;
          errors.push(`Row ${offset + 1}: the database did not confirm that ${row.slug} was saved.`);
          continue;
        }
        saved += 1;
        if (existingSlugs.has(row.slug)) updated += 1;
        else inserted += 1;
        if (row.enrich_status === "pending") pending += 1;
      }
    }
    return { requested: data.rows.length, saved, inserted, updated, skipped, failed, pending, errors };
  });

export const adminListProducts = createServerFn({ method: "GET" })
  .middleware([requireSupabaseAuth])
  .inputValidator((input: unknown) =>
    z.object({ page: z.number().int().min(1).default(1), pageSize: z.number().int().min(1).max(200).default(50), q: z.string().optional() }).parse(input),
  )
  .handler(async ({ data, context }) => {
    await assertAdmin({ supabase: context.supabase as never, userId: context.userId });
    const sel = (s: string): string => s;
    const from = (data.page - 1) * data.pageSize;
    const to = from + data.pageSize - 1;
    let q = context.supabase.from("products").select(sel("*"), { count: "exact" });
    if (data.q) {
      const term = data.q.trim().split(/\s+/).map((t) => `${t}:*`).join(" & ");
      q = q.textSearch("search_tsv", term, { config: "simple" });
    }
    const { data: rows, count, error } = await q.order("created_at", { ascending: false }).range(from, to).returns<ProductRow[]>();
    if (error) throw new Error(error.message);
    return { items: (rows ?? []).map(mapRow), total: count ?? 0 };
  });

export const getMyAdminStatus = createServerFn({ method: "GET" })
  .middleware([requireSupabaseAuth])
  .handler(async ({ context }) => {
    const ownerEmail = "mdevaraj26312@gmail.com";
    const email = typeof context.claims.email === "string" ? context.claims.email.toLowerCase() : "";
    const { data: existing, error } = await context.supabase
      .from("user_roles")
      .select("role")
      .eq("user_id", context.userId)
      .eq("role", "admin")
      .maybeSingle();
    if (error) throw new Error(error.message);
    if (existing) return { isAdmin: true, userId: context.userId };
    if (email !== ownerEmail) return { isAdmin: false, userId: context.userId };

    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    const { error: grantError } = await supabaseAdmin
      .from("user_roles")
      .upsert({ user_id: context.userId, role: "admin" }, { onConflict: "user_id,role" });
    if (grantError) throw new Error(grantError.message);
    return { isAdmin: true, userId: context.userId };
  });

// Admin claim is permanently disabled — the sole admin is provisioned already.
export const claimFirstAdmin = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .handler(async () => {
    throw new Error("Admin registration is closed.");
  });
