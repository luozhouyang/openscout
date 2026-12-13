import { useEffect, useState } from 'react';
import { browser } from 'wxt/browser';

export type Locale = 'zh-CN' | 'en';
export type LocalePreference = 'system' | Locale;

export const LOCALE_STORAGE_KEY = 'pi.locale';
export const DEFAULT_LOCALE_PREFERENCE: LocalePreference = 'zh-CN';

type TranslationParams = Record<string, string | number>;

const zh: Record<string, string> = {
  'connection.connected': '已连接',
  'connection.connecting': '连接中…',
  'connection.pairing': '等待确认',
  'connection.offline': '未连接',
  'connection.unauthorized': '需授权',
  'connection.disconnected': '已断开',

  'status.accepted': '排队中',
  'status.running': '采集中',
  'status.paused': '已暂停',
  'status.completed': '已完成',
  'status.failed': '失败',
  'status.cancelled': '已取消',

  'popup.title': '产品情报',
  'popup.subtitle': '采集器',
  'popup.waiting': '正在等待扩展后台启动…',
  'popup.tabTask': '任务',
  'popup.tabHistory': '历史',
  'popup.tabPlatforms': '平台',
  'popup.emptyTitle': '暂无进行中的任务',
  'popup.emptyDescription': '在桌面端开始采集后，任务会显示在这里。',
  'popup.emptyOffline': '桌面应用未运行。启动产品情报桌面应用后，采集任务会显示在这里。',
  'popup.lastError': '最近错误码：',
  'popup.results': '已采集结果',
  'popup.ctaFocus': '切换到桌面应用',
  'popup.ctaConnect': '连接桌面应用',
  'popup.ctaReauthorize': '重新授权',
  'popup.historyEmpty': '还没有任务记录。',
  'popup.unsyncedQuick': '待同步 {count} 条',
  'popup.quickAddLastError': '最近添加失败：{message}',
  'popup.records': '{count} 条记录',
  'popup.taskError.generic': '采集失败，请稍后重试。',
  'popup.taskError.CAPTCHA': '平台要求验证码，请在浏览器中完成验证后重试。',
  'popup.taskError.BLOCKED': '平台拒绝了访问，请先在浏览器中处理。',
  'popup.taskError.FORBIDDEN': '访问被拒绝，请检查登录状态或稍后重试。',
  'popup.taskError.RATE_LIMITED': '请求过于频繁，请稍后重试。',
  'popup.taskError.AUTH_STATE_MISMATCH': '页面登录状态不符合预期，请重新登录后重试。',
  'popup.taskError.EXTRACTION_FAILED': '页面结构无法识别或采集失败。',
  'popup.taskError.PLATFORM_DISABLED': '平台未启用，请先在扩展面板中启用。',
  'popup.taskError.PLATFORM_UNAVAILABLE': '平台适配器尚未就绪。',
  'popup.taskError.NAVIGATION_FAILED': '无法打开采集页面，请稍后重试。',
  'popup.taskError.CONTENT_NOT_READY': '页面内容尚未就绪，请刷新后重试。',
  'popup.taskError.ARM_FAILED': '无法开始页面采集，请刷新后重试。',
  'popup.taskError.SEARCH_TIMEOUT': '采集超时，请稍后重试。',
  'popup.taskError.INTERNAL_ERROR': '扩展内部错误，请重试。',
  'popup.taskError.NOT_IMPLEMENTED': '该采集能力尚未实现。',
  'popup.taskError.CONNECTOR_UNSUPPORTED': '该平台暂不支持采集。',
  'popup.taskError.INVALID_INPUT': '采集参数无效，请检查后重试。',
  'popup.unknownPlatform': '未知平台',
  'popup.progressCollecting': '采集中',
  'popup.actionPause': '暂停',
  'popup.actionResume': '继续',
  'popup.actionCancel': '取消',
  'popup.settings': '扩展设置',
  'popup.sessionActiveTitle': '手动采集进行中',
  'popup.sessionActiveDescription': '在搜索页继续浏览即可累积；回到页面点击“停止采集”结束。',
  'popup.sessionRequestTitle': '桌面端请求开始会话',
  'popup.sessionRequestPlatform': '平台：{platform}',
  'popup.sessionRequestQuery': '查询词：{query}',
  'popup.sessionRequestSubject': '研究主题：{type} · {id}',
  'popup.sessionRequestKeepOpen': '开始后请保持该社交页面标签页打开，滚动浏览即可采集。',
  'popup.sessionRequestStart': '授权并开始会话',
  'popup.sessionRequestStarting': '正在请求授权…',
  'popup.sessionRequestGranted': '已获得站点授权，正在启动会话…',
  'popup.sessionRequestDenied': '未获得站点授权，无法开始会话。请允许访问该站点后重试。',
  'popup.sessionRequestStarted': '会话已开始。请保持社交页面标签页打开。',
  'popup.sessionRequestError': '无法开始会话：',
  'popup.retrySync': '重试同步',
  'popup.retrySyncDone': '已重新开始同步。',
  'popup.retrySyncFailed': '无法重试同步：',
  'popup.remindersTitle': '有定时任务待运行',
  'popup.remindersDescription': '有 {count} 个定时采集计划到点了，打开扩展设置查看。',
  'popup.openReminders': '查看定时采集',
  'popup.scheduled': '定时任务',
  'popup.platformsTitle': '平台状态',
  'popup.platformsDescription': '只有启用的平台才会接收采集任务；登录状态来自页面标记检测。',
  'popup.platformLogin.loggedIn': '已登录',
  'popup.platformLogin.loggedOut': '未登录',
  'popup.platformLogin.unknown': '未检测',
  'popup.platformLogin.waiting': '等待登录',
  'popup.platformCheckedAt': '检测于 {time}',
  'popup.platformNotChecked': '尚未检测',
  'popup.platformEnabled': '已启用',
  'popup.platformDisabled': '已停用',
  'popup.platformEnableAction': '启用',
  'popup.platformDisableAction': '停用',
  'popup.platformOpenLogin': '打开登录页',
  'popup.platformCheck': '检查',
  'popup.platformCheckUnsupported': '采集器未支持，暂不能检测',
  'popup.platformUnavailableShort': '不可用',
  'popup.platformUnavailableReason': '采集适配器尚未就绪',
  'popup.platformPermissionDenied': '未获得 {platform} 的站点授权，平台未启用。',
  'popup.platformEnabledNotice': '已启用 {platform}。',
  'popup.platformDisabledNotice': '已停用 {platform}。',
  'popup.platformLoginOpened': '已打开 {platform} 登录页，完成登录后状态会自动更新。',
  'popup.platformLoginOpenedUnsupported':
    '已打开 {platform} 登录页；该平台采集器尚未支持，暂时无法自动检测登录状态。',
  'popup.platformLoginOpenFailed': '无法打开登录页：',
  'popup.platformCheckOpened': '已打开 {platform} 页面，状态会自动更新。',
  'popup.platformCheckRequested': '已请求 {platform} 页面上报登录状态。',
  'popup.platformCheckNeedsReload': '页面尚未注入采集脚本，请刷新 {platform} 页面后重试。',
  'popup.platformCheckFailed': '无法检查该平台：',
  'popup.debugTitle': '开发调试',
  'popup.debugDevOnly': '仅开发使用，不影响正常采集。',
  'popup.debugToggle': '记录调试响应',
  'popup.debugHint':
    '启用后刷新社交页面，滚动或交互产生响应，再导出。缓冲区最多 50 条、20 MiB，超出会丢弃最早或过大的响应。',
  'popup.debugOff': '调试记录未开启。',
  'popup.debugCount': '已记录 {count} 条 · {kib} KiB',
  'popup.debugCountDropped': '已记录 {count} 条 · {kib} KiB · 已丢弃 {dropped} 条',
  'popup.debugNoPage': '当前标签页不是支持的社交页面，无法记录或导出。',
  'popup.debugUnavailable': '页面脚本未响应，请刷新社交页面后重试。',
  'popup.debugExport': '导出最近响应',
  'popup.debugExporting': '正在导出…',
  'popup.debugEnabledHint': '已开启调试记录，请刷新社交页面并滚动浏览。',
  'popup.debugCleared': '调试记录已关闭，缓冲区已清空。',
  'popup.debugEmpty': '还没有记录到响应：请启用记录、刷新社交页面并浏览后重试。',
  'popup.debugExported': '已导出 {count} 条响应。',
  'popup.debugExportFailed': '导出失败：',
  'popup.probe': '测试当前页',
  'popup.probeRunning': '正在测试…',
  'popup.probeOpenPage': '请先在当前标签页打开该平台的页面',
  'popup.probeUnavailable': '采集器尚未就绪，暂不能测试当前页',
  'popup.probePageType.search': '搜索页',
  'popup.probePageType.listing': '商品页',
  'popup.probePageType.seller': '店铺页',
  'popup.probeSummary':
    '{count} 条 · 完整度 {completeness}% · 字段 {fields}/{total} · {warnings} 条警告',
  'popup.probeUnsupported': '当前标签页不是支持采集的平台页面',
  'popup.probeUnknownPage': '无法识别页面类型（请打开搜索结果或商品详情页）',
  'popup.probeBlocked': '页面被验证码或访问限制拦截',
  'popup.probeNotImplemented': '该页面类型暂不支持测试',
  'popup.probeFailed': '测试失败',
  'popup.probeNoContent': '页面脚本未响应，请刷新页面后重试',
  'popup.probeRefreshFailed': '测试完成，但刷新平台状态失败：',

  'guidance.starting': '正在启动桌面应用…',
  'guidance.launched': '已请求启动桌面应用，正在连接…',
  'guidance.pairing': '桌面应用正在等待配对确认，请切换到桌面应用并点击“允许”。',
  'guidance.connecting': '正在连接桌面应用，请稍候…',
  'guidance.reconnect.connected': '已重新连接桌面应用。',
  'guidance.reconnect.pairing': '已向桌面应用发起配对，请切换到桌面应用并点击“允许”。',
  'guidance.reconnect.connecting': '正在连接桌面应用，请稍候…',
  'guidance.reconnect.unauthorized': '授权已失效，请点击“重新授权”并在桌面应用中点击“允许”。',
  'guidance.reconnect.offline': '桌面应用未运行，请先启动产品情报桌面应用。',
  'guidance.reconnect.disconnected': '连接已断开，请稍后重试。',
  'guidance.reauthorize.pairing': '已请求重新授权，请在桌面应用中点击“允许”。',

  'options.title': '产品情报',
  'options.subtitle': '扩展设置',
  'options.tabConnection': '连接',
  'options.tabCollection': '数据采集',
  'options.tabAbout': '关于',
  'options.desktop': '桌面应用',
  'options.description': '扩展通过本地 WebSocket 连接产品情报桌面应用。',
  'options.autoPair': '扩展会自动与桌面应用配对，无需手动配置令牌。',
  'options.hintConnecting': '正在连接桌面应用…',
  'options.hintPairing': '请在桌面应用中确认此扩展的配对请求。',
  'options.hintOffline': '未检测到桌面应用。请先在电脑上启动产品情报桌面应用。',
  'options.hintUnauthorized': '桌面应用拒绝了此扩展。请点击“重新授权”，并在桌面应用中点击“允许”。',
  'options.hintDisconnected': '与桌面应用的连接已断开，可尝试重新连接。',
  'options.reconnect': '重新连接',
  'options.reconnectRequested': '已请求重新连接。',
  'options.reauthorize': '重新授权',
  'options.reauthorizeRequested': '已请求重新授权。',
  'options.platformsTitle': '支持的平台',
  'options.platformsDescription': '采集每次只运行一个浏览器任务，其余任务会在扩展数据库中排队。',
  'options.platformSupported': '支持采集',
  'options.platformsNote':
    '采集在 Etsy、Temu、Amazon 的页面内完成；页面结构变化时会返回错误码，不会猜测数据。扩展需要标签页、脚本、存储和定时器权限，页面访问仅限 Etsy、Temu 和 Amazon。',
  'options.aboutTitle': '关于此扩展',
  'options.aboutDescription': '产品情报采集器：用于浏览器辅助选品研究的 Manifest V3 扩展。',
  'options.version': '版本',
  'options.manifest': '扩展清单',
  'options.transport': '传输方式',
  'options.localWebSocket': '本地 WebSocket',
  'options.appearance': '外观',
  'options.themeSystem': '跟随系统',
  'options.themeLight': '浅色',
  'options.themeDark': '深色',
  'options.language': '语言',
  'options.localeSystem': '跟随浏览器',
  'options.localeZh': '中文',
  'options.localeEn': 'English',

  'options.tabSchedules': '定时采集',
  'options.schedulesTitle': '定时采集计划',
  'options.schedulesDescription':
    '提醒计划只显示徽标；自动计划按节奏在后台标签页运行，不会抢占当前窗口。',
  'options.schedulesEmpty': '还没有定时采集计划。',
  'options.scheduleFormTitle': '新建/编辑计划',
  'options.scheduleFormDescription': '默认使用提醒模式。自动执行需要阅读风险提示并显式确认。',
  'options.scheduleName': '名称',
  'options.schedulePlatform': '平台',
  'options.scheduleAction': '采集类型',
  'options.scheduleQuery': '查询词',
  'options.scheduleUrl': '入口 URL',
  'options.scheduleMode': '模式',
  'options.mode.remind': '提醒',
  'options.mode.auto': '自动',
  'options.modeRemind': '提醒我',
  'options.modeAuto': '自动执行',
  'options.scheduleCadence': '频率',
  'options.cadenceDaily': '每天',
  'options.cadenceWeekly': '每周',
  'options.cadenceInterval': '按间隔',
  'options.cadenceDailyAt': '每天 {time}',
  'options.cadenceWeeklyAt': '每周 {days} 的 {time}',
  'options.cadenceEvery': '每 {minutes} 分钟',
  'options.scheduleTime': '时间',
  'options.scheduleWeekdays': '星期（0=周日）',
  'options.weekday': '周{day}',
  'options.scheduleIntervalMinutes': '间隔（分钟）',
  'options.scheduleJitter': '抖动（分钟）',
  'options.scheduleMaxItems': '最大条数',
  'options.scheduleMaxPages': '最大页数',
  'options.scheduleExpectedAuth': '预期登录态',
  'options.authAny': '不限制',
  'options.authAuthenticated': '已登录',
  'options.authAnonymous': '未登录',
  'options.authUnknown': '未知',
  'options.actionSearch': '搜索结果',
  'options.actionListing': '商品详情',
  'options.actionSeller': '店铺详情',
  'options.actionReviews': '评价',
  'options.scheduleRiskTitle': '自动采集风险提示',
  'options.scheduleRiskNotice':
    '自动执行会按节奏向平台发出请求，可能触发限流或验证码；不保证成功。遇到 403、验证码或预算耗尽时会暂停并等待你处理。',
  'options.scheduleRiskConfirm': '我理解自动采集可能触发平台风控，并愿意承担相应风险。',
  'options.scheduleSyncLocal': '同步方式：仅保存在扩展本地（Phase 1.5 不支持同步到桌面）。',
  'options.scheduleSyncDesktop': '同步到桌面研究任务（后续版本支持）',
  'options.scheduleSave': '保存',
  'options.scheduleCancelEdit': '取消编辑',
  'options.scheduleNameRequired': '请填写计划名称。',
  'options.scheduleRiskRequired': '自动执行前需要勾选风险确认。',
  'options.scheduleSaved': '计划已保存。',
  'options.scheduleUrlRequired': '非搜索类型需要填写入口 URL。',
  'options.pacingHealthy': '正常',
  'scheduleError.PLATFORM_DISABLED': '平台未启用，已跳过。',
  'scheduleError.AUTH_STATE_MISMATCH': '登录态不匹配，已跳过。',
  'scheduleError.CAPTCHA': '需要先处理验证码，已跳过。',
  'scheduleError.RATE_LIMITED': '平台限流，已跳过。',
  'scheduleError.FORBIDDEN': '访问受限，已跳过。',
  'scheduleError.MISSED_WINDOW': '错过运行窗口，已跳过。',
  'scheduleError.CANCELLED': '采集已取消。',
  'scheduleError.INVALID_URL': '入口 URL 不属于该平台。',
  'scheduleError.INVALID_SYNC_TARGET': '桌面同步目标无效。',
  'options.scheduleActionDone': '操作已完成。',
  'options.scheduleNextRun': '下次运行',
  'options.scheduleRunNow': '立即运行',
  'options.scheduleEnable': '启用',
  'options.scheduleDisable': '停用',
  'options.scheduleEdit': '编辑',
  'options.scheduleDelete': '删除',
  'options.pacingTitle': '平台请求状态',
  'options.pacingDescription':
    '429/503 会进入冷却；403 或验证码会暂停自动任务，确认已处理后再手动恢复。',
  'options.pacingNormal': '当前没有冷却或暂停。',
  'options.pacingBudget': '本小时 {hourly} 次 · 今天 {daily} 次',
  'options.pacingCooldown': '冷却至 {until}',
  'options.pacingRequiresUser': '需要你处理验证码/访问限制后恢复。',
  'options.pacingClear': '我已处理，恢复自动采集',
  'options.pacingCleared': '已恢复该平台的自动采集。',
  'scheduleStatus.pending': '待运行',
  'scheduleStatus.running': '运行中',
  'scheduleStatus.reminded': '已提醒',
  'scheduleStatus.completed': '已完成',
  'scheduleStatus.failed': '失败',
  'scheduleStatus.skipped': '已跳过',

  'overlay.productName': 'Product Intelligence',
  'overlay.idle': 'Product Intelligence：等待采集任务',
  'overlay.idleWithContext': 'Product Intelligence：等待采集任务（{platform} · {pageType}）',
  'overlay.aria': 'Product Intelligence 采集状态',
  'overlay.statusIdle': '待命',
  'overlay.statusCollecting': '采集中',
  'overlay.statusPaused': '已暂停',
  'overlay.statusError': '出错',
  'overlay.statusCompleted': '已完成',
  'overlay.actionSearch': '搜索结果',
  'overlay.actionListingDetail': '商品详情',
  'overlay.actionSellerDetail': '店铺详情',
  'overlay.actionReviews': '评价',
  'overlay.collected': '已采集',
  'overlay.warnings': '警告',
  'overlay.errorCode': '错误码：',
  'overlay.openDesktop': '在桌面应用中查看',
  'overlay.viewResults': '查看结果',
  'overlay.pause': '暂停',
  'overlay.resume': '继续',
  'overlay.cancel': '取消',
  'overlay.collapse': '收起面板',
  'overlay.view': '查看',
  'overlay.startCapture': '开始采集',
  'overlay.stopCapture': '停止采集',
  'overlay.sessionCount': '本次已采集',
  'overlay.sessionCapturing': '手动采集中，滚动浏览即可记录新出现的商品',
  'overlay.sessionStopped': '手动采集已结束，共记录 {count} 条',
  'overlay.sessionBusy': '后台任务采集中，暂时无法开始手动采集',
  'overlay.sessionAuthChanged': '登录状态变化，手动采集已停止',
  'overlay.sessionStartFailed': '无法开始手动采集',
  'overlay.sessionUnsupported': '请在支持的搜索结果页开始手动采集',
  'overlay.sessionFailed': '手动采集已停止，请重试',
  'overlay.collectingPage': '正在采集当前页面…',
  'overlay.pausedWaiting': '已暂停，等待继续指令',
  'overlay.taskCancelled': '任务已取消',
  'overlay.resumeRequested': '已请求继续，等待下一次采集指令',
  'overlay.completedWithTime': '采集完成，用时 {ms}ms',
  'overlay.pageTimeout': '页面加载超时，请刷新后重试',
  'overlay.collecting': '采集中…',
  'overlay.paused': '已暂停',
  'overlay.completed': '采集完成',
  'overlay.failedRetry': '采集失败，请重试',
  'overlay.switchedToDesktop': '已切换到桌面应用',

  'errors.backgroundUnavailable': '无法连接扩展后台，请重新打开扩展面板后重试。',
  'errors.network': '无法连接桌面应用，请确认产品情报桌面应用已启动。',
  'errors.version': '扩展与桌面应用版本不一致，请更新到同一版本。',
  'errors.alreadyPaired': '桌面应用已配对另一个扩展，请先在桌面端解除配对或重新授权。',
  'errors.tokenRejected': '配对令牌已失效，请重新连接并在桌面应用中重新授权。',
  'errors.pairingBusy': '桌面应用已有另一个配对请求等待处理，请先在桌面端确认。',
  'errors.launchFailed': '无法拉起桌面应用，请手动打开产品情报桌面应用。',
  'errors.launchTimeout': '已尝试启动桌面应用，但连接超时。请手动打开后再试。',

  'code.DESKTOP_PAIRING': '桌面应用正在等待配对确认，请切换到桌面应用并点击“允许”。',
  'code.DESKTOP_UNAUTHORIZED': '授权已失效，请点击“重新授权”并在桌面应用中点击“允许”。',
  'code.DESKTOP_CONNECTING': '正在连接桌面应用，请稍候重试。',
  'code.DESKTOP_OFFLINE': '桌面应用未运行，请先启动产品情报桌面应用。',
  'code.DESKTOP_DISCONNECTED': '与桌面应用的连接已断开，请重新连接。',
  'code.DESKTOP_NOT_READY': '桌面应用尚未就绪，请稍候重试。',
  'code.DESKTOP_LAUNCH_FAILED': '无法拉起桌面应用，请手动打开产品情报桌面应用。',
  'code.DESKTOP_LAUNCH_TIMEOUT': '已尝试启动桌面应用，但连接超时。请手动打开后再试。',
  'code.SESSION_REQUEST_NOT_FOUND': '会话请求已过期，请在桌面端重新发起。',
  'code.SESSION_START_IN_PROGRESS': '会话正在启动，请稍候。',
  'code.UNSUPPORTED_PLATFORM': '该平台暂不支持会话采集。',
  'code.SEARCH_URL_UNAVAILABLE': '无法生成该平台的搜索页地址，请先手动打开搜索页。',
  'code.NAVIGATION_FAILED': '无法打开搜索页，请稍后重试。',
  'code.CONTENT_NOT_READY': '社交页面尚未就绪，请刷新页面后重试。',
  'code.ARM_FAILED': '无法开始页面采集，请刷新页面后重试。',
  'code.PLATFORM_DISABLED': '该平台未启用，请先在扩展面板中启用。',
  'code.PLATFORM_UNAVAILABLE': '该平台的采集适配器尚未就绪。',
};

const en: Record<string, string> = {
  'connection.connected': 'Connected',
  'connection.connecting': 'Connecting…',
  'connection.pairing': 'Awaiting approval',
  'connection.offline': 'Disconnected',
  'connection.unauthorized': 'Authorization required',
  'connection.disconnected': 'Disconnected',

  'status.accepted': 'Queued',
  'status.running': 'Collecting',
  'status.paused': 'Paused',
  'status.completed': 'Completed',
  'status.failed': 'Failed',
  'status.cancelled': 'Cancelled',

  'popup.title': 'Product Intelligence',
  'popup.subtitle': 'Collector',
  'popup.waiting': 'Waiting for the extension worker…',
  'popup.tabTask': 'Task',
  'popup.tabHistory': 'History',
  'popup.tabPlatforms': 'Platforms',
  'popup.emptyTitle': 'No active task',
  'popup.emptyDescription': 'Start a collection from the desktop app and it will appear here.',
  'popup.emptyOffline':
    'The desktop app is not running. Start it and collection tasks will appear here.',
  'popup.lastError': 'Last error code:',
  'popup.results': 'Collected results',
  'popup.ctaFocus': 'Switch to desktop app',
  'popup.ctaConnect': 'Connect desktop app',
  'popup.ctaReauthorize': 'Re-authorize',
  'popup.historyEmpty': 'No tasks yet.',
  'popup.unsyncedQuick': '{count} quick adds pending',
  'popup.quickAddLastError': 'Last quick add failed: {message}',
  'popup.records': '{count} records',
  'popup.taskError.generic': 'Collection failed. Try again in a moment.',
  'popup.taskError.CAPTCHA':
    'The platform requires a captcha. Complete it in the browser and retry.',
  'popup.taskError.BLOCKED': 'The platform blocked access. Handle it in the browser first.',
  'popup.taskError.FORBIDDEN': 'Access was denied. Check your sign-in state or retry later.',
  'popup.taskError.RATE_LIMITED': 'Too many requests. Try again later.',
  'popup.taskError.AUTH_STATE_MISMATCH': 'The page sign-in state is unexpected. Sign in and retry.',
  'popup.taskError.EXTRACTION_FAILED':
    'The page structure was not recognized or collection failed.',
  'popup.taskError.PLATFORM_DISABLED':
    'The platform is disabled. Enable it in the extension popup.',
  'popup.taskError.PLATFORM_UNAVAILABLE': 'The platform adapter is not ready yet.',
  'popup.taskError.NAVIGATION_FAILED': 'Could not open the collection page. Try again in a moment.',
  'popup.taskError.CONTENT_NOT_READY': 'Page content is not ready. Refresh and retry.',
  'popup.taskError.ARM_FAILED': 'Could not start page capture. Refresh and retry.',
  'popup.taskError.SEARCH_TIMEOUT': 'Collection timed out. Try again later.',
  'popup.taskError.INTERNAL_ERROR': 'The extension hit an internal error. Retry.',
  'popup.taskError.NOT_IMPLEMENTED': 'This collection capability is not implemented yet.',
  'popup.taskError.CONNECTOR_UNSUPPORTED': 'This platform does not support collection yet.',
  'popup.taskError.INVALID_INPUT': 'The collection input is invalid. Check it and retry.',
  'popup.unknownPlatform': 'Unknown platform',
  'popup.progressCollecting': 'collecting',
  'popup.actionPause': 'Pause',
  'popup.actionResume': 'Resume',
  'popup.actionCancel': 'Cancel',
  'popup.settings': 'Extension settings',
  'popup.sessionActiveTitle': 'Manual capture in progress',
  'popup.sessionActiveDescription':
    'Keep browsing the search results; return to the page and stop capture when done.',
  'popup.sessionRequestTitle': 'Desktop session request',
  'popup.sessionRequestPlatform': 'Platform: {platform}',
  'popup.sessionRequestQuery': 'Query: {query}',
  'popup.sessionRequestSubject': 'Subject: {type} · {id}',
  'popup.sessionRequestKeepOpen':
    'Keep the social tab open after starting; scroll to keep capturing.',
  'popup.sessionRequestStart': 'Allow and start session',
  'popup.sessionRequestStarting': 'Requesting permission…',
  'popup.sessionRequestGranted': 'Permission granted; starting the session…',
  'popup.sessionRequestDenied':
    'Site permission was not granted, so the session cannot start. Allow this site and retry.',
  'popup.sessionRequestStarted': 'Session started. Keep the social tab open.',
  'popup.sessionRequestError': 'Could not start the session: ',
  'popup.retrySync': 'Retry sync',
  'popup.retrySyncDone': 'Sync retry started.',
  'popup.retrySyncFailed': 'Could not retry sync: ',
  'popup.remindersTitle': 'Scheduled collection is due',
  'popup.remindersDescription':
    '{count} scheduled collection plan(s) due. Open the extension settings to review.',
  'popup.openReminders': 'Review schedules',
  'popup.scheduled': 'scheduled',
  'popup.platformsTitle': 'Platform status',
  'popup.platformsDescription':
    'Only enabled platforms accept capture tasks; login state comes from page markers.',
  'popup.platformLogin.loggedIn': 'Signed in',
  'popup.platformLogin.loggedOut': 'Signed out',
  'popup.platformLogin.unknown': 'Not checked',
  'popup.platformLogin.waiting': 'Waiting for login',
  'popup.platformCheckedAt': 'Checked {time}',
  'popup.platformNotChecked': 'Not checked yet',
  'popup.platformEnabled': 'Enabled',
  'popup.platformDisabled': 'Disabled',
  'popup.platformEnableAction': 'Enable',
  'popup.platformDisableAction': 'Disable',
  'popup.platformOpenLogin': 'Open login page',
  'popup.platformCheck': 'Check',
  'popup.platformCheckUnsupported': 'Collector not supported; status cannot be checked yet',
  'popup.platformUnavailableShort': 'Unavailable',
  'popup.platformUnavailableReason': 'collector adapter not ready',
  'popup.platformPermissionDenied':
    'Site permission for {platform} was not granted, so the platform stays disabled.',
  'popup.platformEnabledNotice': '{platform} enabled.',
  'popup.platformDisabledNotice': '{platform} disabled.',
  'popup.platformLoginOpened': 'Opened the {platform} login page. The status updates after login.',
  'popup.platformLoginOpenedUnsupported':
    'Opened the {platform} login page; its collector is not supported yet, so login status cannot be detected automatically.',
  'popup.platformLoginOpenFailed': 'Could not open the login page: ',
  'popup.platformCheckOpened': 'Opened the {platform} page; its status will update.',
  'popup.platformCheckRequested': 'Asked the {platform} page to report its login state.',
  'popup.platformCheckNeedsReload':
    'The capture script is not loaded in that tab. Reload the {platform} page and retry.',
  'popup.platformCheckFailed': 'Could not check the platform: ',
  'popup.debugTitle': 'Developer debug',
  'popup.debugDevOnly': 'Development only; normal capture is unaffected.',
  'popup.debugToggle': 'Record debug responses',
  'popup.debugHint':
    'Enable, reload the social page, interact or scroll to produce responses, then export. The buffer keeps at most 50 entries and 20 MiB; oldest or oversized responses are dropped.',
  'popup.debugOff': 'Debug recording is off.',
  'popup.debugCount': '{count} recorded · {kib} KiB',
  'popup.debugCountDropped': '{count} recorded · {kib} KiB · {dropped} dropped',
  'popup.debugNoPage':
    'The active tab is not a supported social page, so nothing can be recorded or exported.',
  'popup.debugUnavailable': 'The page script did not respond. Reload the social page and retry.',
  'popup.debugExport': 'Export recent responses',
  'popup.debugExporting': 'Exporting…',
  'popup.debugEnabledHint': 'Debug recording is on. Reload the social page and scroll.',
  'popup.debugCleared': 'Debug recording is off and the buffer was cleared.',
  'popup.debugEmpty':
    'No responses recorded yet: enable recording, reload the social page and browse, then retry.',
  'popup.debugExported': 'Exported {count} responses.',
  'popup.debugExportFailed': 'Export failed: ',
  'popup.probe': 'Test this page',
  'popup.probeRunning': 'Testing…',
  'popup.probeOpenPage': 'Open this platform in the active tab first',
  'popup.probeUnavailable': 'The collector is not ready yet, so this page cannot be tested.',
  'popup.probePageType.search': 'Search',
  'popup.probePageType.listing': 'Listing',
  'popup.probePageType.seller': 'Shop',
  'popup.probeSummary':
    '{count} items · {completeness}% complete · fields {fields}/{total} · {warnings} warnings',
  'popup.probeUnsupported': 'The active tab is not a supported collector page',
  'popup.probeUnknownPage': 'The page type is not recognized (open a search or listing page)',
  'popup.probeBlocked': 'The page is blocked by a captcha or access restriction',
  'popup.probeNotImplemented': 'This page type is not supported by the probe yet',
  'popup.probeFailed': 'Probe failed',
  'popup.probeNoContent': 'The page script did not respond. Reload the page and retry.',
  'popup.probeRefreshFailed': 'Probe finished, but refreshing platform status failed: ',

  'guidance.starting': 'Starting the desktop app…',
  'guidance.launched': 'Launch requested; connecting…',
  'guidance.pairing':
    'The desktop app is waiting for pairing approval. Switch to it and click Allow.',
  'guidance.connecting': 'Connecting to the desktop app…',
  'guidance.reconnect.connected': 'Reconnected to the desktop app.',
  'guidance.reconnect.pairing': 'Pairing requested. Switch to the desktop app and click Allow.',
  'guidance.reconnect.connecting': 'Connecting to the desktop app…',
  'guidance.reconnect.unauthorized':
    'Authorization expired. Click Re-authorize and approve the extension in the desktop app.',
  'guidance.reconnect.offline': 'The desktop app is not running. Start it first.',
  'guidance.reconnect.disconnected': 'The connection was lost. Try again in a moment.',
  'guidance.reauthorize.pairing':
    'Re-authorization requested. Switch to the desktop app and click Allow.',

  'options.title': 'Product Intelligence',
  'options.subtitle': 'Extension settings',
  'options.tabConnection': 'Connection',
  'options.tabCollection': 'Data Collection',
  'options.tabAbout': 'About',
  'options.desktop': 'Desktop app',
  'options.description':
    'The extension connects to the Product Intelligence desktop app over a local WebSocket.',
  'options.autoPair':
    'The extension pairs with the desktop app automatically. No token needs to be configured by hand.',
  'options.hintConnecting': 'Connecting to the desktop app…',
  'options.hintPairing': 'Approve the pairing request in the desktop app.',
  'options.hintOffline': 'No desktop app detected. Start Product Intelligence on this computer.',
  'options.hintUnauthorized':
    'The desktop app rejected this extension. Click Re-authorize and approve the extension in the desktop app.',
  'options.hintDisconnected': 'The connection was lost. Try reconnecting.',
  'options.reconnect': 'Reconnect',
  'options.reconnectRequested': 'Reconnect requested.',
  'options.reauthorize': 'Re-authorize',
  'options.reauthorizeRequested': 'Re-authorization requested.',
  'options.platformsTitle': 'Supported platforms',
  'options.platformsDescription':
    'Collection runs one browser task at a time. Additional tasks queue in the extension database.',
  'options.platformSupported': 'Collection enabled',
  'options.platformsNote':
    'Collection runs inside Etsy, Temu and Amazon pages and returns an error code instead of guessing when the page structure changes. The extension needs tabs, scripting, storage and alarms permissions; page access is limited to Etsy, Temu and Amazon.',
  'options.aboutTitle': 'About this extension',
  'options.aboutDescription':
    'Product Intelligence Collector — a Manifest V3 extension for browser-assisted product research.',
  'options.version': 'Version',
  'options.manifest': 'Manifest',
  'options.transport': 'Transport',
  'options.localWebSocket': 'Local WebSocket',
  'options.appearance': 'Appearance',
  'options.themeSystem': 'System',
  'options.themeLight': 'Light',
  'options.themeDark': 'Dark',
  'options.language': 'Language',
  'options.localeSystem': 'Browser default',
  'options.localeZh': '中文',
  'options.localeEn': 'English',

  'options.tabSchedules': 'Schedules',
  'options.schedulesTitle': 'Collection schedules',
  'options.schedulesDescription':
    'Reminder plans only update the badge; automatic plans run in a background tab without taking focus.',
  'options.schedulesEmpty': 'No collection schedules yet.',
  'options.scheduleFormTitle': 'Create or edit a schedule',
  'options.scheduleFormDescription':
    'Reminder mode is the default. Automatic runs require reading the risk notice and confirming it.',
  'options.scheduleName': 'Name',
  'options.schedulePlatform': 'Platform',
  'options.scheduleAction': 'Action',
  'options.scheduleQuery': 'Query',
  'options.scheduleUrl': 'Entry URL',
  'options.scheduleMode': 'Mode',
  'options.mode.remind': 'Remind',
  'options.mode.auto': 'Auto',
  'options.modeRemind': 'Remind me',
  'options.modeAuto': 'Run automatically',
  'options.scheduleCadence': 'Cadence',
  'options.cadenceDaily': 'Daily',
  'options.cadenceWeekly': 'Weekly',
  'options.cadenceInterval': 'Interval',
  'options.cadenceDailyAt': 'Daily at {time}',
  'options.cadenceWeeklyAt': 'Weekly on {days} at {time}',
  'options.cadenceEvery': 'Every {minutes} minutes',
  'options.scheduleTime': 'Time',
  'options.scheduleWeekdays': 'Weekdays (0=Sunday)',
  'options.weekday': 'Day {day}',
  'options.scheduleIntervalMinutes': 'Interval (minutes)',
  'options.scheduleJitter': 'Jitter (minutes)',
  'options.scheduleMaxItems': 'Max items',
  'options.scheduleMaxPages': 'Max pages',
  'options.scheduleExpectedAuth': 'Expected login state',
  'options.authAny': 'Any',
  'options.authAuthenticated': 'Signed in',
  'options.authAnonymous': 'Signed out',
  'options.authUnknown': 'Unknown',
  'options.actionSearch': 'Search results',
  'options.actionListing': 'Listing detail',
  'options.actionSeller': 'Seller detail',
  'options.actionReviews': 'Reviews',
  'options.scheduleRiskTitle': 'Automatic collection risk',
  'options.scheduleRiskNotice':
    'Automatic runs send requests on a cadence and may trigger rate limits or captchas; success is not guaranteed. 403s, captchas and exhausted budgets pause the plan until you act.',
  'options.scheduleRiskConfirm':
    'I understand automatic collection may trigger platform anti-bot controls and accept the risk.',
  'options.scheduleSyncLocal':
    'Sync: extension-local only (Phase 1.5 does not sync schedules to the desktop).',
  'options.scheduleSyncDesktop': 'Sync to a desktop research task (coming in a later version)',
  'options.scheduleSave': 'Save',
  'options.scheduleCancelEdit': 'Cancel edit',
  'options.scheduleNameRequired': 'Enter a schedule name.',
  'options.scheduleRiskRequired': 'Confirm the risk notice before enabling automatic runs.',
  'options.scheduleSaved': 'Schedule saved.',
  'options.scheduleUrlRequired': 'A non-search action requires an entry URL.',
  'options.pacingHealthy': 'Healthy',
  'scheduleError.PLATFORM_DISABLED': 'Platform is disabled; skipped.',
  'scheduleError.AUTH_STATE_MISMATCH': 'Login state mismatch; skipped.',
  'scheduleError.CAPTCHA': 'Captcha needs attention; skipped.',
  'scheduleError.RATE_LIMITED': 'Platform rate limited; skipped.',
  'scheduleError.FORBIDDEN': 'Access blocked; skipped.',
  'scheduleError.MISSED_WINDOW': 'Missed run window; skipped.',
  'scheduleError.CANCELLED': 'Collection was cancelled.',
  'scheduleError.INVALID_URL': 'The entry URL does not belong to this platform.',
  'scheduleError.INVALID_SYNC_TARGET': 'The desktop sync target is invalid.',
  'options.scheduleActionDone': 'Done.',
  'options.scheduleNextRun': 'Next run',
  'options.scheduleRunNow': 'Run now',
  'options.scheduleEnable': 'Enable',
  'options.scheduleDisable': 'Disable',
  'options.scheduleEdit': 'Edit',
  'options.scheduleDelete': 'Delete',
  'options.pacingTitle': 'Platform request state',
  'options.pacingDescription':
    '429/503 starts a cooldown; 403 or a captcha pauses automatic tasks until you confirm it is handled.',
  'options.pacingNormal': 'No cooldown or pause right now.',
  'options.pacingBudget': '{hourly} this hour · {daily} today',
  'options.pacingCooldown': 'Cooling down until {until}',
  'options.pacingRequiresUser': 'Needs you to handle a captcha/access block, then resume.',
  'options.pacingClear': 'Handled — resume automatic collection',
  'options.pacingCleared': 'Automatic collection resumed for this platform.',
  'scheduleStatus.pending': 'Pending',
  'scheduleStatus.running': 'Running',
  'scheduleStatus.reminded': 'Reminded',
  'scheduleStatus.completed': 'Completed',
  'scheduleStatus.failed': 'Failed',
  'scheduleStatus.skipped': 'Skipped',

  'overlay.productName': 'Product Intelligence',
  'overlay.idle': 'Product Intelligence: waiting for a collection task',
  'overlay.idleWithContext':
    'Product Intelligence: waiting for a collection task ({platform} · {pageType})',
  'overlay.aria': 'Product Intelligence collection status',
  'overlay.statusIdle': 'Idle',
  'overlay.statusCollecting': 'Collecting',
  'overlay.statusPaused': 'Paused',
  'overlay.statusError': 'Error',
  'overlay.statusCompleted': 'Completed',
  'overlay.actionSearch': 'Search results',
  'overlay.actionListingDetail': 'Listing detail',
  'overlay.actionSellerDetail': 'Seller detail',
  'overlay.actionReviews': 'Reviews',
  'overlay.collected': 'Collected',
  'overlay.warnings': 'Warnings',
  'overlay.errorCode': 'Error code: ',
  'overlay.openDesktop': 'Open in desktop app',
  'overlay.viewResults': 'View results',
  'overlay.pause': 'Pause',
  'overlay.resume': 'Resume',
  'overlay.cancel': 'Cancel',
  'overlay.collapse': 'Collapse panel',
  'overlay.view': 'View',
  'overlay.startCapture': 'Start capture',
  'overlay.stopCapture': 'Stop capture',
  'overlay.sessionCount': 'Captured',
  'overlay.sessionCapturing': 'Manual capture is on; scroll to record new listings',
  'overlay.sessionStopped': 'Manual capture ended with {count} records',
  'overlay.sessionBusy': 'A background task is collecting; try again when it finishes',
  'overlay.sessionAuthChanged': 'Login state changed, so manual capture stopped',
  'overlay.sessionStartFailed': 'Could not start manual capture',
  'overlay.sessionUnsupported': 'Start manual capture on a supported search results page',
  'overlay.sessionFailed': 'Manual capture stopped. Try again.',
  'overlay.collectingPage': 'Collecting the current page…',
  'overlay.pausedWaiting': 'Paused; waiting to resume',
  'overlay.taskCancelled': 'Task cancelled',
  'overlay.resumeRequested': 'Resume requested; waiting for the next collection command',
  'overlay.completedWithTime': 'Collection finished in {ms} ms',
  'overlay.pageTimeout': 'The page took too long to load. Refresh and try again.',
  'overlay.collecting': 'Collecting…',
  'overlay.paused': 'Paused',
  'overlay.completed': 'Collection finished',
  'overlay.failedRetry': 'Collection failed. Try again.',
  'overlay.switchedToDesktop': 'Switched to the desktop app',

  'errors.backgroundUnavailable':
    'The extension worker is unavailable. Reopen the panel and try again.',
  'errors.network': 'Cannot reach the desktop app. Make sure it is running.',
  'errors.version': 'The extension and desktop app versions do not match. Update both.',
  'errors.alreadyPaired':
    'The desktop app is already paired with another extension. Revoke it in the desktop app and re-authorize.',
  'errors.tokenRejected':
    'The pairing token was rejected. Reconnect and authorize the extension again.',
  'errors.pairingBusy':
    'The desktop app has another pairing request pending. Approve or dismiss it there first.',
  'errors.launchFailed': 'Could not launch the desktop app. Open it manually.',
  'errors.launchTimeout':
    'Tried to launch the desktop app, but the connection timed out. Open it manually and try again.',

  'code.DESKTOP_PAIRING':
    'The desktop app is waiting for pairing approval. Switch to it and click Allow.',
  'code.DESKTOP_UNAUTHORIZED':
    'Authorization expired. Re-authorize and approve the extension in the desktop app.',
  'code.DESKTOP_CONNECTING': 'Connecting to the desktop app. Try again in a moment.',
  'code.DESKTOP_OFFLINE': 'The desktop app is not running. Start it first.',
  'code.DESKTOP_DISCONNECTED': 'The connection to the desktop app was lost. Reconnect.',
  'code.DESKTOP_NOT_READY': 'The desktop app is not ready yet. Try again in a moment.',
  'code.DESKTOP_LAUNCH_FAILED': 'Could not launch the desktop app. Open it manually.',
  'code.DESKTOP_LAUNCH_TIMEOUT':
    'Tried to launch the desktop app, but the connection timed out. Open it manually and try again.',
  'code.SESSION_REQUEST_NOT_FOUND':
    'The session request expired. Start it again from the desktop app.',
  'code.SESSION_START_IN_PROGRESS': 'The session is already starting. Please wait.',
  'code.UNSUPPORTED_PLATFORM': 'This platform does not support session capture yet.',
  'code.SEARCH_URL_UNAVAILABLE':
    'Could not build a search URL for this platform. Open a search page manually first.',
  'code.NAVIGATION_FAILED': 'Could not open the search page. Try again in a moment.',
  'code.CONTENT_NOT_READY': 'The social page is not ready. Refresh it and try again.',
  'code.ARM_FAILED': 'Could not start page capture. Refresh the page and try again.',
  'code.PLATFORM_DISABLED': 'This platform is disabled. Enable it in the extension popup first.',
  'code.PLATFORM_UNAVAILABLE': 'The collector adapter for this platform is not ready yet.',
};

const MESSAGES: Record<Locale, Record<string, string>> = {
  'zh-CN': zh,
  en,
};

export type Translate = (key: string, params?: TranslationParams) => string;

export function resolveLocale(preference: LocalePreference): Locale {
  if (preference === 'zh-CN' || preference === 'en') {
    return preference;
  }
  const language = (globalThis.navigator?.language ?? '').toLowerCase();
  return language.startsWith('zh') ? 'zh-CN' : 'en';
}

export function translate(locale: Locale, key: string, params?: TranslationParams): string {
  const template = MESSAGES[locale][key] ?? MESSAGES['zh-CN'][key] ?? key;
  return template.replace(/\{(\w+)\}/gu, (match, name: string) =>
    params?.[name] === undefined ? match : String(params[name]),
  );
}

export function hasMessage(key: string): boolean {
  return key in zh;
}

let activeLocale: Locale = 'zh-CN';

export function setActiveLocale(locale: Locale): void {
  activeLocale = locale;
}

/** Translation for non-React code; reflects the last locale read from storage. */
export function t(key: string, params?: TranslationParams): string {
  return translate(activeLocale, key, params);
}

function normalizePreference(value: unknown): LocalePreference {
  return value === 'system' || value === 'zh-CN' || value === 'en'
    ? value
    : DEFAULT_LOCALE_PREFERENCE;
}

let cachedPreference: LocalePreference | undefined;

export async function readLocalePreference(): Promise<LocalePreference> {
  try {
    const stored = await browser.storage.local.get(LOCALE_STORAGE_KEY);
    cachedPreference = normalizePreference(stored[LOCALE_STORAGE_KEY]);
  } catch {
    cachedPreference = DEFAULT_LOCALE_PREFERENCE;
  }
  return cachedPreference;
}

export async function writeLocalePreference(preference: LocalePreference): Promise<void> {
  await browser.storage.local.set({ [LOCALE_STORAGE_KEY]: preference });
}

type StorageChangeHandler = Parameters<typeof browser.storage.onChanged.addListener>[0];

function watchLocale(handler: StorageChangeHandler): () => void {
  try {
    browser.storage.onChanged.addListener(handler);
    return () => {
      browser.storage.onChanged.removeListener(handler);
    };
  } catch {
    return () => undefined;
  }
}

/** Initializes `t()` for content scripts; returns a cleanup for the listener. */
export async function initActiveLocale(): Promise<() => void> {
  setActiveLocale(resolveLocale(await readLocalePreference()));
  return watchLocale((changes, areaName) => {
    if (areaName !== 'local' || !(LOCALE_STORAGE_KEY in changes)) {
      return;
    }
    setActiveLocale(resolveLocale(normalizePreference(changes[LOCALE_STORAGE_KEY]?.newValue)));
  });
}

export interface I18n {
  locale: Locale;
  preference: LocalePreference;
  setPreference: (preference: LocalePreference) => void;
  t: Translate;
}

export function useExtensionI18n(): I18n {
  const [preference, setPreferenceState] = useState<LocalePreference>(
    cachedPreference ?? DEFAULT_LOCALE_PREFERENCE,
  );

  useEffect(() => {
    let cancelled = false;
    void readLocalePreference().then((next) => {
      if (!cancelled) {
        setPreferenceState(next);
        setActiveLocale(resolveLocale(next));
      }
    });
    const unwatch = watchLocale((changes, areaName) => {
      if (areaName === 'local' && LOCALE_STORAGE_KEY in changes) {
        const next = normalizePreference(changes[LOCALE_STORAGE_KEY]?.newValue);
        setPreferenceState(next);
        setActiveLocale(resolveLocale(next));
      }
    });
    return () => {
      cancelled = true;
      unwatch();
    };
  }, []);

  const locale = resolveLocale(preference);
  setActiveLocale(locale);

  return {
    locale,
    preference,
    setPreference: (next) => {
      setPreferenceState(next);
      setActiveLocale(resolveLocale(next));
      void writeLocalePreference(next).catch(() => undefined);
    },
    t: (key, params) => translate(locale, key, params),
  };
}
