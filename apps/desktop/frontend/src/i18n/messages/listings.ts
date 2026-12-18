/** Collected-listings feature namespace. */
export const zh: Record<string, string> = {
  title: '采集结果',
  description: '采集由浏览器扩展发起；这里只展示已经入库的 Listing 与商品。',

  'filters.platform': '平台',
  'filters.allPlatforms': '全部平台',
  'filters.search': '搜索标题',
  'filters.searchPlaceholder': '输入商品标题…',
  'filters.apply': '搜索',
  'filters.refresh': '刷新',

  extensionSettings: '浏览器扩展设置',

  'selection.toolbar': '批量操作',
  'selection.selectAll': '全选采集结果',
  'selection.selectRow': '选择 {name}',
  'selection.count': '已选 {count} 条',
  'selection.deleteSelected': '删除所选',
  'selection.deleting': '正在删除…',
  'selection.clear': '取消选择',

  'delete.title': '删除采集结果？',
  'delete.descriptionOne': '将删除采集结果「{name}」及其关联数据，无法恢复。',
  'delete.descriptionMany': '将删除所选的 {count} 条采集结果及其关联数据，无法恢复。',
  'delete.cancel': '取消',
  'delete.confirm': '删除',
  'delete.errorTitle': '无法删除采集结果',
  'delete.errorFallback': '无法删除所选采集结果。',

  count: '共 {count} 条',
  countLimited: '共 {count} 条，显示前 {shown} 条',

  'table.label': '已采集商品',
  'table.title': '商品',
  'table.platform': '平台',
  'table.price': '价格',
  'table.seller': '卖家',
  'table.lastSeenAt': '最近采集',
  'table.open': '打开',

  'common.notAvailable': '—',
  'load.loading': '正在加载采集结果…',
  'load.empty.title': '还没有采集结果',
  'load.empty.description': '用浏览器扩展右键添加商品后，商品会显示在这里。',
  'load.empty.action': '打开采集页',
  'load.empty.filteredTitle': '没有匹配的 listing',
  'load.empty.filteredDescription': '调整平台、搜索或筛选条件后再试。',
  'load.empty.clearFilters': '清除筛选',
  'load.error.title': '无法加载采集结果',
  'load.error.fallback': '无法加载采集结果。',
  'load.retry': '重试',
};

export const en: Record<string, string> = {
  title: 'Captured listings',
  description:
    'Collection starts in the browser extension; this page lists only listings already saved locally.',

  'filters.platform': 'Platform',
  'filters.allPlatforms': 'All platforms',
  'filters.search': 'Search titles',
  'filters.searchPlaceholder': 'Type a product title…',
  'filters.apply': 'Search',
  'filters.refresh': 'Refresh',

  extensionSettings: 'Browser extension settings',

  'selection.toolbar': 'Bulk actions',
  'selection.selectAll': 'Select all listings',
  'selection.selectRow': 'Select {name}',
  'selection.count': '{count} selected',
  'selection.deleteSelected': 'Delete selected',
  'selection.deleting': 'Deleting…',
  'selection.clear': 'Clear selection',

  'delete.title': 'Delete collected listings?',
  'delete.descriptionOne': 'This permanently deletes “{name}” and its related data.',
  'delete.descriptionMany':
    'This permanently deletes {count} selected listings and their related data.',
  'delete.cancel': 'Cancel',
  'delete.confirm': 'Delete',
  'delete.errorTitle': 'Could not delete collected listings',
  'delete.errorFallback': 'Could not delete the selected listings.',

  count: '{count} listings',
  countLimited: '{count} listings, showing the first {shown}',

  'table.label': 'Captured listings',
  'table.title': 'Product',
  'table.platform': 'Platform',
  'table.price': 'Price',
  'table.seller': 'Seller',
  'table.lastSeenAt': 'Last seen',
  'table.open': 'Open',

  'common.notAvailable': '—',
  'load.loading': 'Loading captured listings…',
  'load.empty.title': 'No captured listings yet',
  'load.empty.description':
    'Right-click a product with the browser extension and it will appear here.',
  'load.empty.action': 'Open collection',
  'load.empty.filteredTitle': 'No matching listings',
  'load.empty.filteredDescription': 'Try a different platform, search or filter.',
  'load.empty.clearFilters': 'Clear filters',
  'load.error.title': 'Could not load captured listings',
  'load.error.fallback': 'Could not load captured listings.',
  'load.retry': 'Retry',
};
