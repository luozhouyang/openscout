/** Market intelligence namespace. Market names, country and currency codes stay untranslated. */
export const zh: Record<string, string> = {
  'selector.label': '选择市场',
  'value.unavailable': '不可用',
  'value.priceUnavailable': '价格不可用',
  'error.fallback': '无法加载市场数据。',
  'error.notImplemented': '{subject}尚不可用',
  'error.loadFailed': '无法加载{subject}',
  'warnings.dataQuality': '数据质量警告',
  'warnings.unavailable': '市场数据不可用',

  // Backend market warnings are structured (code + params); these map the
  // stable codes to localized copy. Unknown codes fall back to the English
  // `message` supplied by the backend.
  'warning.localCorpus': '刊登与卖家计数来自本地数据库中的已采集刊登，而非平台全量数据。',
  'warning.overview.noListings': '{market}尚无已采集的{currency}刊登，市场概览不可用。',
  'warning.overview.legacyCurrencyFallback': '{count} 条刊登没有市场 ID，已按币种回退匹配。',
  'warning.overview.listingsWithoutPrice': '{count} 条刊登没有可用价格，已从平均价格中排除。',
  'warning.overview.listingsWithoutSeller': '{count} 条刊登没有卖家 ID，已从卖家计数中排除。',
  'warning.keywordsNotWired': '关键词存储尚未接入，关键词数为 0。',
  'warning.keywordsMissing': '尚无已存储的关键词，关键词数为 0。',
  'warning.keywordsUntagged':
    '已存储 {total} 个关键词，但均未标记市场 {marketId}；关键词数只统计已标记该市场的关键词。',
  'warning.keywordCountSemantics': '关键词数统计的是已标记该市场的已存储关键词，而非搜索量观测。',
  'warning.overview.confidenceIsPriceCoverage':
    '置信度是拥有可用价格的已采集刊登占比，而非市场层面的确定性估计。',
  'warning.competition.noListings': '{market}尚无已采集的{currency}刊登，竞争分析不可用。',
  'warning.competition.legacyCurrencyFallback': '{count} 条刊登没有市场 ID，已按币种回退匹配。',
  'warning.competition.listingsWithoutSeller':
    '{count} 条刊登没有卖家 ID，已从竞争对手数和卖家集中度中排除。',
  'warning.competition.nicheNotStored': '刊登未存储细分市场 ID；该分析覆盖此市场的全部已采集刊登。',
  'warning.competition.concentrationIsShare':
    '卖家集中度是刊登份额 HHI（0–1），不是销量份额或收入份额。',
  'warning.customer.reviewsNotWired': '评论存储尚未接入，基于评论的客户分析不可用。',
  'warning.customer.noReviews': '尚无已存储的评论；客户细分、痛点和购买动机保持为空。',
  'warning.customer.reviewsNotMarketScoped':
    '评论未按市场区分；该分析覆盖全部已存储评论，而不仅是 {market}。',
  'warning.customer.emptySample': '评论存储报告有数据但未返回任何评论；客户分析不可用。',
  'warning.customer.sampleTruncated': '客户分析使用了 {total} 条已存储评论中最新的 {used} 条。',
  'warning.customer.reviewsWithoutEvidence': '{count} 条评论没有证据 ID，无法支撑主题。',
  'warning.customer.noThemes': '未找到重复且有证据支撑的评论主题；客户细分保持为空。',
  'warning.customer.nicheNotStored': '评论未存储细分市场 ID；该分析覆盖此市场的全部已存储评论。',
  'warning.customer.reviewerDistribution':
    '国家分布描述的是留下已持久化评论的评论者，而非该市场的全部买家。',
  'warning.customer.countryDistributionUnavailable':
    '已有持久化评论，但没有任何评论带有可规范化的国家字段；国家分布保持不可用。',
  'warning.analysis.country-signals-missing': '未提供有来源的国家信号，因此未推断目标国家。',
  'warning.analysis.review-themes-missing': '未提供评论主题；兴趣、痛点和购买动机保持为空。',
  'warning.analysis.review-themes-malformed': '计数无效或情感未知的评论主题已被忽略。',
  'warning.analysis.review-themes-without-evidence': '未携带证据 ID 的评论主题已被忽略。',

  'metric.confidence': '置信度',
  'metric.averagePrice': '平均价格',

  'overview.subject': '市场概览',
  'overview.loading': '正在加载市场概览…',
  'overview.empty.title': '暂无市场概览',
  'overview.empty.description': '选择一个市场以加载其刊登、卖家、价格和关键词覆盖情况。',
  'overview.status.collected': '已采集市场数据',
  'overview.status.incomplete': '采集不完整',
  'overview.unavailable.title': '市场数据不可用',
  'overview.unavailable.description':
    '市场服务未确认 {market} 的已采集数据。计数显示为不可用，而不是零。',
  'overview.noListingsHint':
    '当前市场没有对应币种的本地 Listing。若采集的是 Etsy Singapore，请切换到 SG/SGD。',
  'overview.metrics.listings.label': '刊登数',
  'overview.metrics.listings.detail': '此市场已采集的刊登。',
  'overview.metrics.sellers.label': '卖家',
  'overview.metrics.sellers.detail': '已采集刊登背后的不同卖家。',
  'overview.metrics.averagePrice.detail': '按市场货币计算的平均刊登价格。',
  'overview.metrics.averagePrice.unavailableDetail': '此市场未提供平均价格。',
  'overview.metrics.keywords.label': '关键词',
  'overview.metrics.keywords.detail': '此市场中带观察记录的已追踪关键词。',
  'overview.metrics.confidence.detail': '对已采集市场证据的归一化置信度。',
  'overview.metrics.sales.label': '预估销量',
  'overview.metrics.sales.value': '预估销量不可用',
  'overview.metrics.sales.detail': '市场数据源不提供销量预估；不会推断为零。',
  'overview.source':
    '来源：{market} 的 {channel}。计数反映已采集的刊登；关键词反映已采集的观察记录。数值不是销量预估。',

  'customer.subject': '客户分析',
  'customer.loading': '正在加载客户分析…',
  'customer.empty.title': '暂无客户分析',
  'customer.empty.description': '选择一个市场以加载基于评论的细分人群、痛点和购买动机。',
  'customer.noData.title': '暂无基于评论的客户数据',
  'customer.noData.description':
    '尚未从此市场的评论中推导出细分人群、痛点或购买动机。在采集到评论证据之前，不会进行任何推断。',
  'customer.segments.title': '客户细分',
  'customer.segments.description': '从该市场已采集的评论证据中推导出的细分人群。',
  'customer.segments.empty': '未报告客户细分。',
  'customer.segments.share': '占比 {share}',
  'customer.segments.shareUnavailable': '占比不可用',
  'customer.confidence.detail': '对基于评论的客户发现的归一化置信度。',
  'customer.painPoints.title': '痛点',
  'customer.painPoints.description': '评论中反复出现的问题。',
  'customer.painPoints.empty': '未报告痛点。',
  'customer.motivations.title': '购买动机',
  'customer.motivations.description': '客户购买或拒绝产品的原因。',
  'customer.motivations.empty': '未报告购买动机。',

  'competition.subject': '竞争分析',
  'competition.loading': '正在加载竞争分析…',
  'competition.empty.title': '暂无竞争分析',
  'competition.empty.description': '选择一个市场以加载竞争对手数量、价格区间和卖家集中度。',
  'competition.competitors.label': '竞争对手',
  'competition.competitors.detail': '此市场记录的不同竞争对手。',
  'competition.averagePrice.unavailable': '平均价格不可用',
  'competition.averagePrice.unavailableDetail': '竞争数据未提供平均价格。',
  'competition.averagePrice.detail': '按市场货币计算的竞争对手平均价格。',
  'competition.priceRange.label': '价格区间',
  'competition.priceRange.unavailable': '价格区间不可用',
  'competition.priceRange.unavailableDetail': '未提供最低或最高价格。',
  'competition.priceRange.detail': '观察到的最低和最高竞争对手价格。',
  'competition.priceRange.noBand': '未提供价格区间。',
  'competition.priceRange.chartDescription': '观察到的最低和最高价格；标记为平均值（如可用）。',
  'competition.priceRange.empty': '价格区间不可用。',
  'competition.priceRange.aria': '价格区间从 {min} 到 {max}',
  'competition.concentration.label': '评论/刊登集中度',
  'competition.concentration.detail': '评论和刊登活动所占份额，而非销售份额。',
  'competition.sellerConcentration.title': '卖家集中度',
  'competition.sellerConcentration.description': '从已采集的竞争对手推导出的评论和刊登集中度。',
  'competition.concentration.aria': '评论和刊登集中度 {percent}%',
  'competition.concentration.note':
    '{percent}% 的评论和刊登活动。这不是销售市场份额；数据中不含任何销售数据。',
  'competition.caveat.title': '如何解读集中度',
  'competition.caveat.description':
    '集中度根据评论数量和刊登数量计算，而非按件数或收入的销量。数值高意味着少数竞争对手主导了已采集的评论/刊登活动；这并不能证明他们主导了销售。',

  'trend.subject': '趋势分析',
  'trend.loading': '正在加载趋势观察记录…',
  'trend.empty.title': '暂无趋势观察记录',
  'trend.empty.description':
    '采集到此市场的观察记录后，将显示关键词趋势线。没有数据时不绘制任何线条或零点。',
  'trend.observations.one': '1 条观察记录',
  'trend.observations.other': '{count} 条观察记录',
  'trend.keywords.one': '1 个关键词',
  'trend.keywords.other': '{count} 个关键词',
  'trend.note': '市场服务提供的所有观察记录均已绘制；契约未应用任何时间范围筛选。',
  'trend.card.title': '关键词趋势',
  'trend.card.description': '按周期观察到的关键词数值。空白表示未采集到观察记录，不会用零填充。',
  'trend.chart.aria': '关键词趋势折线图',
  'trend.keywordLabel': '关键词 {id}',
  'trend.figcaption': '{observations}，涉及 {keywords}。没有观察记录的周期留空，不进行任何插值。',
  'trend.source':
    '来源：{channel}。每个点都是某个关键词和周期的已存储 TrendObservation；数值不是需求或销量预估。',
  'trend.import.title': '导入趋势数据',
  'trend.import.description': '导入 JSON 或 CSV 趋势数据；不会抓取 Google Trends 页面。',
  'trend.import.preset': '导入预设',
  'trend.import.preset.manual': '手动',
  'trend.import.preset.googleTrends': 'Google Trends 导出',
  'trend.import.preset.keywordPlanner': 'Keyword Planner 导出',
  'trend.import.keyword': '关键词',
  'trend.import.market': '市场（可选）',
  'trend.import.observedAt': '观察日期',
  'trend.import.sourceId': '来源标识',
  'trend.import.sourceType': '来源类型',
  'trend.import.userProvided': '用户提供',
  'trend.import.thirdParty': '第三方导出',
  'trend.import.action': '导入',
  'trend.import.importing': '正在导入…',
  'trend.import.failed': '导入失败',
  'trend.import.result': '状态 {status}：新增 {inserted}，未变 {unchanged}，错误 {errors}',
  'trend.unit.searchVolume': '搜索量（绝对）',
  'trend.unit.trendIndex': '相对趋势指数',

  'listingTrend.title': 'Listing 观察趋势',
  'listingTrend.loading': '正在加载 Listing 观察记录…',
  'listingTrend.error': '无法加载 Listing 观察趋势',
  'listingTrend.needsMore': '需要再次采集',
  'listingTrend.needsMore.description':
    '至少需要两条观察记录才能绘制趋势线；单次观察不绘制折线图，也不会用零填充。',
  'listingTrend.empty.description': '尚无该 Listing 的本地观察记录。',
  'listingTrend.localSample':
    '本地观察：这些数据点来自本地数据库中的浏览器采集记录，而非平台全量数据。',
  'listingTrend.catalogTitle': '浏览器采集来源状态',
  'listingTrend.catalogNote': 'Listing 趋势仅使用本地已采集的观察记录；请前往追踪页更新采集。',
  'listingTrend.catalogEmpty': '当前没有已启用的 Listing 浏览器采集来源。',
  'listingTrend.waitingForBrowser': '等待浏览器采集',
  'listingTrend.available': '可用',
  'listingTrend.trackingLink': '前往追踪页查看采集任务',
  'listingTrend.metric.price': '价格',
  'listingTrend.metric.rating': '评分',
  'listingTrend.metric.reviewCount': '评论数',
  'listingTrend.metric.rank': '排名',
  'listingTrend.warning.observationProxy': '观察值来自 Listing 字段代理，并非需求或销量预估。',
  'listingTrend.warning.withoutEvidence': '未携带证据 ID 的观察记录已被排除，无法进入趋势。',
  'listingTrend.warning.mixedCurrencies': '数据中同时存在多种币种，价格序列已按币种分开。',
  'listingTrend.warning.needsTwoPoints': '至少需要两条观察记录才能绘制趋势，单点不会连线或补零。',
  'listingTrend.warning.needsTwoPointsFor':
    '{metric}（{sourceId}）还需要至少一条观察记录才能绘制趋势线。',
};

export const en: Record<string, string> = {
  'selector.label': 'Select market',
  'value.unavailable': 'Unavailable',
  'value.priceUnavailable': 'Price unavailable',
  'error.fallback': 'The market data could not be loaded.',
  'error.notImplemented': '{subject} is not available yet',
  'error.loadFailed': 'Could not load {subject}',
  'warnings.dataQuality': 'Data quality warnings',
  'warnings.unavailable': 'Market data unavailable',

  'warning.localCorpus':
    'Listing and seller counts come from listings persisted in the local database, not platform-wide totals.',
  'warning.overview.noListings':
    'No persisted {currency} listings for {market}; the overview is unavailable.',
  'warning.overview.legacyCurrencyFallback':
    '{count} listing(s) have no market id and were matched by currency fallback.',
  'warning.overview.listingsWithoutPrice':
    '{count} listing(s) have no usable price and are excluded from averagePrice.',
  'warning.overview.listingsWithoutSeller':
    '{count} listing(s) have no seller id and are excluded from sellerCount.',
  'warning.keywordsNotWired': 'Keyword storage is not wired; keywordCount is 0.',
  'warning.keywordsMissing': 'No keywords are persisted; keywordCount is 0.',
  'warning.keywordsUntagged':
    '{total} keyword(s) are persisted but none are tagged with market {marketId}; keywordCount counts only market-tagged keywords.',
  'warning.keywordCountSemantics':
    'keywordCount counts persisted keywords tagged with the market, not search-volume observations.',
  'warning.overview.confidenceIsPriceCoverage':
    'confidence is the share of persisted listings with a usable price, not a market-level certainty estimate.',
  'warning.competition.noListings':
    'No persisted {currency} listings for {market}; competition is unavailable.',
  'warning.competition.legacyCurrencyFallback':
    '{count} listing(s) have no market id and were matched by currency fallback.',
  'warning.competition.listingsWithoutSeller':
    '{count} listing(s) have no seller id and are excluded from competitorCount and sellerConcentration.',
  'warning.competition.nicheNotStored':
    'nicheId is not stored on listings; the analysis covers all persisted listings for the market.',
  'warning.competition.concentrationIsShare':
    'sellerConcentration is the listing-share HHI (0–1), not sales share or revenue share.',
  'warning.customer.reviewsNotWired':
    'Review storage is not wired; review-backed customer analysis is unavailable.',
  'warning.customer.noReviews':
    'No persisted reviews are available; customer segments, pain points and motivations stay empty.',
  'warning.customer.reviewsNotMarketScoped':
    'Reviews are not market-scoped; the analysis covers all persisted reviews, not only {market}.',
  'warning.customer.emptySample':
    'Review storage reported reviews but returned none; customer analysis is unavailable.',
  'warning.customer.sampleTruncated':
    'Customer analysis used the {used} newest of {total} persisted reviews.',
  'warning.customer.reviewsWithoutEvidence':
    '{count} review(s) carry no evidence id and cannot ground a theme.',
  'warning.customer.noThemes':
    'No repeated, evidence-backed review themes were found; customer segments stay empty.',
  'warning.customer.nicheNotStored':
    'nicheId is not stored on reviews; the analysis covers all persisted reviews for the market.',
  'warning.customer.reviewerDistribution':
    'Country distribution describes reviewers who left persisted reviews, not all buyers of the market.',
  'warning.customer.countryDistributionUnavailable':
    'Reviews are persisted but none carry a normalizable country field; country distribution stays unavailable.',
  'warning.analysis.country-signals-missing':
    'No sourced country signals were provided; target countries were not inferred.',
  'warning.analysis.review-themes-missing':
    'No review themes were provided; interests, pain points and motivations stay empty.',
  'warning.analysis.review-themes-malformed':
    'Review themes with invalid counts or unknown sentiment were ignored.',
  'warning.analysis.review-themes-without-evidence':
    'Review themes carried no evidence ids and were ignored.',

  'metric.confidence': 'Confidence',
  'metric.averagePrice': 'Average price',

  'overview.subject': 'Market overview',
  'overview.loading': 'Loading market overview…',
  'overview.empty.title': 'No market overview yet',
  'overview.empty.description':
    'Choose a market to load its listing, seller, price and keyword coverage.',
  'overview.status.collected': 'Collected market data',
  'overview.status.incomplete': 'Collection incomplete',
  'overview.unavailable.title': 'Market data unavailable',
  'overview.unavailable.description':
    'The market service did not confirm collected data for {market}. Counts are shown as unavailable rather than as zero.',
  'overview.noListingsHint':
    "No local listings match this market's currency. If you collected Etsy Singapore, switch to SG/SGD.",
  'overview.metrics.listings.label': 'Listings',
  'overview.metrics.listings.detail': 'Collected listings for this market.',
  'overview.metrics.sellers.label': 'Sellers',
  'overview.metrics.sellers.detail': 'Distinct sellers behind the collected listings.',
  'overview.metrics.averagePrice.detail': 'Mean listing price in the market currency.',
  'overview.metrics.averagePrice.unavailableDetail':
    'No average price was supplied for this market.',
  'overview.metrics.keywords.label': 'Keywords',
  'overview.metrics.keywords.detail': 'Tracked keywords with observations in this market.',
  'overview.metrics.confidence.detail': 'Normalized confidence in the collected market evidence.',
  'overview.metrics.sales.label': 'Estimated sales',
  'overview.metrics.sales.value': 'Estimated sales unavailable',
  'overview.metrics.sales.detail':
    'The market data source does not expose sales estimates; no zero is inferred.',
  'overview.source':
    'Source: {channel} for {market}. Counts reflect collected listings; keywords reflect collected observations. Values are not sales estimates.',

  'customer.subject': 'Customer analysis',
  'customer.loading': 'Loading customer analysis…',
  'customer.empty.title': 'No customer analysis yet',
  'customer.empty.description':
    'Choose a market to load review-backed segments, pain points and motivations.',
  'customer.noData.title': 'No review-backed customer data',
  'customer.noData.description':
    'No segments, pain points or motivations have been derived from reviews for this market. Nothing is inferred until review evidence is collected.',
  'customer.segments.title': 'Customer segments',
  'customer.segments.description': "Segments derived from the market's collected review evidence.",
  'customer.segments.empty': 'No customer segments reported.',
  'customer.segments.share': '{share} share',
  'customer.segments.shareUnavailable': 'Share unavailable',
  'customer.confidence.detail': 'Normalized confidence in the review-backed customer findings.',
  'customer.painPoints.title': 'Pain points',
  'customer.painPoints.description': 'Recurring problems stated in reviews.',
  'customer.painPoints.empty': 'No pain points reported.',
  'customer.motivations.title': 'Motivations',
  'customer.motivations.description': 'Reasons customers give for buying or rejecting products.',
  'customer.motivations.empty': 'No motivations reported.',

  'competition.subject': 'Competition analysis',
  'competition.loading': 'Loading competition analysis…',
  'competition.empty.title': 'No competition analysis yet',
  'competition.empty.description':
    'Choose a market to load competitor counts, price bands and seller concentration.',
  'competition.competitors.label': 'Competitors',
  'competition.competitors.detail': 'Distinct competitors recorded for this market.',
  'competition.averagePrice.unavailable': 'Average price unavailable',
  'competition.averagePrice.unavailableDetail':
    'No average price was supplied for the competition payload.',
  'competition.averagePrice.detail': 'Mean competitor price in the market currency.',
  'competition.priceRange.label': 'Price range',
  'competition.priceRange.unavailable': 'Price range unavailable',
  'competition.priceRange.unavailableDetail': 'No minimum or maximum price was supplied.',
  'competition.priceRange.detail': 'Lowest and highest competitor price observed.',
  'competition.priceRange.noBand': 'No price band was supplied.',
  'competition.priceRange.chartDescription':
    'Observed minimum and maximum prices; the marker is the average when available.',
  'competition.priceRange.empty': 'Price range unavailable.',
  'competition.priceRange.aria': 'Price range from {min} to {max}',
  'competition.concentration.label': 'Review/listing concentration',
  'competition.concentration.detail': 'Share of review and listing activity, not sales share.',
  'competition.sellerConcentration.title': 'Seller concentration',
  'competition.sellerConcentration.description':
    'Review and listing concentration derived from collected competitors.',
  'competition.concentration.aria': 'Review and listing concentration {percent}%',
  'competition.concentration.note':
    '{percent}% of review and listing activity. This is not a sales-market share; the payload provides no sales data.',
  'competition.caveat.title': 'How to read concentration',
  'competition.caveat.description':
    'Concentration is calculated from review counts and listing counts, not from unit or revenue sales. A high value means a few competitors dominate collected review/listing activity; it does not prove they dominate sales.',

  'trend.subject': 'Trend analysis',
  'trend.loading': 'Loading trend observations…',
  'trend.empty.title': 'No trend observations yet',
  'trend.empty.description':
    'Keyword trend lines appear after observations are collected for this market. No line or zero point is drawn without data.',
  'trend.observations.one': '1 observation',
  'trend.observations.other': '{count} observations',
  'trend.keywords.one': '1 keyword',
  'trend.keywords.other': '{count} keywords',
  'trend.note':
    'All observations supplied by the market service are plotted; no time-range filter is applied by the contract.',
  'trend.card.title': 'Keyword trend',
  'trend.card.description':
    'Observed keyword values by period. Gaps mean no observation was collected; they are not filled with zero.',
  'trend.chart.aria': 'Keyword trend line chart',
  'trend.keywordLabel': 'Keyword {id}',
  'trend.figcaption':
    '{observations} across {keywords}. Periods without an observation are left blank; no values are interpolated.',
  'trend.source':
    'Source: {channel}. Each point is a stored TrendObservation for a keyword and period; values are not demand or sales estimates.',
  'trend.import.title': 'Import trend data',
  'trend.import.description':
    'Import JSON or CSV trend data; Google Trends pages are never scraped.',
  'trend.import.preset': 'Import preset',
  'trend.import.preset.manual': 'Manual',
  'trend.import.preset.googleTrends': 'Google Trends export',
  'trend.import.preset.keywordPlanner': 'Keyword Planner export',
  'trend.import.keyword': 'Keyword',
  'trend.import.market': 'Market (optional)',
  'trend.import.observedAt': 'Observed at',
  'trend.import.sourceId': 'Source ID',
  'trend.import.sourceType': 'Source type',
  'trend.import.userProvided': 'User provided',
  'trend.import.thirdParty': 'Third-party export',
  'trend.import.action': 'Import',
  'trend.import.importing': 'Importing…',
  'trend.import.failed': 'Import failed',
  'trend.import.result':
    'Status {status}: inserted {inserted}, unchanged {unchanged}, errors {errors}',
  'trend.unit.searchVolume': 'Search volume (absolute)',
  'trend.unit.trendIndex': 'Relative trend index',

  'listingTrend.title': 'Listing observation trends',
  'listingTrend.loading': 'Loading listing observations…',
  'listingTrend.error': 'Could not load listing observations',
  'listingTrend.needsMore': 'Needs another capture',
  'listingTrend.needsMore.description':
    'At least two observations are required to draw a trend line. One observation draws no line and is never zero-filled.',
  'listingTrend.empty.description':
    'No local observations have been captured for this listing yet.',
  'listingTrend.localSample':
    'Local observations: these points come from browser captures stored in the local database, not platform-wide totals.',
  'listingTrend.catalogTitle': 'Browser capture source status',
  'listingTrend.catalogNote':
    'Listing trends use only locally captured observations; open Tracking to capture more.',
  'listingTrend.catalogEmpty': 'No enabled listing browser-capture sources yet.',
  'listingTrend.waitingForBrowser': 'Waiting for browser capture',
  'listingTrend.available': 'Available',
  'listingTrend.trackingLink': 'Open Tracking to manage capture tasks',
  'listingTrend.metric.price': 'Price',
  'listingTrend.metric.rating': 'Rating',
  'listingTrend.metric.reviewCount': 'Review count',
  'listingTrend.metric.rank': 'Rank',
  'listingTrend.warning.observationProxy':
    'Observed values are proxies from listing fields, not demand or sales estimates.',
  'listingTrend.warning.withoutEvidence':
    'Observations without an evidence id were excluded and cannot enter a trend.',
  'listingTrend.warning.mixedCurrencies':
    'Mixed currencies are present; price series are split by currency.',
  'listingTrend.warning.needsTwoPoints':
    'At least two observations are needed to draw a trend; a single point is not connected or zero-filled.',
  'listingTrend.warning.needsTwoPointsFor':
    '{metric} ({sourceId}) needs another observation before a trend line is drawn.',
};
