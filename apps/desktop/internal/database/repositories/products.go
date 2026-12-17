package repositories

import (
	"context"
	"database/sql"
	"errors"
	"fmt"
)

// Product mirrors the products table columns.
type Product struct {
	ID             string
	CanonicalName  string
	Description    *string
	CategoryID     *string
	ProductType    string
	AttributesJSON string
	Status         string
	Decision       string
	MergedIntoID   *string
	Notes          *string
	CreatedAt      string
	UpdatedAt      string
}

// Products provides basic SQL access to the products table.
type Products struct {
	db *sql.DB
}

func NewProducts(db *sql.DB) *Products {
	return &Products{db: db}
}

const productColumns = `id, canonical_name, description, category_id, product_type,
	attributes_json, status, decision, merged_into_id, notes, created_at, updated_at`

func (r *Products) Count(ctx context.Context) (int, error) {
	var n int
	if err := r.db.QueryRowContext(ctx, `SELECT count(*) FROM products`).Scan(&n); err != nil {
		return 0, fmt.Errorf("count products: %w", err)
	}
	return n, nil
}

func (r *Products) List(ctx context.Context, limit, offset int) ([]Product, error) {
	rows, err := r.db.QueryContext(ctx,
		`SELECT `+productColumns+`
		 FROM products
		 ORDER BY updated_at DESC, id ASC
		 LIMIT ? OFFSET ?`,
		limit, offset,
	)
	if err != nil {
		return nil, fmt.Errorf("list products: %w", err)
	}
	defer rows.Close()

	products := make([]Product, 0)
	for rows.Next() {
		var (
			p           Product
			description sql.NullString
			categoryID  sql.NullString
			mergedInto  sql.NullString
			notes       sql.NullString
		)
		if err := rows.Scan(
			&p.ID, &p.CanonicalName, &description, &categoryID, &p.ProductType,
			&p.AttributesJSON, &p.Status, &p.Decision, &mergedInto, &notes,
			&p.CreatedAt, &p.UpdatedAt,
		); err != nil {
			return nil, fmt.Errorf("scan product: %w", err)
		}
		p.Description = nullStringPtr(description)
		p.CategoryID = nullStringPtr(categoryID)
		p.MergedIntoID = nullStringPtr(mergedInto)
		p.Notes = nullStringPtr(notes)
		products = append(products, p)
	}
	if err := rows.Err(); err != nil {
		return nil, fmt.Errorf("list products: %w", err)
	}
	return products, nil
}

func (r *Products) Get(ctx context.Context, id string) (*Product, error) {
	var (
		p           Product
		description sql.NullString
		categoryID  sql.NullString
		mergedInto  sql.NullString
		notes       sql.NullString
	)
	err := r.db.QueryRowContext(ctx,
		`SELECT `+productColumns+` FROM products WHERE id = ?`, id,
	).Scan(
		&p.ID, &p.CanonicalName, &description, &categoryID, &p.ProductType,
		&p.AttributesJSON, &p.Status, &p.Decision, &mergedInto, &notes,
		&p.CreatedAt, &p.UpdatedAt,
	)
	if err != nil {
		if errors.Is(err, sql.ErrNoRows) {
			return nil, fmt.Errorf("get product %q: %w", id, sql.ErrNoRows)
		}
		return nil, fmt.Errorf("get product %q: %w", id, err)
	}
	p.Description = nullStringPtr(description)
	p.CategoryID = nullStringPtr(categoryID)
	p.MergedIntoID = nullStringPtr(mergedInto)
	p.Notes = nullStringPtr(notes)
	return &p, nil
}

func (r *Products) Create(ctx context.Context, p Product) error {
	if p.ProductType == "" {
		p.ProductType = "unknown"
	}
	if p.AttributesJSON == "" {
		p.AttributesJSON = "{}"
	}
	if p.Status == "" {
		p.Status = "provisional"
	}
	if p.Decision == "" {
		p.Decision = "undecided"
	}
	_, err := r.db.ExecContext(ctx,
		`INSERT INTO products (
			id, canonical_name, description, category_id, product_type,
			attributes_json, status, decision, merged_into_id, notes,
			created_at, updated_at
		) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
		p.ID, p.CanonicalName, nullStringValue(p.Description), nullStringValue(p.CategoryID),
		p.ProductType, p.AttributesJSON, p.Status, p.Decision,
		nullStringValue(p.MergedIntoID), nullStringValue(p.Notes),
		p.CreatedAt, p.UpdatedAt,
	)
	if err != nil {
		return fmt.Errorf("create product %q: %w", p.ID, err)
	}
	return nil
}

func nullStringPtr(v sql.NullString) *string {
	if !v.Valid {
		return nil
	}
	s := v.String
	return &s
}

func nullStringValue(v *string) any {
	if v == nil {
		return nil
	}
	return *v
}
