import dotenv from "dotenv";
dotenv.config();

interface ERPNextConfig {
  domain: string;
  apiKey: string;
  apiSecret: string;
}

interface ERPNextResponse<T = any> {
  data: T | null;
  message?: string;
  status?: number;
}

class ERPNextClient {
  private config: ERPNextConfig;
  private baseUrl: string;

  constructor() {
    this.config = {
      domain: process.env.NEXT_PUBLIC_ERPNEXT_DOMAIN || "",
      apiKey: process.env.NEXT_PUBLIC_ERPNEXT_API_KEY || "",
      apiSecret: process.env.NEXT_PUBLIC_ERPNEXT_API_SECRET || "",
    };

    if (!this.config.domain || !this.config.apiKey || !this.config.apiSecret) {
      throw new Error(
        "❌ ERPNext configuration missing. Check .env for NEXT_PUBLIC_ERPNEXT_DOMAIN, API_KEY, API_SECRET"
      );
    }

    this.baseUrl = `https://${this.config.domain}/api/resource`;
  }

  private async makeRequest<T>(
    endpoint: string,
    options: RequestInit = {}
  ): Promise<ERPNextResponse<T>> {
    const url = `${this.baseUrl}/${endpoint}`;
    const headers = {
      "Content-Type": "application/json",
      Authorization: `token ${this.config.apiKey}:${this.config.apiSecret}`,
    };

    try {
      const response = await fetch(url, {
        ...options,
        headers,
        cache: "no-store",
      });

      if (!response.ok) {
        const err = await response.json().catch(() => ({}));
        console.error(
          `ERPNext API Error ${response.status}:`,
          url,
          "| method:",
          options.method || "GET",
          "| body:",
          options.body,
          "| error:",
          err
        );
        return { data: null, status: response.status, message: (err as any).message };
      }

      const json = await response.json();
      return { data: json.data || json, status: response.status };
    } catch (error: any) {
      console.error("ERPNext API Fetch Error:", error.message || error);
      return { data: null, message: error.message, status: 500 };
    }
  }

  // ========================================
  // 🔹 Generic: Get List (filters can be Record or array e.g. [["field","in",[...]]])
  // ========================================
  async getList<T>(
    doctype: string,
    filters?: Record<string, any> | any[],
    fields?: string[],
    limit = 100,
    offset = 0
  ): Promise<ERPNextResponse<T[]>> {
    const params = new URLSearchParams();
    const hasFilters = Array.isArray(filters)
      ? filters.length > 0
      : filters && Object.keys(filters).length > 0;
    if (hasFilters)
      params.append("filters", JSON.stringify(filters));
    if (fields && fields.length > 0)
      params.append("fields", JSON.stringify(fields));
    params.append("limit_page_length", limit.toString());
    params.append("limit_start", offset.toString());

    return this.makeRequest<T[]>(`${doctype}?${params.toString()}`);
  }

  // ========================================
  // 🔹 Generic: Get Single Doc
  // ========================================
  async getDoc<T>(doctype: string, name: string): Promise<ERPNextResponse<T>> {
    return this.makeRequest<T>(`${doctype}/${name}`);
  }
// ========================================
// 🔹 Get Quotations
// ========================================
async getQuotations(filters?: Record<string, any>): Promise<ERPNextResponse<any[]>> {
  const params = new URLSearchParams();
  
  if (filters && Object.keys(filters).length > 0) {
    params.append("filters", JSON.stringify(filters));
  }

  return this.makeRequest<any[]>(`Quotation?${params.toString()}`);
}

// ========================================
// 🔹 Create Quotation
// ========================================
async createQuotation(data: any): Promise<ERPNextResponse<any>> {
  return this.makeRequest<any>("Quotation", {
    method: "POST",
    body: JSON.stringify(data),
  });
}

// ========================================
// 🔹 Get Sales Orders
// ========================================
async getSalesOrders(filters?: Record<string, any>): Promise<ERPNextResponse<any[]>> {
  const params = new URLSearchParams();
  
  if (filters && Object.keys(filters).length > 0) {
    params.append("filters", JSON.stringify(filters));
  }

  return this.makeRequest<any[]>(`Sales Order?${params.toString()}`);
}

// ========================================
// 🔹 Create Sales Order
// ========================================
async createSalesOrder(data: any): Promise<ERPNextResponse<any>> {
  return this.makeRequest<any>("Sales Order", {
    method: "POST",
    body: JSON.stringify(data),
  });
}

  // ========================================
  // 🔹 Get All Item Groups (Categories)
  // ========================================
  async getItemGroups(): Promise<ERPNextResponse<any[]>> {
    try {
      const { data } = await this.getList<any>(
        "Item Group",
        {},
        ["name", "item_group_name", "parent_item_group", "is_group", "image", "custom__is_website_item"],
        1000
      );

      return { data };
    } catch (error: any) {
      console.error("❌ Error fetching item groups:", error.message);
      return { data: [], message: error.message, status: 500 };
    }
  }

  /**
   * Page through a list so the catalog is a handful of ERP calls,
   * not one request per template.
   */
  private async getListAll<T>(
    doctype: string,
    filters: Record<string, any> | any[] | undefined,
    fields: string[],
    pageSize = 500
  ): Promise<{ data: T[]; ok: boolean }> {
    const all: T[] = [];
    let offset = 0;
    let previousFirst = "";

    for (let page = 0; page < 200; page++) {
      const res = await this.getList<T>(doctype, filters, fields, pageSize, offset);
      if ((res.status && res.status >= 400) || !res.data) {
        return { data: all, ok: all.length > 0 };
      }
      if (res.data.length === 0) break;

      const firstKey = String((res.data[0] as any)?.name ?? "");
      if (previousFirst && firstKey && firstKey === previousFirst) break;
      previousFirst = firstKey;

      all.push(...res.data);
      offset += res.data.length;
    }

    return { data: all, ok: true };
  }

  // ========================================
  // 🔹 Fetch All Products (with Variants + Prices + Item Group)
  // ========================================
  async getDetailedProducts(): Promise<ERPNextResponse<any[]>> {
    try {
      const itemFields = [
        "name",
        "item_name",
        "item_group",
        "image",
        "description",
        "stock_uom",
        "has_variants",
        "variant_of",
        "attributes",
        "disabled",
        "standard_rate",
        "custom_is_website_item",
        "custom_quotation_item",
        "_user_tags",
      ];
      const variantFields = [
        "name",
        "item_name",
        "variant_of",
        "image",
        "stock_uom",
        "description",
        "attributes",
        "standard_rate",
        "custom_is_website_item",
        "custom_quotation_item",
        "_user_tags",
      ];

      // Parents, categories, and every variant in parallel — a few list calls, not one per template.
      const [itemsResult, groupsResult, variantsResult] = await Promise.all([
        this.getListAll<any>("Item", {}, itemFields),
        this.getItemGroups(),
        this.getListAll<any>("Item", [["variant_of", "is", "set"]], variantFields),
      ]);

      const items = itemsResult.data;
      if (!itemsResult.ok && items.length === 0) return { data: [] };

      const groupMap = (groupsResult.data || []).reduce((map: any, g: any) => {
        map[g.name] = g;
        return map;
      }, {});

      const visibleItems = items.filter(
        (item: any) => Number(item.custom_is_website_item) !== 1
      );

      const variantsByParent = new Map<string, any[]>();
      const seenVariant = new Set<string>();
      if (variantsResult.ok) {
        for (const variant of variantsResult.data) {
          if (Number(variant.custom_is_website_item) === 1) continue;
          if (!variant.variant_of || !variant.name || seenVariant.has(variant.name)) continue;
          seenVariant.add(variant.name);
          const list = variantsByParent.get(variant.variant_of) || [];
          list.push({
            ...variant,
            price: variant.standard_rate || null,
            currency: "PKR",
          });
          variantsByParent.set(variant.variant_of, list);
        }
      }

      const templateCount = visibleItems.filter((item: any) => item.has_variants).length;
      const batchVariantsOk =
        variantsResult.ok && (variantsByParent.size > 0 || templateCount === 0);

      const withGroup = (item: any, variants?: any[]) => {
        const groupInfo = groupMap[item.item_group] || {};
        return {
          ...item,
          item_group_name: groupInfo.item_group_name,
          item_group_image: groupInfo.image,
          ...(item.has_variants
            ? { variants: variants || [] }
            : { price: item.standard_rate || null, currency: "PKR" }),
        };
      };

      if (batchVariantsOk) {
        return {
          data: visibleItems.map((item: any) =>
            withGroup(item, item.has_variants ? variantsByParent.get(item.name) || [] : undefined)
          ),
        };
      }

      // Fallback when the batched variant filter is rejected by this ERPNext site.
      const detailedItems = await Promise.all(
        visibleItems.map(async (item: any) => {
          if (!item.has_variants) return withGroup(item);

          const { data: variants } = await this.getList<any>(
            "Item",
            { variant_of: item.name },
            variantFields,
            500
          );

          const variantsWithPrices = (variants || [])
            .filter((variant) => Number(variant.custom_is_website_item) !== 1)
            .map((variant) => ({
              ...variant,
              price: variant.standard_rate || null,
              currency: "PKR",
            }));

          return withGroup(item, variantsWithPrices);
        })
      );

      return { data: detailedItems };
    } catch (error: any) {
      console.error("❌ Error fetching detailed products:", error.message);
      return { data: [], message: error.message, status: 500 };
    }
  }

  // ========================================
  // 🔹 Search Products (for ProductService compatibility)
  // ========================================
  async searchProducts(filters?: Record<string, any>): Promise<ERPNextResponse<any[]>> {
    try {
      const { data } = await this.getList<any>(
        "Item",
        filters,
        ["name", "item_name", "item_group", "disabled"],
        100
      );
      return { data: data || [] };
    } catch (error: any) {
      console.error("❌ Error searching products:", error.message);
      return { data: [], message: error.message, status: 500 };
    }
  }

  // ========================================
  // 🔹 Get Single Product (for ProductService compatibility)
  // ========================================
  async getProduct(itemCode: string): Promise<ERPNextResponse<any>> {
    return this.getDoc<any>("Item", itemCode);
  }

  // ========================================
  // 🔹 Get Stock from Bin (Stock Balance DocType not available)
  // ========================================
  async getStockBalance(filters?: Record<string, any>): Promise<ERPNextResponse<any[]>> {
    try {
      const { data } = await this.getList<any>(
        "Bin",
        filters,
        ["item_code", "warehouse", "actual_qty", "reserved_qty", "projected_qty"],
        1000
      );
      return { data: data || [] };
    } catch (error: any) {
      console.error("❌ Error fetching stock balance:", error.message);
      return { data: [], message: error.message, status: 500 };
    }
  }

  // ========================================
  // 🔹 Get Warehouses
  // ========================================
  async getWarehouses(): Promise<ERPNextResponse<any[]>> {
    try {
      const { data } = await this.getList<any>(
        "Warehouse",
        {},
        ["name", "warehouse_name", "warehouse_type", "parent_warehouse", "company"],
        1000
      );
      return { data: data || [] };
    } catch (error: any) {
      console.error("❌ Error fetching warehouses:", error.message);
      return { data: [], message: error.message, status: 500 };
    }
  }

  // ========================================
  // 🔹 Get Item Stock
  // ========================================
  async getItemStock(itemCode: string): Promise<ERPNextResponse<any[]>> {
    return this.getList("Bin", 
      { item_code: itemCode },
      ["item_code", "warehouse", "actual_qty", "reserved_qty", "projected_qty"],
      100
    );
  }

  /** Batch fetch stock for multiple items in ONE call */
  async getItemStockBatch(itemCodes: string[]): Promise<ERPNextResponse<any[]>> {
    if (!itemCodes.length) return { data: [] };
    return this.getList("Bin", 
      [["item_code", "in", itemCodes]] as any,
      ["item_code", "warehouse", "actual_qty", "reserved_qty", "projected_qty"],
      5000
    );
  }

  /** Batch fetch Item Prices in ONE call */
  async getItemPricesBatch(itemCodes: string[]): Promise<ERPNextResponse<any[]>> {
    if (!itemCodes.length) return { data: [] };
    return this.getList("Item Price",
      [["item_code", "in", itemCodes]] as any,
      ["item_code", "price_list_rate", "currency"],
      2000
    );
  }
  async getItemAttachments(itemCode: string): Promise<ERPNextResponse<any[]>> {
    try {
      const params = new URLSearchParams();
      params.append("fields", JSON.stringify(["name", "file_name", "file_url", "attached_to_name", "is_private"]));
      params.append(
        "filters",
        JSON.stringify([
          ["attached_to_doctype", "=", "Item"],
          ["attached_to_name", "=", itemCode]
        ])
      );
  
      return this.makeRequest<any[]>(`File?${params.toString()}`);
    } catch (error: any) {
      console.error("❌ Error fetching attachments:", error.message);
      return { data: [], message: error.message, status: 500 };
    }
  }
  
  // ========================================
  // 🔹 Fetch Full Product Details (Single Product or Template with Variants)
  // ========================================
  async getFullProductDetails(itemCode: string): Promise<ERPNextResponse<any>> {
    try {
      const { data: item } = await this.getDoc<any>("Item", itemCode);
      if (!item) return { data: null, message: "Item not found" };

      // Fetch Item Group + main price in parallel (no need to wait for variants)
      const [groupRes, mainPriceRes] = await Promise.all([
        this.getList<any>("Item Group", { name: item.item_group }, ["name", "item_group_name", "image"], 1),
        this.getList<any>("Item Price", { item_code: item.name }, ["price_list_rate", "currency"], 1),
      ]);
      const groupInfo = groupRes.data?.[0] ?? null;
      const mainPrice = mainPriceRes.data?.[0];

      let variants = [];
      if (item.has_variants) {
        // Fetch all variants - ERPNext returns each attribute as a separate row
        const { data: variantList } = await this.getList<any>(
          "Item",
          { variant_of: item.name },
          [
            "name",
            "item_name",
            "image",
            "attributes.attribute",
            "attributes.attribute_value",
            "description",
            "stock_uom",
            "standard_rate", // use as fallback if no Item Price
          ],
          1000
        );

        const uniqueVariantNames = [...new Set((variantList || []).map((v: any) => v.name))];
        // Batch fetch ALL variant prices in ONE call (fixes N+1)
        let priceMap: Record<string, { price: number | null; currency: string | null }> = {};
        if (uniqueVariantNames.length > 0) {
          const { data: prices } = await this.getList<any>(
            "Item Price",
            [["item_code", "in", uniqueVariantNames]] as any,
            ["item_code", "price_list_rate", "currency"],
            1000
          );
          (prices || []).forEach((p: any) => {
            if (!priceMap[p.item_code] || !priceMap[p.item_code].price)
              priceMap[p.item_code] = { price: p.price_list_rate ?? null, currency: p.currency ?? null };
          });
        }

        const variantMap = new Map();
        for (const variant of variantList || []) {
          const variantName = variant.name;
          if (!variantMap.has(variantName)) {
            const pr = priceMap[variantName];
            variantMap.set(variantName, {
              name: variantName,
              item_name: variant.item_name,
              image: variant.image,
              description: variant.description,
              stock_uom: variant.stock_uom,
              attributes: [],
              price: pr?.price ?? variant.standard_rate ?? null,
              currency: pr?.currency ?? "PKR",
            });
          }
          if (variant.attributes) {
            const attrs = Array.isArray(variant.attributes) ? variant.attributes : [variant.attributes];
            for (const a of attrs) {
              if (a?.attribute && a?.attribute_value)
                variantMap.get(variantName).attributes.push({ attribute: a.attribute, attribute_value: a.attribute_value });
            }
          } else if (variant.attribute && variant.attribute_value) {
            variantMap.get(variantName).attributes.push({ attribute: variant.attribute, attribute_value: variant.attribute_value });
          }
        }
        variants = Array.from(variantMap.values());
      }

      return {
        data: {
          ...item,
          item_group_name: groupInfo?.item_group_name,
          item_group_image: groupInfo?.image,
          price: mainPrice?.price_list_rate ?? item.standard_rate ?? null,
          currency: mainPrice?.currency ?? "PKR",
          variants,
        },
      };
    } catch (error: any) {
      console.error("❌ Error fetching full product details:", error.message);
      return { data: null, message: error.message, status: 500 };
    }
  }
}

export const erpnextClient = new ERPNextClient();
export default erpnextClient;
