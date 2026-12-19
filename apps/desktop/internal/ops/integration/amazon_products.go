package integration

import (
	"context"
	"encoding/json"
	"strings"

	spapi "github.com/luozhouyang/amazon-sp-go"
	"github.com/luozhouyang/amazon-sp-go/api/listingsitems20210801"
	"github.com/luozhouyang/openscout/apps/desktop/internal/apperr"
)

func amazonListingSearchIncludedData() []listingsitems20210801.SearchListingsItemsParamsIncludedData {
	return []listingsitems20210801.SearchListingsItemsParamsIncludedData{
		listingsitems20210801.SearchListingsItemsParamsIncludedDataSummaries,
		listingsitems20210801.SearchListingsItemsParamsIncludedDataAttributes,
		listingsitems20210801.SearchListingsItemsParamsIncludedDataOffers,
		listingsitems20210801.SearchListingsItemsParamsIncludedDataFulfillmentAvailability,
		listingsitems20210801.SearchListingsItemsParamsIncludedDataIssues,
		listingsitems20210801.SearchListingsItemsParamsIncludedDataRelationships,
		listingsitems20210801.SearchListingsItemsParamsIncludedDataProductTypes,
	}
}

func amazonListingGetIncludedData() []listingsitems20210801.GetListingsItemParamsIncludedData {
	return []listingsitems20210801.GetListingsItemParamsIncludedData{
		listingsitems20210801.GetListingsItemParamsIncludedDataSummaries,
		listingsitems20210801.GetListingsItemParamsIncludedDataAttributes,
		listingsitems20210801.GetListingsItemParamsIncludedDataOffers,
		listingsitems20210801.GetListingsItemParamsIncludedDataFulfillmentAvailability,
		listingsitems20210801.GetListingsItemParamsIncludedDataIssues,
		listingsitems20210801.GetListingsItemParamsIncludedDataRelationships,
		listingsitems20210801.GetListingsItemParamsIncludedDataProductTypes,
	}
}

func amazonListingRequestCredentials(cred ConnectionCredential) (amazonCredentials, error) {
	creds, err := amazonCredentialsFromCredential(cred)
	if err != nil {
		return amazonCredentials{}, err
	}
	if strings.TrimSpace(creds.SellerID) == "" {
		return amazonCredentials{}, apperr.New(apperr.CodeInvalidInput, "amazon seller id is required", apperr.WithRetryable(false))
	}
	if strings.TrimSpace(creds.MarketplaceID) == "" {
		return amazonCredentials{}, apperr.New(apperr.CodeInvalidInput, "amazon marketplace id is required", apperr.WithRetryable(false))
	}
	return creds, nil
}

// ListListings implements ChannelAdapter using the Listings Items API search
// operation.
func (a *AmazonAdapter) ListListings(ctx context.Context, cred ConnectionCredential, q ListingQuery) (ListingPage, error) {
	creds, err := amazonListingRequestCredentials(cred)
	if err != nil {
		return ListingPage{}, err
	}
	status := strings.ToLower(strings.TrimSpace(q.Status))
	included := amazonListingSearchIncludedData()
	pageSize := amazonPageLimit(q.Limit)
	params := &listingsitems20210801.SearchListingsItemsParams{
		MarketplaceIds: []string{creds.MarketplaceID},
		IncludedData:   &included,
		PageSize:       &pageSize,
	}
	switch status {
	case "", "active":
		withStatus := []listingsitems20210801.SearchListingsItemsParamsWithStatus{
			listingsitems20210801.SearchListingsItemsParamsWithStatusBUYABLE,
			listingsitems20210801.SearchListingsItemsParamsWithStatusDISCOVERABLE,
		}
		params.WithStatus = &withStatus
	case "inactive":
		withoutStatus := []listingsitems20210801.SearchListingsItemsParamsWithoutStatus{
			listingsitems20210801.SearchListingsItemsParamsWithoutStatusBUYABLE,
			listingsitems20210801.SearchListingsItemsParamsWithoutStatusDISCOVERABLE,
		}
		params.WithoutStatus = &withoutStatus
	default:
		return ListingPage{}, apperr.New(
			apperr.CodeInvalidInput,
			"unsupported amazon listing status: "+q.Status,
			apperr.WithRetryable(false),
			apperr.WithContext(map[string]any{"status": q.Status}),
		)
	}
	if query := strings.TrimSpace(q.Query); query != "" {
		identifiers := []string{query}
		identifierType := listingsitems20210801.SearchListingsItemsParamsIdentifiersTypeSKU
		params.Identifiers = &identifiers
		params.IdentifiersType = &identifierType
	}
	if cursor := strings.TrimSpace(q.Cursor); cursor != "" {
		params.PageToken = &cursor
	}
	client, err := a.newClient(creds)
	if err != nil {
		return ListingPage{}, err
	}
	resp, err := client.ListingsItems20210801.SearchListingsItemsWithResponse(ctx, creds.SellerID, params)
	if err != nil {
		return ListingPage{}, wrapAmazonTransportError(err)
	}
	if resp == nil {
		return ListingPage{}, amazonEmptyResponseError()
	}
	if err := ensureAmazonResponse(resp.HTTPResponse, resp.Body); err != nil {
		return ListingPage{}, err
	}
	result := resp.JSON200
	if result == nil {
		if strings.TrimSpace(string(resp.Body)) == "" {
			return ListingPage{}, amazonEmptyResponseError()
		}
		var decoded listingsitems20210801.ItemSearchResults
		if err := json.Unmarshal(resp.Body, &decoded); err != nil {
			return ListingPage{}, amazonDecodeError("amazon listings", err)
		}
		result = &decoded
	}
	page := ListingPage{Items: make([]Listing, 0, len(result.Items))}
	for i := range result.Items {
		listing, err := normalizeAmazonListing(result.Items[i], creds.MarketplaceID)
		if err != nil {
			return ListingPage{}, err
		}
		page.Items = append(page.Items, listing)
	}
	if result.Pagination != nil && result.Pagination.NextToken != nil {
		page.NextCursor = strings.TrimSpace(*result.Pagination.NextToken)
	}
	return page, nil
}

// GetListing implements ChannelAdapter. Amazon external listing IDs are SKUs.
func (a *AmazonAdapter) GetListing(ctx context.Context, cred ConnectionCredential, externalListingID string) (ListingDetail, error) {
	sku := strings.TrimSpace(externalListingID)
	if sku == "" {
		return ListingDetail{}, apperr.New(apperr.CodeInvalidInput, "amazon sku is required", apperr.WithRetryable(false))
	}
	creds, err := amazonListingRequestCredentials(cred)
	if err != nil {
		return ListingDetail{}, err
	}
	client, err := a.newClient(creds)
	if err != nil {
		return ListingDetail{}, err
	}
	item, err := amazonFetchListingItem(ctx, client, creds.SellerID, creds.MarketplaceID, sku)
	if err != nil {
		return ListingDetail{}, err
	}
	listing, err := normalizeAmazonListing(*item, creds.MarketplaceID)
	if err != nil {
		return ListingDetail{}, err
	}
	items := []ListingItem{normalizeAmazonListingItem(*item, creds.MarketplaceID, listing)}
	return ListingDetail{Listing: listing, Items: items}, nil
}

func amazonFetchListingItem(ctx context.Context, client *spapi.Client, sellerID, marketplaceID, sku string) (*listingsitems20210801.Item, error) {
	included := amazonListingGetIncludedData()
	params := &listingsitems20210801.GetListingsItemParams{
		MarketplaceIds: []string{marketplaceID},
		IncludedData:   &included,
	}
	resp, err := client.ListingsItems20210801.GetListingsItemWithResponse(ctx, sellerID, sku, params)
	if err != nil {
		return nil, wrapAmazonTransportError(err)
	}
	if resp == nil {
		return nil, amazonEmptyResponseError()
	}
	if err := ensureAmazonResponse(resp.HTTPResponse, resp.Body); err != nil {
		return nil, err
	}
	if resp.JSON200 != nil {
		return resp.JSON200, nil
	}
	if strings.TrimSpace(string(resp.Body)) == "" {
		return nil, amazonEmptyResponseError()
	}
	var decoded listingsitems20210801.Item
	if err := json.Unmarshal(resp.Body, &decoded); err != nil {
		return nil, amazonDecodeError("amazon listing", err)
	}
	return &decoded, nil
}

// CreateListing implements ListingCreator using the Listings Items API put
// operation.
func (a *AmazonAdapter) CreateListing(ctx context.Context, cred ConnectionCredential, input ListingCreate) (Listing, error) {
	sku := strings.TrimSpace(input.SKU)
	productType := strings.TrimSpace(input.ProductType)
	title := strings.TrimSpace(input.Title)
	if sku == "" {
		return Listing{}, apperr.New(apperr.CodeInvalidInput, "amazon sku is required", apperr.WithRetryable(false))
	}
	if productType == "" {
		return Listing{}, apperr.New(apperr.CodeInvalidInput, "amazon product type is required", apperr.WithRetryable(false))
	}
	if title == "" {
		return Listing{}, apperr.New(apperr.CodeInvalidInput, "amazon title is required", apperr.WithRetryable(false))
	}
	if input.PriceMinor <= 0 {
		return Listing{}, apperr.New(apperr.CodeInvalidInput, "amazon price must be greater than zero", apperr.WithRetryable(false))
	}
	if input.Quantity <= 0 {
		return Listing{}, apperr.New(apperr.CodeInvalidInput, "amazon quantity must be greater than zero", apperr.WithRetryable(false))
	}
	creds, err := amazonListingRequestCredentials(cred)
	if err != nil {
		return Listing{}, err
	}
	currency := strings.ToUpper(strings.TrimSpace(input.Currency))
	if currency == "" {
		currency = "USD"
	}
	attrs := make(map[string]any, len(input.Attributes)+2)
	for key, value := range input.Attributes {
		attrs[key] = value
	}
	attrs["item_name"] = []map[string]any{{
		"value":          title,
		"language_tag":   "en_US",
		"marketplace_id": creds.MarketplaceID,
	}}
	attrs["purchasable_offer"] = []map[string]any{{
		"marketplace_id": creds.MarketplaceID,
		"currency":       currency,
		"our_price": []map[string]any{{
			"schedule": []map[string]any{{
				"value_with_tax": formatAmazonAmountMinor(input.PriceMinor),
			}},
		}},
	}}
	client, err := a.newClient(creds)
	if err != nil {
		return Listing{}, err
	}
	params := &listingsitems20210801.PutListingsItemParams{MarketplaceIds: []string{creds.MarketplaceID}}
	body := listingsitems20210801.PutListingsItemJSONRequestBody{
		ProductType: productType,
		Attributes:  attrs,
	}
	resp, err := client.ListingsItems20210801.PutListingsItemWithResponse(ctx, creds.SellerID, sku, params, body)
	if err != nil {
		return Listing{}, wrapAmazonTransportError(err)
	}
	if resp == nil {
		return Listing{}, amazonEmptyResponseError()
	}
	if err := ensureAmazonResponse(resp.HTTPResponse, resp.Body); err != nil {
		return Listing{}, err
	}
	submission := resp.JSON200
	if submission == nil {
		if strings.TrimSpace(string(resp.Body)) == "" {
			return Listing{}, amazonEmptyResponseError()
		}
		var decoded listingsitems20210801.ListingsItemSubmissionResponse
		if err := json.Unmarshal(resp.Body, &decoded); err != nil {
			return Listing{}, amazonDecodeError("amazon listing submission", err)
		}
		submission = &decoded
	}
	if err := amazonListingSubmissionError(submission); err != nil {
		return Listing{}, err
	}
	return Listing{
		ExternalListingID: sku,
		Title:             title,
		Status:            "ACCEPTED",
		PriceMinor:        input.PriceMinor,
		Currency:          currency,
	}, nil
}

// UpdateListing implements ChannelAdapter using the Listings Items API patch
// operation. It first reads the current item for product type, language tag and
// currency, then sends replace patches for item_name and purchasable_offer.
func (a *AmazonAdapter) UpdateListing(ctx context.Context, cred ConnectionCredential, externalListingID string, update ListingUpdate) error {
	sku := strings.TrimSpace(externalListingID)
	if sku == "" {
		return apperr.New(apperr.CodeInvalidInput, "amazon sku is required", apperr.WithRetryable(false))
	}
	title := strings.TrimSpace(update.Title)
	if title == "" && update.PriceMinor == nil {
		return apperr.New(apperr.CodeInvalidInput, "amazon listing update has no changes", apperr.WithRetryable(false))
	}
	if update.PriceMinor != nil && *update.PriceMinor <= 0 {
		return apperr.New(apperr.CodeInvalidInput, "amazon listing price must be greater than zero", apperr.WithRetryable(false))
	}
	creds, err := amazonListingRequestCredentials(cred)
	if err != nil {
		return err
	}
	client, err := a.newClient(creds)
	if err != nil {
		return err
	}
	item, err := amazonFetchListingItem(ctx, client, creds.SellerID, creds.MarketplaceID, sku)
	if err != nil {
		return err
	}
	productType := amazonItemProductType(*item, creds.MarketplaceID)
	if productType == "" {
		return apperr.New(apperr.CodeInvalidInput, "amazon listing product type is missing", apperr.WithRetryable(false))
	}
	languageTag := amazonItemLanguageTag(*item, creds.MarketplaceID)
	currency := amazonItemCurrency(*item, creds.MarketplaceID)
	patches := make([]listingsitems20210801.PatchOperation, 0, 2)
	if title != "" {
		value := []map[string]any{{
			"value":          title,
			"language_tag":   languageTag,
			"marketplace_id": creds.MarketplaceID,
		}}
		patches = append(patches, listingsitems20210801.PatchOperation{
			Op:    listingsitems20210801.PatchOperationOpReplace,
			Path:  "/attributes/item_name",
			Value: &value,
		})
	}
	if update.PriceMinor != nil {
		value := []map[string]any{{
			"marketplace_id": creds.MarketplaceID,
			"currency":       currency,
			"our_price": []map[string]any{{
				"schedule": []map[string]any{{
					"value_with_tax": formatAmazonAmountMinor(*update.PriceMinor),
				}},
			}},
		}}
		patches = append(patches, listingsitems20210801.PatchOperation{
			Op:    listingsitems20210801.PatchOperationOpReplace,
			Path:  "/attributes/purchasable_offer",
			Value: &value,
		})
	}
	params := &listingsitems20210801.PatchListingsItemParams{MarketplaceIds: []string{creds.MarketplaceID}}
	body := listingsitems20210801.PatchListingsItemJSONRequestBody{
		ProductType: productType,
		Patches:     patches,
	}
	resp, err := client.ListingsItems20210801.PatchListingsItemWithResponse(ctx, creds.SellerID, sku, params, body)
	if err != nil {
		return wrapAmazonTransportError(err)
	}
	if resp == nil {
		return amazonEmptyResponseError()
	}
	if err := ensureAmazonResponse(resp.HTTPResponse, resp.Body); err != nil {
		return err
	}
	submission := resp.JSON200
	if submission == nil {
		if strings.TrimSpace(string(resp.Body)) == "" {
			return amazonEmptyResponseError()
		}
		var decoded listingsitems20210801.ListingsItemSubmissionResponse
		if err := json.Unmarshal(resp.Body, &decoded); err != nil {
			return amazonDecodeError("amazon listing submission", err)
		}
		submission = &decoded
	}
	return amazonListingSubmissionError(submission)
}

func amazonListingSubmissionError(submission *listingsitems20210801.ListingsItemSubmissionResponse) error {
	if submission == nil {
		return amazonEmptyResponseError()
	}
	if submission.Status != listingsitems20210801.ListingsItemSubmissionResponseStatusINVALID {
		return nil
	}
	parts := make([]string, 0)
	codes := make([]string, 0)
	if submission.Issues != nil {
		for _, issue := range *submission.Issues {
			code := strings.TrimSpace(issue.Code)
			message := strings.TrimSpace(issue.Message)
			switch {
			case code != "" && message != "":
				parts = append(parts, code+": "+message)
			case message != "":
				parts = append(parts, message)
			case code != "":
				parts = append(parts, code)
			}
			if code != "" {
				codes = append(codes, code)
			}
		}
	}
	message := "amazon listing submission is invalid"
	if len(parts) > 0 {
		message += ": " + strings.Join(parts, "; ")
	}
	opts := []apperr.Option{apperr.WithRetryable(false)}
	if len(codes) > 0 {
		opts = append(opts, apperr.WithContext(map[string]any{"issues": codes}))
	}
	return apperr.New(apperr.CodeInvalidInput, message, opts...)
}

func normalizeAmazonListing(item listingsitems20210801.Item, marketplaceID string) (Listing, error) {
	sku := strings.TrimSpace(item.Sku)
	summary := amazonSelectSummary(item, marketplaceID)
	title := ""
	if summary != nil && summary.ItemName != nil {
		title = strings.TrimSpace(*summary.ItemName)
	}
	if title == "" {
		title = amazonAttributeItemName(item.Attributes, marketplaceID)
	}
	asin := ""
	if summary != nil && summary.Asin != nil {
		asin = strings.TrimSpace(*summary.Asin)
	}
	statuses := make([]string, 0)
	if summary != nil {
		for _, status := range summary.Status {
			statuses = append(statuses, string(status))
		}
	}
	status := "inactive"
	for _, rawStatus := range statuses {
		if rawStatus == string(listingsitems20210801.ItemSummaryByMarketplaceStatusBUYABLE) ||
			rawStatus == string(listingsitems20210801.ItemSummaryByMarketplaceStatusDISCOVERABLE) {
			status = "active"
			break
		}
	}
	priceMinor, currency, rawPriceAmount, priceErr := amazonItemPriceDetails(item, marketplaceID)
	if priceErr != nil {
		priceMinor = 0
		if strings.TrimSpace(currency) == "" {
			currency = "USD"
		}
	}
	productType := amazonItemProductType(item, marketplaceID)
	attrs := make(map[string]any)
	if productType != "" {
		attrs["product_type"] = productType
	}
	if asin != "" {
		attrs["asin"] = asin
	}
	if len(statuses) > 0 {
		attrs["statuses"] = statuses
	}
	if item.Attributes != nil {
		attrs["item_attributes"] = map[string]any(*item.Attributes)
	}
	if priceErr != nil && rawPriceAmount != "" {
		attrs["price"] = rawPriceAmount
	}
	return Listing{
		ExternalListingID: sku,
		Title:             title,
		Status:            status,
		PriceMinor:        priceMinor,
		Currency:          currency,
		Attributes:        attrs,
	}, nil
}

func normalizeAmazonListingItem(item listingsitems20210801.Item, marketplaceID string, listing Listing) ListingItem {
	sku := strings.TrimSpace(item.Sku)
	asin := ""
	if summary := amazonSelectSummary(item, marketplaceID); summary != nil && summary.Asin != nil {
		asin = strings.TrimSpace(*summary.Asin)
	}
	identifiers := make([]Identifier, 0, 2)
	if asin != "" {
		identifiers = append(identifiers, Identifier{Type: "asin", Value: asin})
	}
	if sku != "" {
		identifiers = append(identifiers, Identifier{Type: "sku", Value: sku})
	}
	attrs := make(map[string]any)
	if productType := amazonItemProductType(item, marketplaceID); productType != "" {
		attrs["product_type"] = productType
	}
	if summary := amazonSelectSummary(item, marketplaceID); summary != nil && summary.FnSku != nil && strings.TrimSpace(*summary.FnSku) != "" {
		attrs["fnsku"] = strings.TrimSpace(*summary.FnSku)
	}
	if item.Attributes != nil {
		attrs["item_attributes"] = map[string]any(*item.Attributes)
	}
	return ListingItem{
		ExternalItemID: sku,
		ItemType:       "simple",
		Title:          listing.Title,
		SellerSKU:      sku,
		Identifiers:    identifiers,
		PriceMinor:     listing.PriceMinor,
		Currency:       listing.Currency,
		Status:         listing.Status,
		Attributes:     attrs,
	}
}

func amazonSelectSummary(item listingsitems20210801.Item, marketplaceID string) *listingsitems20210801.ItemSummaryByMarketplace {
	if item.Summaries == nil || len(*item.Summaries) == 0 {
		return nil
	}
	summaries := *item.Summaries
	if marketplaceID != "" {
		for i := range summaries {
			if summaries[i].MarketplaceID == marketplaceID {
				return &summaries[i]
			}
		}
	}
	return &summaries[0]
}

func amazonItemProductType(item listingsitems20210801.Item, marketplaceID string) string {
	if item.ProductTypes != nil {
		types := *item.ProductTypes
		if marketplaceID != "" {
			for _, productType := range types {
				if productType.MarketplaceID == marketplaceID {
					if value := strings.TrimSpace(productType.ProductType); value != "" {
						return value
					}
				}
			}
		}
		for _, productType := range types {
			if value := strings.TrimSpace(productType.ProductType); value != "" {
				return value
			}
		}
	}
	if summary := amazonSelectSummary(item, marketplaceID); summary != nil {
		return strings.TrimSpace(summary.ProductType)
	}
	return ""
}

func amazonItemPrice(item listingsitems20210801.Item, marketplaceID string) (int64, string, error) {
	minor, currency, _, err := amazonItemPriceDetails(item, marketplaceID)
	return minor, currency, err
}

func amazonItemPriceDetails(item listingsitems20210801.Item, marketplaceID string) (int64, string, string, error) {
	var offer *listingsitems20210801.ItemOfferByMarketplace
	if item.Offers != nil && len(*item.Offers) > 0 {
		offers := *item.Offers
		if marketplaceID != "" {
			for i := range offers {
				if offers[i].MarketplaceID == marketplaceID {
					offer = &offers[i]
					break
				}
			}
		}
		if offer == nil {
			offer = &offers[0]
		}
	}
	if offer != nil {
		currency := strings.TrimSpace(offer.Price.CurrencyCode)
		if currency == "" {
			currency = "USD"
		}
		amount := strings.TrimSpace(string(offer.Price.Amount))
		if amount == "" {
			return 0, currency, "", nil
		}
		minor, err := parseAmazonAmountMinor(amount)
		if err != nil {
			return 0, currency, amount, err
		}
		return minor, currency, amount, nil
	}
	amount, currency := amazonAttributePurchasableOffer(item.Attributes, marketplaceID)
	if currency == "" {
		currency = "USD"
	}
	if amount == "" {
		return 0, currency, "", nil
	}
	minor, err := parseAmazonAmountMinor(amount)
	if err != nil {
		return 0, currency, amount, err
	}
	return minor, currency, amount, nil
}

func amazonItemCurrency(item listingsitems20210801.Item, marketplaceID string) string {
	_, currency, _, _ := amazonItemPriceDetails(item, marketplaceID)
	if strings.TrimSpace(currency) != "" {
		return strings.ToUpper(strings.TrimSpace(currency))
	}
	if amountEntry, attributeCurrency := amazonAttributePurchasableOffer(item.Attributes, marketplaceID); attributeCurrency != "" || amountEntry != "" {
		if strings.TrimSpace(attributeCurrency) != "" {
			return strings.ToUpper(strings.TrimSpace(attributeCurrency))
		}
	}
	return "USD"
}

func amazonItemLanguageTag(item listingsitems20210801.Item, marketplaceID string) string {
	entries := amazonAttributeEntries(item.Attributes, "item_name")
	if entry := amazonAttributeOfferEntry(entries, marketplaceID); entry != nil {
		if tag, _ := entry["language_tag"].(string); strings.TrimSpace(tag) != "" {
			return strings.TrimSpace(tag)
		}
	}
	if len(entries) > 0 {
		if tag, _ := entries[0]["language_tag"].(string); strings.TrimSpace(tag) != "" {
			return strings.TrimSpace(tag)
		}
	}
	return "en_US"
}

func amazonAttributeItemName(attrs *listingsitems20210801.ItemAttributes, marketplaceID string) string {
	entries := amazonAttributeEntries(attrs, "item_name")
	if entry := amazonAttributeOfferEntry(entries, marketplaceID); entry != nil {
		if value, _ := entry["value"].(string); strings.TrimSpace(value) != "" {
			return strings.TrimSpace(value)
		}
	}
	for _, entry := range entries {
		if value, _ := entry["value"].(string); strings.TrimSpace(value) != "" {
			return strings.TrimSpace(value)
		}
	}
	return ""
}

func amazonAttributePurchasableOffer(attrs *listingsitems20210801.ItemAttributes, marketplaceID string) (amount, currency string) {
	entry := amazonAttributeOfferEntry(amazonAttributeEntries(attrs, "purchasable_offer"), marketplaceID)
	if entry == nil {
		return "", ""
	}
	if rawCurrency, _ := entry["currency"].(string); strings.TrimSpace(rawCurrency) != "" {
		currency = strings.TrimSpace(rawCurrency)
	}
	if ourPrice := amazonFirstMap(entry["our_price"]); ourPrice != nil {
		if schedule := amazonFirstMap(ourPrice["schedule"]); schedule != nil {
			if rawAmount, _ := schedule["value_with_tax"].(string); strings.TrimSpace(rawAmount) != "" {
				amount = strings.TrimSpace(rawAmount)
			}
		}
	}
	return amount, currency
}

func amazonAttributeEntries(attrs *listingsitems20210801.ItemAttributes, key string) []map[string]any {
	if attrs == nil {
		return nil
	}
	raw, ok := (*attrs)[key]
	if !ok || raw == nil {
		return nil
	}
	switch typed := raw.(type) {
	case []map[string]any:
		return typed
	case []any:
		entries := make([]map[string]any, 0, len(typed))
		for _, item := range typed {
			if entry, ok := item.(map[string]any); ok {
				entries = append(entries, entry)
			}
		}
		return entries
	case map[string]any:
		return []map[string]any{typed}
	default:
		return nil
	}
}

func amazonAttributeOfferEntry(entries []map[string]any, marketplaceID string) map[string]any {
	if len(entries) == 0 {
		return nil
	}
	if marketplaceID != "" {
		for _, entry := range entries {
			if marketplace, _ := entry["marketplace_id"].(string); strings.TrimSpace(marketplace) == marketplaceID {
				return entry
			}
		}
	}
	return entries[0]
}

func amazonFirstMap(value any) map[string]any {
	switch typed := value.(type) {
	case map[string]any:
		return typed
	case []map[string]any:
		if len(typed) > 0 {
			return typed[0]
		}
	case []any:
		for _, item := range typed {
			if entry, ok := item.(map[string]any); ok {
				return entry
			}
		}
	}
	return nil
}
