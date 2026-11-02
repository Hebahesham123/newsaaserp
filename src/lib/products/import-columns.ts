import type { ImportColumn } from '@/lib/orders/import-columns';

/**
 * Product Import — the template, declared once (see ORDER_IMPORT_COLUMNS for
 * the same idea). The client will send their own template; adjust this list.
 *
 * One row = one sellable unit. A row with a blank Variant SKU is a simple
 * product. Rows sharing a Product SKU with different Variant SKUs become one
 * product with several variants.
 */
export const PRODUCT_IMPORT_COLUMNS = [
  {
    key: 'merchant_code', header: 'Merchant Code', headerAr: 'كود التاجر', required: true,
    example: ['ATLAS', 'ATLAS', 'ATLAS'], note: 'The merchant code from Merchants.', aliases: ['merchant'], width: 15,
  },
  {
    key: 'product_sku', header: 'Product SKU', headerAr: 'كود المنتج', required: true,
    example: ['NSH-DC-0005', 'NSH-TW-70140', 'NSH-TW-70140'],
    note: 'Unique per merchant. Repeat it on each variant row of the same product.', aliases: ['sku'], width: 16,
  },
  {
    key: 'name_en', header: 'Name (EN)', headerAr: 'الاسم (إنجليزي)', required: true,
    example: ['King Duvet Cover Set', 'Braid Bamboo Towel', 'Braid Bamboo Towel'], note: '', aliases: ['name', 'name en'], width: 24,
  },
  {
    key: 'name_ar', header: 'Name (AR)', headerAr: 'الاسم (عربي)', required: true,
    example: ['طقم غطاء لحاف كينج', 'فوطة بامبو', 'فوطة بامبو'], note: '', aliases: ['name ar', 'arabic name'], width: 24,
  },
  {
    key: 'variant_sku', header: 'Variant SKU', headerAr: 'كود النوع', required: false,
    example: ['', 'NSH-TW-70140-BG', 'NSH-TW-70140-WH'],
    note: 'Blank for a simple product. Must differ from the Product SKU.', width: 18,
  },
  {
    key: 'variant_name', header: 'Variant Name', headerAr: 'اسم النوع', required: false,
    example: ['', 'Beige', 'White'], note: 'e.g. colour or size.', width: 14,
  },
  {
    key: 'barcode', header: 'Barcode', headerAr: 'الباركود', required: false,
    example: ['6221234567890', '', ''], note: '', width: 16,
  },
  {
    key: 'price', header: 'Price', headerAr: 'السعر', required: true,
    example: ['2999', '450', '450'], note: 'Selling price.', aliases: ['selling price'], width: 11,
  },
  {
    key: 'cost', header: 'Cost', headerAr: 'التكلفة', required: false,
    example: ['1500', '200', '200'], note: '', width: 11,
  },
  {
    key: 'weight_grams', header: 'Weight (g)', headerAr: 'الوزن (جم)', required: false,
    example: ['1800', '600', '600'], note: '', aliases: ['weight'], width: 11,
  },
  {
    key: 'image_url', header: 'Image URL', headerAr: 'رابط الصورة', required: false,
    example: ['https://example.com/duvet.jpg', 'https://example.com/towel-beige.jpg', ''],
    note: 'Shown in order entry and lists.', aliases: ['image'], width: 34,
  },
  {
    key: 'status', header: 'Status', headerAr: 'الحالة', required: false,
    example: ['draft', 'draft', 'draft'], note: 'draft or active. Blank = draft.', width: 10,
  },
] as const satisfies readonly ImportColumn[];

export type ProductImportKey = (typeof PRODUCT_IMPORT_COLUMNS)[number]['key'];
