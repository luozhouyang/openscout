package services

import (
	"crypto/sha256"
	"encoding/hex"
	"math"
	"strconv"
	"strings"

	"github.com/luozhouyang/openscout/apps/desktop/internal/database/repositories"
)

const (
	reviewRuleExtractorVersion = "rule-v1"
	reviewLLMExtractorVersion  = "llm-v1"
)

var reviewAspectOrder = []string{
	"quality_material",
	"size_fit",
	"color_appearance",
	"durability",
	"function_ease",
	"packaging",
	"shipping",
	"value_price",
	"gift",
	"description_match",
	"seller_service",
}

var reviewAspectLexicon = map[string][]string{
	"quality_material": {
		"quality", "material", "fabric", "linen", "cotton", "ceramic", "wood", "leather",
		"stitch", "craftsmanship", "soft", "sturdy material", "质感", "材质", "面料", "做工", "质量",
	},
	"size_fit": {
		"size", "fits", "fit ", "dimension", "too big", "too small", "large", "small",
		"尺寸", "大小", "合适", "偏大", "偏小", "合身",
	},
	"color_appearance": {
		"color", "colour", "appearance", "looks", "look ", "beautiful", "pretty", "design",
		"颜色", "外观", "好看", "漂亮", "设计",
	},
	"durability": {
		"durable", "sturdy", "flimsy", "broke", "broken", "crack", "torn", "wear", "last long",
		"耐用", "结实", "坏了", "裂", "破", "断裂",
	},
	"function_ease": {
		"easy to use", "easy", "functional", "convenient", "practical", "handy",
		"方便", "好用", "功能", "实用", "易用",
	},
	"packaging": {
		"packaging", "package", "box", "wrapped", "wrap", "packed",
		"包装", "盒子", "包裹",
	},
	"shipping": {
		"shipping", "shipped", "delivery", "delivered", "arrived", "fast shipping", "slow shipping",
		"物流", "发货", "配送", "到货", "快递", "运输",
	},
	"value_price": {
		"price", "value", "worth", "cheap", "expensive", "affordable", "overpriced",
		"价格", "性价比", "值", "贵", "便宜", "划算",
	},
	"gift": {
		"gift", "present", "giftable", "礼物", "送礼",
	},
	"description_match": {
		"as described", "exactly as", "description", "pictured", "photo", "matches the photo",
		"与描述", "和图片", "一致", "相符",
	},
	"seller_service": {
		"seller", "customer service", "support", "communication", "response",
		"客服", "卖家", "服务", "沟通",
	},
}

var reviewPositiveTerms = []string{
	"good", "great", "love", "lovely", "nice", "perfect", "excellent", "fast", "sturdy",
	"durable", "beautiful", "happy", "recommend", "worth", "soft", "comfortable",
	"好", "喜欢", "满意", "不错", "漂亮", "结实", "耐用", "推荐", "值得", "快",
}

var reviewNegativeTerms = []string{
	"not good", "not as described", "disappointed", "poor", "bad", "broken", "damaged",
	"flimsy", "slow", "expensive", "overpriced", "torn", "cracked", "missing", "wrong",
	"cheap", "差", "不好", "失望", "破损", "坏了", "太慢", "太贵", "不值", "缺少", "错误",
}

func normalizeReviewLanguage(language *string) string {
	if language == nil {
		return ""
	}
	return strings.ToLower(strings.TrimSpace(*language))
}

func normalizeReviewContent(content string) string {
	content = strings.ReplaceAll(content, "\r\n", "\n")
	content = strings.ReplaceAll(content, "\r", "\n")
	return strings.TrimSpace(content)
}

func reviewAspectContentHash(content string, rating float64, language *string) string {
	normalized := normalizeReviewContent(content) + "\x00" +
		strconv.FormatFloat(rating, 'f', -1, 64) + "\x00" + normalizeReviewLanguage(language)
	sum := sha256.Sum256([]byte(normalized))
	return hex.EncodeToString(sum[:])
}

func containsAnyTerm(text string, terms []string) bool {
	lower := strings.ToLower(text)
	for _, term := range terms {
		if strings.Contains(lower, strings.ToLower(term)) {
			return true
		}
	}
	return false
}

func splitReviewSentences(content string) []string {
	parts := strings.FieldsFunc(content, func(r rune) bool {
		switch r {
		case '.', '!', '?', '。', '！', '？', '\n', ';', '；':
			return true
		default:
			return false
		}
	})
	out := make([]string, 0, len(parts))
	for _, part := range parts {
		if trimmed := strings.TrimSpace(part); trimmed != "" {
			out = append(out, trimmed)
		}
	}
	return out
}

func reviewQuoteFor(content, sentence, keyword string) string {
	quote := strings.TrimSpace(sentence)
	if quote == "" {
		quote = strings.TrimSpace(content)
	}
	if len([]rune(quote)) <= 280 {
		return quote
	}
	lowerQuote := strings.ToLower(quote)
	index := strings.Index(lowerQuote, strings.ToLower(keyword))
	if index < 0 {
		return string([]rune(quote)[:280])
	}
	runes := []rune(quote)
	keywordRunes := len([]rune(keyword))
	if keywordRunes > 280 {
		keywordRunes = 280
	}
	prefixLen := len([]rune(lowerQuote[:index]))
	start := prefixLen - (280-keywordRunes)/2
	if start < 0 {
		start = 0
	}
	end := start + 280
	if end > len(runes) {
		end = len(runes)
		start = end - 280
		if start < 0 {
			start = 0
		}
	}
	return strings.TrimSpace(string(runes[start:end]))
}

func ruleReviewAspectSentiment(review repositories.ReviewAnalysisReviewRecord, text string) (string, float64) {
	positive := containsAnyTerm(text, reviewPositiveTerms)
	negative := containsAnyTerm(text, reviewNegativeTerms)
	switch {
	case positive && negative:
		return "mixed", 0
	case negative:
		return "negative", -0.7
	case positive:
		return "positive", 0.7
	case review.Rating >= 4:
		return "positive", 0.5
	case review.Rating <= 2:
		return "negative", -0.5
	default:
		return "neutral", 0
	}
}

func extractRuleReviewAspects(review repositories.ReviewAnalysisReviewRecord) []repositories.ReviewAspectMentionWrite {
	content := normalizeReviewContent(review.Content)
	if content == "" {
		return nil
	}
	sentences := splitReviewSentences(content)
	mentions := make([]repositories.ReviewAspectMentionWrite, 0)
	for _, aspectID := range reviewAspectOrder {
		terms := reviewAspectLexicon[aspectID]
		matchedTerm := ""
		matchedSentence := ""
		for _, sentence := range sentences {
			for _, term := range terms {
				if strings.Contains(strings.ToLower(sentence), strings.ToLower(term)) {
					matchedTerm = term
					matchedSentence = sentence
					break
				}
			}
			if matchedTerm != "" {
				break
			}
		}
		if matchedTerm == "" {
			for _, term := range terms {
				if strings.Contains(strings.ToLower(content), strings.ToLower(term)) {
					matchedTerm = term
					matchedSentence = content
					break
				}
			}
		}
		if matchedTerm == "" {
			continue
		}
		quote := reviewQuoteFor(content, matchedSentence, matchedTerm)
		sentiment, score := ruleReviewAspectSentiment(review, matchedSentence+" "+content)
		confidence := 0.55
		if containsAnyTerm(matchedSentence, reviewPositiveTerms) || containsAnyTerm(matchedSentence, reviewNegativeTerms) {
			confidence = 0.65
		}
		confidence = math.Max(0.45, math.Min(0.7, confidence))
		mentions = append(mentions, repositories.ReviewAspectMentionWrite{
			ReviewID:       review.ID,
			ListingID:      review.ListingID,
			AspectID:       aspectID,
			Sentiment:      sentiment,
			SentimentScore: score,
			Confidence:     paRound(confidence, 2),
			Quote:          quote,
		})
	}
	return mentions
}
