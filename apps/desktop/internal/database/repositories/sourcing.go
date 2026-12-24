package repositories

import (
	"context"
	"database/sql"
	"errors"
	"fmt"
	"strings"
)

// Supplier mirrors the suppliers table columns.
type Supplier struct {
	ID                   string
	Name                 string
	Platform             *string
	URL                  *string
	Country              *string
	Contact              *string
	MinimumOrderQuantity *int
	LeadTimeDays         *int
	VerificationStatus   string
	VerifiedAt           *string
	MetadataJSON         string
	CreatedAt            string
}

// SupplierQuote mirrors the supplier_quotes table columns.
type SupplierQuote struct {
	ID                   string
	SupplierID           string
	ProductID            *string
	UnitPrice            float64
	Currency             string
	MinimumOrderQuantity int
	LeadTimeDays         *int
	SourceURL            *string
	VerifiedAt           *string
	EvidenceID           *string
	EvidenceIDs          []string
	CreatedAt            string
}

// SupplierFilter narrows supplier listing.
type SupplierFilter struct {
	Query    string
	Platform string
	Limit    int
	Offset   int
}

// QuoteFilter narrows quote listing. Nil fields mean no filter.
type QuoteFilter struct {
	SupplierID *string
	ProductID  *string
}

// Sourcing provides SQL access to suppliers and supplier quotes.
type Sourcing struct {
	db *sql.DB
}

func NewSourcing(db *sql.DB) *Sourcing {
	return &Sourcing{db: db}
}

const supplierColumns = `id, name, platform, url, country, contact,
	minimum_order_quantity, lead_time_days, verification_status, verified_at,
	metadata_json, created_at`

const supplierQuoteColumns = `q.id, q.supplier_id, q.product_id, q.unit_price, q.currency,
	q.minimum_order_quantity, q.lead_time_days, q.source_url, q.verified_at,
	(SELECT GROUP_CONCAT(DISTINCT e.evidence_id)
	   FROM supplier_quote_evidence e
	  WHERE e.supplier_quote_id = q.id) AS evidence_ids,
	q.created_at`

func (r *Sourcing) ListSuppliers(ctx context.Context, filter SupplierFilter) ([]Supplier, error) {
	if r == nil || r.db == nil {
		return nil, fmt.Errorf("sourcing repository: database is nil")
	}
	query := "SELECT " + supplierColumns + " FROM suppliers WHERE 1 = 1"
	args := make([]any, 0, 4)
	if q := strings.ToLower(strings.TrimSpace(filter.Query)); q != "" {
		query += " AND lower(name) LIKE ?"
		args = append(args, "%"+q+"%")
	}
	if p := strings.ToLower(strings.TrimSpace(filter.Platform)); p != "" {
		query += " AND lower(trim(coalesce(platform, ''))) = ?"
		args = append(args, p)
	}
	query += " ORDER BY created_at DESC, id ASC"
	if filter.Limit > 0 {
		query += " LIMIT ? OFFSET ?"
		args = append(args, filter.Limit, filter.Offset)
	}
	rows, err := r.db.QueryContext(ctx, query, args...)
	if err != nil {
		return nil, fmt.Errorf("list suppliers: %w", err)
	}
	defer rows.Close()
	out := make([]Supplier, 0)
	for rows.Next() {
		supplier, err := scanSupplier(rows)
		if err != nil {
			return nil, fmt.Errorf("scan supplier: %w", err)
		}
		out = append(out, *supplier)
	}
	if err := rows.Err(); err != nil {
		return nil, fmt.Errorf("list suppliers: %w", err)
	}
	return out, nil
}

func (r *Sourcing) GetSupplier(ctx context.Context, id string) (*Supplier, error) {
	if r == nil || r.db == nil {
		return nil, fmt.Errorf("sourcing repository: database is nil")
	}
	row := r.db.QueryRowContext(ctx,
		"SELECT "+supplierColumns+" FROM suppliers WHERE id = ?", id,
	)
	supplier, err := scanSupplier(row)
	if err != nil {
		if errors.Is(err, sql.ErrNoRows) {
			return nil, fmt.Errorf("get supplier %q: %w", id, sql.ErrNoRows)
		}
		return nil, fmt.Errorf("get supplier %q: %w", id, err)
	}
	return supplier, nil
}

func (r *Sourcing) UpsertSupplier(ctx context.Context, input Supplier) (*Supplier, error) {
	if r == nil || r.db == nil {
		return nil, fmt.Errorf("sourcing repository: database is nil")
	}
	metadata := input.MetadataJSON
	if strings.TrimSpace(metadata) == "" {
		metadata = "{}"
	}
	status := input.VerificationStatus
	if strings.TrimSpace(status) == "" {
		status = "unverified"
	}
	_, err := r.db.ExecContext(ctx, `
		INSERT INTO suppliers (
			id, name, platform, url, country, contact, minimum_order_quantity,
			lead_time_days, verification_status, verified_at, metadata_json, created_at
		) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
		ON CONFLICT(id) DO UPDATE SET
			name = excluded.name,
			platform = excluded.platform,
			url = excluded.url,
			country = excluded.country,
			contact = excluded.contact,
			minimum_order_quantity = excluded.minimum_order_quantity,
			lead_time_days = excluded.lead_time_days,
			verification_status = excluded.verification_status,
			verified_at = excluded.verified_at,
			metadata_json = excluded.metadata_json`,
		input.ID, input.Name, nullStringValue(input.Platform), nullStringValue(input.URL),
		nullStringValue(input.Country), nullStringValue(input.Contact),
		nullIntValue(input.MinimumOrderQuantity), nullIntValue(input.LeadTimeDays),
		status, nullStringValue(input.VerifiedAt), metadata, input.CreatedAt,
	)
	if err != nil {
		return nil, fmt.Errorf("upsert supplier %q: %w", input.ID, err)
	}
	return r.GetSupplier(ctx, input.ID)
}

// DeleteSupplier removes a supplier and all of its quotes atomically. It
// reports whether a supplier row was deleted.
func (r *Sourcing) DeleteSupplier(ctx context.Context, id string) (bool, error) {
	if r == nil || r.db == nil {
		return false, fmt.Errorf("sourcing repository: database is nil")
	}
	tx, err := r.db.BeginTx(ctx, nil)
	if err != nil {
		return false, fmt.Errorf("delete supplier %q: begin: %w", id, err)
	}
	defer func() { _ = tx.Rollback() }()
	if _, err := tx.ExecContext(ctx, "DELETE FROM supplier_quotes WHERE supplier_id = ?", id); err != nil {
		return false, fmt.Errorf("delete supplier %q quotes: %w", id, err)
	}
	res, err := tx.ExecContext(ctx, "DELETE FROM suppliers WHERE id = ?", id)
	if err != nil {
		return false, fmt.Errorf("delete supplier %q: %w", id, err)
	}
	n, err := res.RowsAffected()
	if err != nil {
		return false, fmt.Errorf("delete supplier %q: %w", id, err)
	}
	if err := tx.Commit(); err != nil {
		return false, fmt.Errorf("delete supplier %q: commit: %w", id, err)
	}
	return n > 0, nil
}

func (r *Sourcing) ListQuotes(ctx context.Context, filter QuoteFilter) ([]SupplierQuote, error) {
	if r == nil || r.db == nil {
		return nil, fmt.Errorf("sourcing repository: database is nil")
	}
	query := "SELECT " + supplierQuoteColumns + " FROM supplier_quotes q WHERE 1 = 1"
	args := make([]any, 0, 2)
	if filter.SupplierID != nil && strings.TrimSpace(*filter.SupplierID) != "" {
		query += " AND q.supplier_id = ?"
		args = append(args, *filter.SupplierID)
	}
	if filter.ProductID != nil && strings.TrimSpace(*filter.ProductID) != "" {
		query += " AND q.product_id = ?"
		args = append(args, *filter.ProductID)
	}
	query += " ORDER BY q.created_at DESC, q.id ASC"
	rows, err := r.db.QueryContext(ctx, query, args...)
	if err != nil {
		return nil, fmt.Errorf("list supplier quotes: %w", err)
	}
	defer rows.Close()
	out := make([]SupplierQuote, 0)
	for rows.Next() {
		quote, err := scanSupplierQuote(rows)
		if err != nil {
			return nil, fmt.Errorf("scan supplier quote: %w", err)
		}
		out = append(out, *quote)
	}
	if err := rows.Err(); err != nil {
		return nil, fmt.Errorf("list supplier quotes: %w", err)
	}
	return out, nil
}

func (r *Sourcing) GetQuote(ctx context.Context, id string) (*SupplierQuote, error) {
	if r == nil || r.db == nil {
		return nil, fmt.Errorf("sourcing repository: database is nil")
	}
	row := r.db.QueryRowContext(ctx,
		"SELECT "+supplierQuoteColumns+" FROM supplier_quotes q WHERE q.id = ?", id,
	)
	quote, err := scanSupplierQuote(row)
	if err != nil {
		if errors.Is(err, sql.ErrNoRows) {
			return nil, fmt.Errorf("get supplier quote %q: %w", id, sql.ErrNoRows)
		}
		return nil, fmt.Errorf("get supplier quote %q: %w", id, err)
	}
	return quote, nil
}

func (r *Sourcing) UpsertQuote(ctx context.Context, input SupplierQuote) (*SupplierQuote, error) {
	if r == nil || r.db == nil {
		return nil, fmt.Errorf("sourcing repository: database is nil")
	}
	tx, err := r.db.BeginTx(ctx, nil)
	if err != nil {
		return nil, fmt.Errorf("upsert supplier quote %q: begin: %w", input.ID, err)
	}
	defer func() { _ = tx.Rollback() }()
	if _, err := tx.ExecContext(ctx, `
		INSERT INTO supplier_quotes (
			id, supplier_id, product_id, unit_price, currency, minimum_order_quantity,
			lead_time_days, source_url, verified_at, created_at
		) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
		ON CONFLICT(id) DO UPDATE SET
			supplier_id = excluded.supplier_id,
			product_id = excluded.product_id,
			unit_price = excluded.unit_price,
			currency = excluded.currency,
			minimum_order_quantity = excluded.minimum_order_quantity,
			lead_time_days = excluded.lead_time_days,
			source_url = excluded.source_url,
			verified_at = excluded.verified_at`,
		input.ID, input.SupplierID, nullStringValue(input.ProductID), input.UnitPrice,
		input.Currency, input.MinimumOrderQuantity, nullIntValue(input.LeadTimeDays),
		nullStringValue(input.SourceURL), nullStringValue(input.VerifiedAt),
		input.CreatedAt,
	); err != nil {
		return nil, fmt.Errorf("upsert supplier quote %q: %w", input.ID, err)
	}
	if _, err := tx.ExecContext(ctx, `DELETE FROM supplier_quote_evidence WHERE supplier_quote_id = ?`, input.ID); err != nil {
		return nil, fmt.Errorf("clear supplier quote evidence %q: %w", input.ID, err)
	}
	if input.EvidenceID != nil && strings.TrimSpace(*input.EvidenceID) != "" {
		if _, err := tx.ExecContext(ctx, `
			INSERT INTO supplier_quote_evidence (supplier_quote_id, evidence_id, field_path, created_at)
			VALUES (?, ?, 'supplier.quote', ?)`,
			input.ID, strings.TrimSpace(*input.EvidenceID), input.CreatedAt,
		); err != nil {
			return nil, fmt.Errorf("insert supplier quote evidence %q: %w", input.ID, err)
		}
	}
	if err := tx.Commit(); err != nil {
		return nil, fmt.Errorf("upsert supplier quote %q: commit: %w", input.ID, err)
	}
	return r.GetQuote(ctx, input.ID)
}

func (r *Sourcing) DeleteQuote(ctx context.Context, id string) (bool, error) {
	if r == nil || r.db == nil {
		return false, fmt.Errorf("sourcing repository: database is nil")
	}
	res, err := r.db.ExecContext(ctx, "DELETE FROM supplier_quotes WHERE id = ?", id)
	if err != nil {
		return false, fmt.Errorf("delete supplier quote %q: %w", id, err)
	}
	n, err := res.RowsAffected()
	if err != nil {
		return false, fmt.Errorf("delete supplier quote %q: %w", id, err)
	}
	return n > 0, nil
}

type sourcingRowScanner interface {
	Scan(dest ...any) error
}

func scanSupplier(row sourcingRowScanner) (*Supplier, error) {
	var (
		supplier                                    Supplier
		platform, url, country, contact, verifiedAt sql.NullString
		minOrder, leadTime                          sql.NullInt64
	)
	if err := row.Scan(
		&supplier.ID, &supplier.Name, &platform, &url, &country, &contact,
		&minOrder, &leadTime, &supplier.VerificationStatus, &verifiedAt,
		&supplier.MetadataJSON, &supplier.CreatedAt,
	); err != nil {
		return nil, err
	}
	supplier.Platform = nullStringPtr(platform)
	supplier.URL = nullStringPtr(url)
	supplier.Country = nullStringPtr(country)
	supplier.Contact = nullStringPtr(contact)
	if minOrder.Valid {
		v := int(minOrder.Int64)
		supplier.MinimumOrderQuantity = &v
	}
	if leadTime.Valid {
		v := int(leadTime.Int64)
		supplier.LeadTimeDays = &v
	}
	supplier.VerifiedAt = nullStringPtr(verifiedAt)
	return &supplier, nil
}

func scanSupplierQuote(row sourcingRowScanner) (*SupplierQuote, error) {
	var (
		quote                          SupplierQuote
		productID, sourceURL, verified sql.NullString
		evidenceIDs                    sql.NullString
		leadTime                       sql.NullInt64
	)
	if err := row.Scan(
		&quote.ID, &quote.SupplierID, &productID, &quote.UnitPrice, &quote.Currency,
		&quote.MinimumOrderQuantity, &leadTime, &sourceURL, &verified, &evidenceIDs,
		&quote.CreatedAt,
	); err != nil {
		return nil, err
	}
	quote.ProductID = nullStringPtr(productID)
	if leadTime.Valid {
		v := int(leadTime.Int64)
		quote.LeadTimeDays = &v
	}
	quote.SourceURL = nullStringPtr(sourceURL)
	quote.VerifiedAt = nullStringPtr(verified)
	quote.EvidenceIDs = parseEvidenceLinkIDs(evidenceIDs.String)
	quote.EvidenceID = primaryEvidenceLinkID(quote.EvidenceIDs)
	return &quote, nil
}

func nullIntValue(v *int) any {
	if v == nil {
		return nil
	}
	return *v
}
