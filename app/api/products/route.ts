import { NextRequest, NextResponse } from 'next/server';
import { productService } from '@/lib/erpnext/services/productService';
import { erpnextClient } from '@/lib/erpnext/erpnextClient';
import { productCache } from '@/lib/cache';
import { trackPaginationPerformance, trackPaginationCacheHit, trackPaginationCacheMiss } from '@/lib/paginationPerformance';
import { getErpnextImageUrl, getCatalogThumbnailSrc } from '@/lib/erpnextImageUtils';
import { parseErpTags } from '@/lib/erpnext/tags';

type PriceInfo = { price_list_rate: number; currency: string };
type StockInfo = { totalStock: number; bins: any[] };

let allPricesCache: { expiresAt: number; map: Map<string, PriceInfo> } | null = null;
let allBinsCache: { expiresAt: number; byItem: Map<string, any[]> } | null = null;

/** Keep paging until ERPNext returns a short or empty page, even if it caps page size. */
async function fetchEveryPage(doctype: string, fields: string[], pageSize = 500) {
  const rows: any[] = [];
  let offset = 0;
  let previousFirst = "";

  for (let page = 0; page < 200; page++) {
    const res = await erpnextClient.getList<any>(doctype, {}, fields, pageSize, offset);
    if ((res.status && res.status >= 400) || !res.data) {
      return { rows, ok: false };
    }
    if (res.data.length === 0) return { rows, ok: true };

    const firstKey = String(res.data[0]?.name ?? "");
    if (previousFirst && firstKey && firstKey === previousFirst) return { rows, ok: true };
    previousFirst = firstKey;
    rows.push(...res.data);
    offset += res.data.length;
  }

  return { rows, ok: true };
}

function pickPrice(rows: any[]): PriceInfo {
  const selling = rows.find(
    (row) => row.selling === 1 || row.selling === "1" || row.selling === true
  );
  const row = selling || rows[0];
  return {
    price_list_rate: Number(row?.price_list_rate) || 0,
    currency: row?.currency || "PKR",
  };
}

/** Every Item Price row, grouped by item. Missing rows fall back to standard_rate later. */
async function loadPriceMap(itemCodes: string[]) {
  const now = Date.now();
  if (!allPricesCache || allPricesCache.expiresAt <= now) {
    const { rows, ok } = await fetchEveryPage("Item Price", [
      "name",
      "item_code",
      "price_list_rate",
      "currency",
      "selling",
    ]);

    const grouped = new Map<string, any[]>();
    for (const row of rows) {
      if (!row?.item_code) continue;
      const list = grouped.get(row.item_code) || [];
      list.push(row);
      grouped.set(row.item_code, list);
    }

    const map = new Map<string, PriceInfo>();
    grouped.forEach((group, itemCode) => map.set(itemCode, pickPrice(group)));

    if (ok) {
      allPricesCache = { expiresAt: now + 15 * 60 * 1000, map };
    } else {
      await Promise.all(
        itemCodes.map(async (itemCode) => {
          if (map.has(itemCode)) return;
          try {
            const { data: prices } = await erpnextClient.getList<any>(
              "Item Price",
              { item_code: itemCode },
              ["price_list_rate", "currency"],
              5
            );
            if (prices && prices.length > 0) map.set(itemCode, pickPrice(prices));
          } catch {
            /* keep standard_rate fallback */
          }
        })
      );
      const priceMap = new Map<string, PriceInfo>();
      for (const itemCode of itemCodes) {
        const price = map.get(itemCode);
        if (price && price.price_list_rate > 0) priceMap.set(itemCode, price);
      }
      return priceMap;
    }
  }

  const sourcePrices = allPricesCache?.map;
  if (!sourcePrices) return new Map();

  const priceMap = new Map<string, PriceInfo>();
  for (const itemCode of itemCodes) {
    const price = sourcePrices.get(itemCode);
    if (price && price.price_list_rate > 0) priceMap.set(itemCode, price);
  }
  return priceMap;
}

/** Every Bin row, summed per item, so stock is not limited to one filtered batch. */
async function loadStockMap(itemCodes: string[]) {
  const now = Date.now();
  if (!allBinsCache || allBinsCache.expiresAt <= now) {
    const { rows, ok } = await fetchEveryPage("Bin", [
      "name",
      "item_code",
      "warehouse",
      "actual_qty",
      "reserved_qty",
      "projected_qty",
    ]);

    const byItem = new Map<string, any[]>();
    for (const row of rows) {
      if (!row?.item_code) continue;
      const list = byItem.get(row.item_code) || [];
      list.push(row);
      byItem.set(row.item_code, list);
    }

    if (ok) {
      allBinsCache = { expiresAt: now + 2 * 60 * 1000, byItem };
    } else {
      await Promise.all(
        itemCodes.map(async (itemCode) => {
          if (byItem.has(itemCode)) return;
          try {
            const { data: stockData } = await erpnextClient.getItemStock(itemCode);
            if (stockData && stockData.length > 0) byItem.set(itemCode, stockData);
          } catch {
            /* leave unknown */
          }
        })
      );
      const stockMap = new Map<string, StockInfo | null>();
      for (const itemCode of itemCodes) {
        const bins = byItem.get(itemCode);
        stockMap.set(
          itemCode,
          bins
            ? {
                totalStock: bins.reduce((total, bin) => total + (Number(bin.actual_qty) || 0), 0),
                bins,
              }
            : null
        );
      }
      return stockMap;
    }
  }

  const sourceBins = allBinsCache?.byItem;
  if (!sourceBins) return new Map();

  const stockMap = new Map<string, StockInfo | null>();
  for (const itemCode of itemCodes) {
    const bins = sourceBins.get(itemCode) || [];
    stockMap.set(itemCode, {
      totalStock: bins.reduce((total, bin) => total + (Number(bin.actual_qty) || 0), 0),
      bins,
    });
  }
  return stockMap;
}

export async function GET(request: NextRequest) {
  try {
    const startTime = Date.now();
    const { searchParams } = new URL(request.url);
    
    const page = parseInt(searchParams.get('page') || '1');
    const limit = parseInt(searchParams.get('limit') || '12');
    const mode = searchParams.get('mode') || 'all'; // machine | parts | all
    // List payloads are light by default (id/name/price/image/stock). Use ?full=1 for descriptions.
    const light =
      searchParams.get('full') !== '1' && searchParams.get('light') !== '0';
    const nocache = searchParams.get('nocache') === '1' || searchParams.get('bust') === '1';
    const offset = (page - 1) * limit;

    const quoteFilter = mode === 'machine' ? 1 : mode === 'parts' ? 0 : undefined;
    
    const cacheKey = `products-page-${page}-limit-${limit}-mode-${mode}-light-${light ? '1' : '0'}-v3`;
    const cachedProducts = nocache ? null : productCache.get(cacheKey);
    
    if (cachedProducts) {
      const loadTime = Date.now() - startTime;
      trackPaginationPerformance(loadTime, true);
      trackPaginationCacheHit();
      return NextResponse.json({ 
        products: cachedProducts.products,
        pagination: cachedProducts.pagination,
        cached: true,
        loadTime
      });
    }

    const filters: { disabled: 0 | 1; custom_quotation_item?: 0 | 1 } = {
      disabled: 0,
    };
    if (quoteFilter !== undefined)
      filters.custom_quotation_item = quoteFilter as 0 | 1;

    const products = await productService.getProducts(filters, limit, offset);
    
    const productCodes = products.map(p => p.name);
    const variantCodes = products.flatMap(p => 
      p.has_variants && (p as any).variants 
        ? (p as any).variants.map((v: any) => v.name)
        : []
    );
    const allItemCodes = [...new Set([...productCodes, ...variantCodes])];

    const [priceMap, stockMap] = await Promise.all([
      loadPriceMap(allItemCodes),
      loadStockMap(allItemCodes),
    ]);

    // Transform ERPNext products to match frontend interface
    const transformedProducts = products.map((product, index) => {
      // Use ERPNext custom field "custom_quotation_item" as the source
      const rawEnableQuote =
        (product as any).custom_quotation_item ??
        (product as any).custom_custom_quotation_item ??
        0;
      const enableQuoteRequest =
        rawEnableQuote === true ||
        rawEnableQuote === "1" ||
        rawEnableQuote === 1 ||
        rawEnableQuote === "Yes";
      // Get price from lookup map (O(1) access)
      const priceData = priceMap.get(product.name) || {
        price_list_rate: Number(product.standard_rate) || 0,
        currency: 'PKR',
      };
      const itemPrice = Number(priceData.price_list_rate) || Number(product.standard_rate) || 0;
      const currency = priceData.currency || 'PKR';

      // Get stock information from lookup map (O(1) access)
      const stockInfo = stockMap.get(product.name) || null;
      
      // Handle variations (using lookup maps for O(1) access)
      let variations = [];
      if (product.has_variants && (product as any).variants) {
        variations = (product as any).variants.map((variant: any) => {
          // Get variant price from lookup map
          const variantPriceData = priceMap.get(variant.name) || {
            price_list_rate: Number(variant.price || variant.standard_rate) || 0,
            currency: 'PKR',
          };
          const variantPrice =
            Number(variantPriceData.price_list_rate) ||
            Number(variant.price || variant.standard_rate) ||
            0;

          // Get variant stock from lookup map
          const variantStockInfo = stockMap.get(variant.name) || null;

          if (light) {
            return {
              id: variant.name,
              sale_price: variantPrice,
              base_price: variantPrice,
              sku: variant.name,
              name: variant.item_name,
              thumbnail_url: getCatalogThumbnailSrc(variant.image ?? undefined),
              stock: variantStockInfo,
            };
          }
          
          return {
            id: variant.name,
            sale_price: variantPrice,
            base_price: variantPrice,
            sku: variant.name,
            name: variant.item_name,
            image: variant.image,
            image_url: variant.image ? getErpnextImageUrl(variant.image) : undefined,
            thumbnail_url: getCatalogThumbnailSrc(variant.image ?? undefined),
            stock: variantStockInfo
          };
        });
      }
      
      // For variable products, calculate price range from variations
      let displayPrice = itemPrice;
      let priceRange = null;
      
      if (product.has_variants && variations.length > 0) {
        // Calculate price range from variations
        const variationPrices = variations
          .map((v: any) => v.sale_price || v.base_price || 0)
          .filter((price: number) => price > 0);
          
        if (variationPrices.length > 0) {
          const minPrice = Math.min(...variationPrices);
          const maxPrice = Math.max(...variationPrices);
          priceRange = { min: minPrice, max: maxPrice };
          displayPrice = minPrice; // Use minimum price as the main display price
        }

        // Fallback: if no price range yet but a variation has price, use it
        if (!priceRange) {
          const pricedVariation = variations.find(
            (v: any) => Number(v.sale_price || v.base_price || 0) > 0
          );
          if (pricedVariation) {
            const fallbackPrice = Number(pricedVariation.sale_price || pricedVariation.base_price || 0);
            displayPrice = fallbackPrice;
            priceRange = { min: fallbackPrice, max: fallbackPrice };
          }
        }
      }

      const imagePath = product.website_image || product.image;
      const tags = parseErpTags((product as any)._user_tags);
      const sku = product.item_code || product.name || `item-${index}`;
      const base = {
        id: product.name,
        name: product.item_name,
        item_group: product.item_group,
        type: product.has_variants ? 'variable' : 'simple',
        currency: currency,
        base_price: displayPrice,
        status: product.disabled ? 'inactive' : 'active',
        sale_price: displayPrice,
        sku,
        slug: sku.toLowerCase().replace(/\s+/g, '-'),
        custom_quotation_item: rawEnableQuote,
        enable_quote_request: enableQuoteRequest,
        product_images: imagePath ? [{
          id: `img-${index}`,
          image_id: imagePath,
          position: 1,
          thumbnail_url: getCatalogThumbnailSrc(imagePath),
        }] : [],
        image_url: imagePath ? getErpnextImageUrl(imagePath) : undefined,
        thumbnail_url: getCatalogThumbnailSrc(imagePath),
        product_variations: variations,
        stock: stockInfo,
        tags,
        ...(priceRange && { price_range: priceRange })
      };

      // Light list: essentials for cards/filters only. Full HTML lives on PDP (/api/product/[slug]).
      // Machine cards still need the description preview used on /machine.
      if (light) {
        if (mode === "machine" && product.description) {
          return { ...base, short_description: product.description };
        }
        return base;
      }

      return {
        ...base,
        short_description: product.description,
        detailed_desc: product.description,
      };
    });

    const totalCountCacheKey = `products-total-count-${mode}`;
    let totalProducts = productCache.get(totalCountCacheKey) as any[] | undefined;
    if (!totalProducts) {
      const allFiltered = await productService.getProducts(filters, 5000, 0);
      totalProducts = allFiltered;
      productCache.set(totalCountCacheKey, totalProducts, 30 * 60 * 1000);
    }
    const totalPages = Math.ceil(totalProducts.length / limit);
    
    // Create pagination info
    const pagination = {
      currentPage: page,
      totalPages,
      totalProducts: totalProducts.length,
      hasNextPage: page < totalPages,
      hasPrevPage: page > 1,
      limit,
      offset
    };

    // Cache the transformed products with pagination
    const cacheData = {
      products: transformedProducts,
      pagination
    };
    productCache.set(cacheKey, cacheData, 30 * 60 * 1000); // 30 minutes

    const loadTime = Date.now() - startTime;
    const withPrice = transformedProducts.filter((p) => (p.base_price || p.sale_price) > 0).length;
    const withStock = transformedProducts.filter((p) => (p.stock?.totalStock ?? 0) > 0 || (p.product_variations || []).some((v: any) => (v.stock?.totalStock ?? 0) > 0)).length;
    console.log(`✅ Products page ${page} loaded in ${loadTime}ms | ${transformedProducts.length} items | light=${light} | ${withPrice} with price | ${withStock} with stock`);
    
    // Track performance metrics
    trackPaginationPerformance(loadTime, false);
    trackPaginationCacheMiss();
    
    // Debug: Check for duplicate products in API response
    const productIds = transformedProducts.map(p => p.id || p.sku || p.name);
    const uniqueIds = new Set(productIds);
    if (productIds.length !== uniqueIds.size) {
      console.log(`⚠️ Duplicate products detected in API response:`);
      console.log(`📊 Total products: ${transformedProducts.length}`);
      console.log(`🔍 Unique products: ${uniqueIds.size}`);
      
      // Find and log duplicates
      const duplicates = productIds.filter((id, index) => productIds.indexOf(id) !== index);
      console.log(`🔍 Duplicate IDs:`, [...new Set(duplicates)]);
    }
    
    // Debug: Log products with variations to check pricing
    const productsWithVariations = transformedProducts.filter(p => p.type === 'variable' && p.product_variations?.length > 0);
    if (productsWithVariations.length > 0) {
      console.log(`🔍 Found ${productsWithVariations.length} products with variations:`);
      productsWithVariations.slice(0, 3).forEach(product => {
        console.log(`  - ${product.name}: ${product.product_variations.length} variations, base_price: ${product.base_price}, price_range:`, product.price_range);
        product.product_variations.slice(0, 2).forEach((variation: any) => {
          console.log(`    * ${variation.name}: base_price: ${variation.base_price}, sale_price: ${variation.sale_price}`);
        });
      });
    }

    return NextResponse.json({ 
      products: transformedProducts,
      pagination,
      cached: false,
      loadTime,
      performance: {
        totalProducts: transformedProducts.length,
        batchOperations: allItemCodes.length,
        cacheHit: false
      }
    });
  } catch (error) {
    console.error('Error fetching products:', error);
    return NextResponse.json({ error: 'Failed to fetch products' }, { status: 500 });
  }
}
