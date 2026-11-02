/**
 * Bulk Order Import — the template, declared once.
 *
 * The downloadable template, the header matching on upload, the validation and
 * the error report all read this list. Changing the template (the client will
 * supply their own) means editing this array and nothing else: add a column,
 * rename a header, mark one optional, add an alias for an older file layout.
 *
 * One row = one product line. Rows that share an Order Reference become one
 * order with several products.
 */

export type ImportColumn = {
  key: string;
  header: string;
  headerAr: string;
  required: boolean;
  /** Example values for the three sample rows in the template. */
  example: readonly [string, string, string];
  note: string;
  /** Other header spellings accepted on upload (case and spacing ignored). */
  aliases?: readonly string[];
  width?: number;
};

export const ORDER_IMPORT_COLUMNS = [
  {
    key: 'order_reference', header: 'Order Reference', headerAr: 'مرجع الطلب', required: true,
    example: ['REF-001', 'REF-001', 'REF-002'],
    note: 'Use the same reference on every line of one order.',
    aliases: ['reference', 'order ref', 'ref'], width: 16,
  },
  {
    key: 'store_code', header: 'Store Code', headerAr: 'كود المتجر', required: true,
    example: ['MAADI', 'MAADI', 'HELIO'],
    note: 'The store code from Stores. The store decides the merchant.',
    aliases: ['store'], width: 14,
  },
  {
    key: 'warehouse_code', header: 'Warehouse Code', headerAr: 'كود المخزن', required: false,
    example: ['WH-MAADI', 'WH-MAADI', ''],
    note: "Optional. Blank uses the store's default warehouse.",
    aliases: ['warehouse'], width: 16,
  },
  {
    key: 'channel', header: 'Channel', headerAr: 'القناة', required: false,
    example: ['manual', 'manual', 'whatsapp'],
    note: 'manual, whatsapp, call_center, social_commerce, shopify… Blank = excel_import.',
    aliases: ['source'], width: 14,
  },
  {
    key: 'channel_order_number', header: 'Channel Order Number', headerAr: 'رقم الطلب في القناة', required: false,
    example: ['#1001', '#1001', ''],
    note: 'Optional. The number the customer knows the order by.',
    width: 18,
  },
  {
    key: 'customer_name', header: 'Customer Name', headerAr: 'اسم العميل', required: true,
    example: ['Sarah Mohamed', 'Sarah Mohamed', 'Omar Khaled'],
    note: '', aliases: ['customer', 'name'], width: 20,
  },
  {
    key: 'mobile', header: 'Mobile', headerAr: 'رقم الموبايل', required: true,
    example: ['01012345678', '01012345678', '01098765432'],
    note: 'Store as text so the leading 0 is kept.',
    aliases: ['phone', 'mobile number', 'customer phone'], width: 15,
  },
  {
    key: 'alt_mobile', header: 'Alternative Mobile', headerAr: 'رقم بديل', required: false,
    example: ['', '', ''], note: '', aliases: ['alt phone', 'alternative number'], width: 15,
  },
  {
    key: 'email', header: 'Email', headerAr: 'البريد الإلكتروني', required: false,
    example: ['sarah@example.com', 'sarah@example.com', ''], note: '', width: 22,
  },
  {
    key: 'governorate', header: 'Governorate', headerAr: 'المحافظة', required: true,
    example: ['Cairo', 'Cairo', 'Giza'],
    note: 'English or Arabic name, or the code (CAI, GIZ…).', width: 14,
  },
  {
    key: 'area', header: 'Area', headerAr: 'المنطقة', required: true,
    example: ['Maadi', 'Maadi', 'Dokki'],
    note: 'Must be an area of the governorate when areas are configured for it.',
    aliases: ['city', 'city / area'], width: 14,
  },
  {
    key: 'address', header: 'Address', headerAr: 'العنوان', required: true,
    example: ['Street 9, Building 12, Apt 4', 'Street 9, Building 12, Apt 4', '15 Tahrir St'],
    note: '', aliases: ['detailed address'], width: 28,
  },
  {
    key: 'landmark', header: 'Landmark', headerAr: 'علامة مميزة', required: false,
    example: ['Near Maadi Grand Mall', 'Near Maadi Grand Mall', ''], note: '', aliases: ['landmark / notes'], width: 20,
  },
  {
    key: 'sku', header: 'SKU', headerAr: 'كود المنتج', required: true,
    example: ['NSH-DC-0005-W', 'NSH-TW-70140-BG', 'NSH-PL-5070-W'],
    note: 'Variant SKU, or a product SKU (its default variant is used).',
    aliases: ['product sku', 'variant sku'], width: 18,
  },
  {
    key: 'quantity', header: 'Quantity', headerAr: 'الكمية', required: true,
    example: ['1', '2', '1'], note: 'Whole number above zero.', aliases: ['qty'], width: 10,
  },
  {
    key: 'selling_price', header: 'Selling Price', headerAr: 'سعر البيع', required: false,
    example: ['2999', '450', '350'],
    note: "Unit price. Blank uses the product's price.",
    aliases: ['price', 'unit price'], width: 13,
  },
  {
    key: 'line_discount', header: 'Line Discount', headerAr: 'خصم السطر', required: false,
    example: ['0', '0', '0'], note: 'Discount amount on this line.', aliases: ['discount'], width: 13,
  },
  {
    key: 'shipping_fees', header: 'Shipping Fees', headerAr: 'مصاريف الشحن', required: false,
    example: ['60', '', '50'], note: 'Per order. Put it on any one line of the order.', aliases: ['shipping'], width: 13,
  },
  {
    key: 'payment_method', header: 'Payment Method', headerAr: 'طريقة الدفع', required: false,
    example: ['cod', 'cod', 'cod'],
    note: 'cod, card, wallet, bank_transfer, payment_link, installment. Blank = cod.',
    aliases: ['payment'], width: 15,
  },
  {
    key: 'affiliate_code', header: 'Affiliate Code', headerAr: 'كود المسوق', required: false,
    example: ['', '', 'AFF-01'],
    note: 'Optional. Commission is calculated automatically.',
    aliases: ['affiliate', 'user / affiliate'], width: 14,
  },
  {
    key: 'notes', header: 'Notes', headerAr: 'ملاحظات', required: false,
    example: ['', '', 'Call before delivery'], note: '', aliases: ['order notes'], width: 24,
  },
] as const satisfies readonly ImportColumn[];

export type OrderImportKey = (typeof ORDER_IMPORT_COLUMNS)[number]['key'];

/** The upload limits stated on the Upload step. */
export const IMPORT_MAX_BYTES = 10 * 1024 * 1024;
export const IMPORT_MAX_ROWS = 5000;
export const IMPORT_ACCEPT = '.xlsx,.xls,.csv';

const squash = (value: string) => value.toLowerCase().replace(/[\s_\-/*]+/g, '');

/** Maps each uploaded header position to a column key, or null when unknown. */
export function matchHeaders(headers: string[], columns: readonly ImportColumn[]): (string | null)[] {
  const lookup = new Map<string, string>();
  for (const column of columns) {
    lookup.set(squash(column.key), column.key);
    lookup.set(squash(column.header), column.key);
    lookup.set(squash(column.headerAr), column.key);
    for (const alias of column.aliases ?? []) lookup.set(squash(alias), column.key);
  }
  return headers.map((header) => lookup.get(squash(header ?? '')) ?? null);
}
