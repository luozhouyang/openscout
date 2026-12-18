package integration

import (
	"context"
	"encoding/json"
	"errors"
	"math"
	"strconv"
	"strings"
	"time"

	etsy "github.com/luozhouyang/etsy-go"
	etsyapi "github.com/luozhouyang/etsy-go/etsyapi"
	"github.com/luozhouyang/openscout/apps/desktop/internal/apperr"
	"golang.org/x/oauth2"
)

// oauthConfig builds the SDK OAuth configuration for Etsy using the adapter's
// configured endpoints and bounded HTTP client.
func (a *EtsyAdapter) oauthConfig(clientID, redirectURI string, scopes []string) *etsy.OAuthConfig {
	if len(scopes) == 0 {
		scopes = etsyOAuthScopes
	}
	return &etsy.OAuthConfig{
		ClientID:     clientID,
		RedirectURI:  redirectURI,
		Scopes:       append([]string(nil), scopes...),
		HTTPClient:   a.httpClient,
		AuthorizeURL: a.authorizeURL,
		TokenURL:     a.tokenURL,
	}
}

// BuildAuthorizeURL builds the Etsy OAuth2 authorization URL with PKCE S256
// parameters using the published Etsy SDK.
func (a *EtsyAdapter) BuildAuthorizeURL(clientID, redirectURI string, scopes []string, state, codeVerifier string) string {
	cfg := a.oauthConfig(clientID, redirectURI, scopes)
	authorizeURL, err := cfg.AuthCodeURL(state, codeVerifier)
	if err != nil {
		return ""
	}
	return authorizeURL
}

// ExchangeOAuthCode exchanges an Etsy authorization code and PKCE verifier for
// OAuth tokens using the published Etsy SDK.
func (a *EtsyAdapter) ExchangeOAuthCode(ctx context.Context, clientID, redirectURI, code, codeVerifier string) (OAuthToken, error) {
	cfg := a.oauthConfig(clientID, redirectURI, nil)
	token, err := cfg.ExchangeCode(ctx, code, codeVerifier)
	if err != nil {
		return OAuthToken{}, etsyOAuthError(err)
	}
	return etsyOAuthToken(token)
}

// RefreshOAuthToken refreshes an Etsy access token using the published SDK.
func (a *EtsyAdapter) RefreshOAuthToken(ctx context.Context, clientID, refreshToken string) (OAuthToken, error) {
	if strings.TrimSpace(refreshToken) == "" {
		return OAuthToken{}, apperr.New(apperr.CodeUnauthorized, "etsy refresh token is required", apperr.WithRetryable(false))
	}
	cfg := a.oauthConfig(clientID, "", nil)
	token, err := cfg.RefreshToken(ctx, refreshToken)
	if err != nil {
		return OAuthToken{}, etsyOAuthError(err)
	}
	return etsyOAuthToken(token)
}
func etsyOAuthToken(token *oauth2.Token) (OAuthToken, error) {
	if token == nil || strings.TrimSpace(token.AccessToken) == "" {
		return OAuthToken{}, apperr.New(apperr.CodeInvalidInput, "etsy token response is missing access_token", apperr.WithRetryable(false))
	}
	expiresIn := token.ExpiresIn
	if expiresIn <= 0 && !token.Expiry.IsZero() {
		remaining := time.Until(token.Expiry)
		if remaining > 0 {
			expiresIn = int64(math.Round(remaining.Seconds()))
		}
	}
	scope, _ := token.Extra("scope").(string)
	return OAuthToken{
		AccessToken:  token.AccessToken,
		RefreshToken: token.RefreshToken,
		TokenType:    token.TokenType,
		ExpiresIn:    expiresIn,
		Scope:        scope,
	}, nil
}

func etsyOAuthError(err error) error {
	var retrieveErr *oauth2.RetrieveError
	if errors.As(err, &retrieveErr) && retrieveErr.Response != nil {
		return etsyHTTPError(retrieveErr.Response, retrieveErr.Body)
	}
	return apperr.New(
		apperr.CodeInternal,
		"etsy oauth request failed: "+err.Error(),
		apperr.WithRetryable(true),
	)
}

// DiscoverShops resolves the authorized Etsy user via users/me and returns all
// shops owned by that user.
func (a *EtsyAdapter) DiscoverShops(ctx context.Context, cred ConnectionCredential) ([]ShopIdentity, error) {
	if err := validateEtsyAuth(cred); err != nil {
		return nil, err
	}
	client, err := a.newEtsyClient(cred)
	if err != nil {
		return nil, err
	}
	meResp, err := client.GetMeWithResponse(ctx)
	if err != nil {
		return nil, etsyRequestError(err)
	}
	if meResp == nil {
		return nil, etsyEmptyResponseError()
	}
	if err := ensureEtsyResponse(meResp.HTTPResponse, meResp.Body); err != nil {
		return nil, err
	}
	if meResp.JSON200 == nil {
		return nil, decodeError("etsy user profile", errors.New("empty response body"))
	}
	userID := etsyDerefInt64(meResp.JSON200.UserId)
	if userID == 0 {
		return nil, apperr.New(apperr.CodeInvalidInput, "etsy user profile is missing user_id", apperr.WithRetryable(false))
	}
	shopsResp, err := client.GetShopByOwnerUserIdWithResponse(ctx, userID)
	if err != nil {
		return nil, etsyRequestError(err)
	}
	if shopsResp == nil {
		return nil, etsyEmptyResponseError()
	}
	if err := ensureEtsyResponse(shopsResp.HTTPResponse, shopsResp.Body); err != nil {
		return nil, err
	}
	// The official spec currently types /users/{user_id}/shops as a single Shop,
	// while Etsy's deployed API has returned a Shops wrapper ({count, results})
	// for accounts with multiple shops. Use the generated Shops model when the
	// wrapper is present and fall back to the generated single-Shop response.
	if shopsResp.JSON200 != nil && etsyDerefInt64(shopsResp.JSON200.ShopId) != 0 {
		shop, err := normalizeEtsyShop(*shopsResp.JSON200)
		if err != nil {
			return nil, err
		}
		return []ShopIdentity{shop}, nil
	}
	var payload etsyapi.Shops
	if err := json.Unmarshal(shopsResp.Body, &payload); err == nil && payload.Results != nil {
		return normalizeEtsyShops(&payload)
	}
	if shopsResp.JSON200 == nil {
		return nil, decodeError("etsy shops", errors.New("empty response body"))
	}
	shop, err := normalizeEtsyShop(*shopsResp.JSON200)
	if err != nil {
		return nil, err
	}
	if shop.ShopExternalID == "" {
		return []ShopIdentity{}, nil
	}
	return []ShopIdentity{shop}, nil
}

func normalizeEtsyShops(payload *etsyapi.Shops) ([]ShopIdentity, error) {
	if payload == nil || payload.Results == nil {
		return []ShopIdentity{}, nil
	}
	results := *payload.Results
	shops := make([]ShopIdentity, 0, len(results))
	for _, item := range results {
		raw, err := item.AsShop()
		if err != nil {
			return nil, decodeError("etsy shop", err)
		}
		shop, err := normalizeEtsyShop(raw)
		if err != nil {
			return nil, err
		}
		if shop.ShopExternalID != "" {
			shops = append(shops, shop)
		}
	}
	return shops, nil
}

func normalizeEtsyShop(raw etsyapi.Shop) (ShopIdentity, error) {
	shopID := etsyDerefInt64(raw.ShopId)
	if shopID == 0 {
		return ShopIdentity{}, nil
	}
	name := strings.TrimSpace(etsyDerefString(raw.ShopName))
	if name == "" {
		name = strings.TrimSpace(etsyDerefString(raw.Title))
	}
	region := strings.TrimSpace(etsyDerefString(raw.ShopLocationCountryIso))
	if region == "" {
		region = strings.TrimSpace(etsyDerefString(raw.ShippingFromCountryIso))
	}
	return ShopIdentity{
		ShopExternalID: strconv.FormatInt(shopID, 10),
		ShopName:       name,
		Marketplace:    etsyDefaultMarketplace,
		Region:         region,
		Currency:       strings.TrimSpace(etsyDerefString(raw.CurrencyCode)),
	}, nil
}
