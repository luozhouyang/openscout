/** Social posts feature namespace. */
export const zh: Record<string, string> = {
  'nav.title': '社媒内容',
  title: '社媒内容',
  description: '本地已保存的社媒内容。内容由浏览器扩展采集，保存在本机，不会上传。',

  'posts.title': '最近的社媒内容',
  'posts.description': '本地已保存的社媒内容，按最近采集时间排序。',
  'posts.count': '共 {count} 条',
  'posts.loading': '正在加载社媒内容…',
  'posts.empty.title': '还没有社媒内容',
  'posts.empty.description': '浏览器扩展采集内容后，社媒内容会显示在这里。',
  'posts.error.title': '无法加载社媒内容',
  'posts.error.fallback': '无法加载社媒内容。',
  'posts.error.notImplemented': '社媒采集尚未接入',
  'posts.retry': '重试',
  'posts.refresh': '刷新',
  'posts.untitled': '无标题',
  'posts.publishedAt': '发布于 {date}',
  'posts.lastSeenAt': '最近采集 {date}',
  'posts.warnings': '数据提醒',

  'platform.tiktok': 'TikTok',
  'platform.pinterest': 'Pinterest',
  'platform.reddit': 'Reddit',
  'platform.instagram': 'Instagram',
  'platform.youtube': 'YouTube',
  'platform.x': 'X',
};

export const en: Record<string, string> = {
  'nav.title': 'Social posts',
  title: 'Social posts',
  description:
    'Social posts stored locally. Content is captured by the browser extension, kept on this machine and never uploaded.',

  'posts.title': 'Recent social posts',
  'posts.description': 'Social posts stored locally, newest capture first.',
  'posts.count': '{count} posts',
  'posts.loading': 'Loading social posts…',
  'posts.empty.title': 'No social posts yet',
  'posts.empty.description': 'Captured posts will appear here after the extension runs.',
  'posts.error.title': 'Could not load social posts',
  'posts.error.fallback': 'Could not load social posts.',
  'posts.error.notImplemented': 'Social capture is not wired up yet',
  'posts.retry': 'Retry',
  'posts.refresh': 'Refresh',
  'posts.untitled': 'Untitled',
  'posts.publishedAt': 'Published {date}',
  'posts.lastSeenAt': 'Last seen {date}',
  'posts.warnings': 'Data caveats',

  'platform.tiktok': 'TikTok',
  'platform.pinterest': 'Pinterest',
  'platform.reddit': 'Reddit',
  'platform.instagram': 'Instagram',
  'platform.youtube': 'YouTube',
  'platform.x': 'X',
};
